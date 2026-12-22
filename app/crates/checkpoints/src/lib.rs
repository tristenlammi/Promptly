//! Saved points of a workspace: take one, compare two, go back to one.
//!
//! A library only: the engine serves `checkpoints.*` itself, because which saved point
//! belongs to which turn is in its store. Saved points are commits in a git store of this
//! crate's own under `<data_dir>/checkpoints/<key>.git`, one per workspace, driven with the
//! person's own `git` through `--git-dir=<store> --work-tree=<workspace>` and a private
//! index. The project's `.git` is never written and never handed to git (its
//! `info/exclude` is read, so its rules count). It works in a folder that is not a
//! repository.
//!
//! * What is saved: [`stage`] (the project's ignore rules decide; links are kept as links;
//!   nested repositories' files as plain files; files over 50 MB left out and listed).
//! * How git is kept away from the person's setup: [`git`].
//! * What restoring may write or remove, and the checks on each: [`guard`], [`restore`].
//! * The one recursive removal (a whole store, on [`Checkpoints::forget`]): [`store`].
//!
//! One operation at a time per store (an async lock per store, in this process); the store's
//! upkeep (`repack`, `prune`) runs after a saved point at most once an hour, under the same
//! lock. Saved points themselves are never let go.

mod diff;
mod git;
mod guard;
mod restore;
mod stage;
mod store;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime};

use pp_protocol::{ApiError, FileDiff};
use tokio::sync::OwnedMutexGuard;

pub use diff::PATCH_CAP;
pub use stage::TOO_LARGE;

use git::Git;

/// The most paths listed in [`Saved::too_large`] and [`Saved::unreadable`] each.
pub const LISTED_CAP: usize = 1000;
/// Upkeep of a store runs at most this often.
const UPKEEP_EVERY: Duration = Duration::from_secs(60 * 60);
/// The file whose time says when a store's upkeep last ran.
const UPKEEP_STAMP: &str = "pp-upkeep";

