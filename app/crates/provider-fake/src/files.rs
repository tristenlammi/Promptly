//! The only place the fake agent touches the disk: small files inside the session's folder.
//!
//! Nothing is written outside `cwd`: a path is relative, has no `..`, and every folder it
//! passes through, once resolved (symbolic links included), must lie inside `cwd`.

use std::path::{Component, Path, PathBuf};

use pp_protocol::common::{ChangeKind, FileDiff};

use crate::diff::unified_diff;

/// An edit that is worked out but not yet made: what would be written and what it looks like.
pub(crate) struct Planned {
    /// The path as shown to the person: relative, forward slashes.
    pub rel: String,
    pub abs: PathBuf,
    pub content: String,
    pub diff: FileDiff,
}

/// The biggest existing file the fake agent will edit.
const MAX_EDIT_BYTES: u64 = 256 * 1024;

/// Work out a path inside `cwd`: the cleaned relative form and the full path.
pub(crate) async fn safe_target(cwd: &Path, rel: &str) -> Result<(String, PathBuf), String> {
    let cleaned = rel.trim().replace('\\', "/");
    if cleaned.is_empty() {
        return Err("I wasn't given a file name.".into());
    }
    let as_path = Path::new(&cleaned);
    let mut parts: Vec<String> = Vec::new();
    for c in as_path.components() {
        match c {
            Component::Normal(p) => {
                let p = p.to_string_lossy().into_owned();
                if p.eq_ignore_ascii_case(".git") {
                    return Err("I won't touch the .git folder, so I left it alone.".into());
                }
                parts.push(p);
            }
            Component::CurDir => {}
            _ => {
                return Err(format!(
                    "I only write inside the project folder, so I left {cleaned} alone."
                ))
            }
        }
    }
    if parts.is_empty() || cleaned.starts_with('/') || cleaned.contains(':') {
        return Err(format!(
            "I only write inside the project folder, so I left {cleaned} alone."
        ));
    }
    let rel_clean = parts.join("/");
    let abs = parts.iter().fold(cwd.to_path_buf(), |p, part| p.join(part));

    let root = tokio::fs::canonicalize(cwd)
        .await
        .map_err(|_| "The project folder isn't there any more.".to_owned())?;
    // The deepest part of the path that exists must resolve to somewhere inside the folder.
    let mut probe = abs.clone();
    let resolved = loop {
        match tokio::fs::canonicalize(&probe).await {
            Ok(p) => break p,
            Err(_) => match probe.parent() {
                Some(parent) if parent.starts_with(cwd) || parent == cwd => {
                    probe = parent.to_path_buf()
                }
                _ => return Err("I couldn't work out where that file would go.".into()),
            },
        }
    };
    if !resolved.starts_with(&root) {
        return Err(format!(
            "I only write inside the project folder, so I left {rel_clean} alone."
        ));
    }
    if tokio::fs::metadata(&abs)
        .await
        .map(|m| m.is_dir())
        .unwrap_or(false)
    {
        return Err(format!("{rel_clean} is a folder, not a file."));
    }
    Ok((rel_clean, abs))
}

/// Plan writing a new file, or replacing one.
pub(crate) async fn plan_write(cwd: &Path, rel: &str, turn_no: u32) -> Result<Planned, String> {
    let (rel, abs) = safe_target(cwd, rel).await?;
    let old = read_existing(&abs, &rel).await?;
    let new = sample_content(&abs, turn_no);
    Ok(plan(rel, abs, old, new))
}

/// Plan an edit to a file: its first line is marked and a line is added at the end. A file
/// that does not exist yet is created instead.
pub(crate) async fn plan_edit(cwd: &Path, rel: &str, turn_no: u32) -> Result<Planned, String> {
    let (rel, abs) = safe_target(cwd, rel).await?;
    let old = read_existing(&abs, &rel).await?;
    let new = match &old {
        None => sample_content(&abs, turn_no),
        Some(text) => edited(text, turn_no),
    };
    Ok(plan(rel, abs, old, new))
}

fn plan(rel: String, abs: PathBuf, old: Option<String>, new: String) -> Planned {
    let diff = unified_diff(&rel, old.as_deref(), &new);
    Planned {
        diff: FileDiff {
            path: rel.clone(),
            old_path: None,
            change: if old.is_some() {
                ChangeKind::Modified
            } else {
                ChangeKind::Added
            },
            added: diff.added,
            removed: diff.removed,
            binary: false,
            patch: Some(diff.patch),
        },
        rel,
        abs,
        content: new,
    }
}

/// Make the planned change.
pub(crate) async fn apply(planned: &Planned) -> Result<(), String> {
    if let Some(parent) = planned.abs.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|_| format!("I couldn't make the folder for {}.", planned.rel))?;
    }
    tokio::fs::write(&planned.abs, planned.content.as_bytes())
        .await
        .map_err(|_| format!("I couldn't write {}.", planned.rel))
}

