//! Every write and every removal a restore makes in the person's folder, and the checks
//! in front of each. Nothing else in this crate writes or removes there.
//!
//! The promises, each tested in `src/tests/restore_safety.rs` and below:
//!
//! * One exact file at a time, named by a relative path that came from a tree of the store.
//!   Nothing is matched by pattern, nothing is removed recursively.
//! * The path's folder must be inside the workspace once links are followed
//!   ([`pp_rpc::paths::inside`]), and no folder between the workspace and the file may be a
//!   link (a symlink, or a junction on Windows): nothing is written or removed *through* a
//!   link, even one that points back inside.
//! * No part of the path may be `.git` (in any spelling the system reads as `.git`), and on
//!   Windows no part may be a device name (`CON`, `NUL`, ...).
//! * A link at the path itself is removed as a link: what it points to is never touched.
//! * A folder is removed only with the system's non-recursive removal, which fails unless it
//!   is empty, and never the workspace itself.
//! * A file is written to a new temporary file beside it (made with "create new", so it can
//!   never be a link already there), then renamed over the old one; if that fails the
//!   temporary file, and only it, is removed.

use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::stage::is_dot_git;

/// Why one file was not restored. Not shown alone; the file is listed in `not_restored`.
pub(crate) type Refused = String;

#[cfg(windows)]
const DEVICES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn plain_part(part: &str) -> bool {
    if part.is_empty() || part == "." || part == ".." || is_dot_git(part) {
        return false;
    }
    if part.contains(['/', '\\', ':', '\0']) {
        return false;
    }
    #[cfg(windows)]
    {
        let stem = part.split('.').next().unwrap_or("").trim_end();
        if DEVICES.iter().any(|d| d.eq_ignore_ascii_case(stem)) {
            return false;
        }
    }
    let mut comps = Path::new(part).components();
    matches!(
        (comps.next(), comps.next()),
        (Some(Component::Normal(_)), None)
    )
}

/// The full path of `rel` under `root`, after every check of the module's notes. The file
/// itself may be anything or nothing; its folders, where they exist, are real folders.
pub(crate) fn target(root: &Path, rel: &str) -> Result<PathBuf, Refused> {
    let parts: Vec<&str> = rel.split('/').collect();
    if parts.iter().any(|p| !plain_part(p)) {
        return Err(format!("{rel}: not a plain path inside the folder"));
    }
    let Some((leaf, folders)) = parts.split_last() else {
        return Err("an empty path".into());
    };
    // The folder is checked with links followed; the leaf is never followed.
    let folder_rel = folders.join("/");
    let folder = pp_rpc::paths::inside(root, &folder_rel).map_err(|e| e.message)?;
    let mut walk = root.to_path_buf();
    for part in folders {
        walk.push(part);
        match std::fs::symlink_metadata(&walk) {
            Ok(meta) if meta.file_type().is_symlink() => {
                return Err(format!("{rel}: a folder on the way is a link"));
            }
            Ok(meta) if !meta.is_dir() => {
                // A file where a folder should be: the caller may remove it first.
                return Ok(folder.join(leaf));
            }
            Ok(_) => {}
            Err(_) => break,
        }
    }
    Ok(folder.join(leaf))
}

/// Makes the missing folders of `rel` one at a time, each checked to be a real folder.
fn make_folders(root: &Path, rel: &str) -> Result<(), Refused> {
    let parts: Vec<&str> = rel.split('/').collect();
    let mut walk = root.to_path_buf();
    for part in &parts[..parts.len().saturating_sub(1)] {
        walk.push(part);
        match std::fs::symlink_metadata(&walk) {
            Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {}
            Ok(_) => {
                return Err(format!(
                    "{rel}: something that is not a folder is in the way"
                ))
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&walk).map_err(|e| format!("{rel}: {e}"))?;
            }
            Err(e) => return Err(format!("{rel}: {e}")),
        }
    }
    Ok(())
}

/// Removes the one file (or link, as a link) at `rel`. `Ok(false)` if nothing was there.
pub(crate) fn remove_file(root: &Path, rel: &str) -> Result<bool, Refused> {
    let path = target(root, rel)?;
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(format!("{rel}: {e}")),
    };
    if meta.file_type().is_symlink() {
        remove_link(&path).map_err(|e| format!("{rel}: {e}"))?;
    } else if meta.is_file() {
        std::fs::remove_file(&path).map_err(|e| format!("{rel}: {e}"))?;
    } else {
        return Err(format!("{rel}: it is a folder now"));
    }
    Ok(true)
}

/// Removes a link itself. On Windows a link to a folder (or a junction) is removed as a
/// folder entry, which removes the link and nothing it points to.
fn remove_link(path: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileTypeExt;
        if std::fs::symlink_metadata(path)?
            .file_type()
            .is_symlink_dir()
        {
            return std::fs::remove_dir(path);
        }
    }
    std::fs::remove_file(path)
}

/// Removes the folder `rel` if it is a real folder and empty. Never the workspace itself.
pub(crate) fn remove_empty_folder(root: &Path, rel: &str) -> bool {
    if rel.is_empty() {
        return false;
    }
    let Ok(path) = target(root, rel) else {
        return false;
    };
    match std::fs::symlink_metadata(&path) {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
            // Fails, and so leaves it, unless it is empty.
            std::fs::remove_dir(&path).is_ok()
        }
        _ => false,
    }
}

