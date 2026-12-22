//! Where the Promptly side may go. It shows pages from the person's own server and nothing
//! else, with one narrow exception: the sign-in provider the server itself names for single
//! sign-on, and only as the next step after the server's own "start single sign-on" address.
//! Every other address either opens in the normal browser or goes nowhere. Pure.
use url::{Host, Url};

/// The server's own "start single sign-on" address. It answers with a redirect to the
/// sign-in provider; that redirect is the only way into the provider's site.
pub const SSO_START_PATH: &str = "/api/auth/oidc/login";

/// What to do with an address the Promptly side was asked to open.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Nav {
    /// The pinned server. Load it in the window.
    Stay,
    /// The sign-in provider the server named, reached the proper way. Load it in the window.
    SignIn,
    /// Straight after "start single sign-on", to a site that isn't the provider we know of.
    /// The server may have changed its provider since we last asked: hold the window, ask
    /// the server again, and go there only if it now names this site.
    AskSignIn,
    /// Somewhere else on the web, or a mail or phone link. Hand it to the system.
    Outside,
    /// Not something a web page should be sending this window to. Drop it.
    Refuse,
}

/// One origin: the server the Promptly side is pinned to, or the sign-in provider.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Pin {
    scheme: String,
    host: String,
    port: u16,
}

fn is_this_computer(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(d)) => d == "localhost" || d.ends_with(".localhost"),
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

impl Pin {
    /// From a stored origin (what `server::normalise` returns). Anything else gives `None`.
    pub fn new(origin: &str) -> Option<Self> {
        let url = Url::parse(origin).ok()?;
        if !matches!(url.scheme(), "http" | "https")
            || url.path() != "/"
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return None;
        }
        if !url.username().is_empty() || url.password().is_some() {
            return None;
        }
        Some(Self {
            scheme: url.scheme().to_string(),
            host: url.host_str()?.to_string(),
            port: url.port_or_known_default()?,
        })
    }

    /// The sign-in provider's origin, as the server named it. Must be a bare origin over
    /// https. Plain http is taken only for a provider on this computer when the server is
    /// itself a plain-http server on this computer (a developer's setup, and the tests).
    /// The server's own origin is not "another site", so it gives `None` too.
    pub fn provider(&self, named: &str) -> Option<Self> {
        if named.len() > 300 {
            return None;
        }
        let provider = Self::new(named)?;
        if provider == *self {
            return None;
        }
        if provider.scheme != "https" {
            let url = Url::parse(named).ok()?;
            if !(self.scheme == "http" && is_this_computer(&url)) {
                return None;
            }
        }
        Some(provider)
    }

    pub fn host(&self) -> &str {
        &self.host
    }

    /// Same scheme, same host, same port. A sub-domain, a look-alike, another port, or the
    /// same host over plain http are all somewhere else.
    pub fn is_same_origin(&self, url: &Url) -> bool {
        url.scheme() == self.scheme
            && url.host_str() == Some(self.host.as_str())
            && url.port_or_known_default() == Some(self.port)
            && url.username().is_empty()
            && url.password().is_none()
    }

    /// Could this address be a sign-in provider at all, were the server to name it?
    fn could_be_provider(&self, url: &Url) -> bool {
        url.scheme() == "https"
            || (url.scheme() == "http" && self.scheme == "http" && is_this_computer(url))
    }

    /// `from` is the last address the window was let go to (the page it is on, or the step
    /// of a redirect it has reached). `provider` is the sign-in provider the server named,
    /// if it has one.
    pub fn decide(&self, url: &Url, from: Option<&Url>, provider: Option<&Pin>) -> Nav {
        if is_app_page(url) {
            return Nav::Refuse;
        }
        match url.scheme() {
            "http" | "https" => {
                if self.is_same_origin(url) {
                    return Nav::Stay;
                }
                if !url.username().is_empty()
                    || url.password().is_some()
                    || url.host_str().is_none()
                {
                    return Nav::Refuse;
                }
                // The step right after the server's own "start single sign-on" address.
                let starting =
                    from.is_some_and(|f| self.is_same_origin(f) && f.path() == SSO_START_PATH);
                match provider {
                    Some(p) if p.is_same_origin(url) => {
                        // Moving about inside the provider's site, or arriving the proper way.
                        if starting || from.is_some_and(|f| p.is_same_origin(f)) {
                            Nav::SignIn
                        } else {
                            Nav::Outside
                        }
                    }
                    _ if starting && self.could_be_provider(url) => Nav::AskSignIn,
                    _ => Nav::Outside,
                }
            }
            // A file the page made for itself (a download, a preview).
            "blob" => match Url::parse(url.path()) {
                Ok(inner) if self.is_same_origin(&inner) => Nav::Stay,
                _ => Nav::Refuse,
            },
            "about" if matches!(url.as_str(), "about:blank" | "about:srcdoc") => Nav::Stay,
            "mailto" | "tel" => Nav::Outside,
            // file:, javascript:, data:, the app's own tauri: pages, other programs' links.
            _ => Nav::Refuse,
        }
    }
}

