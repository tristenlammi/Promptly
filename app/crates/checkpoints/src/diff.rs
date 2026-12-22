//! What changed between two trees, one [`FileDiff`] per file, read from git's own diff.
//!
//! Three readings of the same comparison, with the same options so their order agrees:
//! `--raw` (what changed, renames found), `--numstat` (lines added and removed, `-` for a
//! binary file) and, unless only the list is wanted, `-p` (the patch, split per file).

use std::collections::HashMap;
use std::process::Stdio;

use pp_protocol::{ApiError, ChangeKind, FileDiff};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};

use crate::git::{self, Git};

/// A patch longer than this is left out (its counts are kept).
pub const PATCH_CAP: usize = 512 * 1024;
/// The most patch text one comparison keeps in all.
const PATCHES_TOTAL_CAP: usize = 32 * 1024 * 1024;

/// One line of `diff-tree --raw -z`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Raw {
    pub old_mode: String,
    pub new_mode: String,
    pub old_id: String,
    pub new_id: String,
    /// `A`, `D`, `M`, `T`, `R`, `C`.
    pub status: char,
    pub path: String,
    pub old_path: Option<String>,
}

/// `:<mode> <mode> <id> <id> <status>\0<path>\0` and, for a rename or copy, two paths.
pub(crate) fn read_raw(out: &[u8]) -> Vec<Raw> {
    let mut fields = out.split(|b| *b == 0).map(|f| String::from_utf8_lossy(f));
    let mut list = Vec::new();
    while let Some(head) = fields.next() {
        let Some(head) = head.strip_prefix(':') else {
            continue;
        };
        let mut f = head.split(' ');
        let (Some(om), Some(nm), Some(oi), Some(ni), Some(st)) =
            (f.next(), f.next(), f.next(), f.next(), f.next())
        else {
            break;
        };
        let status = st.chars().next().unwrap_or('M');
        let Some(first) = fields.next() else { break };
        let (path, old_path) = if matches!(status, 'R' | 'C') {
            let Some(second) = fields.next() else { break };
            (second.to_string(), Some(first.to_string()))
        } else {
            (first.to_string(), None)
        };
        list.push(Raw {
            old_mode: om.to_string(),
            new_mode: nm.to_string(),
            old_id: oi.to_string(),
            new_id: ni.to_string(),
            status,
            path,
            old_path,
        });
    }
    list
}

/// `<added>\t<removed>\t<path>\0`, or for a rename `<added>\t<removed>\t\0<old>\0<new>\0`.
/// Keyed by the new path. `None` counts mean a binary file.
pub(crate) fn read_numstat(out: &[u8]) -> HashMap<String, Option<(u32, u32)>> {
    let mut fields = out.split(|b| *b == 0).map(|f| String::from_utf8_lossy(f));
    let mut map = HashMap::new();
    while let Some(rec) = fields.next() {
        if rec.is_empty() {
            continue;
        }
        let mut f = rec.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (f.next(), f.next(), f.next()) else {
            continue;
        };
        let path = if path.is_empty() {
            let _old = fields.next();
            match fields.next() {
                Some(new) => new.to_string(),
                None => break,
            }
        } else {
            path.to_string()
        };
        let counts = match (a.parse::<u32>(), r.parse::<u32>()) {
            (Ok(a), Ok(r)) => Some((a, r)),
            _ => None,
        };
        map.insert(path, counts);
    }
    map
}

fn kind(status: char) -> ChangeKind {
    match status {
        'A' | 'C' => ChangeKind::Added,
        'D' => ChangeKind::Deleted,
        'R' => ChangeKind::Renamed,
        _ => ChangeKind::Modified,
    }
}

