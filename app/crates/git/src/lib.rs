//! Git for the person (the `git.*` methods) and the few git things the engine itself needs
//! (worktrees for threads).
//!
//! Everything runs the person's own `git` program as a child process, with their own
//! configuration and credentials, in the directory given. Never `--force`, never a history
//! rewrite, never a hook skipped. If `git` is not installed every method says so in one
//! sentence.

mod diff;
mod ops;
mod parse;
mod pr;
mod repo;
mod run;
mod serve;
mod status;
mod watch;
mod worktree;

#[cfg(test)]
mod tests;

use std::path::Path;

use pp_protocol::api::git::GitStatus;
use pp_protocol::{ApiError, WorkspaceRef};
use pp_rpc::{Ctx, Router};

use run::{git, Kind};

/// Serve every `git.*` method and send `git.changed`.
pub fn register(router: &mut Router, ctx: &Ctx) {
    serve::register_with(router, ctx, watch::WatchConfig::default());
}

pub use watch::nudge;

/// Is `dir` inside a git repository's working tree.
pub async fn is_repo(dir: &Path) -> bool {
    matches!(repo::repo_info(dir).await, Ok(Some(_)))
}

/// The branch checked out in `dir`. `None` when detached or not a repository.
pub async fn current_branch(dir: &Path) -> Option<String> {
    let out = git(dir, Kind::Read, ["symbolic-ref", "--short", "-q", "HEAD"])
        .await
        .ok()?;
    if !out.success() {
        return None;
    }
    let name = out.out().trim().to_owned();
    (!name.is_empty()).then_some(name)
}

/// The commit checked out in `dir`.
pub async fn head(dir: &Path) -> Option<String> {
    let out = git(dir, Kind::Read, ["rev-parse", "--verify", "-q", "HEAD"])
        .await
        .ok()?;
    let id = out.out().trim().to_owned();
    (out.success() && !id.is_empty()).then_some(id)
}

/// How many commits `dir` has gained since `at_ms` (milliseconds since 1970), merges brought in
/// by fast-forward included, and the newest one's title. By the reflog: a commit's own date
/// says when it was written, not when it came here.
pub async fn commits_since(dir: &Path, at_ms: i64) -> Option<(u32, String)> {
    let then = format!("HEAD@{{{}}}", at_ms / 1000);
    let out = git(dir, Kind::Read, ["rev-parse", "--verify", "-q", &then])
        .await
        .ok()?;
    let then = out.out().trim().to_owned();
    if !out.success() || then.is_empty() {
        return None;
    }
    let range = format!("{then}..HEAD");
    let out = git(dir, Kind::Read, ["log", "--format=%s", &range])
        .await
        .ok()?;
    let text = out.out();
    let mut titles = text.lines();
    let latest = titles.next()?.to_owned();
    out.success().then(|| (1 + titles.count() as u32, latest))
}

/// The repository's main branch, as far as can be told (`origin/HEAD`, else `main`, else
/// `master`, else the current one).
pub async fn default_branch(repo: &Path) -> Option<String> {
    if let Ok(out) = git(
        repo,
        Kind::Read,
        ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"],
    )
    .await
    {
        if out.success() {
            let full = out.out().trim().to_owned();
            if let Some(name) = full.strip_prefix("origin/") {
                if !name.is_empty() {
                    return Some(name.to_owned());
                }
            }
        }
    }
    for name in ["main", "master"] {
        if repo::ref_exists(repo, &format!("refs/heads/{name}")).await {
            return Some(name.to_owned());
        }
    }
    current_branch(repo).await
}

/// What the folder's git status is. A folder that is not a repository answers
/// `is_repo: false`.
pub async fn status(dir: &Path, workspace: WorkspaceRef) -> Result<GitStatus, ApiError> {
    match repo::repo_info(dir).await? {
        None => Ok(status::not_a_repo_status(workspace)),
        Some(info) => status::status_in(dir, &info, workspace).await,
    }
}

/// `git worktree add -b <branch> <path> <base>` in `repo`. `base` defaults to HEAD. Refused
/// if `path` exists or `branch` does. Makes `path`'s parent folders.
pub async fn worktree_add(
    repo: &Path,
    path: &Path,
    branch: &str,
    base: Option<&str>,
) -> Result<(), ApiError> {
    worktree::add(repo, path, branch, base).await
}

/// `git worktree remove <path>` in `repo`, and its branch too when `delete_branch` names it.
/// Without `force`, refused (`conflict`) when the worktree has work that is in no commit, or
/// the branch has commits that are on no other branch and no remote.
pub async fn worktree_remove(
    repo: &Path,
    path: &Path,
    delete_branch: Option<&str>,
    force: bool,
) -> Result<(), ApiError> {
    worktree::remove(repo, path, delete_branch, force).await
}

/// Whether [`worktree_remove`] would go through without `force`: the refusal it would answer
/// with, else `Ok`. Changes nothing.
pub async fn worktree_check(
    repo: &Path,
    path: &Path,
    delete_branch: Option<&str>,
) -> Result<(), ApiError> {
    worktree::check(repo, path, delete_branch).await
}

