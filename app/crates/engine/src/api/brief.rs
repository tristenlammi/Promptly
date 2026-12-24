//! `brief.*`: the person's preferences, the project's shelf and its playbooks.

use std::sync::Arc;

use pp_protocol::api::brief::{
    BriefClip, BriefClipParams, BriefClipped, BriefConnectorsParams, BriefForget,
    BriefForgetParams, BriefGet, BriefPlaybooksParams, BriefRef, BriefRemember,
    BriefRememberParams, BriefSetConnectors, BriefSetPlaybooks, BriefSetShelf, BriefSetSkill,
    BriefShelfParams, BriefSkillParams, ProjectBrief,
};
use pp_protocol::ApiError;
use pp_rpc::Router;

use super::serve;
use crate::brief;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, BriefClip, clip);
    serve!(router, engine, BriefGet, get);
    serve!(router, engine, BriefRemember, remember);
    serve!(router, engine, BriefForget, forget);
    serve!(router, engine, BriefSetShelf, set_shelf);
    serve!(router, engine, BriefSetPlaybooks, set_playbooks);
    serve!(router, engine, BriefSetSkill, set_skill);
    serve!(router, engine, BriefSetConnectors, set_connectors);
}

async fn clip(engine: &Arc<Engine>, p: BriefClipParams) -> Result<BriefClipped, ApiError> {
    engine.project(&p.project_id).await?;
    brief::keep_clip(
        engine,
        &p.project_id,
        &p.title,
        &p.text,
        p.url.as_deref().unwrap_or(""),
    )
    .await
    .map_err(ApiError::invalid)
}

async fn get(engine: &Arc<Engine>, p: BriefRef) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    whole(engine, &p.project_id).await
}

async fn remember(engine: &Arc<Engine>, p: BriefRememberParams) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    if p.text.trim().is_empty() {
        return Err(ApiError::invalid("Say what to remember."));
    }
    brief::remember(engine, &p.project_id, &p.text, p.everywhere, "")
        .await
        .map_err(ApiError::internal)?;
    whole(engine, &p.project_id).await
}

async fn forget(engine: &Arc<Engine>, p: BriefForgetParams) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    brief::forget(engine, &p.project_id, p.at)
        .await
        .map_err(ApiError::internal)?;
    whole(engine, &p.project_id).await
}

async fn set_shelf(engine: &Arc<Engine>, p: BriefShelfParams) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    brief::set_shelf(engine, &p.project_id, p.shelf)
        .await
        .map_err(ApiError::invalid)?;
    whole(engine, &p.project_id).await
}

async fn set_playbooks(
    engine: &Arc<Engine>,
    p: BriefPlaybooksParams,
) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    brief::set_playbooks(engine, &p.project_id, p.playbooks)
        .await
        .map_err(ApiError::invalid)?;
    whole(engine, &p.project_id).await
}

async fn set_skill(engine: &Arc<Engine>, p: BriefSkillParams) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    crate::skills::set_on(engine, &p.project_id, &p.name, p.on)
        .await
        .map_err(ApiError::internal)?;
    whole(engine, &p.project_id).await
}

/// Everything the project's team goes by, with the skills found for it.
async fn whole(engine: &Arc<Engine>, project_id: &str) -> Result<ProjectBrief, ApiError> {
    let project = engine.project(project_id).await?;
    let mut all = brief::all(engine, project_id).await;
    all.skills =
        crate::skills::listed(engine, project_id, std::path::Path::new(&project.path)).await;
    Ok(all)
}

async fn set_connectors(
    engine: &Arc<Engine>,
    p: BriefConnectorsParams,
) -> Result<ProjectBrief, ApiError> {
    engine.project(&p.project_id).await?;
    brief::set_connectors(engine, &p.project_id, p.connectors)
        .await
        .map_err(ApiError::invalid)?;
    whole(engine, &p.project_id).await
}
