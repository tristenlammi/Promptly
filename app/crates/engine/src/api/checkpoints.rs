//! `checkpoints.*`: the saved points of a thread's workspace, comparing them, going back.

use std::path::PathBuf;
use std::sync::Arc;

use pp_checkpoints::Side;
use pp_protocol::api::checkpoints::{
    CheckpointRef, CheckpointsDiff, CheckpointsDiffParams, CheckpointsList, CheckpointsListParams,
    CheckpointsListResult, CheckpointsRestore, CheckpointsRestoreParams, CheckpointsRestoreResult,
    DiffResult,
};
use pp_protocol::api::threads::{
    Thread, ThreadItem, ThreadItemEvent, ThreadReset, ThreadResetEvent, ThreadStatus, ThreadTurn,
    ThreadTurnEvent,
};
use pp_protocol::timeline::{Item, ItemKind, ItemStatus, Turn, TurnStatus};
use pp_protocol::ApiError;
use pp_rpc::Router;
use pp_store::CheckpointRow;

use super::serve;
use crate::actor::Cmd;
use crate::core::{ask, is_dir, Engine};
use crate::util::{new_id, now_ms};

/// What the timeline says after the conversation was taken back.
pub const REWIND_NOTICE: &str = "The conversation was taken back to an earlier point. The agent \
                                 no longer remembers what came after it.";

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, CheckpointsList, list);
    serve!(router, engine, CheckpointsDiff, diff);
    serve!(router, engine, CheckpointsRestore, restore);
}

async fn list(
    engine: &Arc<Engine>,
    p: CheckpointsListParams,
) -> Result<CheckpointsListResult, ApiError> {
    engine.thread(&p.thread_id).await?;
    Ok(CheckpointsListResult {
        checkpoints: engine.store.checkpoints(&p.thread_id).await?,
    })
}

async fn workspace(thread: &Thread) -> Result<PathBuf, ApiError> {
    let path = PathBuf::from(&thread.workspace.path);
    if !is_dir(&path).await {
        return Err(ApiError::not_found(format!(
            "The folder {} isn't there any more.",
            path.display()
        )));
    }
    Ok(path)
}

/// A saved point of this thread, or `not_found`.
async fn saved_point(
    engine: &Engine,
    thread_id: &str,
    id: &str,
) -> Result<CheckpointRow, ApiError> {
    engine
        .store
        .checkpoint(thread_id, id)
        .await?
        .ok_or_else(|| ApiError::not_found("That saved point doesn't exist."))
}

async fn side(engine: &Engine, thread_id: &str, r: CheckpointRef) -> Result<Side, ApiError> {
    Ok(match r {
        CheckpointRef::Working => Side::Working,
        CheckpointRef::Checkpoint { id } => {
            Side::Checkpoint(saved_point(engine, thread_id, &id).await?.checkpoint.id)
        }
    })
}

/// A relative path from the UI, checked against the workspace and spelled with `/`.
fn checked(root: &std::path::Path, relative: &str) -> Result<String, ApiError> {
    pp_rpc::paths::inside(root, relative)?;
    Ok(relative.replace('\\', "/"))
}

async fn diff(engine: &Arc<Engine>, p: CheckpointsDiffParams) -> Result<DiffResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let root = workspace(&thread).await?;
    let from = side(engine, &thread.id, p.from).await?;
    let to = side(engine, &thread.id, p.to).await?;
    let path = p.path.map(|rel| checked(&root, &rel)).transpose()?;
    let files = engine
        .checkpoints
        .diff(&root, &from, &to, path.as_deref(), p.summary_only)
        .await?;
    Ok(DiffResult { files })
}

async fn restore(
    engine: &Arc<Engine>,
    p: CheckpointsRestoreParams,
) -> Result<CheckpointsRestoreResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let row = saved_point(engine, &thread.id, &p.checkpoint_id).await?;
    let root = workspace(&thread).await?;
    let paths = p
        .paths
        .map(|list| {
            list.iter()
                .map(|rel| checked(&root, rel))
                .collect::<Result<Vec<_>, _>>()
        })
        .transpose()?;
    // Which turns go, decided before anything is touched.
    let rewind = if p.rewind_conversation {
        Some(rewind_point(engine, &thread.id, &row, p.before_turn_id.as_deref()).await?)
    } else {
        None
    };
    if engine.busy.folder_busy(&root) {
        return Err(busy_folder());
    }
    // The agent's memory of what is removed goes with its session, closed before any file
    // is touched (refused if a turn runs).
    if rewind.is_some() {
        if let Some(tx) = engine.existing_actor(&thread.id) {
            ask(&tx, |reply| Cmd::Reset { reply }).await??;
        }
    }
    // From here to the end no turn starts in this folder, in any thread.
    let held = engine.busy.hold_for_restore(&root).await?;
    let (undo, restored) = engine
        .restore_with_undo(
            &thread.id,
            &root,
            &row.checkpoint.id,
            paths.as_deref(),
            "Before going back",
        )
        .await?;
    let mut rewind_error = None;
    if let Some((turn_id, keep_it)) = rewind {
        if let Err(e) = rewind_conversation(engine, &thread, &turn_id, keep_it).await {
            tracing::warn!("thread {}: rewind after a restore failed: {e}", thread.id);
            rewind_error = Some(format!(
                "The files were put back, but the conversation could not be taken back: {}",
                e.message
            ));
        }
    }
    drop(held);
    pp_git::nudge(&root);
    Ok(CheckpointsRestoreResult {
        restored: restored.restored,
        not_restored: restored.not_restored,
        undo_checkpoint_id: undo.id,
        rewind_error,
    })
}

