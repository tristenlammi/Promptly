//! `turns.*`: sending a message, stopping, answering, attaching a picture.

use std::sync::Arc;

use base64::Engine as _;
use pp_protocol::api::turns::{
    TurnsAnswer, TurnsAnswerParams, TurnsApprove, TurnsApproveParams, TurnsAttach,
    TurnsAttachParams, TurnsAttachResult, TurnsCancelQueued, TurnsInterrupt, TurnsInterruptParams,
    TurnsQueueFirst, TurnsQueuedParams, TurnsReadAttachment, TurnsReadAttachmentParams,
    TurnsReadAttachmentResult, TurnsSendQueued, TurnsStart, TurnsStartParams, TurnsStartResult,
};
use pp_protocol::timeline::InputPart;
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::actor::{Cmd, StartAnswer};
use crate::core::{ask, Engine};
use crate::util::{new_id, plain_path, safe_file_name, title_from, DEFAULT_TITLE};

/// The largest picture `turns.attach` keeps.
pub const MAX_ATTACHMENT: usize = 20 * 1024 * 1024;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, TurnsStart, start);
    serve!(router, engine, TurnsInterrupt, interrupt);
    serve!(router, engine, TurnsApprove, approve);
    serve!(router, engine, TurnsAnswer, answer);
    serve!(router, engine, TurnsAttach, attach);
    serve!(router, engine, TurnsReadAttachment, read_attachment);
    serve!(router, engine, TurnsCancelQueued, cancel_queued);
    serve!(router, engine, TurnsSendQueued, send_queued);
    serve!(router, engine, TurnsQueueFirst, queue_first);
}

fn is_empty(input: &[InputPart]) -> bool {
    input.iter().all(|p| match p {
        InputPart::Text { text } => text.trim().is_empty(),
        _ => false,
    })
}

async fn start(engine: &Arc<Engine>, p: TurnsStartParams) -> Result<TurnsStartResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    if is_empty(&p.input) {
        return Err(ApiError::invalid("The message is empty."));
    }
    crate::attachments::check_input(engine, &thread, &p.input).await?;
    let title = (thread.title == DEFAULT_TITLE)
        .then(|| title_from(&p.input))
        .flatten();
    if p.model.is_some() || p.effort.is_some() || p.mode.is_some() || title.is_some() {
        let (model, effort, mode) = (p.model, p.effort, p.mode);
        engine
            .change_thread(&thread.id, move |t| {
                if let Some(v) = model {
                    t.model = Some(v);
                }
                if let Some(v) = effort {
                    t.effort = Some(v);
                }
                if let Some(v) = mode {
                    t.mode = v;
                }
                // Only if nobody named it in the meantime.
                if let Some(v) = title {
                    if t.title == DEFAULT_TITLE {
                        t.title = v;
                    }
                }
            })
            .await?;
    }
    let tx = engine.actor(&thread.id)?;
    let input = p.input;
    let steer = p.steer.unwrap_or(false);
    let answer = ask(&tx, move |reply| Cmd::Start {
        turn_id: new_id(),
        input,
        steer,
        reply,
    })
    .await??;
    Ok(result(answer))
}

fn result(a: StartAnswer) -> TurnsStartResult {
    TurnsStartResult {
        turn_id: a.turn_id,
        queued: a.queued,
        steered: Some(a.steered),
    }
}

async fn cancel_queued(engine: &Arc<Engine>, p: TurnsQueuedParams) -> Result<Empty, ApiError> {
    engine.thread(&p.thread_id).await?;
    let tx = engine.actor(&p.thread_id)?;
    ask(&tx, |reply| Cmd::CancelQueued {
        turn_id: p.turn_id,
        reply,
    })
    .await??;
    Ok(Empty {})
}

