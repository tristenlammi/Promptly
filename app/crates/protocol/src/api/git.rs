//! Git, for the person: status, diff, branches, commit, push, pull request.
//!
//! Everything here is something the person asked for with a click. The engine never commits,
//! pushes or opens a pull request on its own, and never force-pushes.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::checkpoints::DiffResult;
use crate::common::{ChangeKind, WorkspaceRef};
use crate::{events, methods};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitRef {
    pub workspace: WorkspaceRef,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitStatus {
    pub workspace: WorkspaceRef,
    pub is_repo: bool,
    /// `None` when HEAD is detached.
    pub branch: Option<String>,
    /// The short id of HEAD. `None` in a repository with no commit yet.
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub has_remote: bool,
    pub files: Vec<GitFile>,
    /// A merge or rebase is in progress.
    pub busy: Option<String>,
    /// The first line of HEAD's commit message (for a pull request's title). `None` with no
    /// commit yet.
    #[serde(default)]
    pub last_commit_subject: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitFile {
    pub path: String,
    pub old_path: Option<String>,
    /// The change that is staged, and the change that is not. A new file nobody added has
    /// `unstaged: Added` and `untracked: true`.
    pub staged: Option<ChangeKind>,
    pub unstaged: Option<ChangeKind>,
    pub untracked: bool,
    pub conflicted: bool,
    pub added: u32,
    pub removed: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitDiffParams {
    pub workspace: WorkspaceRef,
    pub against: GitDiffBase,
    pub path: Option<String>,
    #[serde(default)]
    pub summary_only: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum GitDiffBase {
    /// Everything not committed: the working folder against HEAD.
    Head,
    /// Only what is staged.
    Staged,
    /// Only what is not staged.
    Unstaged,
    /// Everything this branch has that `branch` does not (from where they parted), plus what
    /// is not committed. What a pull request would show.
    Branch { branch: String },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitBranch {
    pub name: String,
    pub current: bool,
    pub remote: bool,
    pub upstream: Option<String>,
    /// Checked out in another worktree, so it cannot be checked out here.
    pub worktree_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitBranchesResult {
    pub branches: Vec<GitBranch>,
    /// The repository's main branch ("main", "master"), as far as can be told.
    pub default_branch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitCheckoutParams {
    pub workspace: WorkspaceRef,
    pub branch: String,
    /// Make it, from `from` or from HEAD.
    #[serde(default)]
    pub create: bool,
    pub from: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitPathsParams {
    pub workspace: WorkspaceRef,
    /// Empty for everything.
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitCommitParams {
    pub workspace: WorkspaceRef,
    pub message: String,
    /// Stage everything first (new files included).
    #[serde(default)]
    pub all: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitCommitResult {
    pub commit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitPushResult {
    pub remote: String,
    pub branch: String,
    /// What git said, for showing.
    pub output: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitPullRequestParams {
    pub workspace: WorkspaceRef,
    pub title: String,
    pub body: String,
    /// The branch to merge into. `None` for the repository's default.
    pub base: Option<String>,
    #[serde(default)]
    pub draft: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitPullRequest {
    pub url: String,
    pub number: Option<u32>,
    /// "open", "draft", "merged" or "closed".
    pub state: String,
    pub title: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitPullRequestResult {
    /// The branch's pull request, if it has one.
    pub pull_request: Option<GitPullRequest>,
    /// Why pull requests are not available here (no `gh`, not signed in, no remote).
    pub unavailable: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct GitOutput {
    pub output: String,
}

methods! {
    GitStatusGet = "git.status": GitRef => GitStatus;
    GitDiff = "git.diff": GitDiffParams => DiffResult;
    GitBranches = "git.branches": GitRef => GitBranchesResult;
    GitCheckout = "git.checkout": GitCheckoutParams => GitStatus;
    /// Makes the folder a repository with a first commit of what is there.
    GitInit = "git.init": GitRef => GitStatus;
    GitStage = "git.stage": GitPathsParams => GitStatus;
    GitUnstage = "git.unstage": GitPathsParams => GitStatus;
    /// Throws away changes that are not committed, for these paths. `paths` must not be
    /// empty: there is no "discard everything" in one call.
    GitDiscard = "git.discard": GitPathsParams => GitStatus;
    GitCommit = "git.commit": GitCommitParams => GitCommitResult;
    /// Pushes the current branch, setting its upstream the first time. Never forced.
    GitPush = "git.push": GitRef => GitPushResult;
    /// Fast-forward only.
    GitPull = "git.pull": GitRef => GitOutput;
    GitFetch = "git.fetch": GitRef => GitOutput;
    GitPullRequestGet = "git.pull_request": GitRef => GitPullRequestResult;
    /// Pushes the branch if needed and opens a pull request with the `gh` program.
    GitPullRequestCreate = "git.create_pull_request": GitPullRequestParams => GitPullRequest;
}

events! {
    /// Sent when the engine notices a workspace's status changed (after a turn, a commit, a
    /// change on disk).
    GitChanged = "git.changed": GitStatus;
}
