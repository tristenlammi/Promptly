//! Worktrees for threads: making one, removing one without losing work, naming its branch.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use pp_protocol::ApiError;

use crate::repo::{has_head, ref_exists, same_path, valid_branch_name, worktrees};
use crate::run::{git, Kind};

const MAX_BRANCH_LEN: usize = 48;
const FALLBACK_BRANCH: &str = "thread";

fn absolute(repo: &Path, path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        repo.join(path)
    }
}

pub async fn add(
    repo: &Path,
    path: &Path,
    branch: &str,
    base: Option<&str>,
) -> Result<(), ApiError> {
    let path = absolute(repo, path);
    if tokio::fs::metadata(&path).await.is_ok() {
        return Err(ApiError::conflict(format!(
            "There is already something at {}, so a worktree can't be made there.",
            path.display()
        )));
    }
    if !valid_branch_name(repo, branch).await {
        return Err(ApiError::invalid(format!(
            "\"{branch}\" can't be used as a branch name."
        )));
    }
    if ref_exists(repo, &format!("refs/heads/{branch}")).await {
        return Err(ApiError::conflict(format!(
            "A branch called {branch} already exists."
        )));
    }
    match base {
        Some(b) if b.is_empty() || b.starts_with('-') => {
            return Err(ApiError::invalid("That starting point can't be used."));
        }
        Some(b) if !crate::repo::commit_exists(repo, b).await => {
            return Err(ApiError::not_found(format!(
                "There is no branch or commit called {b} to start from."
            )));
        }
        None if !has_head(repo).await => {
            return Err(ApiError::conflict(
                "This repository has no commits yet, so a separate worktree can't be made from it.",
            ));
        }
        _ => {}
    }
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await.map_err(|e| {
            ApiError::internal(format!(
                "The folder {} couldn't be made: {e}.",
                parent.display()
            ))
        })?;
    }
    let mut args: Vec<std::ffi::OsString> = vec![
        "worktree".into(),
        "add".into(),
        "-b".into(),
        branch.into(),
        path.clone().into_os_string(),
    ];
    if let Some(b) = base {
        args.push(b.into());
    }
    git(repo, Kind::Long, args)
        .await?
        .check("Git couldn't make the worktree")?;
    Ok(())
}

/// Take a worktree away, and with `delete_branch` that branch too.
///
/// `git worktree remove` is not used to delete the files: git for Windows walks through a
/// junction as if it were a folder, so a copy with its `node_modules` linked to the project's
/// would take the project's with it, and a file that is open stops it half-way, with the rest
/// gone. The folder is first renamed, which is all or nothing (a program that is in it keeps
/// it where it is), and then deleted here, links as links.
pub async fn remove(
    repo: &Path,
    path: &Path,
    delete_branch: Option<&str>,
    force: bool,
) -> Result<(), ApiError> {
    let path = absolute(repo, path);
    let registered = worktrees(repo)
        .await?
        .into_iter()
        .any(|w| same_path(Path::new(&w.path), &path));
    let exists = tokio::fs::metadata(&path).await.is_ok();
    // A worktree has a file called `.git`; the repository's own folder has a folder. A copy
    // whose `.git` is gone has nothing git could read any more.
    let copy = tokio::fs::metadata(path.join(".git"))
        .await
        .is_ok_and(|m| m.is_file());
    if exists && (!registered || !copy) {
        return Err(ApiError::invalid(format!(
            "{} isn't a worktree of this repository, so it was left alone.",
            path.display()
        )));
    }
    if let Some(branch) = delete_branch {
        if !valid_branch_name(repo, branch).await {
            return Err(ApiError::invalid(format!(
                "\"{branch}\" can't be used as a branch name."
            )));
        }
    }

    if exists {
        let info = crate::repo::require(&path).await?;
        if tokio::fs::metadata(info.git_dir.join("locked"))
            .await
            .is_ok()
        {
            return Err(ApiError::conflict(
                "That worktree is locked (git worktree lock), so it was left alone.",
            ));
        }
    }
    if !force {
        check(repo, &path, delete_branch).await?;
    }

    let aside = if exists {
        Some(set_aside(&path).await?)
    } else {
        None
    };
    // Its folder is not there any more: git has only its own notes to clear.
    let forgotten = git(
        repo,
        Kind::Write,
        [
            std::ffi::OsStr::new("worktree"),
            "remove".as_ref(),
            "--force".as_ref(),
            path.as_os_str(),
        ],
    )
    .await
    .and_then(|out| out.check("Git couldn't remove the worktree"));
    if let Err(e) = forgotten {
        match &aside {
            Some(aside) => {
                if let Err(back) = tokio::fs::rename(aside, &path).await {
                    tracing::error!(
                        "a worktree was left at {}: it could not be put back ({back})",
                        aside.display()
                    );
                }
                return Err(e);
            }
            None => {
                let _ = git(repo, Kind::Write, ["worktree", "prune"]).await;
            }
        }
    }
    if let Some(aside) = aside {
        delete(aside).await;
    }
    if let Some(branch) = delete_branch {
        if ref_exists(repo, &format!("refs/heads/{branch}")).await {
            git(repo, Kind::Write, ["branch", "-D", branch])
                .await?
                .check("The worktree was removed, but Git couldn't delete its branch")?;
        }
    }
    Ok(())
}

