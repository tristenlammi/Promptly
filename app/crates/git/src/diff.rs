//! `git.diff`: per-file changes with unified patches.

use std::collections::HashMap;
use std::path::Path;

use pp_protocol::api::checkpoints::DiffResult;
use pp_protocol::api::git::GitDiffBase;
use pp_protocol::{ApiError, ChangeKind, FileDiff};

use crate::parse::{parse_name_status, parse_numstat, NameStatus, NumStat};
use crate::repo::{commit_exists, has_head};
use crate::run::{git, Kind};

/// A patch larger than this is left out (the counts stay).
pub const MAX_PATCH: usize = 512 * 1024;
/// Untracked files larger than this are listed without counts or content.
const MAX_UNTRACKED_READ: u64 = 4 * 1024 * 1024;
/// At most this many untracked files are listed in one diff.
const MAX_UNTRACKED_FILES: usize = 500;

/// The diff of `against` in `dir`, limited to `pathspec` (relative to `dir`) when given.
pub async fn diff(
    dir: &Path,
    against: &GitDiffBase,
    pathspec: Option<&str>,
    summary_only: bool,
) -> Result<DiffResult, ApiError> {
    let head = has_head(dir).await;
    let (base, with_untracked): (Vec<String>, bool) = match against {
        GitDiffBase::Head => {
            let base = if head {
                "HEAD".to_owned()
            } else {
                empty_tree(dir).await?
            };
            (vec![base], true)
        }
        GitDiffBase::Staged => (vec!["--cached".to_owned()], false),
        GitDiffBase::Unstaged => (Vec::new(), true),
        GitDiffBase::Branch { branch } => {
            if !head {
                return Err(ApiError::conflict(
                    "This repository has no commits yet, so there is nothing to compare a branch with.",
                ));
            }
            if !commit_exists(dir, branch).await {
                return Err(ApiError::not_found(format!(
                    "There is no branch called {branch} to compare with."
                )));
            }
            let out = git(dir, Kind::Read, ["merge-base", "HEAD", branch.as_str()]).await?;
            if !out.success() {
                return Err(ApiError::conflict(format!(
                    "This branch and {branch} have no history in common, so they can't be compared."
                )));
            }
            (vec![out.out().trim().to_owned()], true)
        }
    };

    let mut files = tracked_changes(dir, &base, pathspec, summary_only).await?;
    if with_untracked {
        files.extend(untracked_files(dir, pathspec, summary_only).await?);
    }
    Ok(DiffResult { files })
}

async fn empty_tree(dir: &Path) -> Result<String, ApiError> {
    // Standard input is empty, so this hashes the empty tree in whatever hash the repository uses.
    let out = git(dir, Kind::Read, ["hash-object", "-t", "tree", "--stdin"])
        .await?
        .check("Git couldn't compare with an empty history")?;
    Ok(out.out().trim().to_owned())
}

fn diff_args(base: &[String], mode: &[&str], pathspec: Option<&str>) -> Vec<String> {
    let mut args: Vec<String> = ["diff"]
        .iter()
        .chain(mode)
        .chain(&[
            "-M",
            "--relative",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
        ])
        .map(|s| (*s).to_owned())
        .collect();
    args.extend(base.iter().cloned());
    args.push("--".to_owned());
    args.push(pathspec.unwrap_or(".").to_owned());
    args
}

async fn tracked_changes(
    dir: &Path,
    base: &[String],
    pathspec: Option<&str>,
    summary_only: bool,
) -> Result<Vec<FileDiff>, ApiError> {
    let numstat_args = diff_args(base, &["--numstat", "-z"], pathspec);
    let names_args = diff_args(base, &["--name-status", "-z"], pathspec);
    let patch_args = diff_args(base, &["--patch"], pathspec);

    let (numstat, names, patch) = tokio::join!(
        git(dir, Kind::Read, &numstat_args),
        git(dir, Kind::Read, &names_args),
        async {
            if summary_only {
                Ok(None)
            } else {
                git(dir, Kind::Read, &patch_args).await.map(Some)
            }
        }
    );
    let numstat = numstat?.check("Git couldn't count the changes")?;
    let names = names?.check("Git couldn't list the changes")?;
    let stats = parse_numstat(&numstat.stdout);
    let kinds = parse_name_status(&names.stdout);

    let kind_of: HashMap<&str, &NameStatus> = kinds.iter().map(|k| (k.path.as_str(), k)).collect();
    let mut files: Vec<FileDiff> = stats.iter().map(|s| file_diff(s, &kind_of)).collect();

    if let Some(patch) = patch? {
        let patch = patch.check("Git couldn't produce the patches")?;
        let chunks = split_patch(&patch.out());
        if chunks.len() == files.len() {
            let last = files.len().saturating_sub(1);
            for (i, (file, chunk)) in files.iter_mut().zip(chunks).enumerate() {
                let cut = patch.truncated && i == last;
                if !file.binary && !cut && chunk.len() <= MAX_PATCH {
                    file.patch = Some(chunk);
                }
            }
        } else {
            // The two listings did not line up (something unusual in the diff): ask file by file.
            for file in files.iter_mut().take(200) {
                if file.binary {
                    continue;
                }
                let mut specs = vec![file.path.clone()];
                specs.extend(file.old_path.clone());
                let mut args = diff_args(base, &["--patch"], None);
                args.pop();
                args.extend(specs);
                if let Ok(out) = git(dir, Kind::Read, &args).await {
                    if out.success() && out.stdout.len() <= MAX_PATCH && !out.truncated {
                        file.patch = Some(out.out());
                    }
                }
            }
        }
    }
    Ok(files)
}

