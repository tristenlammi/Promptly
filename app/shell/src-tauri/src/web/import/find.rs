//! Which browsers there are on this computer, and the names of their profiles. Nothing else of
//! theirs is looked at before the person has chosen one and asked for it.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Chromium,
    Firefox,
}

/// One profile of another browser.
#[derive(Debug, Clone, Serialize)]
pub struct Source {
    pub id: String,
    pub browser: &'static str,
    /// Its name, where the browser has more than one.
    pub profile: Option<String>,
    #[serde(skip)]
    pub kind: Kind,
    #[serde(skip)]
    pub dir: PathBuf,
}

impl Source {
    /// What its folder of bookmarks is called.
    pub fn name(&self) -> String {
        match &self.profile {
            Some(p) => format!("{} ({p})", self.browser),
            None => self.browser.to_owned(),
        }
    }
}

/// Where programs keep their files for this person: `%LOCALAPPDATA%` and `%APPDATA%`.
pub struct Roots {
    pub local: PathBuf,
    pub roaming: PathBuf,
}

impl Roots {
    /// A debug build never goes near the real ones: it has only what `PP_IMPORT_ROOT` holds.
    pub fn of_this_computer() -> Option<Self> {
        let var = |name| {
            std::env::var_os(name)
                .map(PathBuf::from)
                .filter(|p| p.is_absolute())
        };
        if cfg!(debug_assertions) {
            return var("PP_IMPORT_ROOT").map(|r| Self::under(&r));
        }
        #[cfg(target_os = "macos")]
        {
            let all = var("HOME")?.join("Library/Application Support");
            let (local, roaming) = (all.clone(), all);
            return Some(Self { local, roaming });
        }
        #[cfg(windows)]
        Some(Self {
            local: var("LOCALAPPDATA")?,
            roaming: var("APPDATA")?,
        })
    }

    pub fn under(root: &Path) -> Self {
        Self {
            local: root.join("Local"),
            roaming: root.join("Roaming"),
        }
    }
}

/// Their names, and where each has its profiles.
#[cfg(target_os = "macos")]
const CHROMIUM: &[(&str, &str, &[&str])] = &[
    ("chrome", "Chrome", &["Google", "Chrome"]),
    ("edge", "Edge", &["Microsoft Edge"]),
    ("brave", "Brave", &["BraveSoftware", "Brave-Browser"]),
];
#[cfg(target_os = "macos")]
const FIREFOX: &[&str] = &["Firefox"];

#[cfg(windows)]
const FIREFOX: &[&str] = &["Mozilla", "Firefox"];
#[cfg(windows)]
const CHROMIUM: &[(&str, &str, &[&str])] = &[
    ("chrome", "Chrome", &["Google", "Chrome", "User Data"]),
    ("edge", "Edge", &["Microsoft", "Edge", "User Data"]),
    (
        "brave",
        "Brave",
        &["BraveSoftware", "Brave-Browser", "User Data"],
    ),
];

pub fn find(roots: &Roots) -> Vec<Source> {
    let mut all = Vec::new();
    for (id, browser, path) in CHROMIUM {
        let at = path.iter().fold(roots.local.clone(), |p, s| p.join(s));
        let names = chromium_names(&at);
        all.extend(sources(id, browser, Kind::Chromium, names));
    }
    let at = FIREFOX.iter().fold(roots.roaming.clone(), |p, s| p.join(s));
    let names = std::fs::read(at.join("profiles.ini"))
        .map(|ini| firefox_names(&at, &String::from_utf8_lossy(&ini)))
        .unwrap_or_default();
    all.extend(sources("firefox", "Firefox", Kind::Firefox, names));
    all
}

/// Each with its folder's name, the person's name for it, and where it is.
type Named = (String, String, PathBuf);

fn sources(id: &str, browser: &'static str, kind: Kind, names: Vec<Named>) -> Vec<Source> {
    let one = names.len() == 1;
    let make = |(folder, name, dir): Named| Source {
        id: format!("{id}/{folder}"),
        browser,
        profile: (!one).then(|| crate::checks::clamp_text(name.trim(), 60)),
        kind,
        dir,
    };
    names.into_iter().map(make).collect()
}

