//! A workspace's files, for the person: listing, reading, writing, finding, watching,
//! opening in another program (the `files.*` methods).
//!
//! Every path from the UI goes through `pp_rpc::paths::inside`; nothing is read or written
//! outside the workspace. Blocking file work runs on the blocking pool.

mod grep;
mod index;
mod list;
mod open;
mod read;
mod rules;
mod walk;
mod watch;
mod write;

#[cfg(test)]
mod testutil;

use std::path::PathBuf;
use std::sync::Arc;

use pp_protocol::api::files::{
    FilesGrep, FilesList, FilesOpen, FilesRead, FilesSearch, FilesUnwatch, FilesWatch, FilesWrite,
};
use pp_protocol::{ApiError, Empty, WorkspaceRef};
use pp_rpc::{Ctx, Router};

/// What every handler shares.
pub(crate) struct State {
    pub ctx: Ctx,
    pub indexes: index::Indexes,
    pub watchers: watch::Watchers,
}

impl State {
    fn new(ctx: Ctx) -> Self {
        Self {
            ctx,
            indexes: index::Indexes::default(),
            watchers: watch::Watchers::default(),
        }
    }

    /// The directory a workspace means.
    pub async fn root(&self, workspace: &WorkspaceRef) -> Result<PathBuf, ApiError> {
        self.ctx.workspaces.resolve(workspace).await
    }
}

/// Run blocking work off the async runtime.
pub(crate) async fn blocking<T, F>(work: F) -> Result<T, ApiError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, ApiError> + Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| ApiError::internal("The file work was interrupted. Please try again."))?
}

/// An I/O error as a sentence for the person. `what` is like "read that file".
pub(crate) fn io_error(e: &std::io::Error, what: &str) -> ApiError {
    use std::io::ErrorKind::*;
    match e.kind() {
        NotFound => ApiError::not_found("That file or folder isn't there."),
        PermissionDenied => ApiError::invalid(format!(
            "The system doesn't allow this app to {what}. Check the file's permissions."
        )),
        _ => ApiError::internal(format!("Couldn't {what}: {e}.")),
    }
}

/// Serve every `files.*` method and send `files.changed`.
pub fn register(router: &mut Router, ctx: &Ctx) {
    let state = Arc::new(State::new(ctx.clone()));

    let s = state.clone();
    router.add::<FilesList, _, _>(move |p| {
        let s = s.clone();
        async move { list::handle(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesRead, _, _>(move |p| {
        let s = s.clone();
        async move { read::handle(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesWrite, _, _>(move |p| {
        let s = s.clone();
        async move { write::handle(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesSearch, _, _>(move |p| {
        let s = s.clone();
        async move { index::handle_search(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesGrep, _, _>(move |p| {
        let s = s.clone();
        async move { grep::handle(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesOpen, _, _>(move |p| {
        let s = s.clone();
        async move { open::handle(&s, p).await }
    });
    let s = state.clone();
    router.add::<FilesWatch, _, _>(move |p| {
        let s = s.clone();
        async move { watch::handle_watch(&s, p).await.map(|_| Empty {}) }
    });
    let s = state;
    router.add::<FilesUnwatch, _, _>(move |p| {
        let s = s.clone();
        async move { watch::handle_unwatch(&s, p).await.map(|_| Empty {}) }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serves_every_files_method() {
        let ctx = Ctx {
            events: pp_rpc::Events::new(),
            workspaces: Arc::new(pp_rpc::FixedWorkspaces::default()),
            data_dir: std::env::temp_dir(),
        };
        let mut router = Router::new();
        register(&mut router, &ctx);
        let missing: Vec<_> = router
            .missing()
            .into_iter()
            .filter(|m| m.starts_with("files."))
            .collect();
        assert!(missing.is_empty(), "{missing:?}");
    }
}
