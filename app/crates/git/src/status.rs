//! `git.status`: what is changed in a working folder, with counts.

use std::collections::HashMap;
use std::path::Path;

use pp_protocol::api::git::GitStatus;
use pp_protocol::{ApiError, WorkspaceRef};

use crate::diff::untracked_counts;
use crate::parse::{parse_numstat, parse_status};
use crate::repo::{busy, remotes, RepoInfo};
use crate::run::{git, Kind};

/// Untracked files whose line counts are worked out; the rest show 0.
const COUNTED_UNTRACKED: usize = 300;

/// What `git.status` answers for a folder that is not a repository.
pub fn not_a_repo_status(workspace: WorkspaceRef) -> GitStatus {
    GitStatus {
        workspace,
        is_repo: false,
        branch: None,
        head: None,
        upstream: None,
        ahead: 0,
        behind: 0,
        has_remote: false,
        files: Vec::new(),
        busy: None,
        last_commit_subject: None,
    }
}

pub async fn status_in(
    dir: &Path,
    info: &RepoInfo,
    workspace: WorkspaceRef,
) -> Result<GitStatus, ApiError> {
    let (status, remote_list, stat, subject) = tokio::join!(
        git(
            dir,
            Kind::Read,
            [
                "status",
                "--porcelain=v2",
                "-z",
                "--branch",
                "--untracked-files=all",
                "--",
                "."
            ]
        ),
        remotes(dir),
        git(
            dir,
            Kind::Read,
            [
                "diff",
                "--numstat",
                "-z",
                "-M",
                "--relative",
                "--no-ext-diff",
                "HEAD",
                "--",
                "."
            ]
        ),
        git(dir, Kind::Read, ["log", "-1", "--format=%s", "HEAD", "--"]),
    );
    let last_commit_subject = subject
        .ok()
        .filter(|o| o.success())
        .map(|o| o.out().trim().to_owned())
        .filter(|s| !s.is_empty());
    let status = status?.check("Git couldn't read the status")?;
    let mut parsed = parse_status(&status.stdout, &info.prefix);

    // Without a first commit there is no HEAD to compare with: count what is staged.
    let numstat = match stat {
        Ok(o) if o.success() => Some(o),
        _ if parsed.head.is_none() => git(
            dir,
            Kind::Read,
            [
                "diff",
                "--numstat",
                "-z",
                "-M",
                "--relative",
                "--no-ext-diff",
                "--cached",
                "--",
                ".",
            ],
        )
        .await
        .ok()
        .filter(|o| o.success()),
        _ => None,
    };
    if let Some(numstat) = numstat {
        let counts = parse_numstat(&numstat.stdout);
        let by_path: HashMap<&str, (u32, u32)> = counts
            .iter()
            .map(|c| (c.path.as_str(), (c.added, c.removed)))
            .collect();
        for f in parsed.files.iter_mut() {
            if let Some((added, removed)) = by_path.get(f.path.as_str()) {
                f.added = *added;
                f.removed = *removed;
            }
        }
    }

    let untracked: Vec<String> = parsed
        .files
        .iter()
        .filter(|f| f.untracked)
        .take(COUNTED_UNTRACKED)
        .map(|f| f.path.clone())
        .collect();
    if !untracked.is_empty() {
        let root = dir.to_path_buf();
        let counted = tokio::task::spawn_blocking(move || {
            untracked
                .into_iter()
                .map(|p| {
                    let (added, _) = untracked_counts(&root.join(&p));
                    (p, added)
                })
                .collect::<Vec<_>>()
        })
        .await
        .unwrap_or_default();
        for (path, added) in counted {
            if let Some(f) = parsed.files.iter_mut().find(|f| f.path == path) {
                f.added = added;
            }
        }
    }

    Ok(GitStatus {
        workspace,
        is_repo: true,
        branch: parsed.branch,
        head: parsed.head,
        upstream: parsed.upstream,
        ahead: parsed.ahead,
        behind: parsed.behind,
        has_remote: remote_list.map(|r| !r.is_empty()).unwrap_or(false),
        files: parsed.files,
        busy: busy(info).await,
        last_commit_subject,
    })
}
