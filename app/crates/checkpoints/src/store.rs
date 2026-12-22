//! Where a workspace's saved points are kept, making that place, and throwing it away.
//!
//! One store per workspace: `<root>/<key>.git`, a bare git repository of this crate's own,
//! where `<key>` is a hash of the workspace's real path. Beside git's own files it holds a
//! marker (`pp-checkpoints-store`, naming the workspace), the private index, an empty file
//! for git to read as its configuration, an empty hooks folder and an empty home folder.
//! [`forget`] removes a store only when all of that checks out.

use std::path::{Component, Path, PathBuf};

use pp_protocol::ApiError;

use crate::git::{self, Git};

/// The marker file that says a folder is a store this crate made.
pub(crate) const MARKER: &str = "pp-checkpoints-store";
const MARKER_HEAD: &str = "pp-checkpoints store\n";
/// The one branch saved points are on.
pub(crate) const BRANCH: &str = "refs/heads/saved-points";
/// The most of the project's own `.git/info/exclude` that is read.
const EXCLUDE_CAP: u64 = 1024 * 1024;

/// The workspace's real path, in the form git is handed (no `\\?\` prefix on Windows).
/// Refused: a folder that is not there, a drive or filesystem root, and a folder that holds
/// the stores or is inside them.
pub(crate) fn workspace(root: &Path, given: &Path) -> Result<PathBuf, ApiError> {
    let real = given
        .canonicalize()
        .map_err(|_| ApiError::not_found("That project's folder isn't there any more."))?;
    if !real.is_dir() {
        return Err(ApiError::invalid(
            "Saved points can only be kept for a folder.",
        ));
    }
    let real = plain(real);
    if real.parent().is_none() {
        return Err(ApiError::invalid(
            "Saved points can't be kept for a whole drive. Open a project folder instead.",
        ));
    }
    let root_real = real_or_lexical(root);
    if root_real.starts_with(&real) || real.starts_with(&root_real) {
        return Err(ApiError::invalid(
            "That folder holds the app's own data, so saved points can't be kept for it.",
        ));
    }
    Ok(real)
}

/// The real path of something that may no longer be there: the deepest part that exists,
/// resolved, with the rest put back on. What `forget` uses for a folder already deleted.
pub(crate) fn real_or_lexical(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut probe = path.to_path_buf();
    loop {
        if let Ok(real) = probe.canonicalize() {
            let mut out = plain(real);
            for part in rest.iter().rev() {
                out.push(part);
            }
            return out;
        }
        match (probe.file_name().map(|n| n.to_os_string()), probe.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name);
                probe = parent.to_path_buf();
            }
            _ => return path.to_path_buf(),
        }
    }
}

/// `\\?\C:\x` as `C:\x` and `\\?\UNC\s\x` as `\\s\x`, which every program reads; any other
/// path as it is. The standard library adds the prefix back by itself for a long path.
pub(crate) fn plain(path: PathBuf) -> PathBuf {
    #[cfg(windows)]
    {
        let text = path.to_string_lossy();
        if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = text.strip_prefix(r"\\?\") {
            let b = rest.as_bytes();
            if b.len() >= 2 && b[0].is_ascii_alphabetic() && b[1] == b':' {
                return PathBuf::from(rest);
            }
        }
    }
    path
}

/// The store of the workspace at `real` (already resolved).
pub(crate) fn store_dir(root: &Path, real: &Path) -> PathBuf {
    use sha1::{Digest, Sha1};
    let text = real.to_string_lossy();
    // Windows paths are the same path whatever their case.
    let text = if cfg!(windows) {
        text.to_lowercase()
    } else {
        text.into_owned()
    };
    let digest = Sha1::digest(text.as_bytes());
    let key: String = digest.iter().take(16).map(|b| format!("{b:02x}")).collect();
    root.join(format!("{key}.git"))
}

fn marker_text(real: &Path) -> String {
    format!("{MARKER_HEAD}workspace: {}\n", real.display())
}

/// Whether `path` is a real directory: there, a directory, and not a link or any other
/// redirection (a junction or mount point on Windows).
pub(crate) fn real_dir(path: &Path) -> bool {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => meta.is_dir() && !meta.file_type().is_symlink() && !is_reparse(&meta),
        Err(_) => false,
    }
}

