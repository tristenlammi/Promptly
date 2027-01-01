//! `files.watch` / `files.unwatch`: tell the UI what changed on disk (`files.changed`).
//!
//! One OS watcher per watched workspace, reference-counted, at most [`MAX_WATCHED`] at a
//! time. Bursts are gathered for 250 ms and sent as one event. Nothing under `.git`, no
//! ignored path and no half-written temporary file is reported. A watcher that cannot be
//! set up (too many files, no inotify handles) leaves the workspace without events and
//! logs one warning; the UI is never given an error for it.

use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use pp_protocol::api::files::{FilesChanged, FilesChangedEvent, WorkspaceParams};
use pp_protocol::{ApiError, WorkspaceRef};
use pp_rpc::{paths, Events};

use crate::index::Index;
use crate::{blocking, State};

pub const MAX_WATCHED: usize = 8;
/// Events are sent at most this often per workspace.
pub const WINDOW: Duration = Duration::from_millis(250);
/// More changed paths than this are reported as an empty list ("look again").
pub const MAX_PATHS: usize = 200;
/// Paths remembered within one window; beyond this only the fact of change is kept.
const MAX_GATHERED: usize = 2_000;

struct Entry {
    count: usize,
    /// `None` when it could not be set up, or when the limit was reached.
    watcher: Option<RecommendedWatcher>,
}

#[derive(Default)]
pub struct Watchers {
    map: Mutex<HashMap<WorkspaceRef, Entry>>,
}

impl Watchers {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<WorkspaceRef, Entry>> {
        self.map.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// How many OS watchers are running.
    #[cfg(test)]
    pub fn running(&self) -> usize {
        self.lock().values().filter(|e| e.watcher.is_some()).count()
    }

