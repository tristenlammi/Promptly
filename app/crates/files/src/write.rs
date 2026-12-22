//! `files.write`: replace a file's text safely.

use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use pp_protocol::api::files::FilesWriteParams;
use pp_protocol::{ApiError, Empty};
use pp_rpc::paths;

use crate::{blocking, io_error, State};

/// The most text one write takes.
pub const MAX_WRITE: usize = 10 * 1024 * 1024;

static COUNTER: AtomicU64 = AtomicU64::new(0);

pub async fn handle(state: &State, params: FilesWriteParams) -> Result<Empty, ApiError> {
    let root = state.root(&params.workspace).await?;
    blocking(move || write(&root, &params.path, &params.text).map(|_| Empty {})).await
}

fn is_git(name: &std::ffi::OsStr) -> bool {
    name.to_string_lossy().eq_ignore_ascii_case(".git")
}

/// Does `path`, with links resolved as far as it exists, have a `.git` part below `root`?
fn goes_into_git(root: &Path, path: &Path) -> bool {
    let mut existing = path;
    let mut tail: Vec<&std::ffi::OsStr> = Vec::new();
    let real = loop {
        match existing.canonicalize() {
            Ok(real) => break real,
            Err(_) => match (existing.parent(), existing.file_name()) {
                (Some(parent), Some(name)) => {
                    tail.push(name);
                    existing = parent;
                }
                _ => return false,
            },
        }
    };
    let root_real = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let below = real.strip_prefix(&root_real).unwrap_or(&real);
    below
        .components()
        .filter_map(|c| match c {
            Component::Normal(n) => Some(n),
            _ => None,
        })
        .chain(tail)
        .any(is_git)
}

pub fn write(root: &Path, rel: &str, text: &str) -> Result<PathBuf, ApiError> {
    if text.len() > MAX_WRITE {
        return Err(ApiError::invalid(
            "That is more than 10 MB of text, which is too much to save from here.",
        ));
    }
    let path = paths::inside(root, rel)?;
    if path == root || rel.trim_matches(['/', '\\']).is_empty() {
        return Err(ApiError::invalid("That is a folder, not a file."));
    }
    if goes_into_git(root, &path) {
        return Err(ApiError::invalid(
            "The .git folder belongs to git, so files in it can't be saved from here.",
        ));
    }
    match std::fs::symlink_metadata(&path) {
        Ok(m) if m.file_type().is_symlink() => {
            return Err(ApiError::invalid(
                "That is a link to another file. Open the file it points to and save that instead.",
            ));
        }
        Ok(m) if m.is_dir() => return Err(ApiError::invalid("That is a folder, not a file.")),
        Ok(_) | Err(_) => {}
    }
    let parent = path
        .parent()
        .ok_or_else(|| ApiError::invalid("That path has no folder to save in."))?;
    std::fs::create_dir_all(parent).map_err(|e| io_error(&e, "create the folder"))?;
    // Re-check after creating: the folders now exist, so links among them are resolved.
    paths::inside(root, rel)?;

    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let tmp = parent.join(format!(
        ".{name}.{}.{}.pp-tmp",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let result = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
        drop(file);
        if let Ok(existing) = std::fs::metadata(&path) {
            // Keep the file's permissions (for example an executable script).
            let _ = std::fs::set_permissions(&tmp, existing.permissions());
        }
        std::fs::rename(&tmp, &path)
    })();
    if let Err(e) = result {
        // Only the temporary file this call made, by its exact name.
        let _ = std::fs::remove_file(&tmp);
        return Err(io_error(&e, "save that file"));
    }
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesWrite;
    use serde_json::json;

    async fn put(h: &Harness, p: &str, t: &str) -> Result<Empty, ApiError> {
        h.call::<FilesWrite>(json!({"path": p, "text": t})).await
    }

    fn leftovers(h: &Harness, rel: &str) -> usize {
        std::fs::read_dir(h.root().join(rel))
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .file_name()
                    .to_string_lossy()
                    .ends_with(".pp-tmp")
            })
            .count()
    }

    #[tokio::test]
    async fn replaces_and_leaves_no_temporary_file() {
        let h = Harness::new();
        h.file("a.txt", "old");
        put(&h, "a.txt", "new \u{3bb}\r\n").await.unwrap();
        assert_eq!(
            std::fs::read_to_string(h.root().join("a.txt")).unwrap(),
            "new \u{3bb}\r\n"
        );
        assert_eq!(leftovers(&h, ""), 0);
    }

    #[tokio::test]
    async fn creates_missing_folders() {
        let h = Harness::new();
        put(&h, "x/y/z/new.txt", "hi").await.unwrap();
        assert_eq!(
            std::fs::read_to_string(h.root().join("x/y/z/new.txt")).unwrap(),
            "hi"
        );
        assert_eq!(leftovers(&h, "x/y/z"), 0);
    }

    #[tokio::test]
    async fn a_failed_write_keeps_the_old_file() {
        let h = Harness::new();
        h.file("a.txt", "old");
        // Too large: refused before anything is touched.
        let big = "x".repeat(MAX_WRITE + 1);
        assert!(put(&h, "a.txt", &big).await.is_err());
        assert_eq!(
            std::fs::read_to_string(h.root().join("a.txt")).unwrap(),
            "old"
        );
        assert!(put(&h, "a.txt", &"x".repeat(MAX_WRITE)).await.is_ok());
        assert_eq!(leftovers(&h, ""), 0);
    }

    #[tokio::test]
    async fn refuses_git_directories_and_the_root() {
        let h = Harness::new();
        h.dir("sub");
        h.dir(".git");
        for bad in [
            ".git/config",
            ".git/hooks/pre-commit",
            "sub/.git/x",
            ".GIT/x",
            "sub",
            "",
            ".git",
        ] {
            assert!(put(&h, bad, "x").await.is_err(), "{bad}");
        }
        assert!(!h.root().join(".git/config").exists());
        // A name that merely contains ".git" is fine.
        put(&h, ".gitignore", "x").await.unwrap();
        put(&h, "sub/a.git", "x").await.unwrap();
    }

    #[tokio::test]
    async fn refuses_to_leave_the_workspace() {
        let h = Harness::new();
        for bad in [
            "../x.txt",
            "a/../../x.txt",
            "/tmp/x.txt",
            "C:/x.txt",
            "C:\\x.txt",
        ] {
            assert!(put(&h, bad, "x").await.is_err(), "{bad}");
        }
        assert!(!h.root().parent().unwrap().join("x.txt").exists());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_links_and_what_they_lead_to() {
        let h = Harness::new();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("t"), "keep").unwrap();
        std::os::unix::fs::symlink(outside.path().join("t"), h.root().join("l")).unwrap();
        std::os::unix::fs::symlink(outside.path(), h.root().join("d")).unwrap();
        h.file("real.txt", "r");
        std::os::unix::fs::symlink(h.root().join("real.txt"), h.root().join("inner")).unwrap();
        h.dir(".git");
        std::os::unix::fs::symlink(h.root().join(".git"), h.root().join("g")).unwrap();
        for bad in ["l", "d/new.txt", "inner", "g/config"] {
            assert!(put(&h, bad, "x").await.is_err(), "{bad}");
        }
        assert_eq!(
            std::fs::read_to_string(outside.path().join("t")).unwrap(),
            "keep"
        );
        assert_eq!(
            std::fs::read_to_string(h.root().join("real.txt")).unwrap(),
            "r"
        );
    }
}
