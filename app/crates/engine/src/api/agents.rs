//! `agents.list`, `agents.save`, `agents.remove`: the person's own helper agents (sub-agents),
//! kept where the agent's program keeps them.

use std::path::PathBuf;
use std::sync::Arc;

use pp_protocol::api::agents::{
    agent_fault, agent_name_fault, AgentEntry, AgentScope, AgentsList, AgentsListParams,
    AgentsListResult, AgentsRemove, AgentsRemoveParams, AgentsSave, AgentsSaveParams,
};
use pp_protocol::{ApiError, Empty};
use pp_provider::Provider;
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, AgentsList, list);
    serve!(router, engine, AgentsSave, save);
    serve!(router, engine, AgentsRemove, remove);
}

fn provider(engine: &Arc<Engine>, id: &str) -> Result<Arc<dyn Provider>, ApiError> {
    engine
        .providers
        .get(id)
        .ok_or_else(|| ApiError::invalid("That agent is not one this app knows."))
}

/// The project's folder, when a project is named.
async fn folder(
    engine: &Arc<Engine>,
    project_id: Option<&str>,
) -> Result<Option<PathBuf>, ApiError> {
    let Some(id) = project_id else {
        return Ok(None);
    };
    let project = engine
        .store
        .project(id)
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    let path = PathBuf::from(&project.path);
    if !path.is_dir() {
        return Err(ApiError::invalid(
            "That project's folder is not there, so its helpers can't be looked at.",
        ));
    }
    Ok(Some(path))
}

fn needs_project(scope: AgentScope, project_id: Option<&str>) -> Result<(), ApiError> {
    if scope == AgentScope::Project && project_id.is_none() {
        return Err(ApiError::invalid(
            "A project's helper needs the project it is for.",
        ));
    }
    Ok(())
}

async fn list(engine: &Arc<Engine>, p: AgentsListParams) -> Result<AgentsListResult, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    let project = folder(engine, p.project_id.as_deref()).await?;
    Ok(provider.agents_list(project.as_deref()).await?)
}

async fn save(engine: &Arc<Engine>, p: AgentsSaveParams) -> Result<AgentEntry, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    needs_project(p.scope, p.project_id.as_deref())?;
    if let Some(fault) = agent_fault(&p.agent) {
        return Err(ApiError::invalid(fault));
    }
    if let Some(fault) = p.replaces.as_deref().and_then(agent_name_fault) {
        return Err(ApiError::invalid(fault));
    }
    let project = folder(engine, p.project_id.as_deref()).await?;
    Ok(provider
        .agents_save(project.as_deref(), p.scope, &p.agent, p.replaces.as_deref())
        .await?)
}

async fn remove(engine: &Arc<Engine>, p: AgentsRemoveParams) -> Result<Empty, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    needs_project(p.scope, p.project_id.as_deref())?;
    if let Some(fault) = agent_name_fault(&p.name) {
        return Err(ApiError::invalid(fault));
    }
    let project = folder(engine, p.project_id.as_deref()).await?;
    provider
        .agents_remove(project.as_deref(), p.scope, &p.name)
        .await?;
    Ok(Empty {})
}