fn file_diff(stat: &NumStat, kinds: &HashMap<&str, &NameStatus>) -> FileDiff {
    let known = kinds.get(stat.path.as_str());
    let change = match (known, &stat.old_path) {
        (Some(k), _) => k.kind,
        (None, Some(_)) => ChangeKind::Renamed,
        (None, None) => ChangeKind::Modified,
    };
    FileDiff {
        path: stat.path.clone(),
        old_path: stat.old_path.clone(),
        change,
        added: stat.added,
        removed: stat.removed,
        binary: stat.binary,
        patch: None,
    }
}

/// Splits `git diff` output into one chunk per file. A line inside a patch always starts with
/// a space, `+`, `-` or `\`, so a line starting with `diff --git ` begins a file.
fn split_patch(text: &str) -> Vec<String> {
    let mut chunks: Vec<String> = Vec::new();
    for line in text.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            chunks.push(String::new());
        }
        if let Some(chunk) = chunks.last_mut() {
            chunk.push_str(line);
        }
    }
    chunks
}

async fn untracked_files(
    dir: &Path,
    pathspec: Option<&str>,
    summary_only: bool,
) -> Result<Vec<FileDiff>, ApiError> {
    let out = git(
        dir,
        Kind::Read,
        [
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            pathspec.unwrap_or("."),
        ],
    )
    .await?
    .check("Git couldn't list the new files")?;
    let text = out.out();
    let names: Vec<String> = text
        .split('\0')
        .filter(|n| !n.is_empty() && !n.ends_with('/'))
        .take(MAX_UNTRACKED_FILES)
        .map(str::to_owned)
        .collect();
    let root = dir.to_path_buf();
    tokio::task::spawn_blocking(move || {
        names
            .into_iter()
            .map(|name| untracked_diff(&root, name, summary_only))
            .collect()
    })
    .await
    .map_err(|_| ApiError::internal("Reading the new files failed."))
}

/// Lines and whether the file looks binary, for a file git does not know yet. A file that is
/// too big, or not a plain file, counts as nothing.
pub fn untracked_counts(path: &Path) -> (u32, bool) {
    match read_untracked(path) {
        Some(bytes) => {
            if is_binary(&bytes) {
                (0, true)
            } else {
                (count_lines(&bytes), false)
            }
        }
        None => (0, false),
    }
}

fn read_untracked(path: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::symlink_metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_UNTRACKED_READ {
        return None;
    }
    std::fs::read(path).ok()
}

fn is_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(8000).any(|b| *b == 0)
}

fn count_lines(bytes: &[u8]) -> u32 {
    let newlines = bytes.iter().filter(|b| **b == b'\n').count();
    let tail = usize::from(!bytes.is_empty() && bytes.last() != Some(&b'\n'));
    u32::try_from(newlines + tail).unwrap_or(u32::MAX)
}

fn untracked_diff(root: &Path, name: String, summary_only: bool) -> FileDiff {
    let mut file = FileDiff {
        path: name.clone(),
        old_path: None,
        change: ChangeKind::Added,
        added: 0,
        removed: 0,
        binary: false,
        patch: None,
    };
    let Some(bytes) = read_untracked(&root.join(&name)) else {
        return file;
    };
    if is_binary(&bytes) {
        file.binary = true;
        return file;
    }
    file.added = count_lines(&bytes);
    if !summary_only && bytes.len() <= MAX_PATCH {
        file.patch = Some(added_patch(&name, &String::from_utf8_lossy(&bytes)));
    }
    file
}

/// A unified diff for a file that is entirely new.
fn added_patch(name: &str, content: &str) -> String {
    let mut patch = format!("diff --git a/{name} b/{name}\nnew file mode 100644\n");
    if content.is_empty() {
        return patch;
    }
    let lines: Vec<&str> = content.split_inclusive('\n').collect();
    let count = lines.len();
    patch.push_str(&format!("--- /dev/null\n+++ b/{name}\n"));
    if count == 1 {
        patch.push_str("@@ -0,0 +1 @@\n");
    } else {
        patch.push_str(&format!("@@ -0,0 +1,{count} @@\n"));
    }
    for line in lines {
        patch.push('+');
        patch.push_str(line);
        if !line.ends_with('\n') {
            patch.push_str("\n\\ No newline at end of file\n");
        }
    }
    patch
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_a_patch_per_file() {
        let text = "diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\ndiff --git a/b b/b\nnew file mode 100644\n";
        let chunks = split_patch(text);
        assert_eq!(chunks.len(), 2);
        assert!(chunks[1].starts_with("diff --git a/b"));
    }

    #[test]
    fn added_patch_shapes() {
        let p = added_patch("n.txt", "one\ntwo");
        assert!(p.contains("@@ -0,0 +1,2 @@"));
        assert!(p.ends_with("+two\n\\ No newline at end of file\n"));
        assert!(added_patch("e", "").ends_with("new file mode 100644\n"));
        assert!(added_patch("o", "x\n").contains("@@ -0,0 +1 @@"));
    }

    #[test]
    fn line_counting() {
        assert_eq!(count_lines(b""), 0);
        assert_eq!(count_lines(b"a\nb\n"), 2);
        assert_eq!(count_lines(b"a\nb"), 2);
    }
}