/// Refuses when removing the worktree at `path`, and `delete_branch` with it, would lose
/// something. Changes nothing.
pub async fn check(repo: &Path, path: &Path, delete_branch: Option<&str>) -> Result<(), ApiError> {
    let path = absolute(repo, path);
    if tokio::fs::metadata(&path).await.is_ok() {
        let info = crate::repo::require(&path).await?;
        nothing_lost(repo, &path, &info).await?;
    }
    if let Some(branch) = delete_branch {
        let lost = unmerged(repo, branch).await?;
        if lost > 0 {
            return Err(ApiError::conflict(format!(
                "The branch {branch} has {lost} commit{} that are on no other branch and haven't been pushed. Deleting it would lose them.",
                if lost == 1 { "" } else { "s" }
            )));
        }
    }
    Ok(())
}

/// Refuses when the folder holds work that is in no commit, commits on no branch, or files
/// git ignores that nothing would make again.
async fn nothing_lost(
    repo: &Path,
    path: &Path,
    info: &crate::repo::RepoInfo,
) -> Result<(), ApiError> {
    let status = git(
        path,
        Kind::Read,
        [
            "status",
            "--porcelain",
            "-z",
            "--untracked-files=normal",
            "--ignored=matching",
        ],
    )
    .await?
    .check("Git couldn't read the worktree's status")?;
    if status.truncated {
        return Err(ApiError::conflict(
            "That worktree holds too many changes to look through, so it was left alone.",
        ));
    }
    let mut changed = 0;
    let mut ignored = Vec::new();
    for entry in status.stdout.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        match entry.strip_prefix(b"!! ") {
            Some(name) => ignored.push(String::from_utf8_lossy(name).into_owned()),
            None => changed += 1,
        }
    }
    if changed > 0 {
        return Err(ApiError::conflict(format!(
            "That worktree has {changed} file{} with changes that aren't committed. Removing it would lose them.",
            if changed == 1 { "" } else { "s" }
        )));
    }
    if tokio::fs::metadata(info.git_dir.join("modules"))
        .await
        .is_ok()
    {
        return Err(ApiError::conflict(
            "That worktree has submodules in it, which may hold work of their own. Remove it yourself if they don't.",
        ));
    }
    // A detached HEAD whose commits are on no branch would be lost with it.
    let detached = git(path, Kind::Read, ["symbolic-ref", "-q", "HEAD"])
        .await?
        .code
        != Some(0);
    if detached {
        let lost = unique_commits(path, "HEAD", None).await?;
        if lost > 0 {
            return Err(ApiError::conflict(format!(
                "That worktree has {lost} commit{} that are on no branch. Removing it would lose them.",
                if lost == 1 { "" } else { "s" }
            )));
        }
    }
    let mut kept = Vec::new();
    for name in ignored {
        let here = path.join(&name);
        if !made_again(&name) && !is_link(&here).await && !same_file(&repo.join(&name), &here).await
        {
            kept.push(name);
        }
    }
    if !kept.is_empty() {
        let more = kept.len().saturating_sub(3);
        kept.truncate(3);
        let mut names = kept.join(", ");
        if more > 0 {
            names.push_str(&format!(" and {more} more"));
        }
        return Err(ApiError::conflict(format!(
            "That worktree has files that Git ignores, so they are in no commit: {names}. Removing it would lose them."
        )));
    }
    Ok(())
}