fn chromium_names(at: &Path) -> Vec<Named> {
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct LocalState {
        profile: Profiles,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Profiles {
        info_cache: HashMap<String, Info>,
    }
    #[derive(Default, Deserialize)]
    #[serde(default)]
    struct Info {
        name: String,
    }
    let state: LocalState = std::fs::read(at.join("Local State"))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let mut names: Vec<Named> = (state.profile.info_cache.into_iter())
        // A folder right here, and nothing that leads elsewhere.
        .filter(|(folder, _)| !folder.contains(['/', '\\', ':']) && !folder.starts_with('.'))
        .map(|(folder, info)| {
            let dir = at.join(&folder);
            let name = if info.name.trim().is_empty() {
                folder.clone()
            } else {
                info.name
            };
            (folder, name, dir)
        })
        .filter(|(_, _, dir)| dir.is_dir())
        .collect();
    // The names could not be read: there is always the first one.
    if names.is_empty() && at.join("Default").is_dir() {
        let dir = at.join("Default");
        names.push(("Default".into(), "Default".into(), dir));
    }
    // `Default`, `Profile 1`, `Profile 2`, `Profile 10`.
    let number = |f: &str| {
        let n = f.rsplit(' ').next().and_then(|n| n.parse::<u32>().ok());
        n.unwrap_or(0)
    };
    names.sort_by(|a, b| (number(&a.0), &a.0).cmp(&(number(&b.0), &b.0)));
    names
}

/// Firefox makes a profile it never uses beside the real one: one without a history is left out.
fn firefox_names(at: &Path, ini: &str) -> Vec<Named> {
    let mut names = Vec::new();
    for part in ini.split("\n[").filter(|p| {
        let head = p.trim_start_matches(['\u{feff}', '[']);
        head.starts_with("Profile")
    }) {
        let get = |key: &str| {
            part.lines()
                .filter_map(|l| l.trim().split_once('='))
                .find(|(k, _)| *k == key)
                .map(|(_, v)| v.trim().to_owned())
        };
        let Some(path) = get("Path").filter(|p| !p.is_empty()) else {
            continue;
        };
        let dir = if get("IsRelative").as_deref() == Some("0") {
            // Somewhere the person chose. Not in a debug build, which stays in its own place.
            if cfg!(debug_assertions) {
                continue;
            }
            PathBuf::from(&path)
        } else {
            path.split('/').fold(at.to_owned(), |p, s| p.join(s))
        };
        if dir.join("places.sqlite").is_file() {
            let folder = path.rsplit(['/', '\\']).next().unwrap_or(&path).to_owned();
            names.push((folder, get("Name").unwrap_or_default(), dir));
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_browsers_and_profiles_and_names_them() {
        let t = tempfile::tempdir().unwrap();
        let roots = Roots::under(t.path());
        assert!(find(&roots).is_empty());
        // Where this system's have them.
        let of = |id: &str| {
            let (_, _, path) = CHROMIUM.iter().find(|c| c.0 == id).unwrap();
            roots.local.join(path.join("/"))
        };
        let chrome = of("chrome");
        for p in ["Default", "Profile 2", "Profile 10"] {
            std::fs::create_dir_all(chrome.join(p)).unwrap();
        }
        let state = r#"{"os_crypt":{"encrypted_key":"x"},"profile":{"info_cache":{
            "Profile 10":{"name":"Thuis"},"Default":{"name":"Robin"},"Profile 2":{"name":"工作"},
            "Profile 3":{"name":"Gone"},"..\\..\\Elsewhere":{"name":"No"}}}}"#;
        std::fs::write(chrome.join("Local State"), state).unwrap();
        // Its names are damaged, and it has the one profile.
        let edge = of("edge");
        std::fs::create_dir_all(edge.join("Default")).unwrap();
        std::fs::write(edge.join("Local State"), "{oh").unwrap();
        let fire = roots.roaming.join(FIREFOX.join("/"));
        std::fs::create_dir_all(fire.join("Profiles/a.default-release")).unwrap();
        std::fs::create_dir_all(fire.join("Profiles/b.default")).unwrap();
        std::fs::write(fire.join("Profiles/a.default-release/places.sqlite"), "").unwrap();
        std::fs::write(
            fire.join("profiles.ini"),
            "[Install1]\r\nDefault=x\r\n\r\n[Profile1]\r\nName=default\r\nIsRelative=1\r\nPath=Profiles/b.default\r\n\r\n[Profile0]\r\nName=default-release\r\nIsRelative=1\r\nPath=Profiles/a.default-release\r\n",
        )
        .unwrap();
        let names: Vec<String> = find(&roots).iter().map(Source::name).collect();
        assert_eq!(
            names,
            [
                "Chrome (Robin)",
                "Chrome (工作)",
                "Chrome (Thuis)",
                "Edge",
                "Firefox"
            ]
        );
    }
}
