//! The `git.*` methods: resolve the workspace, check the paths, call the operation, tell the
//! watcher.

use std::path::PathBuf;
use std::sync::Arc;

use pp_protocol::api::checkpoints::DiffResult;
use pp_protocol::api::git::*;
use pp_protocol::{ApiError, WorkspaceRef};
use pp_rpc::{paths, Ctx, Router, Workspaces};

use crate::repo::{require, RepoInfo};
use crate::status::{not_a_repo_status, status_in};
use crate::watch::{WatchConfig, Watchers};
use crate::{diff, ops, pr};

struct State {
    workspaces: Arc<dyn Workspaces>,
    watch: Watchers,
}

/// The workspace's folder and where it sits in its repository.
type Place = (PathBuf, RepoInfo);

impl State {
    async fn dir(&self, ws: &WorkspaceRef) -> Result<PathBuf, ApiError> {
        let dir = self.workspaces.resolve(ws).await?;
        match tokio::fs::metadata(&dir).await {
            Ok(m) if m.is_dir() => Ok(dir),
            _ => Err(ApiError::not_found(
                "That project's folder isn't there any more.",
            )),
        }
    }

    async fn place(&self, ws: &WorkspaceRef) -> Result<Place, ApiError> {
        let dir = self.dir(ws).await?;
        let info = require(&dir).await?;
        self.watch.asked(ws, &dir);
        Ok((dir, info))
    }

    /// Relative paths from the UI, checked and made safe to hand to git.
    fn specs(dir: &std::path::Path, given: &[String]) -> Result<Vec<String>, ApiError> {
        given
            .iter()
            .map(|p| {
                let joined = paths::inside(dir, p)?;
                let rel = paths::relative(dir, &joined).unwrap_or_default();
                if rel == ".git" || rel.starts_with(".git/") {
                    return Err(ApiError::invalid(
                        "That path is inside git's own folder and can't be used.",
                    ));
                }
                Ok(if rel.is_empty() { ".".to_owned() } else { rel })
            })
            .collect()
    }

    /// After a change: tell the watcher, and answer with the new status.
    async fn after(
        &self,
        ws: &WorkspaceRef,
        dir: &std::path::Path,
        info: &RepoInfo,
    ) -> Result<GitStatus, ApiError> {
        self.watch.changed(ws, dir);
        status_in(dir, info, ws.clone()).await
    }

    async fn status(&self, p: GitRef) -> Result<GitStatus, ApiError> {
        let dir = self.dir(&p.workspace).await?;
        match crate::repo::repo_info(&dir).await? {
            None => Ok(not_a_repo_status(p.workspace)),
            Some(info) => {
                self.watch.asked(&p.workspace, &dir);
                status_in(&dir, &info, p.workspace).await
            }
        }
    }

    async fn diff(&self, p: GitDiffParams) -> Result<DiffResult, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        let spec = match p.path.as_deref() {
            Some(path) => Self::specs(&dir, &[path.to_owned()])?.pop(),
            None => None,
        };
        diff::diff(&dir, &p.against, spec.as_deref(), p.summary_only).await
    }

    async fn branches(&self, p: GitRef) -> Result<GitBranchesResult, ApiError> {
        let (dir, info) = self.place(&p.workspace).await?;
        ops::branches(&dir, &info).await
    }

    async fn checkout(&self, p: GitCheckoutParams) -> Result<GitStatus, ApiError> {
        let (dir, info) = self.place(&p.workspace).await?;
        ops::checkout(&dir, &info, &p).await?;
        self.after(&p.workspace, &dir, &info).await
    }

    async fn init(&self, p: GitRef) -> Result<GitStatus, ApiError> {
        let dir = self.dir(&p.workspace).await?;
        ops::init(&dir).await?;
        let info = require(&dir).await?;
        self.after(&p.workspace, &dir, &info).await
    }

    async fn stage(&self, p: GitPathsParams) -> Result<GitStatus, ApiError> {
        let (dir, info) = self.place(&p.workspace).await?;
        let specs = Self::specs(&dir, &p.paths)?;
        ops::stage(&dir, &specs).await?;
        self.after(&p.workspace, &dir, &info).await
    }

    async fn unstage(&self, p: GitPathsParams) -> Result<GitStatus, ApiError> {
        let (dir, info) = self.place(&p.workspace).await?;
        let specs = Self::specs(&dir, &p.paths)?;
        ops::unstage(&dir, &specs).await?;
        self.after(&p.workspace, &dir, &info).await
    }

    async fn discard(&self, p: GitPathsParams) -> Result<GitStatus, ApiError> {
        if p.paths.is_empty() {
            return Err(ApiError::invalid(
                "Say which files to discard. Discarding everything at once isn't offered.",
            ));
        }
        let (dir, info) = self.place(&p.workspace).await?;
        let specs = Self::specs(&dir, &p.paths)?;
        ops::discard(&dir, &info, &specs).await?;
        self.after(&p.workspace, &dir, &info).await
    }

    async fn commit(&self, p: GitCommitParams) -> Result<GitCommitResult, ApiError> {
        let (dir, info) = self.place(&p.workspace).await?;
        let result = ops::commit(&dir, &info, &p.message, p.all).await;
        // Even a refused commit may have staged files (`all`).
        self.watch.changed(&p.workspace, &dir);
        result
    }

    async fn push(&self, p: GitRef) -> Result<GitPushResult, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        let result = ops::push(&dir).await;
        self.watch.changed(&p.workspace, &dir);
        result
    }

    async fn pull(&self, p: GitRef) -> Result<GitOutput, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        let result = ops::pull(&dir).await;
        self.watch.changed(&p.workspace, &dir);
        result.map(|output| GitOutput { output })
    }

    async fn fetch(&self, p: GitRef) -> Result<GitOutput, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        let result = ops::fetch(&dir).await;
        self.watch.changed(&p.workspace, &dir);
        result.map(|output| GitOutput { output })
    }

    async fn pull_request(&self, p: GitRef) -> Result<GitPullRequestResult, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        pr::get(&dir).await
    }

    async fn create_pull_request(
        &self,
        p: GitPullRequestParams,
    ) -> Result<GitPullRequest, ApiError> {
        let (dir, _) = self.place(&p.workspace).await?;
        let result = pr::create(&dir, &p).await;
        self.watch.changed(&p.workspace, &dir);
        result
    }
}

pub fn register_with(router: &mut Router, ctx: &Ctx, cfg: WatchConfig) {
    let state = Arc::new(State {
        workspaces: ctx.workspaces.clone(),
        watch: Watchers::new(ctx.events.clone(), cfg),
    });
    macro_rules! serve {
        ($marker:ty, $method:ident) => {{
            let state = state.clone();
            router.add::<$marker, _, _>(move |params| {
                let state = state.clone();
                async move { state.$method(params).await }
            });
        }};
    }
    serve!(GitStatusGet, status);
    serve!(GitDiff, diff);
    serve!(GitBranches, branches);
    serve!(GitCheckout, checkout);
    serve!(GitInit, init);
    serve!(GitStage, stage);
    serve!(GitUnstage, unstage);
    serve!(GitDiscard, discard);
    serve!(GitCommit, commit);
    serve!(GitPush, push);
    serve!(GitPull, pull);
    serve!(GitFetch, fetch);
    serve!(GitPullRequestGet, pull_request);
    serve!(GitPullRequestCreate, create_pull_request);
}