/// The comparison of `from` and `to` (commit or tree ids of the store), only `path` (a file
/// or a folder, relative) if given.
pub(crate) async fn diff(
    git: &Git,
    from: &str,
    to: &str,
    path: Option<&str>,
    summary_only: bool,
) -> Result<Vec<FileDiff>, ApiError> {
    let failed = "Comparing saved points failed";
    let base = |extra: &[&str]| -> Vec<String> {
        let mut args: Vec<String> = [
            "diff-tree",
            "-r",
            "-z",
            "-M",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        args.extend(extra.iter().map(|s| s.to_string()));
        args.push(from.to_string());
        args.push(to.to_string());
        if let Some(p) = path {
            args.push("--".to_string());
            args.push(p.to_string());
        }
        args
    };
    let raw = read_raw(&git.ok(failed, &base(&["--raw"]), None).await?.out);
    if raw.is_empty() {
        return Ok(Vec::new());
    }
    let counts = read_numstat(&git.ok(failed, &base(&["--numstat"]), None).await?.out);
    let mut files: Vec<FileDiff> = raw
        .iter()
        .map(|r| {
            let gitlink = r.old_mode == "160000" || r.new_mode == "160000";
            let c = counts.get(&r.path).copied().flatten();
            FileDiff {
                path: r.path.clone(),
                old_path: r.old_path.clone().filter(|_| r.status == 'R'),
                change: kind(r.status),
                added: c.map_or(0, |c| c.0),
                removed: c.map_or(0, |c| c.1),
                binary: gitlink || counts.get(&r.path).is_some_and(|c| c.is_none()),
                patch: None,
            }
        })
        .collect();
    if summary_only {
        return Ok(files);
    }
    let patches = patches(git, &base(&["-p"]), files.len()).await?;
    if patches.len() == files.len() {
        for (file, patch) in files.iter_mut().zip(patches) {
            if !file.binary {
                file.patch = patch;
            }
        }
    }
    Ok(files)
}

/// Runs `diff-tree -p` and splits what it prints at each `diff --git`, reading it as it
/// comes so a huge comparison is never held whole. A file's patch over [`PATCH_CAP`] (or
/// past [`PATCHES_TOTAL_CAP`] in all) is `None`.
async fn patches(
    git: &Git,
    args: &[String],
    expected: usize,
) -> Result<Vec<Option<String>>, ApiError> {
    let mut cmd = git.command(args);
    cmd.stderr(Stdio::null());
    let mut tree = git::spawn(&mut cmd)?;
    let Some(stdout) = tree.child.stdout.take() else {
        return Err(ApiError::internal("git could not be read."));
    };
    let read = async {
        let mut reader = BufReader::with_capacity(64 * 1024, stdout);
        let mut out: Vec<Option<Vec<u8>>> = Vec::new();
        let mut total = 0usize;
        let mut line = Vec::new();
        loop {
            line.clear();
            // A line is read whole only up to the cap; the rest of it is passed over.
            let n = (&mut reader)
                .take(PATCH_CAP as u64 + 1)
                .read_until(b'\n', &mut line)
                .await?;
            if n == 0 {
                break;
            }
            if line.starts_with(b"diff --git ") {
                if out.len() > expected {
                    break;
                }
                out.push(Some(Vec::new()));
            }
            // Lines of a patch already left out, or before the first file, are passed over.
            let too_big = match out.last() {
                Some(Some(current)) => {
                    current.len() + line.len() > PATCH_CAP || total + line.len() > PATCHES_TOTAL_CAP
                }
                _ => continue,
            };
            if let Some(last) = out.last_mut() {
                if too_big {
                    if let Some(dropped) = last.take() {
                        total -= dropped.len();
                    }
                } else if let Some(current) = last {
                    current.extend_from_slice(&line);
                    total += line.len();
                }
            }
        }
        Ok::<_, std::io::Error>(out)
    };
    let out = match tokio::time::timeout(git::LIMIT, read).await {
        Ok(Ok(out)) => out,
        Ok(Err(_)) => return Err(ApiError::internal("git's patch could not be read.")),
        Err(_) => {
            return Err(ApiError::internal(
                "git took too long to compare the saved points and was stopped.",
            ))
        }
    };
    let _ = tokio::time::timeout(git::LIMIT, tree.child.wait()).await;
    Ok(out
        .into_iter()
        .map(|p| p.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_raw_and_numstat() {
        let raw = read_raw(
            b":100644 100644 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb M\0src/a b.rs\0:000000 100644 0000000000000000000000000000000000000000 cccccccccccccccccccccccccccccccccccccccc A\0new.txt\0:100644 100644 dddddddddddddddddddddddddddddddddddddddd dddddddddddddddddddddddddddddddddddddddd R100\0old.txt\0moved.txt\0",
        );
        assert_eq!(raw.len(), 3);
        assert_eq!(raw[0].status, 'M');
        assert_eq!(raw[0].path, "src/a b.rs");
        assert_eq!(raw[1].status, 'A');
        assert_eq!(raw[2].path, "moved.txt");
        assert_eq!(raw[2].old_path.as_deref(), Some("old.txt"));
        let counts = read_numstat(
            b"3\t1\tsrc/a b.rs\x0010\t0\tnew.txt\0-\t-\tlogo.png\x000\t0\t\0old.txt\0moved.txt\0",
        );
        assert_eq!(counts["src/a b.rs"], Some((3, 1)));
        assert_eq!(counts["logo.png"], None);
        assert_eq!(counts["moved.txt"], Some((0, 0)));
    }
}
