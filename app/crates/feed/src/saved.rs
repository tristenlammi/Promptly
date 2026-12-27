//! What is remembered: the server's key for this computer, and which agents it may use.
//!
//! The key is the server's own, made for this computer when the person said yes. It is no
//! agent's sign-in: all it opens is the line in [`crate::line`], and the person can take it
//! back in Promptly at any time.

use std::collections::BTreeMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

const FILE: &str = "models.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Saved {
    pub link: Option<Link>,
    /// The agents the person ticked or unticked; the rest stand as `offer` has them.
    pub agents: BTreeMap<String, bool>,
    /// Opening projects from away.
    pub away: crate::away::SavedAway,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Link {
    /// The server's origin.
    pub server: String,
    pub id: String,
    pub key: String,
    pub username: String,
}

impl std::fmt::Debug for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Link")
            .field("server", &self.server)
            .finish_non_exhaustive()
    }
}

/// A missing or damaged file is nothing remembered.
pub fn load(dir: &Path) -> Saved {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

pub fn save(dir: &Path, saved: &Saved) -> std::io::Result<()> {
    write(dir, FILE, &serde_json::to_vec_pretty(saved)?)
}

/// Written beside and moved into place, readable by this person only.
pub fn write(dir: &Path, file: &str, what: &[u8]) -> std::io::Result<()> {
    use std::io::Write;

    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(file).with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut open = std::fs::OpenOptions::new();
    open.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut open, 0o600);
    open.open(&tmp)?.write_all(what)?;
    std::fs::rename(&tmp, dir.join(file))
}
