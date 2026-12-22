//! `mcp.list`, `mcp.add`, `mcp.remove`: an agent's MCP servers, through its own program.

use std::path::PathBuf;
use std::sync::Arc;

use pp_protocol::api::mcp::{
    McpAdd, McpAddParams, McpList, McpListParams, McpListResult, McpRemove, McpRemoveParams,
    McpScope,
};
use pp_protocol::{ApiError, Empty};
use pp_provider::Provider;
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, McpList, list);
    serve!(router, engine, McpAdd, add);
    serve!(router, engine, McpRemove, remove);
}

fn provider(engine: &Arc<Engine>, id: &str) -> Result<Arc<dyn Provider>, ApiError> {
    engine
        .providers
        .get(id)
        .ok_or_else(|| ApiError::invalid("That agent is not one this app knows."))
}

/// Where the agent's program is run: the project's folder, so it sees the project's own
/// servers, or a folder that is no project when only the person's own are meant.
async fn folder(engine: &Arc<Engine>, project_id: Option<&str>) -> Result<PathBuf, ApiError> {
    let Some(id) = project_id else {
        return Ok(std::env::temp_dir());
    };
    let project = engine
        .store
        .project(id)
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    let path = PathBuf::from(&project.path);
    if !path.is_dir() {
        return Err(ApiError::invalid(
            "That project's folder is not there, so its servers can't be looked at.",
        ));
    }
    Ok(path)
}

async fn list(engine: &Arc<Engine>, p: McpListParams) -> Result<McpListResult, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    let cwd = folder(engine, p.project_id.as_deref()).await?;
    Ok(McpListResult {
        servers: provider.mcp_list(&cwd).await?,
    })
}

async fn add(engine: &Arc<Engine>, p: McpAddParams) -> Result<Empty, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    if p.project_id.is_none() && p.scope != McpScope::User {
        return Err(ApiError::invalid(
            "A server for one project needs the project it is for.",
        ));
    }
    let cwd = folder(engine, p.project_id.as_deref()).await?;
    provider
        .mcp_add(&cwd, p.scope, p.name.trim(), &p.server)
        .await?;
    Ok(Empty {})
}

async fn remove(engine: &Arc<Engine>, p: McpRemoveParams) -> Result<Empty, ApiError> {
    let provider = provider(engine, &p.provider_id)?;
    let cwd = folder(engine, p.project_id.as_deref()).await?;
    provider.mcp_remove(&cwd, &p.name).await?;
    Ok(Empty {})
}
