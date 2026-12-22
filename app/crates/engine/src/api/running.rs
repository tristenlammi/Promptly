//! `running.*`: the servers started under this app.

use std::sync::Arc;

use pp_protocol::api::running::{
    RunningList, RunningListResult, RunningStart, RunningStartParams, RunningStartResult,
    RunningStop, RunningStopParams,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, RunningList, list);
    serve!(router, engine, RunningStop, stop);
    serve!(router, engine, RunningStart, start);
}

async fn list(engine: &Arc<Engine>, _: Empty) -> Result<RunningListResult, ApiError> {
    Ok(RunningListResult {
        servers: crate::running::list(engine).await,
    })
}

async fn stop(engine: &Arc<Engine>, p: RunningStopParams) -> Result<Empty, ApiError> {
    crate::running::stop(engine, p.pid, p.port)
        .await
        .map_err(ApiError::conflict)?;
    Ok(Empty {})
}

/// The person starts the project's app. It runs as the project's Main chat's does (the same
/// folder), so the orchestrator asking for it afterwards gets this one, not a second.
async fn start(
    engine: &Arc<Engine>,
    p: RunningStartParams,
) -> Result<RunningStartResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let main = match &project.setup.main_thread {
        Some(id) => engine.store.thread(id).await?,
        None => None,
    }
    .ok_or_else(|| ApiError::invalid("Open the project's Main chat once first."))?;
    engine
        .runs
        .start(engine, &main, p.restart)
        .await
        .map_err(ApiError::invalid)?;
    let url = engine
        .runs
        .url_of(&main.id)
        .ok_or_else(|| ApiError::internal("The app started but is not answering."))?;
    Ok(RunningStartResult { url })
}
