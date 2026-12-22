//! The things the person does to a repository: stage, discard, commit, push, pull, fetch,
//! check out, set up.

use std::path::Path;

use pp_protocol::api::git::{
    GitBranch, GitBranchesResult, GitCheckoutParams, GitCommitResult, GitPushResult,
};
use pp_protocol::{ApiError, ChangeKind};

use crate::parse::parse_status;
use crate::repo::{
    busy, has_head, ref_exists, remotes, require, same_path, valid_branch_name, worktrees, RepoInfo,
};
use crate::run::{git, Kind};

/// `head` then `tail`, as the owned strings a command takes.
fn cat(head: &[&str], tail: &[String]) -> Vec<String> {
    head.iter()
        .map(|s| (*s).to_owned())
        .chain(tail.iter().cloned())
        .collect()
}

/// An empty list means everything in the folder.
fn specs_or_here(specs: &[String]) -> Vec<String> {
    if specs.is_empty() {
        vec![".".to_owned()]
    } else {
        specs.to_vec()
    }
}

pub async fn stage(dir: &Path, specs: &[String]) -> Result<(), ApiError> {
    git(
        dir,
        Kind::Write,
        cat(&["add", "-A", "--"], &specs_or_here(specs)),
    )
    .await?
    .check("Git couldn't stage those files")?;
    Ok(())
}

pub async fn unstage(dir: &Path, specs: &[String]) -> Result<(), ApiError> {
    let specs = specs_or_here(specs);
    let args = if has_head(dir).await {
        cat(&["reset", "-q", "--"], &specs)
    } else {
        // No commit to go back to: take the files out of the index.
        cat(
            &["rm", "--cached", "-r", "-q", "--ignore-unmatch", "--"],
            &specs,
        )
    };
    git(dir, Kind::Write, args)
        .await?
        .check("Git couldn't unstage those files")?;
    Ok(())
}

/// Throw away the uncommitted changes of exactly the paths in `specs` (never a whole tree):
/// tracked files go back to HEAD, new files git does not know are deleted one by one.
pub async fn discard(dir: &Path, info: &RepoInfo, specs: &[String]) -> Result<(), ApiError> {
    if specs.is_empty() || specs.iter().any(|s| s == ".") {
        return Err(ApiError::invalid(
            "Say which files to discard. Discarding everything at once isn't offered.",
        ));
    }
    // The whole folder's status, not limited by the paths: git only pairs the two halves of a
    // rename when it sees both of them.
    let out = git(
        dir,
        Kind::Read,
        [
            "status",
            "--porcelain=v2",
            "-z",
            "--untracked-files=all",
            "--",
            ".",
        ],
    )
    .await?
    .check("Git couldn't read the status")?;
    let files: Vec<_> = parse_status(&out.stdout, &info.prefix)
        .files
        .into_iter()
        .filter(|f| {
            specs.iter().any(|s| {
                named_by(&f.path, s) || f.old_path.as_deref().is_some_and(|old| named_by(old, s))
            })
        })
        .collect();

    let mut remove_new: Vec<String> = Vec::new();
    let mut restore: Vec<String> = Vec::new();
    let mut delete_files: Vec<String> = Vec::new();
    for f in &files {
        if f.untracked {
            delete_files.push(f.path.clone());
        } else if matches!(f.staged, Some(ChangeKind::Added | ChangeKind::Renamed)) {
            remove_new.push(f.path.clone());
            if let Some(old) = &f.old_path {
                restore.push(old.clone());
            }
        } else {
            restore.push(f.path.clone());
        }
    }

    for rel in &delete_files {
        let path = pp_rpc::paths::inside(dir, rel)?;
        remove_file(&path).await.map_err(|e| {
            ApiError::conflict(format!(
                "{rel} couldn't be deleted ({e}). It may be open in another program."
            ))
        })?;
    }
    if !remove_new.is_empty() {
        git(
            dir,
            Kind::Write,
            cat(&["rm", "-f", "-q", "--ignore-unmatch", "--"], &remove_new),
        )
        .await?
        .check("Git couldn't discard the new files")?;
    }
    if !restore.is_empty() {
        git(
            dir,
            Kind::Write,
            cat(
                &["restore", "--source=HEAD", "--staged", "--worktree", "--"],
                &restore,
            ),
        )
        .await?
        .check("Git couldn't discard those changes")?;
    }
    Ok(())
}