/// One side of a comparison.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Side {
    Checkpoint(String),
    /// The workspace as it is now.
    Working,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Saved {
    /// What names the saved point from now on.
    pub id: String,
    /// A hash of everything in it. Two saved points with the same `tree` hold the same files.
    pub tree: String,
    /// Files left out of this saved point for being larger than [`TOO_LARGE`], relative with
    /// forward slashes (at most [`LISTED_CAP`]). When nothing changed and the previous saved
    /// point is given back, these are the files left out now.
    pub too_large: Vec<String>,
    /// Files and folders left out because they could not be read (no permission, open in
    /// another program, a name that is not text); a folder ends in `/`. At most
    /// [`LISTED_CAP`].
    pub unreadable: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Restored {
    pub restored: u32,
    /// Files that could not be written or removed (open in another program).
    pub not_restored: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct Checkpoints {
    root: PathBuf,
}

/// The lock of each store this process has used. One small entry per workspace ever used.
fn lock_of(store: &Path) -> Arc<tokio::sync::Mutex<()>> {
    static LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<tokio::sync::Mutex<()>>>>> = OnceLock::new();
    LOCKS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(store.to_path_buf())
        .or_default()
        .clone()
}

fn no_such_point() -> ApiError {
    ApiError::not_found("That saved point isn't one of this folder's.")
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| ApiError::internal("Saved points stopped unexpectedly."))
}

impl Checkpoints {
    /// `data_dir` is the engine's data folder; the stores go in `<data_dir>/checkpoints`.
    pub fn open(data_dir: &Path) -> Self {
        Self {
            root: data_dir.join("checkpoints"),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    /// The workspace's real path and its store's lock, held.
    async fn locked(&self, workspace: &Path) -> Result<(PathBuf, OwnedMutexGuard<()>), ApiError> {
        let root = self.root.clone();
        let given = workspace.to_path_buf();
        let real = blocking(move || store::workspace(&root, &given)).await??;
        let guard = lock_of(&store::store_dir(&self.root, &real))
            .lock_owned()
            .await;
        Ok((real, guard))
    }

    /// The store of a workspace, made if needed, with its lock held.
    async fn open_store(&self, workspace: &Path) -> Result<(Git, OwnedMutexGuard<()>), ApiError> {
        let (real, guard) = self.locked(workspace).await?;
        let git = store::ensure(&self.root, &real).await?;
        // Only this process uses the store, one at a time: a lock that is there now was left
        // by a git that was killed (the computer went off), and would stop every saved point
        // from here on.
        let left = git.index().with_extension("lock");
        match tokio::fs::remove_file(&left).await {
            Ok(()) => tracing::warn!("a lock left on the saved points was cleared"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => tracing::warn!("a lock left on the saved points stays: {e}"),
        }
        Ok((git, guard))
    }

    /// Save the workspace as it is now. Quick when nothing changed since the last one.
    pub async fn take(&self, workspace: &Path, label: &str) -> Result<Saved, ApiError> {
        let (git, guard) = self.open_store(workspace).await?;
        let saved = take_locked(&git, label).await?;
        drop(guard);
        self.upkeep_later(git);
        Ok(saved)
    }

    /// What changed between two sides, renames found, one entry per file.
    pub async fn diff(
        &self,
        workspace: &Path,
        from: &Side,
        to: &Side,
        path: Option<&str>,
        summary_only: bool,
    ) -> Result<Vec<FileDiff>, ApiError> {
        let (git, _guard) = self.open_store(workspace).await?;
        let path = match path {
            Some(p) => Some(relative(&git.work, p)?),
            None => None,
        };
        // The working folder is staged (at most once) into the private index: a tree object,
        // no saved point, nothing the person sees.
        let mut working: Option<String> = None;
        let mut ids = Vec::with_capacity(2);
        for side in [from, to] {
            match side {
                Side::Checkpoint(id) => ids.push(known(&git, id).await?),
                Side::Working => {
                    let tree = match &working {
                        Some(tree) => tree.clone(),
                        None => stage::stage(&git).await?.tree,
                    };
                    working = Some(tree.clone());
                    ids.push(tree);
                }
            }
        }
        let path = path.as_deref().filter(|p| !p.is_empty());
        diff::diff(&git, &ids[0], &ids[1], path, summary_only).await
    }

    /// Make the workspace's files what they were at `id`: files changed since are put back,
    /// files made since are removed, files removed since come back. Ignored files are left
    /// alone. With `paths`, only those (a path may be a folder). Nothing is kept to undo
    /// this: use [`Checkpoints::restore_with_undo`] for that.
    pub async fn restore(
        &self,
        workspace: &Path,
        id: &str,
        paths: Option<&[String]>,
    ) -> Result<Restored, ApiError> {
        let (git, _guard) = self.open_store(workspace).await?;
        let id = known(&git, id).await?;
        let scope = scope_of(&git, paths)?;
        let now = stage::stage(&git).await?;
        restore::restore(&git, &id, scope, now).await
    }

    /// Save the workspace as it is now (`undo_label`) and restore `id`, as one step under the
    /// store's lock: the restore compares the saved point with exactly what the undo point
    /// holds, so everything it overwrites or removes can be brought back by restoring the
    /// undo point. Answers the undo point, and what the restore did: when that failed it may
    /// have done part of its work, and the undo point is the way back.
    pub async fn restore_with_undo(
        &self,
        workspace: &Path,
        id: &str,
        paths: Option<&[String]>,
        undo_label: &str,
    ) -> Result<(Saved, Result<Restored, ApiError>), ApiError> {
        let (git, guard) = self.open_store(workspace).await?;
        let id = known(&git, id).await?;
        let scope = scope_of(&git, paths)?;
        let (undo, now) = take_staged(&git, undo_label).await?;
        let restored = restore::restore(&git, &id, scope, now).await;
        drop(guard);
        self.upkeep_later(git);
        Ok((undo, restored))
    }

    /// Throw away every saved point of a workspace (its thread was deleted). The workspace
    /// itself may already be gone.
    pub async fn forget(&self, workspace: &Path) -> Result<(), ApiError> {
        let given = workspace.to_path_buf();
        let real = blocking(move || store::real_or_lexical(&given)).await?;
        let dir = store::store_dir(&self.root, &real);
        let _guard = lock_of(&dir).lock_owned().await;
        let root = self.root.clone();
        blocking(move || store::forget(&root, &dir)).await??;
        Ok(())
    }

    /// Runs the store's upkeep soon, in the background, if it has not run in the last hour.
    fn upkeep_later(&self, git: Git) {
        let Ok(handle) = tokio::runtime::Handle::try_current() else {
            return;
        };
        if !upkeep_due(&git.store) {
            return;
        }
        handle.spawn(async move {
            let _guard = lock_of(&git.store).lock_owned().await;
            if let Err(e) = upkeep(&git).await {
                tracing::warn!("saved points upkeep: {}", e.message);
            }
        });
    }
}

/// The paths a restore is limited to, each checked to be inside the workspace.
fn scope_of(git: &Git, paths: Option<&[String]>) -> Result<Option<Vec<String>>, ApiError> {
    match paths {
        Some(list) => {
            let mut scope = Vec::with_capacity(list.len());
            for p in list {
                scope.push(relative(&git.work, p)?);
            }
            Ok(Some(scope))
        }
        None => Ok(None),
    }
}

/// `p` (from the caller) checked to be inside the workspace, as a relative path with forward
/// slashes; `""` for the workspace itself.
fn relative(work: &Path, p: &str) -> Result<String, ApiError> {
    pp_rpc::paths::inside(work, p)?;
    Ok(p.replace('\\', "/")
        .split('/')
        .filter(|part| !part.is_empty() && *part != ".")
        .collect::<Vec<_>>()
        .join("/"))
}

/// `id` checked to be a saved point of this store: a commit on its branch.
async fn known(git: &Git, id: &str) -> Result<String, ApiError> {
    if !git::is_id(id) {
        return Err(no_such_point());
    }
    let id = id.to_ascii_lowercase();
    let is_commit = git
        .run(
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("{id}^{{commit}}"),
            ],
            None,
            git::LIMIT,
        )
        .await?;
    if !is_commit.ok() || is_commit.line() != id {
        return Err(no_such_point());
    }
    let on_branch = git
        .run(
            &["merge-base", "--is-ancestor", &id, store::BRANCH],
            None,
            git::LIMIT,
        )
        .await?;
    if !on_branch.ok() {
        return Err(no_such_point());
    }
    Ok(id)
}

/// The label as a commit message: one line, no control characters, at most 200 characters.
fn message(label: &str, left_out: &[String]) -> String {
    let line: String = label
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(200)
        .collect();
    let line = line.trim();
    let mut text = if line.is_empty() {
        "saved point".to_string()
    } else {
        line.to_string()
    };
    text.push('\n');
    if !left_out.is_empty() {
        text.push('\n');
        text.push_str(restore::SKIPPED_TRAILER);
        text.push_str(&serde_json::to_string(left_out).unwrap_or_else(|_| "[]".into()));
        text.push('\n');
    }
    text
}

async fn take_locked(git: &Git, label: &str) -> Result<Saved, ApiError> {
    Ok(take_staged(git, label).await?.0)
}

/// A saved point of the workspace as it is now, and what was staged for it.
async fn take_staged(git: &Git, label: &str) -> Result<(Saved, stage::Staged), ApiError> {
    let failed = "Saving a point of the folder failed";
    let staged = stage::stage(git).await?;
    let head = git
        .run(
            &["rev-parse", "--verify", "--quiet", store::BRANCH],
            None,
            git::LIMIT,
        )
        .await?;
    let parent = if head.ok() && git::is_id(&head.line()) {
        Some(head.line())
    } else {
        None
    };
    let listed = |list: &[String]| list.iter().take(LISTED_CAP).cloned().collect::<Vec<_>>();
    if let Some(parent) = &parent {
        let tree = git
            .ok(
                failed,
                &["rev-parse", "--verify", &format!("{parent}^{{tree}}")],
                None,
            )
            .await?
            .line();
        if tree == staged.tree {
            let saved = Saved {
                id: parent.clone(),
                tree,
                too_large: listed(&staged.too_large),
                unreadable: listed(&staged.unreadable),
            };
            return Ok((saved, staged));
        }
    }
    let mut left_out: Vec<String> = staged.too_large.clone();
    left_out.extend(staged.unreadable.iter().cloned());
    let mut args = vec!["commit-tree".to_string(), staged.tree.clone()];
    if let Some(parent) = &parent {
        args.push("-p".into());
        args.push(parent.clone());
    }
    args.push("-F".into());
    args.push("-".into());
    let id = git
        .ok(failed, &args, Some(message(label, &left_out).into_bytes()))
        .await?
        .line();
    if !git::is_id(&id) {
        return Err(ApiError::internal(
            "git gave back something that is not a saved point, so none was taken.",
        ));
    }
    let old = parent.clone().unwrap_or_else(|| "0".repeat(40));
    git.ok(
        failed,
        &["update-ref", "-m", "saved point", store::BRANCH, &id, &old],
        None,
    )
    .await?;
    let saved = Saved {
        id,
        tree: staged.tree.clone(),
        too_large: listed(&staged.too_large),
        unreadable: listed(&staged.unreadable),
    };
    Ok((saved, staged))
}

fn upkeep_due(store: &Path) -> bool {
    match std::fs::metadata(store.join(UPKEEP_STAMP)).and_then(|m| m.modified()) {
        Ok(at) => SystemTime::now()
            .duration_since(at)
            .map_or(true, |age| age >= UPKEEP_EVERY),
        Err(_) => true,
    }
}

/// The store's upkeep, if due: everything still reachable packed and the copies it replaces
/// let go (`repack -a -d`), then loose objects nothing reaches and older than two hours let
/// go (`prune`). Every saved point is on the branch, so neither ever touches one. The caller
/// holds the store's lock.
async fn upkeep(git: &Git) -> Result<bool, ApiError> {
    let store = git.store.clone();
    let due = blocking(move || {
        // The store may have been forgotten while this waited for the lock.
        store.join(store::MARKER).is_file() && upkeep_due(&store)
    })
    .await?;
    if !due {
        return Ok(false);
    }
    // The time is written first, so an upkeep that fails is not tried again at once.
    let stamp = git.store.join(UPKEEP_STAMP);
    blocking(move || std::fs::write(stamp, b""))
        .await?
        .map_err(|e| {
            ApiError::internal(format!("The saved points' upkeep could not start ({e})."))
        })?;
    for step in [
        &["repack", "-a", "-d", "-q"][..],
        &["prune", "--expire=2.hours.ago"][..],
    ] {
        let out = git.run(step, None, git::UPKEEP_LIMIT).await?;
        if !out.ok() {
            return Err(ApiError::internal(format!(
                "Tidying the saved points failed: {}",
                out.why()
            )));
        }
    }
    Ok(true)
}