/// Folders and files that tools make and make again: nobody's work.
fn made_again(name: &str) -> bool {
    const FOLDERS: &[&str] = &[
        "node_modules",
        "bower_components",
        "target",
        "dist",
        "build",
        "out",
        "bin",
        "obj",
        "coverage",
        "htmlcov",
        "venv",
        ".venv",
        "__pycache__",
        ".next",
        ".nuxt",
        ".svelte-kit",
        ".output",
        ".turbo",
        ".vite",
        ".parcel-cache",
        ".cache",
        ".gradle",
        ".dart_tool",
        ".pytest_cache",
        ".mypy_cache",
        ".ruff_cache",
        ".tox",
        ".nyc_output",
        "test-results",
        "playwright-report",
        "logs",
        "tmp",
        "temp",
    ];
    const FILES: &[&str] = &[".ds_store", "thumbs.db", "desktop.ini", ".eslintcache"];
    const ENDINGS: &[&str] = &[".log", ".pyc", ".tsbuildinfo", ".egg-info", ".tmp"];
    let name = name.to_lowercase();
    let last = name.trim_end_matches('/').rsplit('/').next().unwrap_or("");
    let folders = name.strip_suffix(last).unwrap_or(&name);
    folders.split('/').any(|part| FOLDERS.contains(&part))
        || (name.ends_with('/') && FOLDERS.contains(&last.trim_end_matches('/')))
        || FILES.contains(&last)
        || ENDINGS.iter().any(|e| last.ends_with(e))
}

/// Whether it only leads to something that lies elsewhere and stays there (a `node_modules` linked
/// to the project's, which git does not count as a folder).
async fn is_link(path: &Path) -> bool {
    tokio::fs::symlink_metadata(path)
        .await
        .is_ok_and(|m| m.is_symlink())
}

/// Whether two small files hold the same (a `.env` copied from the project).
async fn same_file(a: &Path, b: &Path) -> bool {
    const MOST: u64 = 1024 * 1024;
    for p in [a, b] {
        match tokio::fs::symlink_metadata(p).await {
            Ok(m) if m.is_file() && m.len() <= MOST => {}
            _ => return false,
        }
    }
    matches!(
        (tokio::fs::read(a).await, tokio::fs::read(b).await),
        (Ok(a), Ok(b)) if a == b
    )
}

/// The end of the name a worktree has while it is deleted.
const ASIDE: &str = ".pp-removed";

/// Renames a worktree's folder, so that it goes whole or not at all.
async fn set_aside(path: &Path) -> Result<PathBuf, ApiError> {
    let name = path
        .file_name()
        .ok_or_else(|| ApiError::invalid("That isn't a worktree's folder."))?;
    let mut to = name.to_os_string();
    to.push(ASIDE);
    let aside = path.with_file_name(to);
    // What an earlier removal could not finish deleting.
    if tokio::fs::symlink_metadata(&aside).await.is_ok() {
        delete(aside.clone()).await;
    }
    let mut last = None;
    // A virus scanner or an indexer may be looking at a file for a moment.
    for wait in [0, 150, 400, 900] {
        tokio::time::sleep(std::time::Duration::from_millis(wait)).await;
        match tokio::fs::rename(path, &aside).await {
            Ok(()) => return Ok(aside),
            Err(e) => last = Some(e),
        }
    }
    Err(ApiError::conflict(format!(
        "The worktree at {} couldn't be removed: a program is still using it ({}). Nothing was deleted.",
        path.display(),
        last.map(|e| e.to_string()).unwrap_or_default()
    )))
}

