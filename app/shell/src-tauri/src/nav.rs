//! Where the window may go. The window shows the app's own page and nothing else: a
//! whole-window navigation to anywhere but the app's own origin is refused, and a web link is
//! handed to the system browser instead. Pure.

use url::Url;

use crate::checks;

/// What to do with a navigation of the whole window (or a request for a new window).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Nav {
    /// The app's own page: let it load.
    Stay,
    /// A web link: open it in the system browser, keep the window where it is.
    Browser(Url),
    /// Anything else (`file:`, `javascript:`, another app's scheme...): do nothing.
    Refuse,
}

/// The origins the app's page is served from in this build: the bundled UI's (which differs
/// by system), and in a development build the UI's dev server.
pub fn own_origins(dev_url: Option<&Url>) -> Vec<String> {
    let mut own = vec![if cfg!(windows) {
        "http://tauri.localhost".to_owned()
    } else {
        "tauri://localhost".to_owned()
    }];
    if let Some(dev) = dev_url {
        let origin = dev.origin().ascii_serialization();
        if origin != "null" {
            own.push(origin);
        }
    }
    own
}

/// Is `url` on one of `own` origins?
pub fn is_own(url: &Url, own: &[String]) -> bool {
    let origin = url.origin().ascii_serialization();
    // `tauri://localhost` has an opaque origin in the `url` crate: compare scheme and host.
    let origin = if origin == "null" {
        match url.host_str() {
            Some(host) => format!("{}://{}", url.scheme(), host),
            None => return false,
        }
    } else {
        origin
    };
    own.iter().any(|o| o.eq_ignore_ascii_case(&origin))
}

/// The rule for the main window.
pub fn decide(url: &Url, own: &[String]) -> Nav {
    if is_own(url, own) {
        Nav::Stay
    } else if checks::is_web(url) {
        Nav::Browser(url.clone())
    } else {
        Nav::Refuse
    }
}

/// The rule for a link that asks for a new window: never one of ours. A web link goes to
/// the system browser, even one on the app's own origin (that would be a second copy of the
/// app's page, which has no place).
pub fn decide_new_window(url: &Url, own: &[String]) -> Nav {
    match decide(url, own) {
        Nav::Browser(u) => Nav::Browser(u),
        Nav::Stay | Nav::Refuse => Nav::Refuse,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn own_release() -> Vec<String> {
        own_origins(None)
    }

    fn own_dev() -> Vec<String> {
        own_origins(Some(&u("http://localhost:5173")))
    }

    #[test]
    fn the_apps_own_page_stays() {
        let page = if cfg!(windows) {
            "http://tauri.localhost/index.html#/threads/1"
        } else {
            "tauri://localhost/index.html#/threads/1"
        };
        assert_eq!(decide(&u(page), &own_release()), Nav::Stay);
        assert_eq!(decide(&u("http://localhost:5173/x"), &own_dev()), Nav::Stay);
    }

    #[test]
    fn the_dev_server_is_only_ours_in_a_dev_build() {
        assert_eq!(
            decide(&u("http://localhost:5173/"), &own_release()),
            Nav::Browser(u("http://localhost:5173/"))
        );
        assert_eq!(
            decide(&u("http://localhost:5174/"), &own_dev()),
            Nav::Browser(u("http://localhost:5174/"))
        );
    }

    #[test]
    fn the_other_systems_origin_is_not_ours() {
        let other = if cfg!(windows) {
            "tauri://localhost/"
        } else {
            "http://tauri.localhost/"
        };
        assert_ne!(decide(&u(other), &own_release()), Nav::Stay);
    }

    #[test]
    fn web_links_go_to_the_browser() {
        let link = u("https://github.com/org/repo/pull/1");
        assert_eq!(decide(&link, &own_dev()), Nav::Browser(link.clone()));
        // The engine's port is loopback http but still not the app's page.
        let engine = u("http://127.0.0.1:41234/");
        assert_eq!(decide(&engine, &own_dev()), Nav::Browser(engine));
        assert_eq!(
            decide(&u("https://tauri.localhost.evil.example/"), &own_release()),
            Nav::Browser(u("https://tauri.localhost.evil.example/"))
        );
    }

    #[test]
    fn everything_else_is_refused() {
        for bad in [
            "file:///C:/Users/x/secret.txt",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,<script>1</script>",
            "about:blank",
            "ms-settings:privacy",
            "vscode://file/c:/x",
            "https://user:pw@example.com/",
        ] {
            assert_eq!(decide(&u(bad), &own_dev()), Nav::Refuse, "{bad}");
        }
    }

    #[test]
    fn new_windows_are_never_ours() {
        let page = own_release()[0].clone() + "/index.html";
        assert_eq!(decide_new_window(&u(&page), &own_release()), Nav::Refuse);
        let link = u("https://example.com/");
        assert_eq!(
            decide_new_window(&link, &own_release()),
            Nav::Browser(link.clone())
        );
        assert_eq!(
            decide_new_window(&u("file:///etc/passwd"), &own_release()),
            Nav::Refuse
        );
    }
}
