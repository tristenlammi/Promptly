//! The one downloaded installer that waits for its turn, in `<data folder>/shell/update`, and
//! what is remembered about updating. What is on disk is checked again before it is run.

use std::path::{Path, PathBuf};

use minisign_verify::PublicKey;
use semver::Version;
use serde::{Deserialize, Serialize};

use super::signed;

const INSTALLER: &str = "PromptlyProjects-Setup.exe";
const SIGNATURE: &str = "PromptlyProjects-Setup.exe.sig";
const SETTINGS: &str = "update.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// Look for new versions, and put one in place when the app starts.
    pub auto: bool,
    /// The version whose installer was last started. If the app is still an older one, that
    /// did not work: it is not started by itself again.
    pub tried: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            auto: true,
            tried: None,
        }
    }
}

pub fn settings(shell_dir: &Path) -> Settings {
    std::fs::read(shell_dir.join(SETTINGS))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save(shell_dir: &Path, settings: &Settings) -> std::io::Result<()> {
    std::fs::create_dir_all(shell_dir)?;
    put(
        &shell_dir.join(SETTINGS),
        &serde_json::to_vec_pretty(settings)?,
    )
}

/// Written beside and moved into place, so a crash cannot leave half a file.
fn put(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = file.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, file)
}

fn folder(shell_dir: &Path) -> PathBuf {
    shell_dir.join("update")
}

pub fn keep(shell_dir: &Path, installer: &[u8], signature: &str) -> std::io::Result<()> {
    let dir = folder(shell_dir);
    std::fs::create_dir_all(&dir)?;
    // The signature last: without it the installer is nothing.
    let _ = std::fs::remove_file(dir.join(SIGNATURE));
    put(&dir.join(INSTALLER), installer)?;
    put(&dir.join(SIGNATURE), signature.as_bytes())
}

/// The installer that waits, when it is signed and newer than `current`. Anything else in the
/// folder is thrown away.
pub fn find(shell_dir: &Path, key: &PublicKey, current: &Version) -> Option<(PathBuf, Version)> {
    let dir = folder(shell_dir);
    let file = dir.join(INSTALLER);
    let found = std::fs::read(&file)
        .ok()
        .zip(std::fs::read_to_string(dir.join(SIGNATURE)).ok())
        .and_then(|(bytes, signature)| signed::version(key, &bytes, &signature))
        .filter(|v| v > current);
    if found.is_none() && dir.exists() {
        if let Err(e) = std::fs::remove_dir_all(&dir) {
            tracing::warn!("could not remove an installer that is no longer needed: {e}");
        }
    }
    found.map(|v| (file, v))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::update::signed::tests::{INSTALLER as BYTES, SIGNED_9_8_7, TEST_KEY};

    #[test]
    fn what_was_kept_is_found_until_it_is_installed_or_damaged() {
        let dir = tempfile::tempdir().unwrap();
        let key = signed::key(TEST_KEY).unwrap();
        let old = Version::new(0, 1, 0);
        assert_eq!(find(dir.path(), &key, &old), None);

        keep(dir.path(), BYTES, SIGNED_9_8_7).unwrap();
        let (file, version) = find(dir.path(), &key, &old).unwrap();
        assert_eq!(version, Version::new(9, 8, 7));
        assert_eq!(std::fs::read(&file).unwrap(), BYTES);

        std::fs::write(&file, b"something else").unwrap();
        assert_eq!(find(dir.path(), &key, &old), None);
        assert!(!folder(dir.path()).exists());

        keep(dir.path(), BYTES, SIGNED_9_8_7).unwrap();
        assert_eq!(find(dir.path(), &key, &version), None);
        assert!(!folder(dir.path()).exists());
    }

    #[test]
    fn settings_come_back_and_a_damaged_file_gives_the_defaults() {
        let dir = tempfile::tempdir().unwrap();
        assert!(settings(dir.path()).auto);
        let s = Settings {
            auto: false,
            tried: Some("9.8.7".into()),
        };
        save(dir.path(), &s).unwrap();
        assert_eq!(settings(dir.path()), s);
        std::fs::write(dir.path().join(SETTINGS), "{half").unwrap();
        assert_eq!(settings(dir.path()), Settings::default());
    }
}