#[cfg(windows)]
pub(crate) fn is_reparse(meta: &std::fs::Metadata) -> bool {
    use std::os::windows::fs::MetadataExt;
    const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
    meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
}

#[cfg(not(windows))]
pub(crate) fn is_reparse(_meta: &std::fs::Metadata) -> bool {
    false
}

/// Makes the store of a workspace if it is not there yet, and checks it is ours if it is.
/// Every file it makes is one exact path inside the store.
pub(crate) async fn ensure(root: &Path, real: &Path) -> Result<Git, ApiError> {
    let dir = store_dir(root, real);
    let git = Git::new(dir.clone(), real.to_path_buf());
    let root = root.to_path_buf();
    let real_owned = real.to_path_buf();
    let fresh = {
        let git = git.clone();
        tokio::task::spawn_blocking(move || prepare(&root, &dir, &real_owned, &git))
            .await
            .map_err(|_| ApiError::internal("Preparing the saved points stopped unexpectedly."))??
    };
    if fresh {
        git.init().await?;
    }
    // Every time: what keeps filters and line endings out must be there before git reads
    // anything of the workspace.
    let store = git.store.clone();
    tokio::task::spawn_blocking(move || write_attributes(&store))
        .await
        .map_err(|_| ApiError::internal("Preparing the saved points stopped unexpectedly."))??;
    Ok(git)
}

fn io_refused(what: &str, e: std::io::Error) -> ApiError {
    ApiError::internal(format!(
        "The saved points could not be set up: {what} ({e})."
    ))
}

/// The blocking part of [`ensure`]. True when git still has to make its repository here.
fn prepare(root: &Path, dir: &Path, real: &Path, git: &Git) -> Result<bool, ApiError> {
    std::fs::create_dir_all(root).map_err(|e| io_refused("its folder can't be made", e))?;
    if !real_dir(root) {
        return Err(ApiError::internal(
            "The saved points folder is a link or not a folder, so it is not used.",
        ));
    }
    let marker = dir.join(MARKER);
    match std::fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            std::fs::create_dir(dir).map_err(|e| io_refused("its folder can't be made", e))?;
            std::fs::write(&marker, marker_text(real))
                .map_err(|e| io_refused("its marker can't be written", e))?;
        }
        Err(e) => return Err(io_refused("its folder can't be read", e)),
        Ok(_) => {
            if !real_dir(dir) || !marker_ok(&marker, Some(real)) {
                return Err(ApiError::internal(
                    "There is something in the place of this folder's saved points that the app \
                     did not make, so it is left alone and no saved point was taken.",
                ));
            }
        }
    }
    for sub in [git.hooks_dir(), git.home_dir()] {
        match std::fs::create_dir(&sub) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(io_refused("a folder in it can't be made", e)),
        }
    }
    if !git.empty_file().exists() {
        std::fs::write(git.empty_file(), b"").map_err(|e| io_refused("a file can't be made", e))?;
    }
    Ok(!dir.join("HEAD").exists() || !dir.join("objects").exists())
}

fn write_attributes(store: &Path) -> Result<(), ApiError> {
    let info = store.join("info");
    match std::fs::create_dir(&info) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io_refused("a folder in it can't be made", e)),
    }
    let path = info.join("attributes");
    if std::fs::read(&path).ok().as_deref() == Some(git::ATTRIBUTES.as_bytes()) {
        return Ok(());
    }
    std::fs::write(path, git::ATTRIBUTES)
        .map_err(|e| io_refused("a file in it can't be written", e))
}

/// Whether the marker is there, a plain file, ours, and (if `real` is given) for this
/// workspace.
fn marker_ok(marker: &Path, real: Option<&Path>) -> bool {
    let Ok(meta) = std::fs::symlink_metadata(marker) else {
        return false;
    };
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len() > 64 * 1024 {
        return false;
    }
    let Ok(text) = std::fs::read_to_string(marker) else {
        return false;
    };
    let text = text.replace("\r\n", "\n");
    match real {
        Some(real) => text == marker_text(real),
        None => text.starts_with(MARKER_HEAD),
    }
}

