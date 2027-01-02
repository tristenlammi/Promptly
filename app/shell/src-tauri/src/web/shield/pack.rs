//! The files of uBlock Origin Lite: one archive, as its makers published it, that travels with the
//! app. The engine wants a folder, so it is unpacked once for each version. The same folder does
//! for every browser profile, and nothing of the person is in it.

use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use crate::state::lock;

/// The version, and the checksums its makers gave for its archives: one for Chromium, and one for
/// Safari's engine, which takes other rules. Change them together, in both folders' README too.
pub const VERSION: &str = "2026.1223.54";
const SHA256: &str = if MAC {
    "53a276b05d2e1201ba235427c2ebbf4a0b55f6c15e63b390407fe751a00a075f"
} else {
    "23786d6edc047dbb0705bfa23b1abaea564e0569baa8868599f858c35450ebb5"
};
const MAC: bool = cfg!(target_os = "macos");
/// The engine's name in the archive's, and where the archive is in the source.
const FOR: (&str, &str) = if MAC {
    ("safari", "../shield-mac")
} else {
    ("chromium", "../shield")
};

/// Far more than there is, so that a wrong archive cannot fill the disk.
const MOST_FILES: usize = 5_000;
const MOST_BYTES: u64 = 200 * 1024 * 1024;

/// Where the archive is: beside the program, or in the source it was built from.
pub fn archive() -> Option<PathBuf> {
    let name = format!("uBOLite_{VERSION}.{}.zip", FOR.0);
    let beside = std::env::current_exe().ok().and_then(|e| {
        e.parent().map(|p| {
            p.join(super::super::passwords::BESIDE)
                .join("shield")
                .join(&name)
        })
    });
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join(FOR.1)
        .join(&name);
    [beside, Some(source)]
        .into_iter()
        .flatten()
        .find(|p| p.is_file())
}

/// The folder of this version under `root`, unpacked if it is not there yet. Slow the first time.
pub fn folder(root: &Path) -> Result<PathBuf, String> {
    let _one = lock(&TURN);
    let to = root.join(VERSION);
    // Written last: a folder without it was left half done.
    let done = root.join(format!("{VERSION}.ok"));
    if std::fs::read_to_string(&done).is_ok_and(|s| s == SHA256)
        && to.join("manifest.json").is_file()
    {
        return Ok(to);
    }
    let bytes = std::fs::read(archive().ok_or("its archive is not there")?)
        .map_err(|e| format!("its archive cannot be read: {e}"))?;
    if hex(&Sha256::digest(&bytes)) != SHA256 {
        return Err("its archive is not the one its makers published".into());
    }
    let said = |e: io::Error| format!("it could not be unpacked: {e}");
    clear(&to).map_err(said)?;
    std::fs::create_dir_all(&to).map_err(said)?;
    unpack(&bytes, &to).map_err(said)?;
    std::fs::write(&done, SHA256).map_err(said)?;
    Ok(to)
}

/// Two profiles that start together both want the files: one unpacks them, the other waits.
static TURN: Mutex<()> = Mutex::new(());

/// Removes a folder this module made, by its exact path.
fn clear(folder: &Path) -> io::Result<()> {
    match std::fs::remove_dir_all(folder) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// Removes the folders of versions before this one. `loaded`: a profile still has the one with
/// this id, and would start without any if its files were gone.
pub fn tidy(root: &Path, loaded: impl Fn(&str) -> bool) {
    let _one = lock(&TURN);
    let Ok(all) = std::fs::read_dir(root) else {
        return;
    };
    for one in all.flatten() {
        let name = one.file_name().to_string_lossy().into_owned();
        let old = name.strip_suffix(".ok").unwrap_or(&name);
        let ours = !old.is_empty() && old.bytes().all(|b| b.is_ascii_digit() || b == b'.');
        if !ours || old == VERSION || old.starts_with('.') || old.contains("..") {
            continue;
        }
        if loaded(&id_in(&root.join(old))) {
            continue;
        }
        let gone = match one.file_type() {
            Ok(t) if t.is_dir() => clear(&one.path()),
            Ok(t) if t.is_file() => std::fs::remove_file(one.path()),
            _ => Ok(()),
        };
        if let Err(e) = gone {
            tracing::warn!("an old version of the ad blocker is still there: {e}");
        }
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A folder's path as the engine writes it, or the id would be another. WebView2 does not take the
/// `\\?\` form.
pub fn written(folder: &Path) -> String {
    std::fs::canonicalize(folder)
        .unwrap_or_else(|_| folder.to_owned())
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned()
}

/// The id it has when it is loaded from this folder.
pub fn id_in(folder: &Path) -> String {
    id_of(&written(folder))
}

/// The id the engine gives an unpacked extension: it comes from the folder's path.
pub fn id_of(folder: &str) -> String {
    let wide: Vec<u8> = folder.encode_utf16().flat_map(u16::to_le_bytes).collect();
    Sha256::digest(wide)[..16]
        .iter()
        .flat_map(|b| [b >> 4, b & 15])
        .map(|n| char::from(b'a' + n))
        .collect()
}

// ---- the archive ---------------------------------------------------------------------------------

fn bad(why: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, why)
}

fn number(bytes: &[u8], at: usize, len: usize) -> io::Result<usize> {
    let part = at
        .checked_add(len)
        .and_then(|end| bytes.get(at..end))
        .ok_or_else(|| bad("the archive ends too soon"))?;
    Ok(part.iter().rev().fold(0, |n, b| n << 8 | usize::from(*b)))
}

fn part(bytes: &[u8], at: usize, len: usize) -> io::Result<&[u8]> {
    at.checked_add(len)
        .and_then(|end| bytes.get(at..end))
        .ok_or_else(|| bad("the archive ends too soon"))
}

/// Unpacks a zip into `to`. As much of the format as the archive uses: files that are stored or
/// deflated, and folders.
fn unpack(zip: &[u8], to: &Path) -> io::Result<()> {
    const END: [u8; 4] = *b"PK\x05\x06";
    let end = (0..=zip.len().saturating_sub(22))
        .rev()
        .take(66_000)
        .find(|at| zip.get(*at..at + 4) == Some(&END))
        .ok_or_else(|| bad("it is no archive"))?;
    let files = number(zip, end + 10, 2)?;
    if files > MOST_FILES {
        return Err(bad("the archive holds too many files"));
    }
    let mut at = number(zip, end + 16, 4)?;
    let mut left = MOST_BYTES;
    for _ in 0..files {
        if part(zip, at, 4)? != b"PK\x01\x02" {
            return Err(bad("the archive is damaged"));
        }
        let (method, packed) = (number(zip, at + 10, 2)?, number(zip, at + 20, 4)?);
        let (name_len, extra, note) = (
            number(zip, at + 28, 2)?,
            number(zip, at + 30, 2)?,
            number(zip, at + 32, 2)?,
        );
        let head = number(zip, at + 42, 4)?;
        let name = std::str::from_utf8(part(zip, at + 46, name_len)?)
            .map_err(|_| bad("the archive holds a name that cannot be read"))?;
        at += 46 + name_len + extra + note;

        let path = inside(name).ok_or_else(|| bad("the archive holds a path that leads out"))?;
        let path = to.join(path);
        if name.ends_with('/') {
            std::fs::create_dir_all(&path)?;
            continue;
        }
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)?;
        }
        let from = head + 30 + number(zip, head + 26, 2)? + number(zip, head + 28, 2)?;
        let data = part(zip, from, packed)?;
        let mut file = std::fs::File::create(&path)?;
        let wrote = match method {
            0 => io::copy(&mut data.take(left), &mut file)?,
            8 => io::copy(
                &mut flate2::read::DeflateDecoder::new(data).take(left),
                &mut file,
            )?,
            _ => return Err(bad("the archive is packed in a way that is not known here")),
        };
        left -= wrote;
        if left == 0 {
            return Err(bad("the archive is too large"));
        }
    }
    Ok(())
}