async fn read_existing(abs: &Path, rel: &str) -> Result<Option<String>, String> {
    let meta = match tokio::fs::metadata(abs).await {
        Ok(m) => m,
        Err(_) => return Ok(None),
    };
    if meta.len() > MAX_EDIT_BYTES {
        return Err(format!("{rel} is too big for me to change."));
    }
    match tokio::fs::read(abs).await {
        Ok(bytes) => String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| format!("{rel} isn't plain text, so I left it alone.")),
        Err(_) => Err(format!("I couldn't read {rel}.")),
    }
}

fn edited(text: &str, turn_no: u32) -> String {
    let mut out = String::with_capacity(text.len() + 64);
    match text.split_once('\n') {
        Some((first, rest)) => {
            out.push_str(first.trim_end_matches('\r'));
            out.push_str(" [edited]\n");
            out.push_str(rest);
        }
        None if text.is_empty() => {}
        None => {
            out.push_str(text);
            out.push_str(" [edited]\n");
        }
    }
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    out.push_str(&format!("Edited by the fake agent on turn {turn_no}.\n"));
    out
}

fn sample_content(abs: &Path, turn_no: u32) -> String {
    let ext = abs
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "md" => format!(
            "# Notes\n\nWritten by the fake agent on turn {turn_no}.\n\n- first point\n- second point\n"
        ),
        "rs" => format!(
            "fn main() {{\n    println!(\"Hello from the fake agent (turn {turn_no})\");\n}}\n"
        ),
        "py" => format!("print(\"Hello from the fake agent (turn {turn_no})\")\n"),
        "js" | "ts" => format!("console.log(\"Hello from the fake agent (turn {turn_no})\");\n"),
        "json" => format!("{{\n  \"written_by\": \"fake agent\",\n  \"turn\": {turn_no}\n}}\n"),
        _ => format!(
            "Written by the fake agent on turn {turn_no}.\nThis is the second line.\nAnd this is the third.\n"
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn paths_that_leave_the_folder_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        for bad in [
            "../x.txt",
            "a/../../x.txt",
            "/etc/x",
            "C:\\x.txt",
            "C:/x.txt",
            "..\\x.txt",
            "",
            "   ",
            ".git/config",
            "sub/.GIT/hooks/x",
        ] {
            assert!(
                safe_target(dir.path(), bad).await.is_err(),
                "{bad:?} was allowed"
            );
        }
        let (rel, abs) = safe_target(dir.path(), "./a\\b/c.txt").await.unwrap();
        assert_eq!(rel, "a/b/c.txt");
        assert!(abs.starts_with(dir.path()));
    }

    #[tokio::test]
    async fn a_folder_is_not_a_file() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        assert!(safe_target(dir.path(), "sub").await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_link_that_points_outside_is_refused() {
        let outside = tempfile::tempdir().unwrap();
        let dir = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.path().join("link")).unwrap();
        assert!(safe_target(dir.path(), "link/x.txt").await.is_err());
        std::fs::write(outside.path().join("f.txt"), "x").unwrap();
        std::os::unix::fs::symlink(outside.path().join("f.txt"), dir.path().join("f.txt")).unwrap();
        assert!(safe_target(dir.path(), "f.txt").await.is_err());
    }

    #[tokio::test]
    async fn a_new_file_is_planned_as_added_and_then_written() {
        let dir = tempfile::tempdir().unwrap();
        let p = plan_write(dir.path(), "src/hello.rs", 2).await.unwrap();
        assert_eq!(p.diff.change, ChangeKind::Added);
        assert_eq!(p.diff.path, "src/hello.rs");
        assert_eq!(p.diff.added, 3);
        assert!(!dir.path().join("src").exists(), "planning writes nothing");
        apply(&p).await.unwrap();
        assert_eq!(
            std::fs::read_to_string(dir.path().join("src/hello.rs")).unwrap(),
            p.content
        );
    }

    #[tokio::test]
    async fn an_edit_changes_the_first_line_and_adds_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "title\nbody\n").unwrap();
        let p = plan_edit(dir.path(), "a.txt", 3).await.unwrap();
        assert_eq!(p.diff.change, ChangeKind::Modified);
        assert_eq!((p.diff.added, p.diff.removed), (2, 1));
        assert_eq!(
            p.content,
            "title [edited]\nbody\nEdited by the fake agent on turn 3.\n"
        );
    }

    #[tokio::test]
    async fn editing_a_missing_file_creates_it() {
        let dir = tempfile::tempdir().unwrap();
        let p = plan_edit(dir.path(), "new.md", 1).await.unwrap();
        assert_eq!(p.diff.change, ChangeKind::Added);
    }

    #[tokio::test]
    async fn a_file_that_is_not_text_is_left_alone() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("b.bin"), [0xff, 0xfe, 0x00]).unwrap();
        assert!(plan_edit(dir.path(), "b.bin", 1).await.is_err());
        assert!(plan_write(dir.path(), "b.bin", 1).await.is_err());
    }
}