/// Is `path` the file `spec` names, or inside the folder it names.
fn named_by(path: &str, spec: &str) -> bool {
    spec == "."
        || path == spec
        || path
            .strip_prefix(spec)
            .is_some_and(|rest| rest.starts_with('/'))
}

async fn remove_file(path: &Path) -> std::io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            // A read-only file (Windows) can't be deleted until it is made writable.
            let meta = tokio::fs::metadata(path).await?;
            let mut perms = meta.permissions();
            #[allow(clippy::permissions_set_readonly_false)]
            perms.set_readonly(false);
            tokio::fs::set_permissions(path, perms).await?;
            tokio::fs::remove_file(path).await
        }
        other => other,
    }
}

pub async fn commit(
    dir: &Path,
    info: &RepoInfo,
    message: &str,
    all: bool,
) -> Result<GitCommitResult, ApiError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(ApiError::invalid(
            "Write a message describing the commit first.",
        ));
    }
    if all {
        stage(dir, &[]).await?;
    }
    let staged = git(dir, Kind::Read, ["diff", "--cached", "--quiet"]).await?;
    if staged.code == Some(0) && busy(info).await.as_deref() != Some("merge") {
        return Err(ApiError::conflict(
            "There is nothing to commit. Stage some changes first.",
        ));
    }
    let out = git(dir, Kind::Long, ["commit", "-m", message]).await?;
    if !out.success() {
        let why = out.message();
        return Err(ApiError::new(
            "git_commit_failed",
            format!("The commit didn't go through: {why}"),
        ));
    }
    let id = git(dir, Kind::Read, ["rev-parse", "--short", "HEAD"])
        .await?
        .check("Git couldn't read the new commit")?;
    Ok(GitCommitResult {
        commit: id.out().trim().to_owned(),
    })
}

/// A sentence for the way a push, pull or fetch failed, or `None` to show git's own words.
fn network_failure(text: &str, remote: &str) -> Option<String> {
    let lower = text.to_lowercase();
    if lower.contains("terminal prompts disabled")
        || lower.contains("could not read username")
        || lower.contains("could not read password")
        || lower.contains("authentication failed")
        || lower.contains("permission denied (publickey")
        || lower.contains("host key verification failed")
    {
        return Some(format!(
            "Git needs a password or key to reach {remote}, and this app can't type one for you. Sign in by running a push or pull once in a terminal (or set up your credential manager), then try again."
        ));
    }
    if lower.contains("non-fast-forward")
        || lower.contains("fetch first")
        || lower.contains("[rejected]")
    {
        return Some(format!(
            "{remote} has commits you don't have yet, so the push was refused. Pull first, then push again."
        ));
    }
    if lower.contains("could not resolve host") || lower.contains("unable to access") {
        return Some(format!(
            "Git couldn't reach {remote}. Check the internet connection and the remote's address."
        ));
    }
    None
}

async fn upstream_of(dir: &Path, branch: &str) -> Option<(String, String)> {
    let remote_key = format!("branch.{branch}.remote");
    let merge_key = format!("branch.{branch}.merge");
    let (remote, merge) = tokio::join!(
        git(dir, Kind::Read, ["config", "--get", remote_key.as_str()]),
        git(dir, Kind::Read, ["config", "--get", merge_key.as_str()]),
    );
    let remote = remote.ok().filter(|o| o.success())?.out().trim().to_owned();
    let merge = merge.ok().filter(|o| o.success())?.out().trim().to_owned();
    let short = merge.strip_prefix("refs/heads/")?.to_owned();
    if remote.is_empty() || remote == "." {
        return None;
    }
    Some((remote, short))
}

/// The branch checked out in `dir`, or the sentence saying there is none.
pub async fn require_branch(dir: &Path) -> Result<String, ApiError> {
    crate::current_branch(dir).await.ok_or_else(|| {
        ApiError::conflict(
            "No branch is checked out right now (HEAD is detached). Check out a branch first.",
        )
    })
}