/// The app's own bundled pages, and nothing else. The app's pages have no port: something listening on tauri.localhost:PORT isn't the app.
pub fn is_app_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                && url.port().is_none()
                && url.username().is_empty()
                && url.password().is_none()
        }
        _ => false,
    }
}

/// What the web view says went wrong with a whole-window load, as its number
/// (`COREWEBVIEW2_WEB_ERROR_STATUS`). True for "the server couldn't be reached or trusted":
/// the app's own page says so. False for a load that was cancelled (the app refusing a
/// link reports 14, seen in the driven test), one that needs a sign-in, or anything unclear:
/// those are left alone.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_unreachable(web_error_status: i32) -> bool {
    matches!(
        web_error_status,
        1 // certificate is for another name
        | 2 // certificate expired
        | 4 // certificate revoked
        | 5 // certificate not valid
        | 6 // server unreachable
        | 7 // timed out
        | 8 // not a proper answer
        | 9 // connection dropped (what a refused connection on this computer reports)
        | 10 // connection reset
        | 11 // disconnected
        | 12 // cannot connect
        | 13 // name not found
        | 15 // redirect failed
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(s: &str) -> Url {
        s.parse().unwrap()
    }

    const HOME: &str = "https://home.example.org";
    const IDP: &str = "https://login.example.com";

    /// No sign-in provider, nothing known about where the window is.
    fn plain(pin: &Pin, u: &str) -> Nav {
        pin.decide(&url(u), None, None)
    }

    #[test]
    fn stays_on_the_pinned_server() {
        let pin = Pin::new(HOME).unwrap();
        for u in [
            "https://home.example.org/",
            "https://home.example.org/chat/123?x=1#y",
            "https://home.example.org:443/files",
            "https://HOME.example.org/login",
            "blob:https://home.example.org/5b1c-11",
            "about:blank",
        ] {
            assert_eq!(plain(&pin, u), Nav::Stay, "{u}");
        }
    }

    #[test]
    fn everywhere_else_on_the_web_opens_outside() {
        let pin = Pin::new(HOME).unwrap();
        for u in [
            "https://example.net/",
            "https://www.home.example.org/",
            "https://home.example.org.evil.example.net/",
            "https://evil.example.net/?https://home.example.org/",
            "https://home.example.org:8443/",
            "http://home.example.org/",
            "https://xn--hme-sna.example.org/",
            "mailto:someone@example.org",
            "tel:+15550100",
        ] {
            assert_eq!(plain(&pin, u), Nav::Outside, "{u}");
        }
    }

    #[test]
    fn nothing_else_goes_anywhere() {
        let pin = Pin::new(HOME).unwrap();
        for u in [
            "file:///c:/windows/system32/calc.exe",
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "tauri://localhost/setup.html",
            "ms-settings:privacy",
            "search-ms:query=x",
            "vbscript:x",
            "about:config",
            "blob:https://evil.example.net/5b1c-11",
            "blob:null/5b1c-11",
            "https://home.example.org@evil.example.net/",
            "https://sam:pw@home.example.org/",
            "ftp://home.example.org/",
        ] {
            assert_eq!(plain(&pin, u), Nav::Refuse, "{u}");
        }
        // The app's own pages are local to the app, and no page can send the Promptly side to one.
        for u in [
            "http://tauri.localhost/setup.html",
            "https://tauri.localhost/",
            "http://tauri.localhost/offline.html",
            "http://tauri.localhost/do/change-server",
        ] {
            assert_eq!(plain(&pin, u), Nav::Refuse, "{u}");
            assert_eq!(
                pin.decide(&url(u), Some(&url("https://home.example.org/chat")), None),
                Nav::Refuse,
                "{u} from the server's page"
            );
        }
    }

    #[test]
    fn a_local_test_server_is_pinned_by_port_too() {
        let pin = Pin::new("http://localhost:8093").unwrap();
        assert_eq!(plain(&pin, "http://localhost:8093/login"), Nav::Stay);
        assert_eq!(plain(&pin, "http://localhost:8091/login"), Nav::Outside);
        assert_eq!(plain(&pin, "http://127.0.0.1:8093/login"), Nav::Outside);
        assert_eq!(plain(&pin, "https://localhost:8093/login"), Nav::Outside);
        assert_eq!(plain(&pin, "blob:http://localhost:8093/1"), Nav::Stay);
        assert_eq!(plain(&pin, "blob:http://localhost:8091/1"), Nav::Refuse);
    }

    #[test]
    fn only_a_bare_origin_can_be_pinned() {
        assert!(Pin::new(HOME).is_some());
        assert!(Pin::new("http://localhost:8093").is_some());
        for bad in [
            "",
            "home.example.org",
            "https://home.example.org/chat",
            "https://home.example.org/?x=1",
            "https://a:b@home.example.org",
            "file:///c:/x",
            "tauri://localhost",
        ] {
            assert!(Pin::new(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn what_counts_as_the_apps_own_page() {
        assert!(is_app_page(&url("http://tauri.localhost/setup.html")));
        assert!(is_app_page(&url("https://tauri.localhost/setup.html")));
        assert!(is_app_page(&url("tauri://localhost/setup.html")));
        for u in [
            "http://tauri.localhost:8080/setup.html",
            "http://tauri.localhost.evil.example.net/",
            "https://home.example.org/",
            "http://localhost/setup.html",
            "about:blank",
            "file:///c:/x",
        ] {
            assert!(!is_app_page(&url(u)), "{u}");
        }
    }

    #[test]
    fn which_failures_mean_the_server_is_out_of_reach() {
        for code in [1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15] {
            assert!(is_unreachable(code), "{code}");
        }
        // Unknown, a client certificate problem, a cancelled load (the app refusing a
        // link), an unexpected error, a sign-in being asked for.
        for code in [0, 3, 14, 16, 17, 18, -1, 99] {
            assert!(!is_unreachable(code), "{code}");
        }
    }

    // ---- Single sign-on --------------------------------------------------------------

    #[test]
    fn what_counts_as_a_sign_in_provider() {
        let pin = Pin::new(HOME).unwrap();
        assert_eq!(pin.provider(IDP).unwrap().host(), "login.example.com");
        assert!(pin.provider("https://login.example.com:8443").is_some());
        for bad in [
            "",
            "login.example.com",
            "https://login.example.com/authorize",
            "https://login.example.com/?x=1",
            "https://a:b@login.example.com",
            "http://login.example.com",
            "http://127.0.0.1:9000",
            "http://localhost:9000",
            "file:///c:/x",
            "javascript:alert(1)",
            "tauri://localhost",
            // The server itself isn't another site.
            HOME,
            "https://home.example.org:443",
        ] {
            assert!(pin.provider(bad).is_none(), "{bad}");
        }
        assert!(pin
            .provider(&format!("https://{}.example.com", "a".repeat(300)))
            .is_none());
        // Plain http only for a provider on this computer, when the server is one too.
        let local = Pin::new("http://localhost:8093").unwrap();
        assert!(local.provider("http://127.0.0.1:9000").is_some());
        assert!(local.provider("http://localhost:9000").is_some());
        assert!(local.provider("http://login.example.com").is_none());
        assert!(local.provider("http://192.168.1.5:9000").is_none());
        assert!(local.provider("https://login.example.com").is_some());
        let lan = Pin::new("https://192.168.1.20:8443").unwrap();
        assert!(lan.provider("http://127.0.0.1:9000").is_none());
    }

    #[test]
    fn the_window_reaches_the_provider_only_through_the_servers_own_start() {
        let pin = Pin::new(HOME).unwrap();
        let idp = pin.provider(IDP);
        let idp = idp.as_ref();
        let start = url("https://home.example.org/api/auth/oidc/login?next=%2Fchat");
        let authorize = url("https://login.example.com/authorize?client_id=x&state=y");

        // The redirect that follows the server's start address.
        assert_eq!(pin.decide(&authorize, Some(&start), idp), Nav::SignIn);
        // Moving about inside the provider's site (its own redirects, its forms).
        assert_eq!(
            pin.decide(
                &url("https://login.example.com/login/step2"),
                Some(&authorize),
                idp
            ),
            Nav::SignIn
        );
        // And back to the server.
        assert_eq!(
            pin.decide(
                &url("https://home.example.org/api/auth/oidc/callback?code=1&state=y"),
                Some(&authorize),
                idp
            ),
            Nav::Stay
        );

        // A plain link to the provider from any other page is just a link: it opens outside.
        for from in [
            "https://home.example.org/chat",
            "https://home.example.org/login",
            "https://home.example.org/api/auth/oidc/callback",
            "https://home.example.org/api/auth/oidc/login/extra",
            "http://tauri.localhost/offline.html",
        ] {
            assert_eq!(
                pin.decide(&authorize, Some(&url(from)), idp),
                Nav::Outside,
                "from {from}"
            );
        }
        assert_eq!(pin.decide(&authorize, None, idp), Nav::Outside);
        // A look-alike of the start address on another site doesn't count.
        assert_eq!(
            pin.decide(
                &authorize,
                Some(&url("https://evil.example.net/api/auth/oidc/login")),
                idp
            ),
            Nav::Outside
        );
        // Look-alikes of the provider don't either.
        for u in [
            "https://login.example.com.evil.example.net/authorize",
            "http://login.example.com/authorize",
            "https://login.example.com:8443/authorize",
            "https://www.login.example.com/",
        ] {
            assert_ne!(pin.decide(&url(u), Some(&start), idp), Nav::SignIn, "{u}");
            assert_eq!(
                pin.decide(&url(u), Some(&authorize), idp),
                Nav::Outside,
                "{u} from the provider"
            );
        }
        assert_eq!(
            pin.decide(
                &url("https://sam:pw@login.example.com/authorize"),
                Some(&start),
                idp
            ),
            Nav::Refuse
        );
    }

    #[test]
    fn from_the_provider_everything_else_still_goes_outside_or_nowhere() {
        let pin = Pin::new(HOME).unwrap();
        let idp = pin.provider(IDP);
        let idp = idp.as_ref();
        let at = url("https://login.example.com/login");
        assert_eq!(
            pin.decide(&url("https://example.net/forgot-password"), Some(&at), idp),
            Nav::Outside
        );
        assert_eq!(
            pin.decide(
                &url("https://other-login.example.net/federated"),
                Some(&at),
                idp
            ),
            Nav::Outside
        );
        assert_eq!(
            pin.decide(&url("mailto:help@example.com"), Some(&at), idp),
            Nav::Outside
        );
        for u in [
            "file:///c:/windows/win.ini",
            "javascript:alert(1)",
            "ms-settings:privacy",
            "http://tauri.localhost/setup.html",
            "http://tauri.localhost/offline.html",
            "http://tauri.localhost/do/change-server",
            "blob:https://login.example.com/1",
        ] {
            assert_eq!(pin.decide(&url(u), Some(&at), idp), Nav::Refuse, "{u}");
        }
    }

    #[test]
    fn a_provider_we_have_not_heard_of_means_asking_the_server_again() {
        let pin = Pin::new(HOME).unwrap();
        let start = url("https://home.example.org/api/auth/oidc/login");
        let somewhere = url("https://new-login.example.com/authorize");
        // No provider known, or a different one: hold the window and ask.
        assert_eq!(pin.decide(&somewhere, Some(&start), None), Nav::AskSignIn);
        assert_eq!(
            pin.decide(&somewhere, Some(&start), pin.provider(IDP).as_ref()),
            Nav::AskSignIn
        );
        // Never over plain http, and never for anything but the step after the start address.
        assert_eq!(
            pin.decide(
                &url("http://new-login.example.com/authorize"),
                Some(&start),
                None
            ),
            Nav::Outside
        );
        assert_eq!(
            pin.decide(&url("http://127.0.0.1:9000/authorize"), Some(&start), None),
            Nav::Outside
        );
        assert_eq!(
            pin.decide(
                &somewhere,
                Some(&url("https://home.example.org/login")),
                None
            ),
            Nav::Outside
        );
        assert_eq!(
            pin.decide(&url("file:///c:/x"), Some(&start), None),
            Nav::Refuse
        );
        // A local test server may have a local provider.
        let local = Pin::new("http://localhost:8093").unwrap();
        let local_start = url("http://localhost:8093/api/auth/oidc/login");
        assert_eq!(
            local.decide(
                &url("http://127.0.0.1:9000/authorize"),
                Some(&local_start),
                None
            ),
            Nav::AskSignIn
        );
        assert_eq!(
            local.decide(
                &url("http://192.168.1.5:9000/authorize"),
                Some(&local_start),
                None
            ),
            Nav::Outside
        );
    }
}
