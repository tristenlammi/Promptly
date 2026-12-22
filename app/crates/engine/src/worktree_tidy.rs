//! Old worktrees are taken away by themselves, when nothing can be lost by it.
//!
//! A thread's worktree goes when all of this holds: the thread is archived, it has not been
//! touched for `Settings.worktree_cleanup_days` days, nothing in the worktree is
//! uncommitted, and every commit on its branch is also on another branch or pushed (so the
//! work was merged or is safe elsewhere). Git itself is asked without force, and its refusal
//! is the test. The thread and its conversation stay; it is set to work in the project's
//! folder, where a later message to it carries on (the agent starts afresh there, as its
//! memory of the conversation was tied to the folder that is gone).

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use pp_protocol::api::threads::{ThreadStatus, ThreadWorkspace, WorkspaceKind};

use crate::core::Engine;
use crate::util::now_ms;

const FIRST: Duration = Duration::from_secs(90);
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// Look now and then, for as long as the engine lives.
pub fn watch(engine: &Arc<Engine>) {
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        tokio::time::sleep(FIRST).await;
        loop {
            let Some(engine) = engine.upgrade() else {
                return;
            };
            sweep(&engine, now_ms()).await;
            drop(engine);
            tokio::time::sleep(EVERY).await;
        }
    });
}

/// Remove every worktree that is old enough and safe to remove. Answers how many went.
pub async fn sweep(engine: &Engine, now: i64) -> usize {
    let days = match engine.store.settings().await {
        Ok(s) => s.worktree_cleanup_days,
        Err(_) => return 0,
    };
    if days == 0 {
        return 0;
    }
    let Ok(threads) = engine.store.threads(None, true).await else {
        return 0;
    };
    let mut removed = 0;
    for thread in threads {
        let old = now - thread.updated_at >= i64::from(days) * DAY_MS;
        if !thread.archived
            || !old
            || thread.helper.is_some()
            || thread.workspace.kind != WorkspaceKind::Worktree
            || matches!(
                thread.status,
                ThreadStatus::Running | ThreadStatus::NeedsYou
            )
        {
            continue;
        }
        let Ok(Some(project)) = engine.store.project(&thread.project_id).await else {
            continue;
        };
        let repo = PathBuf::from(&project.path);
        if thread.workspace.path == project.path {
            continue;
        }
        let to = ThreadWorkspace {
            kind: WorkspaceKind::Local,
            path: project.path.clone(),
            branch: pp_git::current_branch(&repo).await,
            base_branch: None,
        };
        // A fork, or anything else in the folder, that is still in use keeps it.
        if crate::copies::retire(engine, &repo, &thread, &to, |t| {
            t.archived || t.side_of.is_some()
        })
        .await
        {
            removed += 1;
        }
    }
    removed
}