    #[cfg(test)]
    pub fn refs(&self, ws: &WorkspaceRef) -> usize {
        self.lock().get(ws).map_or(0, |e| e.count)
    }
}

pub async fn handle_watch(state: &State, params: WorkspaceParams) -> Result<(), ApiError> {
    let ws = params.workspace;
    {
        let mut map = state.watchers.lock();
        if let Some(entry) = map.get_mut(&ws) {
            entry.count += 1;
            return Ok(());
        }
    }
    let root = state.root(&ws).await?;
    let room = state
        .watchers
        .lock()
        .values()
        .filter(|e| e.watcher.is_some())
        .count()
        < MAX_WATCHED;
    let watcher = if room {
        let events = state.ctx.events.clone();
        let index = state.indexes.get(&root);
        let (ws2, root2) = (ws.clone(), root.clone());
        blocking(move || Ok(start(&root2, ws2, events, index))).await?
    } else {
        tracing::warn!(
            "files: {MAX_WATCHED} workspaces are already watched; {} will have no change events",
            root.display()
        );
        None
    };
    let mut map = state.watchers.lock();
    // Another call may have got here first; then this one's watcher is simply dropped.
    map.entry(ws)
        .and_modify(|e| e.count += 1)
        .or_insert(Entry { count: 1, watcher });
    Ok(())
}

pub async fn handle_unwatch(state: &State, params: WorkspaceParams) -> Result<(), ApiError> {
    let gone = {
        let mut map = state.watchers.lock();
        match map.get_mut(&params.workspace) {
            Some(entry) if entry.count > 1 => {
                entry.count -= 1;
                None
            }
            Some(_) => map.remove(&params.workspace),
            None => None,
        }
    };
    // Dropping the watcher ends its thread.
    drop(gone);
    Ok(())
}

/// Set up the OS watcher and the thread that turns its events into `files.changed`.
fn start(
    root: &Path,
    ws: WorkspaceRef,
    events: Events,
    index: Arc<Index>,
) -> Option<RecommendedWatcher> {
    let (tx, rx) = std::sync::mpsc::channel();
    let setup = notify::recommended_watcher(move |res| {
        let _ = tx.send(res);
    })
    .and_then(|mut w| w.watch(root, RecursiveMode::Recursive).map(|()| w));
    let watcher = match setup {
        Ok(w) => w,
        Err(e) => {
            tracing::warn!(
                "files: could not watch {} ({e}); it will have no change events",
                root.display()
            );
            return None;
        }
    };
    let root = root.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("pp-files-watch".into())
        .spawn(move || pump(rx, &root, &ws, &events, &index));
    if let Err(e) = spawned {
        tracing::warn!("files: could not start a watcher thread ({e}); no change events");
        return None;
    }
    Some(watcher)
}

type Raw = notify::Result<notify::Event>;

/// What was gathered in one window.
#[derive(Default)]
struct Gathered {
    paths: BTreeSet<String>,
    /// More happened than is remembered, or the system lost track.
    overflow: bool,
}

impl Gathered {
    fn add(&mut self, roots: &[PathBuf], raw: Raw) {
        let event = match raw {
            Ok(e) => e,
            Err(_) => {
                self.overflow = true;
                return;
            }
        };
        if matches!(event.kind, notify::EventKind::Access(_)) {
            return;
        }
        if event.need_rescan() {
            self.overflow = true;
        }
        for path in &event.paths {
            let Some(rel) = roots.iter().find_map(|r| paths::relative(r, path)) else {
                continue;
            };
            if rel.is_empty() {
                continue;
            }
            if self.paths.len() >= MAX_GATHERED {
                self.overflow = true;
                break;
            }
            self.paths.insert(rel);
        }
    }
}

/// The list sent to the UI: the paths, or none at all when there are too many to be useful.
pub fn event_paths(mut kept: Vec<String>) -> Vec<String> {
    if kept.len() > MAX_PATHS {
        kept.clear();
    }
    kept
}

fn pump(rx: Receiver<Raw>, root: &Path, ws: &WorkspaceRef, events: &Events, index: &Index) {
    let mut roots = vec![root.to_path_buf()];
    if let Ok(real) = root.canonicalize() {
        if real != roots[0] {
            roots.push(real);
        }
    }
    loop {
        let Ok(first) = rx.recv() else { return };
        let mut gathered = Gathered::default();
        gathered.add(&roots, first);
        let deadline = Instant::now() + WINDOW;
        let mut closed = false;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            match rx.recv_timeout(left) {
                Ok(next) => gathered.add(&roots, next),
                Err(RecvTimeoutError::Timeout) => break,
                Err(RecvTimeoutError::Disconnected) => {
                    closed = true;
                    break;
                }
            }
        }
        let overflow = gathered.overflow;
        let kept = index.apply_changes(gathered.paths.into_iter().collect());
        if overflow {
            index.mark_stale();
        }
        if overflow || !kept.is_empty() {
            let paths = if overflow {
                Vec::new()
            } else {
                event_paths(kept)
            };
            events.emit::<FilesChanged>(&FilesChangedEvent {
                workspace: ws.clone(),
                paths,
            });
        }
        if closed {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesWatch;
    use pp_protocol::EventFrame;
    use pp_rpc::{Ctx, FixedWorkspaces};
    use serde_json::json;
    use tokio::sync::broadcast::Receiver as Rx;

    const PATIENCE: Duration = Duration::from_secs(20);

    /// Collect the paths of events until `done` is satisfied or time runs out. Returns every
    /// event's path list.
    async fn collect(
        rx: &mut Rx<EventFrame>,
        until: impl Fn(&[Vec<String>]) -> bool,
    ) -> Vec<Vec<String>> {
        let mut got: Vec<Vec<String>> = Vec::new();
        let end = Instant::now() + PATIENCE;
        while Instant::now() < end && !until(&got) {
            if let Ok(Ok(frame)) = tokio::time::timeout(Duration::from_millis(500), rx.recv()).await
            {
                assert_eq!(frame.event, "files.changed");
                let data: FilesChangedEvent = serde_json::from_value(frame.data).unwrap();
                got.push(data.paths);
            }
        }
        got
    }

    fn has(got: &[Vec<String>], path: &str) -> bool {
        got.iter().flatten().any(|p| p == path)
    }

    async fn watching() -> (Harness, Rx<EventFrame>) {
        let h = Harness::new();
        h.call::<FilesWatch>(json!({})).await.unwrap();
        let rx = h.events.subscribe();
        // Give the OS watcher a moment to be armed.
        tokio::time::sleep(Duration::from_millis(500)).await;
        (h, rx)
    }

    #[tokio::test]
    async fn create_modify_delete_rename() {
        let (h, mut rx) = watching().await;
        std::fs::write(h.root().join("new.txt"), "1").unwrap();
        let got = collect(&mut rx, |g| has(g, "new.txt")).await;
        assert!(has(&got, "new.txt"), "create: {got:?}");

        tokio::time::sleep(Duration::from_millis(600)).await;
        std::fs::write(h.root().join("new.txt"), "22").unwrap();
        let got = collect(&mut rx, |g| has(g, "new.txt")).await;
        assert!(has(&got, "new.txt"), "modify: {got:?}");

        tokio::time::sleep(Duration::from_millis(600)).await;
        std::fs::rename(h.root().join("new.txt"), h.root().join("moved.txt")).unwrap();
        let got = collect(&mut rx, |g| has(g, "new.txt") && has(g, "moved.txt")).await;
        assert!(
            has(&got, "new.txt") && has(&got, "moved.txt"),
            "rename: {got:?}"
        );

        tokio::time::sleep(Duration::from_millis(600)).await;
        std::fs::remove_file(h.root().join("moved.txt")).unwrap();
        let got = collect(&mut rx, |g| has(g, "moved.txt")).await;
        assert!(has(&got, "moved.txt"), "delete: {got:?}");
    }

    #[tokio::test]
    async fn bursts_are_coalesced() {
        let (h, mut rx) = watching().await;
        for i in 0..40 {
            std::fs::write(h.root().join(format!("f{i}.txt")), "x").unwrap();
        }
        let got = collect(&mut rx, |g| (0..40).all(|i| has(g, &format!("f{i}.txt")))).await;
        assert!((0..40).all(|i| has(&got, &format!("f{i}.txt"))), "{got:?}");
        // Forty writes arrive as a handful of events, not forty.
        assert!(got.len() <= 8, "{} events", got.len());
        // And with nothing more happening, nothing more is sent.
        let quiet = collect(&mut rx, |_| false).await;
        assert!(quiet.is_empty() || quiet.len() <= 2, "{quiet:?}");
    }

    #[tokio::test]
    async fn git_ignored_and_temporary_paths_are_silent() {
        let h = Harness::new();
        h.file(".gitignore", "build/\n");
        h.dir(".git");
        h.dir("build");
        h.call::<FilesWatch>(json!({})).await.unwrap();
        // A Mac still tells of what was made just before (the `.gitignore` above).
        tokio::time::sleep(Duration::from_millis(1500)).await;
        let mut rx = h.events.subscribe();
        std::fs::write(h.root().join(".git/index.lock"), "x").unwrap();
        std::fs::write(h.root().join("build/out.o"), "x").unwrap();
        std::fs::write(h.root().join(".a.txt.1.1.pp-tmp"), "x").unwrap();
        tokio::time::sleep(Duration::from_millis(600)).await;
        std::fs::write(h.root().join("seen.txt"), "x").unwrap();
        let got = collect(&mut rx, |g| has(g, "seen.txt")).await;
        assert!(has(&got, "seen.txt"), "{got:?}");
        for p in got.iter().flatten() {
            assert!(
                !p.starts_with(".git") && !p.starts_with("build/") && !p.ends_with(".pp-tmp"),
                "{p} should be silent"
            );
        }
    }

    #[tokio::test]
    async fn an_edit_keeps_the_search_index_fresh() {
        use pp_protocol::api::files::FilesSearch;
        let (h, mut rx) = watching().await;
        let first = h
            .call::<FilesSearch>(json!({"query": "fresh"}))
            .await
            .unwrap();
        assert!(first.entries.is_empty());
        std::fs::write(h.root().join("fresh.txt"), "x").unwrap();
        collect(&mut rx, |g| has(g, "fresh.txt")).await;
        let after = h
            .call::<FilesSearch>(json!({"query": "fresh"}))
            .await
            .unwrap();
        assert_eq!(after.entries.len(), 1);
    }

    #[test]
    fn many_changes_become_an_empty_list() {
        let few: Vec<String> = (0..200).map(|i| i.to_string()).collect();
        assert_eq!(event_paths(few.clone()), few);
        let many: Vec<String> = (0..201).map(|i| i.to_string()).collect();
        assert!(event_paths(many).is_empty());
    }

    #[tokio::test]
    async fn watches_are_counted_and_capped() {
        let dirs: Vec<_> = (0..MAX_WATCHED + 2)
            .map(|_| tempfile::tempdir().unwrap())
            .collect();
        let mut table = HashMap::new();
        let refs: Vec<WorkspaceRef> = (0..dirs.len())
            .map(|i| WorkspaceRef::Project {
                project_id: format!("p{i}"),
            })
            .collect();
        for (r, d) in refs.iter().zip(&dirs) {
            table.insert(r.clone(), d.path().to_path_buf());
        }
        let ctx = Ctx {
            events: Events::new(),
            workspaces: Arc::new(FixedWorkspaces(table)),
            data_dir: std::env::temp_dir(),
        };
        let state = State::new(ctx);
        let p = |r: &WorkspaceRef| WorkspaceParams {
            workspace: r.clone(),
        };

        handle_watch(&state, p(&refs[0])).await.unwrap();
        handle_watch(&state, p(&refs[0])).await.unwrap();
        assert_eq!(state.watchers.refs(&refs[0]), 2);
        handle_unwatch(&state, p(&refs[0])).await.unwrap();
        assert_eq!(state.watchers.refs(&refs[0]), 1);
        assert_eq!(state.watchers.running(), 1);
        handle_unwatch(&state, p(&refs[0])).await.unwrap();
        assert_eq!(state.watchers.refs(&refs[0]), 0);
        assert_eq!(state.watchers.running(), 0);
        // Unwatching what is not watched is fine.
        handle_unwatch(&state, p(&refs[0])).await.unwrap();

        for r in &refs {
            handle_watch(&state, p(r)).await.unwrap(); // beyond the cap: still Ok
        }
        assert_eq!(state.watchers.running(), MAX_WATCHED);
        for r in &refs {
            handle_unwatch(&state, p(r)).await.unwrap();
        }
        assert_eq!(state.watchers.running(), 0);
        // An unknown workspace is an error, as for every other method.
        let unknown = WorkspaceRef::Project {
            project_id: "zz".into(),
        };
        assert!(handle_watch(&state, p(&unknown)).await.is_err());
    }

    #[tokio::test]
    async fn watch_of_a_folder_that_cannot_be_watched_is_not_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone");
        let (ws, r) = FixedWorkspaces::project(&gone);
        let ctx = Ctx {
            events: Events::new(),
            workspaces: ws,
            data_dir: std::env::temp_dir(),
        };
        let state = State::new(ctx);
        let params = WorkspaceParams {
            workspace: r.clone(),
        };
        handle_watch(&state, params).await.unwrap();
        assert_eq!(state.watchers.running(), 0);
        handle_unwatch(&state, WorkspaceParams { workspace: r })
            .await
            .unwrap();
    }
}