/// Clears the place of `rel` for a new file: a link there is removed as a link; a file is
/// left (the rename replaces it); a folder refuses.
fn clear_place(rel: &str, path: &Path) -> Result<(), Refused> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            remove_link(path).map_err(|e| format!("{rel}: {e}"))
        }
        Ok(meta) if meta.is_dir() => Err(format!("{rel}: a folder is in the way")),
        _ => Ok(()),
    }
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Writes `data` as the file `rel` (executable on Unix if asked).
pub(crate) fn write_file(
    root: &Path,
    rel: &str,
    data: &[u8],
    executable: bool,
) -> Result<(), Refused> {
    let path = target(root, rel)?;
    make_folders(root, rel)?;
    // Checked again now that the folders are made: none of them may have become a link.
    let path_again = target(root, rel)?;
    if path_again != path {
        return Err(format!(
            "{rel}: the folder changed while it was being restored"
        ));
    }
    let Some(folder) = path.parent() else {
        return Err(format!("{rel}: no folder"));
    };
    let n = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp = folder.join(format!(".pp-restore-{}-{n}.tmp", std::process::id()));
    let written = (|| -> std::io::Result<()> {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
        file.write_all(data)?;
        file.flush()?;
        drop(file);
        set_mode(&temp, &path, executable)
    })();
    if let Err(e) = written {
        // Only remove what this call made: a temp file that "create new" made, never one
        // that was already there.
        if !matches!(e.kind(), std::io::ErrorKind::AlreadyExists) {
            let _ = std::fs::remove_file(&temp);
        }
        return Err(format!("{rel}: {e}"));
    }
    let placed = clear_place(rel, &path)
        .and_then(|()| std::fs::rename(&temp, &path).map_err(|e| format!("{rel}: {e}")));
    if placed.is_err() {
        let _ = std::fs::remove_file(&temp);
    }
    placed
}

#[cfg(unix)]
fn set_mode(temp: &Path, old: &Path, executable: bool) -> std::io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let base = match std::fs::symlink_metadata(old) {
        Ok(meta) if meta.is_file() => meta.permissions().mode() & 0o7777 & !0o111,
        _ => 0o644,
    };
    let mode = if executable {
        base | ((base & 0o444) >> 2)
    } else {
        base
    };
    std::fs::set_permissions(temp, std::fs::Permissions::from_mode(mode))
}

#[cfg(not(unix))]
fn set_mode(_temp: &Path, _old: &Path, _executable: bool) -> std::io::Result<()> {
    Ok(())
}

/// Makes `rel` a link pointing at `link_to` (as git keeps it: forward slashes).
pub(crate) fn write_link(root: &Path, rel: &str, link_to: &[u8]) -> Result<(), Refused> {
    let path = target(root, rel)?;
    make_folders(root, rel)?;
    if target(root, rel)? != path {
        return Err(format!(
            "{rel}: the folder changed while it was being restored"
        ));
    }
    match std::fs::symlink_metadata(&path) {
        Ok(meta) if meta.file_type().is_symlink() => {
            remove_link(&path).map_err(|e| format!("{rel}: {e}"))?
        }
        Ok(meta) if meta.is_file() => {
            std::fs::remove_file(&path).map_err(|e| format!("{rel}: {e}"))?
        }
        Ok(_) => return Err(format!("{rel}: a folder is in the way")),
        Err(_) => {}
    }
    make_link(&path, link_to).map_err(|e| format!("{rel}: {e}"))
}

#[cfg(unix)]
fn make_link(path: &Path, link_to: &[u8]) -> std::io::Result<()> {
    use std::os::unix::ffi::OsStrExt;
    std::os::unix::fs::symlink(std::ffi::OsStr::from_bytes(link_to), path)
}

#[cfg(windows)]
fn make_link(path: &Path, link_to: &[u8]) -> std::io::Result<()> {
    let text = String::from_utf8_lossy(link_to).replace('/', "\\");
    let to = PathBuf::from(&text);
    let resolved = match path.parent() {
        Some(parent) if to.is_relative() => parent.join(&to),
        _ => to.clone(),
    };
    if resolved.is_dir() {
        std::os::windows::fs::symlink_dir(&to, path)
    } else {
        std::os::windows::fs::symlink_file(&to, path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_plain_parts_pass() {
        let root = tempfile::tempdir().unwrap();
        let root = root.path();
        assert!(target(root, "src/a.rs").is_ok());
        for bad in [
            "../x",
            "a/../../x",
            ".git/config",
            "sub/.GIT/HEAD",
            "/etc/passwd",
            "a//b",
            "a/./b",
            "C:/x",
            "a:b",
            "",
        ] {
            assert!(target(root, bad).is_err(), "{bad} was let through");
        }
        #[cfg(windows)]
        for bad in ["nul", "src/CON.txt", "com1", ".git.", "a\\b"] {
            assert!(target(root, bad).is_err(), "{bad} was let through");
        }
    }

    #[test]
    fn the_workspace_itself_is_never_removed() {
        let root = tempfile::tempdir().unwrap();
        assert!(!remove_empty_folder(root.path(), ""));
        assert!(root.path().exists());
    }

    #[test]
    fn a_full_folder_is_never_removed() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("d")).unwrap();
        std::fs::write(root.path().join("d").join("keep.txt"), "x").unwrap();
        assert!(!remove_empty_folder(root.path(), "d"));
        assert!(root.path().join("d").join("keep.txt").exists());
        std::fs::create_dir(root.path().join("e")).unwrap();
        assert!(remove_empty_folder(root.path(), "e"));
    }

    #[test]
    fn remove_file_refuses_a_folder() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("d")).unwrap();
        std::fs::write(root.path().join("d").join("keep.txt"), "x").unwrap();
        assert!(remove_file(root.path(), "d").is_err());
        assert!(root.path().join("d").join("keep.txt").exists());
    }
}
