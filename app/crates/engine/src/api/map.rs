//! `map.*`: what the project's map holds, for the person.

use std::path::Path;
use std::sync::Arc;

use pp_protocol::api::map::{
    MapDecision, MapForgetDecision, MapForgetParams, MapRef, MapRefresh, MapRefreshResult,
    MapStatus, MapStatusResult,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, MapStatus, status);
    serve!(router, engine, MapRefresh, refresh);
    serve!(router, engine, MapForgetDecision, forget);
}

async fn status(engine: &Arc<Engine>, p: MapRef) -> Result<MapStatusResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    let standing = engine
        .map
        .standing(engine, &project.id, Path::new(&project.path))
        .await;
    let writing = match &project.setup.main_thread {
        Some(main) => crate::map::writing(engine, main).await,
        None => false,
    };
    Ok(MapStatusResult {
        files: standing.files,
        lines: standing.lines,
        areas: standing.areas,
        noted: standing.noted,
        unnoted: standing.unnoted.into_iter().take(50).collect(),
        decisions: standing
            .decisions
            .into_iter()
            .map(|d| MapDecision {
                at: d.at,
                text: d.text,
            })
            .collect(),
        has_agent: project.setup.memory.is_some(),
        writing,
    })
}

async fn refresh(engine: &Arc<Engine>, p: MapRef) -> Result<MapRefreshResult, ApiError> {
    let project = engine.project(&p.project_id).await?;
    if project.setup.memory.is_none() {
        return Err(ApiError::invalid(
            "This project has no agent chosen for its memory. Choose one in the project's setup.",
        ));
    }
    let main = match &project.setup.main_thread {
        Some(id) => engine.thread(id).await.ok(),
        None => None,
    }
    .ok_or_else(|| ApiError::invalid("Open the project's Main chat once first."))?;
    let started = crate::team::refresh_map(engine, &main)
        .await
        .map_err(ApiError::invalid)?;
    if started {
        crate::team::keep_writing_map(engine.clone(), main);
    }
    Ok(MapRefreshResult { started })
}

async fn forget(engine: &Arc<Engine>, p: MapForgetParams) -> Result<Empty, ApiError> {
    engine.project(&p.project_id).await?;
    engine
        .map
        .forget_decision(engine, &p.project_id, p.at)
        .await
        .map_err(ApiError::internal)?;
    Ok(Empty {})
}
