//! Joining a relative path from the UI to a workspace, safely.
//!
//! Every area that takes a path uses [`inside`]. Nothing else in the app builds a path out
//! of something that came over the socket.

use std::path::{Component, Path, PathBuf};

use pp_protocol::ApiError;

fn refused(why: &str) -> ApiError {
    ApiError::invalid(format!("That path can't be used: {why}."))
}

/// `root` joined with `relative`, or a refusal.
///
/// `relative` uses forward slashes (backslashes are taken as slashes too); `""` is the root
/// itself. Refused: an absolute path, a drive or a share, `..`, a NUL, and anything that
/// would land outside `root` once links are followed (the deepest part that exists is
/// resolved and must still be under `root`). The file itself need not exist.
pub fn inside(root: &Path, relative: &str) -> Result<PathBuf, ApiError> {
    if relative.contains('\0') {
        return Err(refused("it has a NUL in it"));
    }
    let cleaned = relative.replace('\\', "/");
    if cleaned.starts_with('/') {
        return Err(refused("it is not relative to the project"));
    }
    let mut joined = root.to_path_buf();
    for part in cleaned.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(refused("it leaves the project"));
        }
        if part.contains(':') {
            return Err(refused("it names a drive or a stream"));
        }
        // One name, nothing the system reads as more than that.
        let mut comps = Path::new(part).components();
        match (comps.next(), comps.next()) {
            (Some(Component::Normal(_)), None) => joined.push(part),
            _ => return Err(refused("it is not a plain name")),
        }
    }
    let root_real = root
        .canonicalize()
        .map_err(|_| ApiError::not_found("That project's folder isn't there any more."))?;
    // Resolve the deepest ancestor that exists, so a link part-way down is followed.
    let mut probe = joined.as_path();
    let real = loop {
        match probe.canonicalize() {
            Ok(real) => break real,
            Err(_) => match probe.parent() {
                Some(parent) => probe = parent,
                None => return Err(refused("it could not be checked")),
            },
        }
    };
    if !real.starts_with(&root_real) {
        return Err(refused("it leads outside the project"));
    }
    Ok(joined)
}

/// The path of `path` relative to `root`, with forward slashes. `None` if it is not under it.
pub fn relative(root: &Path, path: &Path) -> Option<String> {
    let rest = path.strip_prefix(root).ok()?;
    Some(
        rest.components()
            .map(|c| c.as_os_str().to_string_lossy())
            .collect::<Vec<_>>()
            .join("/"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("pp-rpc-paths-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).unwrap();
        dir
    }

    #[test]
    fn joins_plain_paths() {
        let root = scratch("plain");
        assert_eq!(inside(&root, "").unwrap(), root);
        assert_eq!(
            inside(&root, "src/new.rs").unwrap(),
            root.join("src").join("new.rs")
        );
        assert_eq!(
            inside(&root, "src\\a.rs").unwrap(),
            root.join("src").join("a.rs")
        );
        assert_eq!(
            relative(&root, &root.join("src").join("a.rs")).unwrap(),
            "src/a.rs"
        );
    }

    #[test]
    fn refuses_what_leaves() {
        let root = scratch("leaves");
        for bad in [
            "../x",
            "src/../../x",
            "/etc/passwd",
            "C:/Windows",
            "C:x",
            "src/a.rs:stream",
            "\\\\server\\share",
            "a\0b",
        ] {
            assert!(inside(&root, bad).is_err(), "{bad} was let through");
        }
    }

    #[cfg(unix)]
    #[test]
    fn refuses_a_link_that_points_outside() {
        let root = scratch("link");
        let outside = scratch("link-outside");
        std::os::unix::fs::symlink(&outside, root.join("out")).unwrap();
        assert!(inside(&root, "out/secret").is_err());
    }
}