/// Push the current branch; never forced. The first push sets the upstream.
pub async fn push(dir: &Path) -> Result<GitPushResult, ApiError> {
    let branch = require_branch(dir).await?;
    let (remote, args) = match upstream_of(dir, &branch).await {
        Some((remote, target)) => {
            let spec = format!("{branch}:refs/heads/{target}");
            (remote.clone(), vec!["push".to_owned(), remote, spec])
        }
        None => {
            let all = remotes(dir).await?;
            let remote = if all.iter().any(|r| r == "origin") {
                "origin".to_owned()
            } else if all.len() == 1 {
                all[0].clone()
            } else if all.is_empty() {
                return Err(ApiError::new(
                    "git_no_remote",
                    "This repository has no remote to push to. Add one first (for example with `git remote add origin <address>`).",
                ));
            } else {
                return Err(ApiError::new(
                    "git_no_remote",
                    "This repository has several remotes and none is called origin, so it's unclear where to push. Push once from a terminal to choose.",
                ));
            };
            (
                remote.clone(),
                vec![
                    "push".to_owned(),
                    "--set-upstream".to_owned(),
                    remote,
                    branch.clone(),
                ],
            )
        }
    };
    let out = git(dir, Kind::Long, &args).await?;
    if !out.success() {
        let text = out.message();
        return Err(ApiError::new(
            "git_push_failed",
            network_failure(&text, &remote)
                .unwrap_or_else(|| format!("The push didn't go through: {text}")),
        ));
    }
    Ok(GitPushResult {
        remote,
        branch,
        output: combined(&out),
    })
}

fn combined(out: &crate::run::Output) -> String {
    let mut text = out.out();
    text.push_str(&out.err());
    text.trim().to_owned()
}

/// Fast-forward only.
pub async fn pull(dir: &Path) -> Result<String, ApiError> {
    let branch = require_branch(dir).await?;
    if upstream_of(dir, &branch).await.is_none() {
        return Err(ApiError::conflict(
            "This branch isn't tracking a remote branch, so there is nothing to pull. Push it first.",
        ));
    }
    let out = git(dir, Kind::Long, ["pull", "--ff-only"]).await?;
    if !out.success() {
        let text = out.message();
        let lower = text.to_lowercase();
        let why = if lower.contains("not possible to fast-forward")
            || lower.contains("diverging")
            || lower.contains("cannot fast-forward")
        {
            "Your branch and the remote's have both moved on, so they can't be joined without a merge. Pull was not done; merge or rebase in a terminal.".to_owned()
        } else if lower.contains("would be overwritten") {
            format!("Pulling would overwrite changes you haven't committed. Commit or discard them first. {text}")
        } else {
            network_failure(&text, "the remote")
                .unwrap_or_else(|| format!("The pull didn't go through: {text}"))
        };
        return Err(ApiError::new("git_pull_failed", why));
    }
    Ok(combined(&out))
}

pub async fn fetch(dir: &Path) -> Result<String, ApiError> {
    if remotes(dir).await?.is_empty() {
        return Err(ApiError::new(
            "git_no_remote",
            "This repository has no remote to fetch from.",
        ));
    }
    let out = git(dir, Kind::Long, ["fetch", "--prune"]).await?;
    if !out.success() {
        let text = out.message();
        return Err(ApiError::new(
            "git_fetch_failed",
            network_failure(&text, "the remote")
                .unwrap_or_else(|| format!("The fetch didn't go through: {text}")),
        ));
    }
    Ok(combined(&out))
}

pub async fn checkout(dir: &Path, info: &RepoInfo, p: &GitCheckoutParams) -> Result<(), ApiError> {
    let name = p.branch.trim();
    if !valid_branch_name(dir, name).await && !remote_branch_exists(dir, name).await {
        return Err(ApiError::invalid(format!(
            "\"{name}\" can't be used as a branch name."
        )));
    }
    let local = ref_exists(dir, &format!("refs/heads/{name}")).await;

    if p.create {
        if local {
            return Err(ApiError::conflict(format!(
                "A branch called {name} already exists."
            )));
        }
        let mut args = vec!["switch".to_owned(), "-c".to_owned(), name.to_owned()];
        if let Some(from) = p.from.as_deref() {
            if !crate::repo::commit_exists(dir, from).await {
                return Err(ApiError::not_found(format!(
                    "There is no branch or commit called {from} to start from."
                )));
            }
            args.push(from.to_owned());
        } else if !has_head(dir).await {
            // A branch with no commits yet: rename the unborn one instead.
            let out = git(dir, Kind::Write, ["switch", "--orphan", name]).await?;
            return out.check("Git couldn't create the branch").map(|_| ());
        }
        return run_switch(dir, &args).await;
    }

    // Already checked out somewhere else?
    let full = format!("refs/heads/{name}");
    for wt in worktrees(dir).await? {
        if wt.branch.as_deref() == Some(full.as_str()) && !same_path(Path::new(&wt.path), &info.top)
        {
            return Err(ApiError::conflict(format!(
                "{name} is already checked out in another worktree ({}). Open that one, or pick another branch.",
                wt.path
            )));
        }
    }
    let args = if local {
        vec!["switch".to_owned(), name.to_owned()]
    } else if remote_branch_exists(dir, name).await {
        vec!["switch".to_owned(), "--track".to_owned(), name.to_owned()]
    } else {
        return Err(ApiError::not_found(format!(
            "There is no branch called {name}."
        )));
    };
    run_switch(dir, &args).await
}