/// A name in the archive as a path below the folder, or nothing when it leads anywhere else.
fn inside(name: &str) -> Option<PathBuf> {
    if name.is_empty() || name.contains(['\\', ':', '\0']) {
        return None;
    }
    let path = PathBuf::from(name);
    path.components()
        .all(|c| matches!(c, Component::Normal(_)))
        .then_some(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_is_unpacked_once_and_whole() {
        let root = tempfile::tempdir().unwrap();
        let at = folder(root.path()).unwrap();
        let manifest: serde_json::Value =
            serde_json::from_slice(&std::fs::read(at.join("manifest.json")).unwrap()).unwrap();
        assert_eq!(manifest["version"], VERSION);
        assert!(at.join("LICENSE.txt").is_file());
        assert!(at.join("rulesets/main/easylist.json").is_file());
        // The second time it is only looked at.
        std::fs::write(at.join("seen"), "x").unwrap();
        folder(root.path()).unwrap();
        assert!(at.join("seen").is_file());
        // One that was left half done is made anew.
        std::fs::remove_file(root.path().join(format!("{VERSION}.ok"))).unwrap();
        folder(root.path()).unwrap();
        assert!(!at.join("seen").exists());
    }

    #[test]
    fn profiles_that_start_together_all_get_it() {
        let root = tempfile::tempdir().unwrap();
        // Left half done, as after a crash: then it is cleared away first.
        std::fs::create_dir_all(root.path().join(VERSION).join("js")).unwrap();
        std::thread::scope(|s| {
            let all: Vec<_> = (0..4).map(|_| s.spawn(|| folder(root.path()))).collect();
            for one in all {
                let at = one.join().unwrap().unwrap();
                assert!(at.join("manifest.json").is_file());
            }
        });
    }

    #[test]
    fn only_old_versions_are_cleared_away() {
        let root = tempfile::tempdir().unwrap();
        for dir in ["2025.1.2", VERSION, "profile", "..."] {
            // Windows takes no name of dots alone.
            let _ = std::fs::create_dir(root.path().join(dir));
        }
        std::fs::write(root.path().join("2025.1.2.ok"), "").unwrap();
        std::fs::write(root.path().join("shield.json"), "").unwrap();
        // A resting profile has it still.
        let old = id_in(&root.path().join("2025.1.2"));
        tidy(root.path(), |id| id == old);
        assert!(root.path().join("2025.1.2").is_dir() && root.path().join("2025.1.2.ok").is_file());
        tidy(root.path(), |_| false);
        let there = |n: &str| root.path().join(n).exists();
        assert!(!there("2025.1.2") && !there("2025.1.2.ok"));
        assert!(there(VERSION) && there("profile") && there("shield.json"));
    }

    #[test]
    fn nothing_is_unpacked_outside_the_folder() {
        for name in ["../a", "a/../../b", "/a", "C:/a", "a\\..\\b", ""] {
            assert!(inside(name).is_none(), "{name}");
        }
        assert!(inside("js/scripting/a.js").is_some());
        let root = tempfile::tempdir().unwrap();
        assert!(unpack(b"not an archive at all, by any means", root.path()).is_err());
    }
}