/// Deletes a folder set aside. A link in it is deleted as a link, and what it points to is
/// left alone (`remove_dir_all` promises that, junctions included).
async fn delete(aside: PathBuf) {
    let done = tokio::task::spawn_blocking(move || {
        // The long form of the path: `node_modules` goes deeper than Windows' old limit.
        let whole = aside.canonicalize().unwrap_or_else(|_| aside.clone());
        (std::fs::remove_dir_all(whole), aside)
    })
    .await;
    if let Ok((Err(e), aside)) = done {
        tracing::warn!(
            "the files of a removed worktree could not all be deleted from {}: {e}",
            aside.display()
        );
    }
}

/// How many commits a branch has that are on no other branch and no remote.
pub async fn unmerged(repo: &Path, branch: &str) -> Result<u64, ApiError> {
    if !ref_exists(repo, &format!("refs/heads/{branch}")).await {
        return Ok(0);
    }
    unique_commits(repo, &format!("refs/heads/{branch}"), Some(branch)).await
}

/// How many commits of `rev` are on no local branch (other than `except`) and no remote.
pub(crate) async fn unique_commits(
    dir: &Path,
    rev: &str,
    except: Option<&str>,
) -> Result<u64, ApiError> {
    let mut args: Vec<String> = vec![
        "rev-list".into(),
        "--count".into(),
        rev.into(),
        "--not".into(),
    ];
    if let Some(branch) = except {
        args.push(format!("--exclude={branch}"));
    }
    args.push("--branches".into());
    args.push("--remotes".into());
    let out = git(dir, Kind::Read, &args)
        .await?
        .check("Git couldn't compare the commits")?;
    Ok(out.out().trim().parse().unwrap_or(0))
}

/// Lower-case ASCII letters, digits and single dashes; at most `max` characters; may be empty.
fn slug(title: &str, max: usize) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for c in title.chars() {
        if c.is_ascii_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(c.to_ascii_lowercase());
        } else {
            pending_dash = true;
        }
    }
    out.truncate(max);
    out.trim_end_matches('-').to_owned()
}

/// A branch name from a title that git accepts and `repo` doesn't use yet.
pub async fn free_branch_name(repo: &Path, title: &str) -> String {
    let mut base = slug(title, MAX_BRANCH_LEN);
    if base.is_empty() || !valid_branch_name(repo, &base).await {
        base = FALLBACK_BRANCH.to_owned();
    }
    let taken = existing_branches(repo).await;
    if !taken.contains(&base) {
        return base;
    }
    for n in 2..10_000u32 {
        let suffix = format!("-{n}");
        let stem = slug(&base, MAX_BRANCH_LEN - suffix.len());
        let candidate = format!("{stem}{suffix}");
        if !taken.contains(&candidate) {
            return candidate;
        }
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    format!("{FALLBACK_BRANCH}-{nanos}")
}

/// Local branch names, and remote ones without their remote's name.
async fn existing_branches(repo: &Path) -> HashSet<String> {
    let mut set = HashSet::new();
    let Ok(out) = git(
        repo,
        Kind::Read,
        [
            "for-each-ref",
            "--format=%(refname)",
            "refs/heads",
            "refs/remotes",
        ],
    )
    .await
    else {
        return set;
    };
    for line in out.out().lines() {
        if let Some(name) = line.strip_prefix("refs/heads/") {
            set.insert(name.to_owned());
        } else if let Some(rest) = line.strip_prefix("refs/remotes/") {
            if let Some((_, name)) = rest.split_once('/') {
                set.insert(name.to_owned());
            }
        }
    }
    set
}

#[cfg(test)]
mod tests {
    use super::slug;

    #[test]
    fn slugs() {
        assert_eq!(slug("Fix the login page", 48), "fix-the-login-page");
        assert_eq!(slug("  --Ünï cödé!!  ", 48), "n-c-d");
        assert_eq!(slug("日本語", 48), "");
        assert_eq!(slug(&"a".repeat(80), 48).len(), 48);
        assert_eq!(slug("abc def", 4), "abc");
    }
}
