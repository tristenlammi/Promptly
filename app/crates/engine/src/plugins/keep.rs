//! What is kept of the plugins: a list anyone may read, and beside it, for each, what it
//! signs in with, sealed for this Windows user or in a Mac's keychain.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use pp_protocol::api::plugins::{PluginSay, PluginServer};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::signin::Token;

/// One plugin, as it is written down. Nothing secret is in here.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Kept {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub offer: Option<String>,
    pub server: PluginServer,
    /// Where the person's own server is, when they were asked.
    #[serde(default)]
    pub address: Option<String>,
    pub on: bool,
    pub everywhere: bool,
    #[serde(default)]
    pub projects: Vec<String>,
    /// What the person said, by tool. The ones left out are asked about.
    #[serde(default)]
    pub says: BTreeMap<String, PluginSay>,
    /// Its tools as it last listed them: agents are told of them before it is reached.
    #[serde(default)]
    pub tools: Vec<Value>,
    #[serde(default)]
    pub instructions: Option<String>,
    /// The names of what is sealed for it.
    #[serde(default)]
    pub keeps: Vec<String>,
    #[serde(default)]
    pub signed_in: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Secrets {
    #[serde(default)]
    pub values: BTreeMap<String, String>,
    #[serde(default)]
    pub token: Option<Token>,
}

fn dir(data: &Path) -> PathBuf {
    data.join("plugins")
}

pub fn read(data: &Path) -> Vec<Kept> {
    match std::fs::read(dir(data).join("plugins.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|e| {
            // Set aside rather than written over: it is the person's list.
            tracing::error!("the list of plugins could not be read: {e}");
            let at = dir(data).join("plugins.json");
            let _ = std::fs::rename(&at, at.with_extension("broken"));
            Vec::new()
        }),
        Err(_) => Vec::new(),
    }
}

fn put(at: &Path, bytes: &[u8]) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("It could not be kept: {e}");
    std::fs::create_dir_all(at.parent().unwrap_or(at)).map_err(failed)?;
    // Written beside and moved into place, so a crash never leaves half a file.
    let tmp = at.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    let mut how = std::fs::OpenOptions::new();
    how.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut how, 0o600);
    let mut file = how.open(&tmp).map_err(failed)?;
    std::io::Write::write_all(&mut file, bytes).map_err(failed)?;
    drop(file);
    std::fs::rename(&tmp, at).map_err(failed)
}

pub fn write(data: &Path, all: &[Kept]) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(all).map_err(|e| e.to_string())?;
    put(&dir(data).join("plugins.json"), &bytes)
}

fn settings_at(data: &Path, id: &str) -> PathBuf {
    dir(data).join(format!("{id}.toml"))
}

/// The file a program is told in how to be. Written each time it is started.
pub fn settings(data: &Path, id: &str, text: &str) -> Result<String, String> {
    let at = settings_at(data, id);
    put(&at, text.as_bytes())?;
    Ok(at.display().to_string())
}

#[cfg(windows)]
const PURPOSE: &str = "Promptly/plugins";

#[cfg(not(target_os = "macos"))]
fn sealed(data: &Path, id: &str) -> PathBuf {
    dir(data).join(format!("{id}.key"))
}

#[cfg(target_os = "macos")]
fn kept(data: &Path, id: &str) -> Option<Result<Vec<u8>, String>> {
    super::keychain::get(data, id).map(Ok)
}

#[cfg(windows)]
fn kept(data: &Path, id: &str) -> Option<Result<zeroize::Zeroizing<Vec<u8>>, String>> {
    let bytes = std::fs::read(sealed(data, id)).ok()?;
    Some(crate::dpapi::unprotect(&bytes, PURPOSE))
}

/// The file is the person's alone to read.
#[cfg(target_os = "linux")]
fn kept(data: &Path, id: &str) -> Option<Result<Vec<u8>, String>> {
    std::fs::read(sealed(data, id)).ok().map(Ok)
}

pub fn secrets(data: &Path, id: &str) -> Secrets {
    let Some(plain) = kept(data, id) else {
        return Secrets::default();
    };
    plain
        .ok()
        .and_then(|p| serde_json::from_slice(&p).ok())
        .unwrap_or_else(|| {
            tracing::warn!("what plugin {id} signs in with could not be opened");
            Secrets::default()
        })
}

pub fn seal(data: &Path, id: &str, secrets: &Secrets) -> Result<(), String> {
    if secrets.values.is_empty() && secrets.token.is_none() {
        return forget(data, id);
    }
    let plain = serde_json::to_vec(secrets).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    return super::keychain::put(data, id, &plain);
    #[cfg(windows)]
    let plain = crate::dpapi::protect(&plain, PURPOSE)?;
    #[cfg(not(target_os = "macos"))]
    put(&sealed(data, id), &plain)
}

pub fn forget(data: &Path, id: &str) -> Result<(), String> {
    let _ = std::fs::remove_file(settings_at(data, id));
    #[cfg(target_os = "macos")]
    return super::keychain::forget(data, id);
    #[cfg(not(target_os = "macos"))]
    match std::fs::remove_file(sealed(data, id)) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(format!("What it signed in with could not be removed: {e}"))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_it_signs_in_with_is_kept_apart_and_goes_when_told() {
        let dir = tempfile::tempdir().unwrap();
        let at = dir.path();
        assert!(secrets(at, "a").values.is_empty());
        forget(at, "a").unwrap();
        let mut mine = Secrets::default();
        mine.values.insert("KEY".into(), "s3cret-one".into());
        seal(at, "a", &mine).unwrap();
        mine.values.insert("KEY".into(), "s3cret-two".into());
        seal(at, "a", &mine).unwrap();
        assert_eq!(secrets(at, "a").values["KEY"], "s3cret-two");
        // Each plugin and each data folder has its own.
        assert!(secrets(at, "b").values.is_empty());
        assert!(secrets(&at.join("other"), "a").values.is_empty());
        // Only where nothing can seal it does it stand in a file as it is.
        let written = std::fs::read(dir.path().join("plugins/a.key")).unwrap_or_default();
        let open = String::from_utf8_lossy(&written).contains("s3cret");
        assert_eq!(open, cfg!(target_os = "linux"));
        forget(at, "a").unwrap();
        assert!(secrets(at, "a").values.is_empty());
    }
}