/// How many commits of `branch` are on no other local branch and no remote.
pub async fn unmerged(repo: &Path, branch: &str) -> Result<u64, ApiError> {
    worktree::unmerged(repo, branch).await
}

/// How many commits what `dir` has checked out has that are on no branch and no remote.
pub async fn commits_on_no_branch(dir: &Path) -> Result<u64, ApiError> {
    worktree::unique_commits(dir, "HEAD", None).await
}

/// A branch name made from a thread's title that git accepts and `repo` does not have yet
/// ("Fix the login page" becomes `fix-the-login-page`, then `fix-the-login-page-2`).
pub async fn free_branch_name(repo: &Path, title: &str) -> String {
    worktree::free_branch_name(repo, title).await
}

/// How bringing a branch into a folder ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Merged {
    /// The branch's work is in the folder now. What git said about it.
    Done(String),
    /// There was nothing on the branch that the folder did not have.
    UpToDate,
    /// The merge stopped half-way and is still open: these files have both sides' changes
    /// marked in them.
    Conflicts(Vec<String>),
    /// Git would not start (changes in the folder that the merge would overwrite, another
    /// merge still open, no such branch). Nothing was changed. What git said.
    Refused(String),
}

fn said(out: &run::Output) -> String {
    let mut text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let err = String::from_utf8_lossy(&out.stderr);
    if !err.trim().is_empty() {
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(err.trim());
    }
    text
}

/// The files of `dir` that an open merge left with conflicts in them.
pub async fn conflicted(dir: &Path) -> Result<Vec<String>, ApiError> {
    let out = git(dir, Kind::Read, ["diff", "--name-only", "--diff-filter=U"]).await?;
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect())
}

/// What git is in the middle of in `dir` ("merge", "rebase", ...), if anything.
pub async fn in_progress(dir: &Path) -> Option<String> {
    let info = repo::repo_info(dir).await.ok().flatten()?;
    repo::busy(&info).await
}

/// Merge `branch` into what `dir` has checked out. Refused while something else is open in
/// the folder: that is somebody's work half done, and giving up this merge would give up
/// theirs.
pub async fn merge(dir: &Path, branch: &str) -> Result<Merged, ApiError> {
    if branch.starts_with('-') {
        return Ok(Merged::Refused(format!(
            "\"{branch}\" is not a branch name."
        )));
    }
    if let Some(what) = in_progress(dir).await {
        return Ok(Merged::Refused(format!(
            "A {what} is already open in this folder. It has to be finished or given up first, by whoever started it."
        )));
    }
    if !conflicted(dir).await?.is_empty() {
        return Ok(Merged::Refused(
            "This folder has files in it with conflicts that are not settled yet.".into(),
        ));
    }
    let out = match git(dir, Kind::Long, ["merge", "--no-edit", branch]).await {
        Ok(out) => out,
        Err(e) => {
            // Stopped for taking too long (a hook): what it left open is given up.
            if in_progress(dir).await.is_some() {
                merge_abort(dir).await?;
            }
            return Err(e);
        }
    };
    let text = said(&out);
    if out.success() {
        return Ok(if text.contains("Already up to date") {
            Merged::UpToDate
        } else {
            Merged::Done(text)
        });
    }
    let files = conflicted(dir).await?;
    if !files.is_empty() {
        return Ok(Merged::Conflicts(files));
    }
    // The merge itself worked and its commit did not (a hook said no): git leaves it open.
    if in_progress(dir).await.is_some() {
        merge_abort(dir).await?;
    }
    Ok(Merged::Refused(text))
}

/// Give up the merge that is open in `dir`: the folder is as it was before it.
pub async fn merge_abort(dir: &Path) -> Result<(), ApiError> {
    let out = git(dir, Kind::Write, ["merge", "--abort"]).await?;
    if out.success() {
        Ok(())
    } else {
        Err(ApiError::conflict(format!(
            "The merge could not be given up: {}",
            said(&out)
        )))
    }
}

/// Give up the merge that is open in `dir`, if it is of `branch`. Refused when it is some
/// other merge: that one is not the caller's to give up.
pub async fn merge_abort_of(dir: &Path, branch: &str) -> Result<(), ApiError> {
    let theirs = format!("refs/heads/{branch}");
    let ours = git(
        dir,
        Kind::Read,
        ["merge-base", "--is-ancestor", "MERGE_HEAD", theirs.as_str()],
    )
    .await?
    .success();
    if !ours {
        return Err(ApiError::conflict(format!(
            "No merge of \"{branch}\" is open in this folder, so nothing was given up."
        )));
    }
    merge_abort(dir).await
}

/// How many files in `dir` have changes that are not committed (new files included). An
/// error when git could not say, which is not the same as none.
pub async fn uncommitted(dir: &Path) -> Result<usize, ApiError> {
    let out = git(dir, Kind::Read, ["status", "--porcelain"])
        .await?
        .check("Git couldn't say what has changed")?;
    Ok(String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter(|l| !l.trim().is_empty())
        .count())
}

