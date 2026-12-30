//! What the app remembers about its Promptly side: which server, which side was showing, and
//! whether the hint about the tray was given. No secrets: the sign-in lives in the web view's
//! own cookies, like in a browser.

use std::path::Path;

use serde::{Deserialize, Serialize};

use super::address;
use crate::sizes::Sizes;

pub const FILE: &str = "promptly.json";

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    /// The person's server, as `address::normalise` gives it.
    pub server: Option<String>,
    /// The Promptly side was the one showing.
    pub showing: bool,
    /// Projects is turned on. `None` until the first start has settled it: on for someone who
    /// has projects already, and off otherwise.
    pub projects: Option<bool>,
    /// "It keeps running in the tray" has been said. Once is enough.
    pub tray_hint_shown: bool,
    /// How large each side is shown.
    pub sizes: Sizes,
}

/// A missing or damaged file gives the defaults. A server in it that `normalise` would not
/// have given is dropped: a hand-edited file cannot point the app at anything else.
pub fn load(dir: &Path) -> Settings {
    let mut s: Settings = std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    s.sizes = s.sizes.sound();
    s.server = s
        .server
        .filter(|o| address::normalise(o).is_ok_and(|n| n == *o));
    s
}

/// Written beside and moved into place, so a crash cannot leave half a file.
pub fn save(dir: &Path, settings: &Settings) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join("promptly.tmp");
    std::fs::write(&tmp, serde_json::to_vec_pretty(settings)?)?;
    std::fs::rename(&tmp, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn comes_back_as_it_was_and_a_bad_file_is_not_trusted() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), Settings::default());
        let s = Settings {
            server: Some("https://home.example.org".into()),
            showing: true,
            projects: Some(true),
            tray_hint_shown: true,
            sizes: Sizes {
                browser: 80,
                ..Sizes::default()
            },
        };
        save(dir.path(), &s).unwrap();
        assert_eq!(load(dir.path()), s);
        for bad in [
            "http://home.example.org",
            "https://home.example.org/chat",
            "file:///c:/x",
        ] {
            let text = serde_json::json!({ "server": bad, "showing": true }).to_string();
            std::fs::write(dir.path().join(FILE), text).unwrap();
            assert_eq!(load(dir.path()).server, None, "{bad}");
        }
        std::fs::write(dir.path().join(FILE), "{half").unwrap();
        assert_eq!(load(dir.path()), Settings::default());
    }
}
