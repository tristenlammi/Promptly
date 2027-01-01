//! A Mac has a `/usr/bin/git` that is not git: until Apple's developer tools are installed, it
//! opens a window that offers them, every time anything runs it. The app looks at a project's git
//! every few seconds.

use std::ffi::OsStr;
use std::path::Path;

/// Whether running `git` would run git, as far as can be told without trying.
pub fn is_there() -> bool {
    first_is_real(std::env::var_os("PATH").as_deref(), tools())
}

/// Apple's developer tools, of either kind.
fn tools() -> bool {
    [
        "/Library/Developer/CommandLineTools/usr/bin/git",
        "/Applications/Xcode.app/Contents/Developer/usr/bin/git",
        // Where `xcode-select` was told that they are.
        "/var/db/xcode_select_link/usr/bin/git",
    ]
    .iter()
    .any(|p| Path::new(p).exists())
}

/// `tools`: whether what `/usr/bin/git` stands for is there.
fn first_is_real(path: Option<&OsStr>, tools: bool) -> bool {
    let first = path
        .into_iter()
        .flat_map(std::env::split_paths)
        .find(|dir| dir.join("git").is_file());
    // None at all is found out by running it.
    tools || first.is_none_or(|dir| dir != Path::new("/usr/bin"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_apples_stand_in_needs_the_tools() {
        let own = tempfile::tempdir().unwrap();
        std::fs::write(own.path().join("git"), "").unwrap();
        let both = std::env::join_paths([own.path(), Path::new("/usr/bin")]).unwrap();
        assert!(first_is_real(Some(&both), false));
        assert!(!first_is_real(Some(OsStr::new("/usr/bin:/bin")), false));
        assert!(first_is_real(Some(OsStr::new("/usr/bin:/bin")), true));
        // The build machine has them.
        assert!(is_there());
    }
}