/// What is not committed in `dir`, as text to compare with another time. Empty: nothing.
pub async fn uncommitted_state(dir: &Path) -> Result<String, ApiError> {
    let mut out = String::new();
    for args in [vec!["status", "--porcelain"], vec!["diff", "HEAD"]] {
        let said = git(dir, Kind::Read, args)
            .await?
            .check("Git couldn't say what has changed")?;
        out.push_str(&String::from_utf8_lossy(&said.stdout));
    }
    Ok(out)
}

/// Throw away everything in `dir` that is not committed, new files too (ignored ones stay).
/// Only for a copy that the app made itself.
pub async fn discard_all(dir: &Path) -> Result<(), ApiError> {
    for args in [vec!["reset", "--hard", "-q"], vec!["clean", "-fdq"]] {
        git(dir, Kind::Write, args)
            .await?
            .check("Git couldn't undo the changes")?;
    }
    Ok(())
}

/// Commit everything that is changed in `dir` (new files too) on the branch it has checked
/// out. Answers how many files went into the commit; 0 when there was nothing to commit.
pub async fn commit_all(dir: &Path, message: &str) -> Result<usize, ApiError> {
    let changed = uncommitted(dir).await?;
    if changed == 0 {
        return Ok(0);
    }
    // Adding everything would commit the conflict marks as if they were settled.
    if let Some(what) = in_progress(dir).await {
        return Err(ApiError::conflict(format!(
            "A {what} is open there and not finished."
        )));
    }
    if !conflicted(dir).await?.is_empty() {
        return Err(ApiError::conflict(
            "There are files with conflicts that are not settled.",
        ));
    }
    git(dir, Kind::Write, ["add", "-A"])
        .await?
        .check("Git couldn't stage the changes")?;
    // A file written again with other line endings looks changed until it is staged.
    if git(dir, Kind::Read, ["diff", "--cached", "--quiet"])
        .await?
        .success()
    {
        return Ok(0);
    }
    let out = git(dir, Kind::Long, ["commit", "-m", message]).await?;
    if !out.success() {
        return Err(ApiError::conflict(format!(
            "Git couldn't commit the changes: {}",
            said(&out)
        )));
    }
    Ok(changed)
}

/// What a working tree holds, by git's own account, without reading a file: every tracked
/// file with the id of its content as committed or staged, and the paths whose content on
/// disk may differ from that (changed, added, untracked and not ignored, in conflict).
/// Paths are relative to `dir`, with forward slashes. `None` when `dir` is not a working
/// tree or git could not say.
pub async fn listing(dir: &Path) -> Option<Listing> {
    let files = git(dir, Kind::Read, ["ls-files", "-s", "-z"]).await.ok()?;
    if !files.success() {
        return None;
    }
    let status = git(
        dir,
        Kind::Read,
        ["status", "--porcelain", "-z", "--untracked-files=all"],
    )
    .await
    .ok()?;
    if !status.success() || files.truncated || status.truncated {
        return None;
    }
    let mut out = Listing::default();
    for entry in files.stdout.split(|b| *b == 0) {
        // "<mode> <id> <stage>\t<path>"
        let entry = String::from_utf8_lossy(entry);
        let Some((meta, path)) = entry.split_once('\t') else {
            continue;
        };
        let mut parts = meta.split(' ');
        let (Some(mode), Some(id), Some(stage)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        // A submodule is a folder of its own, not a file.
        if mode == "160000" {
            continue;
        }
        if stage != "0" {
            out.dirty.insert(path.to_owned());
        }
        out.tracked.insert(path.to_owned(), id.to_owned());
    }
    let mut entries = status.stdout.split(|b| *b == 0);
    while let Some(entry) = entries.next() {
        if entry.len() < 4 {
            continue;
        }
        let (code, path) = (&entry[..2], String::from_utf8_lossy(&entry[3..]));
        // A rename or copy names the old path next: it is not a file any more.
        if code.contains(&b'R') || code.contains(&b'C') {
            entries.next();
        }
        out.dirty.insert(path.into_owned());
    }
    Some(out)
}

/// See [`listing`].
#[derive(Debug, Default, Clone)]
pub struct Listing {
    pub tracked: std::collections::BTreeMap<String, String>,
    pub dirty: std::collections::BTreeSet<String>,
}

/// What `gh` said to a command run in `dir`.
pub enum Gh {
    Said(String),
    /// It ran and refused: its own words (not signed in, no remote, no such issue).
    Refused(String),
    /// The GitHub CLI is not on this computer.
    Missing,
    Failed(String),
}

/// Run the person's own GitHub CLI in `dir`. The app never sees what it signs in with.
pub async fn gh<I, S>(dir: &Path, args: I) -> Gh
where
    I: IntoIterator<Item = S>,
    S: AsRef<std::ffi::OsStr>,
{
    match run::run_gh(dir, Kind::Long, args, None).await {
        Ok(out) if out.success() => Gh::Said(out.out()),
        Ok(out) => Gh::Refused(out.message()),
        Err(run::RunError::Missing) => Gh::Missing,
        Err(run::RunError::TimedOut(secs)) => {
            Gh::Failed(format!("GitHub did not answer within {secs} seconds."))
        }
        Err(run::RunError::Spawn(why)) => Gh::Failed(why),
    }
}
