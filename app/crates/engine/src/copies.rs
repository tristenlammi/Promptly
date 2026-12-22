//! Taking away a copy of the project (a git worktree) that nobody needs any more.
//!
//! Several threads can work in one copy: the helper it was made for, a reviewer reading its
//! work, a fork, a side question. So a copy is looked at as a folder, not as one thread's:
//! it stays while any of them works, it goes once, and every thread that was in it is moved
//! to where the work is now. Git is asked before anything is stopped, and without force:
//! whatever would be lost keeps the copy.

use std::path::Path;

use pp_protocol::api::threads::{Thread, ThreadStatus, ThreadWorkspace, WorkspaceKind};

use crate::core::Engine;

pub fn working(t: &Thread) -> bool {
    matches!(t.status, ThreadStatus::Running | ThreadStatus::NeedsYou)
}

/// Every thread of a project, archived ones too, that works in the folder at `path`.
pub async fn users(engine: &Engine, project_id: &str, path: &str) -> Option<Vec<Thread>> {
    let all = engine.store.threads(Some(project_id), true).await.ok()?;
    Some(
        all.into_iter()
            .filter(|t| t.workspace.path == path)
            .collect(),
    )
}

/// Whether the copy of `thread` holds nothing that would be lost with it. The agent may
/// have made a branch of its own there: what only that one has counts as well, though the
/// branch would outlive the copy, since nobody would look for it.
async fn spare(repo: &Path, thread: &Thread) -> Result<(), String> {
    let copy = Path::new(&thread.workspace.path);
    let branch = thread.workspace.branch.as_deref();
    pp_git::worktree_check(repo, copy, branch)
        .await
        .map_err(|e| e.message)?;
    if let Some(now) = pp_git::current_branch(copy).await {
        if Some(now.as_str()) != branch {
            let only = pp_git::unmerged(repo, &now).await.map_err(|e| e.message)?;
            if only > 0 {
                return Err(format!("{only} commit(s) are only on its branch {now}."));
            }
        }
    }
    Ok(())
}

/// Take away the copy that `thread` works in, and move every thread that was in it to `to`.
/// `may_go` says of each of them whether it lets the folder go. False when the copy stays.
pub async fn retire(
    engine: &Engine,
    repo: &Path,
    thread: &Thread,
    to: &ThreadWorkspace,
    may_go: impl Fn(&Thread) -> bool,
) -> bool {
    let path = thread.workspace.path.as_str();
    if thread.workspace.kind != WorkspaceKind::Worktree || path == to.path {
        return false;
    }
    let copy = Path::new(path);
    let free = |all: &Option<Vec<Thread>>| {
        all.as_ref()
            .is_some_and(|all| all.iter().all(|t| !working(t) && may_go(t)))
    };
    if !free(&users(engine, &thread.project_id, path).await) {
        return false;
    }
    if let Err(why) = spare(repo, thread).await {
        tracing::info!("the copy at {} was kept: {why}", copy.display());
        return false;
    }
    // One of them may have been given more to do meanwhile.
    let all = users(engine, &thread.project_id, path).await;
    if !free(&all) {
        return false;
    }
    let all = all.unwrap_or_default();
    // An idle agent may still sit in the folder, and a folder a program has open cannot be
    // removed on Windows. It starts again by itself when its thread is given more to do.
    for t in &all {
        engine.stop_actor(&t.id).await;
    }
    if let Err(e) =
        pp_git::worktree_remove(repo, copy, thread.workspace.branch.as_deref(), false).await
    {
        tracing::info!("the copy at {} was kept: {}", copy.display(), e.message);
        // The folder can be gone all the same, with only its branch left over.
        if crate::core::is_dir(copy).await {
            return false;
        }
    }
    let _ = engine.checkpoints.forget(copy).await;
    for t in &all {
        // The agent's memory of the conversation is tied to the folder that is gone: a
        // later message starts it afresh in the new one.
        let _ = engine.store.set_resume_token(&t.id, None).await;
        let workspace = to.clone();
        if let Err(e) = engine
            .change_thread(&t.id, move |t| t.workspace = workspace)
            .await
        {
            tracing::error!(
                "a thread was not moved out of a removed copy: {}",
                e.message
            );
        }
    }
    tracing::info!(
        "the copy at {} was no longer needed and was removed",
        copy.display()
    );
    true
}
