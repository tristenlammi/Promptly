//! Where the app keeps its data: the same folder `pp-engine` uses by default, so the app and
//! the windowless engine share one database.
//!
//! `%LOCALAPPDATA%` on Windows, `$XDG_DATA_HOME` or `~/.local/share` on Linux,
//! `~/Library/Application Support` on macOS, each with `PromptlyProjects` added
//! (the app's name before it was one with Promptly's; the folder keeps it).
//! `PP_DATA_DIR` (an absolute path) overrides it, for development and tests.
//!
//! The shell's own files (the window's place, the web view's profile) go in `shell/` inside it.

use std::path::PathBuf;

fn env_dir(name: &str) -> Option<PathBuf> {
    std::env::var_os(name)
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
}

/// The data folder, from these lookups of environment variables. Pure, for the tests.
fn pick(var: impl Fn(&str) -> Option<PathBuf>) -> Result<PathBuf, String> {
    if let Some(dir) = var("PP_DATA_DIR") {
        return Ok(dir);
    }
    let base = if cfg!(windows) {
        var("LOCALAPPDATA")
    } else if cfg!(target_os = "macos") {
        var("HOME").map(|h| h.join("Library").join("Application Support"))
    } else {
        var("XDG_DATA_HOME").or_else(|| var("HOME").map(|h| h.join(".local").join("share")))
    };
    base.map(|b| b.join("PromptlyProjects"))
        .ok_or_else(|| "There is no folder for the app's data on this computer.".to_owned())
}

/// The data folder for this run.
pub fn data_dir() -> Result<PathBuf, String> {
    pick(env_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_override_wins() {
        let over = std::env::temp_dir().join("pp-test");
        let got = pick(|name| (name == "PP_DATA_DIR").then(|| over.clone())).unwrap();
        assert_eq!(got, over);
    }

    #[test]
    fn the_systems_place_otherwise() {
        let base = std::env::temp_dir();
        let got = pick(|name| {
            matches!(name, "LOCALAPPDATA" | "XDG_DATA_HOME" | "HOME").then(|| base.clone())
        })
        .unwrap();
        assert!(got.starts_with(&base));
        assert!(got.ends_with("PromptlyProjects"));
        assert!(pick(|_| None).is_err());
    }

    #[test]
    fn this_computer_has_one() {
        assert!(data_dir().is_ok());
    }
}
