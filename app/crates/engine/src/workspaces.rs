//! `pp_rpc::Workspaces` for the areas: a project is its folder, a thread is the folder it
//! works in.

use std::path::PathBuf;
use std::sync::{Arc, Weak};

use pp_protocol::{ApiError, WorkspaceRef};
use pp_rpc::Workspaces;

use crate::core::{is_dir, Engine};

pub struct EngineWorkspaces {
    // Weak: the areas hold this for as long as the router lives, which must not keep the
    // engine alive.
    engine: Weak<Engine>,
}

impl EngineWorkspaces {
    pub fn new(engine: &Arc<Engine>) -> Self {
        Self {
            engine: Arc::downgrade(engine),
        }
    }
}

#[async_trait::async_trait]
impl Workspaces for EngineWorkspaces {
    async fn resolve(&self, workspace: &WorkspaceRef) -> Result<PathBuf, ApiError> {
        let engine = self
            .engine
            .upgrade()
            .ok_or_else(|| ApiError::conflict("The app is shutting down."))?;
        let path = match workspace {
            WorkspaceRef::Project { project_id } => {
                PathBuf::from(engine.project(project_id).await?.path)
            }
            WorkspaceRef::Thread { thread_id } => {
                PathBuf::from(engine.thread(thread_id).await?.workspace.path)
            }
        };
        if !is_dir(&path).await {
            return Err(ApiError::not_found(format!(
                "The folder {} isn't there any more.",
                path.display()
            )));
        }
        Ok(path)
    }
}
