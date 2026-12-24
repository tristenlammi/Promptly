//! `running.*`: the servers started under this app.

use std::path::Path;
use std::sync::Arc;

use pp_protocol::api::projects::AppKind;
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
/// folder), so the orchestrator asking for it afterwards gets this one, not a second. From
/// another conversation it runs from that one's folder.
async fn start(
    engine: &Arc<Engine>,
    p: RunningStartParams,
) -> Result<RunningStartResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let from = p.thread_id.as_ref().or(project.setup.main_thread.as_ref());
    let main = match from {
        Some(id) => engine.store.thread(id).await?,
        None => None,
    }
    .filter(|t| t.project_id == project.id)
    .ok_or_else(|| ApiError::invalid("Open the project's Main chat once first."))?;
    let set = project.setup.run_command.filter(|c| !c.trim().is_empty());
    let found = match &set {
        Some(_) => None,
        None => crate::runs::found(Path::new(&main.workspace.path), project.setup.app_kind).await,
    };
    let kind = project.setup.app_kind.or(found.as_ref().map(|(_, k)| *k));
    if kind == Some(AppKind::Cli) {
        let terminal = set.or(found.map(|(run, _)| run));
        return match terminal {
            Some(_) => Ok(RunningStartResult {
                url: None,
                terminal,
            }),
            None => Err(ApiError::invalid(
                "This is a program used from a terminal, and no command for it is set yet. Set one in the project's setup.",
            )),
        };
    }
    let url = engine
        .runs
        .for_person(engine, &main, p.restart)
        .await
        .map_err(ApiError::invalid)?;
    Ok(RunningStartResult {
        url,
        terminal: None,
    })
}
