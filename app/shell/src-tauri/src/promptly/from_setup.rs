//! Which Promptly this app was downloaded from. The server names its download after itself, as in
//! `Promptly-Setup (home.example.org).exe`, and the installer writes that name down beside the
//! program (`installer-hooks.nsh`). It is only a suggestion for the first start: it goes through
//! the same checks as an address the person types.

use std::path::Path;

use super::address;

const FILE: &str = "installed-as.txt";

/// The address in the name of a download. A browser may have added ` (1)` to it.
fn address_in(name: &str) -> Option<String> {
    // A test's server is on this computer, without https.
    #[cfg(debug_assertions)]
    if let Some(port) = name
        .split_once("(localhost_")
        .and_then(|(_, p)| p.split(')').next()?.parse::<u16>().ok())
    {
        return Some(format!("http://localhost:{port}"));
    }
    let inside = name.split('(').skip(1).filter_map(|p| p.split(')').next());
    inside
        .filter(|p| p.contains('.') && p.len() <= 260)
        .find_map(|p| address::normalise(&p.replacen('_', ":", 1)).ok())
        .filter(|a| a.starts_with("https://"))
}

/// Reads it, and takes it away: it counts once.
pub fn take(dir: &Path) -> Option<String> {
    let at = dir.join(FILE);
    let name = std::fs::read(&at).ok()?;
    if let Err(e) = std::fs::remove_file(&at) {
        // Then a server the person has left would come back at each start.
        tracing::warn!("the name of the download could not be cleared: {e}");
        return None;
    }
    address_in(&String::from_utf8_lossy(name.get(..name.len().min(400))?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_server_is_read_from_the_name_of_the_download() {
        for (name, server) in [
            (
                "Promptly-Setup (home.example.org).exe",
                "https://home.example.org",
            ),
            (
                "Promptly-Setup (home.example.org) (1).exe",
                "https://home.example.org",
            ),
            (
                "Promptly-Setup (home.example.org_8443) (12).exe",
                "https://home.example.org:8443",
            ),
            ("Promptly-Setup (192.168.1.5).exe", "https://192.168.1.5"),
        ] {
            assert_eq!(address_in(name).as_deref(), Some(server), "{name}");
        }
        for name in [
            "Promptly-Setup.exe",
            "Promptly-Setup (1).exe",
            "Promptly-Setup ().exe",
            "Promptly-Setup (http://home.example.org).exe",
            "Promptly-Setup (user@home.example.org).exe",
            "Promptly-Setup (home..org).exe",
            "",
        ] {
            assert!(address_in(name).is_none(), "{name}");
        }
    }

    #[test]
    fn it_counts_once() {
        let dir = tempfile::tempdir().unwrap();
        assert!(take(dir.path()).is_none());
        std::fs::write(
            dir.path().join(FILE),
            "Promptly-Setup (home.example.org).exe",
        )
        .unwrap();
        assert_eq!(
            take(dir.path()).as_deref(),
            Some("https://home.example.org")
        );
        assert!(take(dir.path()).is_none());
    }
}
