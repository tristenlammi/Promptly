//! `git.changed`: a small watcher per workspace someone asked about recently.
//!
//! It checks the status every couple of seconds (the same read-only status `git.status`
//! gives, so it never takes git's locks) and sends `git.changed` when it differs from the last
//! one, or right away after something the engine itself changed. At most one event a second
//! per workspace, at most 16 workspaces watched, and a workspace nobody has asked about for
//! ten minutes is dropped.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;

use pp_protocol::api::git::{GitChanged, GitStatus};
use pp_protocol::WorkspaceRef;
use pp_rpc::Events;
use tokio::sync::Notify;
use tokio::task::JoinHandle;
use tokio::time::Instant;

#[derive(Clone, Copy)]
pub struct WatchConfig {
    pub poll: Duration,
    pub min_gap: Duration,
    pub idle: Duration,
    pub max: usize,
}

impl Default for WatchConfig {
    fn default() -> Self {
        Self {
            poll: Duration::from_secs(2),
            min_gap: Duration::from_secs(1),
            idle: Duration::from_secs(600),
            max: 16,
        }
    }
}

struct Entry {
    id: u64,
    dir: PathBuf,
    asked: Arc<Mutex<Instant>>,
    kick: Arc<Notify>,
    task: JoinHandle<()>,
}

struct Inner {
    cfg: WatchConfig,
    events: Events,
    map: Mutex<HashMap<WorkspaceRef, Entry>>,
    next_id: Mutex<u64>,
}

#[derive(Clone)]
pub struct Watchers {
    inner: Arc<Inner>,
}

impl Drop for Entry {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Every set of watchers made in this process, for [`nudge`].
fn everyone() -> &'static Mutex<Vec<Weak<Inner>>> {
    static ALL: OnceLock<Mutex<Vec<Weak<Inner>>>> = OnceLock::new();
    ALL.get_or_init(Default::default)
}

/// The same folder, however it was spelled.
fn same_dir(a: &Path, b: &Path) -> bool {
    if a == b {
        return true;
    }
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

/// Something outside `git.*` changed the files in `dir` (a turn ended, a saved point was
/// restored): every watcher of that folder looks now and sends `git.changed` if the status
/// differs, instead of at its next poll. Does nothing for a folder nobody watches.
pub fn nudge(dir: &Path) {
    let all: Vec<Arc<Inner>> = {
        let Ok(mut list) = everyone().lock() else {
            return;
        };
        list.retain(|w| w.strong_count() > 0);
        list.iter().filter_map(Weak::upgrade).collect()
    };
    for inner in all {
        let Ok(map) = inner.map.lock() else {
            continue;
        };
        for entry in map.values() {
            if same_dir(&entry.dir, dir) {
                entry.kick.notify_one();
            }
        }
    }
}

impl Watchers {
    pub fn new(events: Events, cfg: WatchConfig) -> Self {
        let inner = Arc::new(Inner {
            cfg,
            events,
            map: Mutex::new(HashMap::new()),
            next_id: Mutex::new(0),
        });
        if let Ok(mut list) = everyone().lock() {
            list.retain(|w| w.strong_count() > 0);
            list.push(Arc::downgrade(&inner));
        }
        Self { inner }
    }

    /// Someone asked about `workspace` (in `dir`). Starts watching it if it is not already.
    pub fn asked(&self, workspace: &WorkspaceRef, dir: &Path) {
        self.note(workspace, dir, false);
    }

    /// The engine changed something in `workspace`: tell the UI soon.
    pub fn changed(&self, workspace: &WorkspaceRef, dir: &Path) {
        self.note(workspace, dir, true);
    }

    /// How many workspaces are being watched.
    #[cfg(test)]
    pub fn count(&self) -> usize {
        self.inner.map.lock().map(|m| m.len()).unwrap_or(0)
    }

    fn note(&self, workspace: &WorkspaceRef, dir: &Path, kick: bool) {
        let Ok(mut map) = self.inner.map.lock() else {
            return;
        };
        if let Some(entry) = map.get(workspace) {
            if entry.dir == dir && !entry.task.is_finished() {
                if let Ok(mut asked) = entry.asked.lock() {
                    *asked = Instant::now();
                }
                if kick {
                    entry.kick.notify_one();
                }
                return;
            }
        }
        map.remove(workspace);
        if map.len() >= self.inner.cfg.max {
            // Drop the one asked about longest ago.
            let oldest = map
                .iter()
                .min_by_key(|(_, e)| {
                    e.asked
                        .lock()
                        .map(|a| *a)
                        .unwrap_or_else(|_| Instant::now())
                })
                .map(|(k, _)| k.clone());
            if let Some(key) = oldest {
                map.remove(&key);
            }
        }
        let id = {
            let Ok(mut next) = self.inner.next_id.lock() else {
                return;
            };
            *next += 1;
            *next
        };
        let asked = Arc::new(Mutex::new(Instant::now()));
        let kick_signal = Arc::new(Notify::new());
        if kick {
            kick_signal.notify_one();
        }
        let task = tokio::spawn(watch(
            self.inner.clone(),
            workspace.clone(),
            dir.to_path_buf(),
            asked.clone(),
            kick_signal.clone(),
            id,
        ));
        map.insert(
            workspace.clone(),
            Entry {
                id,
                dir: dir.to_path_buf(),
                asked,
                kick: kick_signal,
                task,
            },
        );
    }
}

async fn read(dir: &Path, workspace: &WorkspaceRef) -> Option<GitStatus> {
    crate::status(dir, workspace.clone())
        .await
        .ok()
        .filter(|s| s.is_repo)
}

async fn watch(
    inner: Arc<Inner>,
    workspace: WorkspaceRef,
    dir: PathBuf,
    asked: Arc<Mutex<Instant>>,
    kick: Arc<Notify>,
    id: u64,
) {
    let cfg = inner.cfg;
    let mut last = read(&dir, &workspace).await;
    let mut last_emit: Option<Instant> = None;
    let mut wait = cfg.poll;
    loop {
        let forced = tokio::select! {
            _ = tokio::time::sleep(wait) => false,
            _ = kick.notified() => true,
        };
        let idle = asked.lock().map(|a| a.elapsed()).unwrap_or_default();
        if idle >= cfg.idle {
            break;
        }
        let started = Instant::now();
        let Some(mut now) = read(&dir, &workspace).await else {
            if tokio::fs::metadata(&dir).await.is_err() {
                break;
            }
            continue;
        };
        if forced || last.as_ref() != Some(&now) {
            if let Some(t) = last_emit {
                let since = t.elapsed();
                if since < cfg.min_gap {
                    tokio::time::sleep(cfg.min_gap - since).await;
                    if let Some(fresh) = read(&dir, &workspace).await {
                        now = fresh;
                    }
                }
            }
            inner.events.emit::<GitChanged>(&now);
            last_emit = Some(Instant::now());
            last = Some(now);
        }
        // A big repository's status is slow: don't ask again until it has had time to breathe.
        wait = cfg.poll.max(started.elapsed() * 3);
    }
    if let Ok(mut map) = inner.map.lock() {
        if map.get(&workspace).map(|e| e.id) == Some(id) {
            // This task is ending anyway, so aborting it through the entry's drop is harmless.
            map.remove(&workspace);
        }
    }
}
