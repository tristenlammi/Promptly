//! `browser.*`: the engine's part in the browser side of the desktop app.

use std::sync::Arc;

use pp_protocol::api::browser::{
    BrowserChat, BrowserChatParams, BrowserPlaced, BrowserPlacedParams,
};
use pp_protocol::api::threads::{NewWorkspace, Thread, ThreadsCreateParams};
use pp_protocol::{Access, ApiError, Empty, Mode};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, BrowserChat, chat);
    serve!(router, engine, BrowserPlaced, placed);
}

async fn chat(engine: &Arc<Engine>, p: BrowserChatParams) -> Result<Thread, ApiError> {
    let provider = engine.providers.get(&p.provider_id).ok_or_else(|| {
        ApiError::invalid(format!(
            "There is no agent called \"{}\" in this app.",
            p.provider_id
        ))
    })?;
    if !provider.probe().await.capabilities.agent_preview {
        return Err(ApiError::invalid(
            "This agent can't be given the browser's tabs. Choose a model of another one.",
        ));
    }
    let project = crate::web_chat::project(engine).await?;
    super::threads::create(
        engine,
        ThreadsCreateParams {
            project_id: project.id,
            provider_id: Some(p.provider_id),
            model: p.model,
            effort: p.effort,
            mode: Some(Mode::Build),
            access: Some(Access::Supervised),
            workspace: Some(NewWorkspace::Local),
            title: None,
        },
    )
    .await
}

async fn placed(engine: &Arc<Engine>, p: BrowserPlacedParams) -> Result<Empty, ApiError> {
    for id in engine.placed.set(p.thread_ids) {
        // Its tools are chosen when its program starts: it starts again at its next turn. One
        // that is at work keeps what it has until then.
        if let Some(tx) = engine.existing_actor(&id) {
            let _ = tx.send(crate::actor::Cmd::ToolsChanged).await;
        }
    }
    Ok(Empty {})
}
