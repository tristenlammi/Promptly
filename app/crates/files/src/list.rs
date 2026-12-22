//! `files.list`: one level of a folder.

use std::path::Path;

use pp_protocol::api::files::{FileEntry, FilesListParams, FilesListResult};
use pp_protocol::ApiError;
use pp_rpc::paths;

use crate::rules::Rules;
use crate::walk::is_temp_name;
use crate::{blocking, io_error, State};

/// At most this many entries of one folder are sent.
pub const MAX_ENTRIES: usize = 5_000;

pub async fn handle(state: &State, params: FilesListParams) -> Result<FilesListResult, ApiError> {
    let root = state.root(&params.workspace).await?;
    blocking(move || list(&root, &params.path)).await
}

pub fn list(root: &Path, rel: &str) -> Result<FilesListResult, ApiError> {
    let dir = paths::inside(root, rel)?;
    let rel_dir = paths::relative(root, &dir).unwrap_or_default();
    let meta = std::fs::metadata(&dir).map_err(|e| io_error(&e, "open that folder"))?;
    if !meta.is_dir() {
        return Err(ApiError::invalid("That is a file, not a folder."));
    }
    let reader = std::fs::read_dir(&dir).map_err(|e| io_error(&e, "open that folder"))?;
    let mut rules = Rules::new(root);
    let dir_ignored = !rel_dir.is_empty() && rules.is_ignored(&rel_dir, true);

    let mut entries = Vec::new();
    let mut truncated = false;
    for item in reader {
        let Ok(item) = item else { continue };
        let name = item.file_name().to_string_lossy().into_owned();
        if name == ".git" || is_temp_name(&name) {
            continue;
        }
        if entries.len() >= MAX_ENTRIES {
            truncated = true;
            break;
        }
        let path = if rel_dir.is_empty() {
            name.clone()
        } else {
            format!("{rel_dir}/{name}")
        };
        let (is_dir, size) = describe(root, &item.path());
        let ignored = dir_ignored || rules.is_ignored(&path, is_dir);
        entries.push(FileEntry {
            name,
            path,
            is_dir,
            size,
            ignored,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(FilesListResult {
        entries,
        truncated: truncated.then_some(true),
    })
}

/// Whether it is a folder, and its size if it is a file. A link is a folder only when it
/// points at a folder inside the workspace; anything else about a link is "a file", and it
/// is never followed out of the workspace.
fn describe(root: &Path, path: &Path) -> (bool, Option<u64>) {
    let Ok(link_meta) = std::fs::symlink_metadata(path) else {
        return (false, None);
    };
    if link_meta.file_type().is_symlink() {
        let inside = paths::inside(root, &paths::relative(root, path).unwrap_or_default()).is_ok();
        return match std::fs::metadata(path) {
            Ok(m) if inside && m.is_dir() => (true, None),
            Ok(m) if inside => (false, Some(m.len())),
            _ => (false, None),
        };
    }
    if link_meta.is_dir() {
        (true, None)
    } else {
        (false, Some(link_meta.len()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesList;
    use serde_json::json;

    #[tokio::test]
    async fn folders_first_then_names_without_case() {
        let h = Harness::new();
        h.file("b.txt", "");
        h.file("A.txt", "x");
        h.file("a_lower.txt", "");
        h.file("Zdir/inner.txt", "");
        h.dir("adir");
        h.dir(".git");
        let r = h.call::<FilesList>(json!({"path": ""})).await.unwrap();
        let names: Vec<_> = r.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, ["adir", "Zdir", "A.txt", "a_lower.txt", "b.txt"]);
        assert!(r.entries[0].is_dir && r.entries[0].size.is_none());
        assert_eq!(r.entries[2].size, Some(1));
        assert!(r.truncated.is_none());
    }

    #[tokio::test]
    async fn nested_listing_has_relative_paths() {
        let h = Harness::new();
        h.file("src/lib.rs", "fn x() {}");
        let r = h.call::<FilesList>(json!({"path": "src"})).await.unwrap();
        assert_eq!(r.entries[0].path, "src/lib.rs");
    }

    #[tokio::test]
    async fn ignore_flags_follow_gitignore_files() {
        let h = Harness::new();
        h.dir(".git/info");
        h.file(".git/info/exclude", "excluded.txt\n");
        h.file(".gitignore", "node_modules/\n*.log\n!keep.log\n");
        h.file("node_modules/pkg/index.js", "");
        h.file("a.log", "");
        h.file("keep.log", "");
        h.file("excluded.txt", "");
        h.file("plain.txt", "");
        h.file("sub/.gitignore", "local.txt\n");
        h.file("sub/local.txt", "");
        h.file("sub/other.txt", "");
        let flag =
            |r: &FilesListResult, n: &str| r.entries.iter().find(|e| e.name == n).unwrap().ignored;
        let top = h.call::<FilesList>(json!({"path": ""})).await.unwrap();
        assert!(flag(&top, "node_modules"));
        assert!(flag(&top, "a.log"));
        assert!(!flag(&top, "keep.log"));
        assert!(flag(&top, "excluded.txt"));
        assert!(!flag(&top, "plain.txt"));
        assert!(!flag(&top, "sub"));
        assert!(top.entries.iter().all(|e| e.name != ".git"));
        let sub = h.call::<FilesList>(json!({"path": "sub"})).await.unwrap();
        assert!(flag(&sub, "local.txt"));
        assert!(!flag(&sub, "other.txt"));
        // Inside an ignored folder everything is ignored.
        let inner = h
            .call::<FilesList>(json!({"path": "node_modules/pkg"}))
            .await
            .unwrap();
        assert!(inner.entries.iter().all(|e| e.ignored));
    }

    #[tokio::test]
    async fn cuts_at_the_limit_and_says_so() {
        let h = Harness::new();
        for i in 0..(MAX_ENTRIES + 3) {
            std::fs::write(h.root().join(format!("f{i}.txt")), "").unwrap();
        }
        let r = h.call::<FilesList>(json!({"path": ""})).await.unwrap();
        assert_eq!(r.entries.len(), MAX_ENTRIES);
        assert_eq!(r.truncated, Some(true));
    }

    #[tokio::test]
    async fn refuses_paths_that_leave_and_files() {
        let h = Harness::new();
        h.file("a.txt", "");
        for bad in ["..", "../x", "/", "C:/", "a/../.."] {
            assert!(
                h.call::<FilesList>(json!({"path": bad})).await.is_err(),
                "{bad}"
            );
        }
        assert!(h.call::<FilesList>(json!({"path": "a.txt"})).await.is_err());
        assert!(h
            .call::<FilesList>(json!({"path": "missing"}))
            .await
            .is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn links_are_not_followed_out() {
        let h = Harness::new();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "s").unwrap();
        std::os::unix::fs::symlink(outside.path(), h.root().join("out")).unwrap();
        h.dir("real");
        std::os::unix::fs::symlink(h.root().join("real"), h.root().join("inner")).unwrap();
        let top = h.call::<FilesList>(json!({"path": ""})).await.unwrap();
        let out = top.entries.iter().find(|e| e.name == "out").unwrap();
        assert!(!out.is_dir);
        let inner = top.entries.iter().find(|e| e.name == "inner").unwrap();
        assert!(inner.is_dir);
        assert!(h.call::<FilesList>(json!({"path": "out"})).await.is_err());
    }
}
