//! Questions about a repository that more than one operation asks.

use std::path::{Path, PathBuf};

use pp_protocol::ApiError;

use crate::parse::{parse_worktrees, Worktree};
use crate::run::{git, Kind};

/// Where a folder sits in its repository.
#[derive(Debug, Clone)]
pub struct RepoInfo {
    /// This working tree's own git folder (a linked worktree has its own).
    pub git_dir: PathBuf,
    /// The top of this working tree.
    pub top: PathBuf,
    /// The folder's path from the top, ending in `/`; empty at the top.
    pub prefix: String,
}

pub fn not_a_repo() -> ApiError {
    ApiError::new(
        "git_not_a_repo",
        "This folder isn't a git repository yet. Set one up first.",
    )
}

/// `None` when `dir` is not inside a repository's working tree.
pub async fn repo_info(dir: &Path) -> Result<Option<RepoInfo>, ApiError> {
    let out = git(
        dir,
        Kind::Read,
        [
            "rev-parse",
            "--is-inside-work-tree",
            "--absolute-git-dir",
            "--show-toplevel",
            "--show-prefix",
        ],
    )
    .await?;
    if !out.success() {
        let err = out.err();
        if err.contains("not a git repository") || err.contains("work tree") {
            return Ok(None);
        }
        return Err(out.check("Git can't open this folder").unwrap_err());
    }
    let text = out.out();
    let mut lines = text.lines().map(|l| l.trim_end_matches('\r'));
    if lines.next() != Some("true") {
        return Ok(None);
    }
    let git_dir = lines.next().unwrap_or("").to_owned();
    let top = lines.next().unwrap_or("").to_owned();
    let prefix = lines.next().unwrap_or("").to_owned();
    Ok(Some(RepoInfo {
        git_dir: PathBuf::from(git_dir),
        top: PathBuf::from(top),
        prefix,
    }))
}

pub async fn require(dir: &Path) -> Result<RepoInfo, ApiError> {
    repo_info(dir).await?.ok_or_else(not_a_repo)
}

/// Does HEAD point at a commit (false in a repository with no commit yet).
pub async fn has_head(dir: &Path) -> bool {
    matches!(
        git(dir, Kind::Read, ["rev-parse", "--verify", "--quiet", "HEAD"]).await,
        Ok(o) if o.success()
    )
}

pub async fn ref_exists(dir: &Path, full_ref: &str) -> bool {
    matches!(
        git(dir, Kind::Read, ["show-ref", "--verify", "--quiet", full_ref]).await,
        Ok(o) if o.success()
    )
}

/// Does `name` resolve to a commit.
pub async fn commit_exists(dir: &Path, name: &str) -> bool {
    if name.is_empty() || name.starts_with('-') {
        return false;
    }
    let spec = format!("{name}^{{commit}}");
    matches!(
        git(dir, Kind::Read, ["rev-parse", "--verify", "--quiet", spec.as_str()]).await,
        Ok(o) if o.success()
    )
}

/// A branch name git accepts and that cannot be mistaken for an option.
pub async fn valid_branch_name(dir: &Path, name: &str) -> bool {
    if name.is_empty() || name.starts_with('-') || name.contains('\0') {
        return false;
    }
    let full = format!("refs/heads/{name}");
    matches!(
        git(dir, Kind::Read, ["check-ref-format", full.as_str()]).await,
        Ok(o) if o.success()
    )
}

pub async fn worktrees(dir: &Path) -> Result<Vec<Worktree>, ApiError> {
    let out = git(dir, Kind::Read, ["worktree", "list", "--porcelain"])
        .await?
        .check("Git couldn't list the worktrees")?;
    Ok(parse_worktrees(&out.out()))
}

pub async fn remotes(dir: &Path) -> Result<Vec<String>, ApiError> {
    let out = git(dir, Kind::Read, ["remote"])
        .await?
        .check("Git couldn't list the remotes")?;
    Ok(out
        .out()
        .lines()
        .map(|l| l.trim().to_owned())
        .filter(|l| !l.is_empty())
        .collect())
}

/// "merge", "rebase", ... when one is in progress in this working tree.
pub async fn busy(info: &RepoInfo) -> Option<String> {
    for (marker, what) in [
        ("MERGE_HEAD", "merge"),
        ("rebase-merge", "rebase"),
        ("rebase-apply", "rebase"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ] {
        if tokio::fs::metadata(info.git_dir.join(marker)).await.is_ok() {
            return Some(what.to_owned());
        }
    }
    None
}

fn normal(p: &Path) -> String {
    let real = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
    let mut s = real.to_string_lossy().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_owned();
    }
    if cfg!(windows) {
        s = s.to_lowercase();
    }
    s.trim_end_matches('/').to_owned()
}

/// Do two paths name the same folder (links followed, case ignored on Windows).
pub fn same_path(a: &Path, b: &Path) -> bool {
    normal(a) == normal(b)
}