fn busy_folder() -> ApiError {
    ApiError::conflict(
        "A turn is running in this folder (in this thread or another thread of the project). \
         Stop it before going back to a saved point.",
    )
}

/// The turn the conversation goes back to, and whether that turn stays. With `before_turn_id`
/// it is that turn, removed. Otherwise the saved point's turn: going back to the point after
/// a turn keeps it, going back to the point before it removes it; a turn that changed
/// nothing has one point for both, and going back to it is read as going back to before it.
async fn rewind_point(
    engine: &Engine,
    thread_id: &str,
    row: &CheckpointRow,
    before_turn_id: Option<&str>,
) -> Result<(String, bool), ApiError> {
    if let Some(turn_id) = before_turn_id {
        let turn = engine
            .store
            .turn(turn_id)
            .await?
            .filter(|t| t.thread_id == thread_id)
            .ok_or_else(|| ApiError::invalid("That part of the conversation is gone already."))?;
        return Ok((turn.id, false));
    }
    let no_turn = || {
        ApiError::invalid(
            "That saved point doesn't belong to a turn, so the conversation can't be taken back to it.",
        )
    };
    let turn_id = row.checkpoint.turn_id.clone().ok_or_else(no_turn)?;
    let turn = engine
        .store
        .turn(&turn_id)
        .await?
        .ok_or_else(|| ApiError::invalid("That part of the conversation is gone already."))?;
    let id = Some(row.checkpoint.id.as_str());
    let keep_it = turn.checkpoint_after.as_deref() == id && turn.checkpoint_before.as_deref() != id;
    Ok((turn_id, keep_it))
}

pub(crate) async fn rewind_conversation(
    engine: &Arc<Engine>,
    thread: &Thread,
    turn_id: &str,
    keep_it: bool,
) -> Result<(), ApiError> {
    engine.store.delete_turns_after(turn_id, keep_it).await?;
    // The agent is next started from where the last turn left ended, so it remembers the
    // conversation up to there and nothing of what was removed. With no turn left, or one
    // whose place was never told (an agent that cannot be picked up mid-way), it starts
    // a conversation afresh.
    let from = match engine.store.turns(&thread.id).await?.last() {
        Some(last) => engine.store.turn_mark(&last.id).await?,
        None => None,
    };
    match from {
        Some((session, mark)) => {
            engine
                .store
                .set_resume_token(&thread.id, Some(session))
                .await?;
            engine.store.set_resume_at(&thread.id, Some(mark)).await?;
        }
        None => {
            engine.store.set_resume_token(&thread.id, None).await?;
            engine.store.set_resume_at(&thread.id, None).await?;
        }
    }

    // The notice belongs to the last turn left, or to one of its own if none is.
    let now = now_ms();
    let turn = match engine.store.turns(&thread.id).await?.pop() {
        Some(t) => t,
        None => {
            let t = Turn {
                id: new_id(),
                thread_id: thread.id.clone(),
                status: TurnStatus::Completed,
                started_at: now,
                completed_at: Some(now),
                checkpoint_before: None,
                checkpoint_after: None,
                usage: None,
                error: None,
            };
            engine.store.insert_turn(&t).await?;
            engine.events.emit::<ThreadTurn>(&ThreadTurnEvent {
                thread_id: thread.id.clone(),
                turn: t.clone(),
            });
            t
        }
    };
    let notice = Item {
        id: new_id(),
        thread_id: thread.id.clone(),
        turn_id: turn.id,
        seq: 0,
        status: ItemStatus::Completed,
        created_at: now,
        completed_at: Some(now),
        parent_id: None,
        kind: ItemKind::Notice {
            text: REWIND_NOTICE.to_owned(),
        },
    };
    let notice = engine.store.insert_item(&notice).await?;
    engine.events.emit::<ThreadItem>(&ThreadItemEvent {
        thread_id: thread.id.clone(),
        item: notice,
    });
    engine
        .change_thread(&thread.id, |t| {
            if t.status == ThreadStatus::Failed {
                t.status = ThreadStatus::Idle;
            }
        })
        .await?;
    // Turns and items went that no event spelled out: the UI reads the thread again.
    engine.events.emit::<ThreadReset>(&ThreadResetEvent {
        thread_id: thread.id.clone(),
    });
    Ok(())
}
