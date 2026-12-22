//! Shared by the tests: a temporary workspace served through a real router.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pp_protocol::{ApiError, Method, WorkspaceRef};
use pp_rpc::{Ctx, Events, FixedWorkspaces, Router};
use tempfile::TempDir;

pub struct Harness {
    pub dir: TempDir,
    pub ws: WorkspaceRef,
    pub router: Router,
    pub events: Events,
}

impl Harness {
    pub fn new() -> Self {
        let dir = tempfile::Builder::new()
            .prefix("pp-files-")
            .tempdir()
            .unwrap();
        let (workspaces, ws) = FixedWorkspaces::project(dir.path());
        let events = Events::new();
        let ctx = Ctx {
            events: events.clone(),
            workspaces: Arc::clone(&workspaces),
            data_dir: dir.path().join("..").join("pp-data-unused"),
        };
        let mut router = Router::new();
        crate::register(&mut router, &ctx);
        Self {
            dir,
            ws,
            router,
            events,
        }
    }

    pub fn root(&self) -> &Path {
        self.dir.path()
    }

    /// Make a file (and its folders) under the workspace.
    pub fn file(&self, rel: &str, content: &str) -> PathBuf {
        self.bytes(rel, content.as_bytes())
    }

    pub fn bytes(&self, rel: &str, content: &[u8]) -> PathBuf {
        let p = self.root().join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, content).unwrap();
        p
    }

    pub fn dir(&self, rel: &str) {
        std::fs::create_dir_all(self.root().join(rel)).unwrap();
    }

    pub async fn call<M: Method>(&self, params: serde_json::Value) -> Result<M::Result, ApiError> {
        let mut params = params;
        if let Some(obj) = params.as_object_mut() {
            obj.insert("workspace".into(), serde_json::to_value(&self.ws).unwrap());
        }
        let value = self.router.dispatch(M::NAME, params).await?;
        Ok(serde_json::from_value(value).unwrap())
    }
}