async fn remote_branch_exists(dir: &Path, name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && ref_exists(dir, &format!("refs/remotes/{name}")).await
}

async fn run_switch(dir: &Path, args: &[String]) -> Result<(), ApiError> {
    let out = git(dir, Kind::Write, args).await?;
    if out.success() {
        return Ok(());
    }
    let text = out.message();
    if text.contains("would be overwritten") {
        let files: Vec<&str> = text
            .lines()
            .filter(|l| l.starts_with('\t') || l.starts_with("    "))
            .map(str::trim)
            .collect();
        let list = if files.is_empty() {
            String::new()
        } else {
            format!(" ({})", files.join(", "))
        };
        return Err(ApiError::conflict(format!(
            "Switching would overwrite changes you haven't committed{list}. Commit or discard them first."
        )));
    }
    Err(ApiError::new(
        "git_failed",
        format!("Git couldn't switch branches: {text}"),
    ))
}

pub async fn branches(dir: &Path, info: &RepoInfo) -> Result<GitBranchesResult, ApiError> {
    let out = git(
        dir,
        Kind::Read,
        [
            "for-each-ref",
            "--format=%(HEAD)%09%(refname)%09%(upstream:short)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await?
    .check("Git couldn't list the branches")?;
    let trees = worktrees(dir).await.unwrap_or_default();
    let mut list: Vec<GitBranch> = Vec::new();
    for line in out.out().lines() {
        let mut parts = line.split('\t');
        let (Some(head), Some(full), upstream) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let (name, remote) = if let Some(n) = full.strip_prefix("refs/heads/") {
            (n, false)
        } else if let Some(n) = full.strip_prefix("refs/remotes/") {
            if n.ends_with("/HEAD") {
                continue;
            }
            (n, true)
        } else {
            continue;
        };
        let worktree_path = if remote {
            None
        } else {
            trees
                .iter()
                .find(|w| {
                    w.branch.as_deref() == Some(full) && !same_path(Path::new(&w.path), &info.top)
                })
                .map(|w| w.path.clone())
        };
        list.push(GitBranch {
            name: name.to_owned(),
            current: head.trim() == "*",
            remote,
            upstream: upstream.filter(|u| !u.is_empty()).map(str::to_owned),
            worktree_path,
        });
    }
    list.sort_by(|a, b| (a.remote, !a.current, &a.name).cmp(&(b.remote, !b.current, &b.name)));
    Ok(GitBranchesResult {
        branches: list,
        default_branch: crate::default_branch(dir).await,
    })
}

/// `git init`, then a first commit of whatever is in the folder.
pub async fn init(dir: &Path) -> Result<(), ApiError> {
    if crate::is_repo(dir).await {
        return Err(ApiError::conflict(
            "This folder is already part of a git repository.",
        ));
    }
    git(dir, Kind::Write, ["init", "-q"])
        .await?
        .check("Git couldn't set up a repository here")?;
    let info = require(dir).await?;
    let status = git(
        dir,
        Kind::Read,
        ["status", "--porcelain", "-z", "--untracked-files=normal"],
    )
    .await?;
    if status.stdout.is_empty() {
        return Ok(());
    }
    stage(dir, &[]).await?;
    if let Err(e) = commit(dir, &info, "Initial commit", false).await {
        // The repository is set up; the files stay staged for the person to commit.
        tracing::warn!("first commit after git init failed: {}", e.message);
    }
    Ok(())
}