async fn send_queued(
    engine: &Arc<Engine>,
    p: TurnsQueuedParams,
) -> Result<TurnsStartResult, ApiError> {
    engine.thread(&p.thread_id).await?;
    let tx = engine.actor(&p.thread_id)?;
    let answer = ask(&tx, |reply| Cmd::SendQueued {
        turn_id: p.turn_id,
        reply,
    })
    .await??;
    Ok(result(answer))
}

async fn queue_first(engine: &Arc<Engine>, p: TurnsQueuedParams) -> Result<Empty, ApiError> {
    engine.thread(&p.thread_id).await?;
    let tx = engine.actor(&p.thread_id)?;
    ask(&tx, |reply| Cmd::QueueFirst {
        turn_id: p.turn_id,
        reply,
    })
    .await??;
    Ok(Empty {})
}

async fn interrupt(engine: &Arc<Engine>, p: TurnsInterruptParams) -> Result<Empty, ApiError> {
    engine.thread(&p.thread_id).await?;
    if let Some(tx) = engine.existing_actor(&p.thread_id) {
        ask(&tx, |reply| Cmd::Interrupt { reply }).await??;
    }
    Ok(Empty {})
}

fn nothing_open() -> ApiError {
    ApiError::conflict("That question isn't waiting for an answer any more.")
}

async fn approve(engine: &Arc<Engine>, p: TurnsApproveParams) -> Result<Empty, ApiError> {
    engine.thread(&p.thread_id).await?;
    let tx = engine
        .existing_actor(&p.thread_id)
        .ok_or_else(nothing_open)?;
    ask(&tx, |reply| Cmd::Approve {
        request_id: p.request_id,
        decision: p.decision,
        reply,
    })
    .await??;
    Ok(Empty {})
}

async fn answer(engine: &Arc<Engine>, p: TurnsAnswerParams) -> Result<Empty, ApiError> {
    engine.thread(&p.thread_id).await?;
    if p.request_id.starts_with(pp_protocol::timeline::ASKED) {
        crate::asks::answer(engine, &p.thread_id, &p.request_id, p.answers).await?;
        return Ok(Empty {});
    }
    let tx = engine
        .existing_actor(&p.thread_id)
        .ok_or_else(nothing_open)?;
    ask(&tx, |reply| Cmd::Answer {
        request_id: p.request_id,
        answers: p.answers,
        reply,
    })
    .await??;
    Ok(Empty {})
}

async fn attach(engine: &Arc<Engine>, p: TurnsAttachParams) -> Result<TurnsAttachResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let too_big = || ApiError::invalid("That file is larger than 20 MB.");
    // Base64 is 4 characters for every 3 bytes.
    if p.data_base64.len() > MAX_ATTACHMENT / 3 * 4 + 8 {
        return Err(too_big());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(p.data_base64.trim())
        .map_err(|_| ApiError::invalid("That file could not be read: it is not valid base64."))?;
    if bytes.len() > MAX_ATTACHMENT {
        return Err(too_big());
    }
    let dir = crate::attachments::dir_of(engine, &thread.id)?;
    tokio::fs::create_dir_all(&dir).await.map_err(|e| {
        ApiError::internal(format!("The attachments folder could not be made: {e}"))
    })?;
    let short = new_id().replace('-', "");
    let short = &short[short.len() - 12..];
    let path = dir.join(format!("{short}-{}", safe_file_name(&p.name)));
    tokio::fs::write(&path, &bytes)
        .await
        .map_err(|e| ApiError::internal(format!("The file could not be saved: {e}")))?;
    Ok(TurnsAttachResult {
        path: plain_path(&path).display().to_string(),
    })
}

async fn read_attachment(
    engine: &Arc<Engine>,
    p: TurnsReadAttachmentParams,
) -> Result<TurnsReadAttachmentResult, ApiError> {
    let thread = engine.thread(&p.thread_id).await?;
    let (bytes, mime) = crate::attachments::read(engine, &thread.id, &p.path).await?;
    Ok(TurnsReadAttachmentResult {
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
        mime,
    })
}