/// Writes the store's `info/exclude`: the project's own private ignore list
/// (`.git/info/exclude`, or the main repository's for a git worktree), which git would not
/// see by itself because the store is the git directory. Read without following a link at
/// the `.git` itself, never written.
pub(crate) fn write_project_exclude(git: &Git) -> Result<(), ApiError> {
    let text = project_exclude(&git.work);
    let info = git.store.join("info");
    match std::fs::create_dir(&info) {
        Ok(()) => {}
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(io_refused("a folder in it can't be made", e)),
    }
    // Written only when it changed, so git's view of it stays as cached as it can.
    let path = info.join("exclude");
    if std::fs::read(&path).ok().as_deref() == Some(text.as_slice()) {
        return Ok(());
    }
    std::fs::write(&path, &text).map_err(|e| io_refused("a file in it can't be written", e))
}

fn project_exclude(work: &Path) -> Vec<u8> {
    let dot_git = work.join(".git");
    let Ok(meta) = std::fs::symlink_metadata(&dot_git) else {
        return Vec::new();
    };
    let git_dir = if meta.is_dir() && !meta.file_type().is_symlink() {
        dot_git
    } else if meta.is_file() {
        // A worktree: `.git` is a file naming its git directory, whose `commondir` names
        // the main one, where `info/exclude` lives.
        let Some(dir) = read_small(&dot_git)
            .and_then(|t| String::from_utf8(t).ok())
            .and_then(|t| t.lines().next().map(str::to_string))
            .and_then(|l| l.strip_prefix("gitdir:").map(|p| p.trim().to_string()))
        else {
            return Vec::new();
        };
        let dir = work.join(dir);
        match read_small(&dir.join("commondir"))
            .and_then(|t| String::from_utf8(t).ok())
            .map(|t| t.trim().to_string())
        {
            Some(common) if !common.is_empty() => dir.join(common),
            _ => dir,
        }
    } else {
        return Vec::new();
    };
    read_small(&git_dir.join("info").join("exclude")).unwrap_or_default()
}

fn read_small(path: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > EXCLUDE_CAP {
        return None;
    }
    std::fs::read(path).ok()
}

/// Removes the store at `dir`: the one recursive removal in this crate. Refused unless `dir`
/// is directly inside `root`, is named like a store, is a real directory (not a link, not a
/// junction), and holds this crate's marker as a plain file. `root` itself must be a real
/// directory too.
pub(crate) fn forget(root: &Path, dir: &Path) -> Result<bool, ApiError> {
    let refuse = || {
        ApiError::internal(
            "The saved points folder didn't look like one the app made, so nothing was removed.",
        )
    };
    match std::fs::symlink_metadata(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => return Err(refuse()),
        Ok(_) => {}
    }
    if dir.parent() != Some(root) || !real_dir(root) {
        return Err(refuse());
    }
    let name_ok = dir
        .file_name()
        .and_then(|n| n.to_str())
        .and_then(|n| n.strip_suffix(".git"))
        .is_some_and(|k| k.len() == 32 && k.bytes().all(|b| b.is_ascii_hexdigit()));
    let parts_ok = dir
        .components()
        .all(|c| !matches!(c, Component::ParentDir | Component::CurDir));
    if !name_ok || !parts_ok || !real_dir(dir) || !marker_ok(&dir.join(MARKER), None) {
        return Err(refuse());
    }
    // The standard library's removal does not follow links inside the folder.
    std::fs::remove_dir_all(dir).map_err(|e| {
        ApiError::conflict(format!(
            "Some saved points could not be removed ({e}). Close any program using them and try again."
        ))
    })?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_windows_path_is_handed_on_plain() {
        #[cfg(windows)]
        {
            assert_eq!(
                plain(PathBuf::from(r"\\?\C:\work\x")),
                PathBuf::from(r"C:\work\x")
            );
            assert_eq!(
                plain(PathBuf::from(r"\\?\UNC\srv\share\x")),
                PathBuf::from(r"\\srv\share\x")
            );
        }
        assert_eq!(plain(PathBuf::from("rel/x")), PathBuf::from("rel/x"));
    }

    #[test]
    fn a_store_is_named_by_its_workspace() {
        let root = Path::new("data");
        let a = store_dir(root, Path::new("/w/one"));
        assert_eq!(a, store_dir(root, Path::new("/w/one")));
        assert_ne!(a, store_dir(root, Path::new("/w/two")));
        assert_eq!(a.parent(), Some(root));
    }
}
