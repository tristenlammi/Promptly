//! The address of their Promptly server that a person types, and how it is told from anything
//! else that answers. Pure.
use url::{Host, Url};

/// What went wrong, in words for the person typing. No codes, no jargon.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum AddressError {
    Empty,
    NotAnAddress,
    NeedsHttps,
    HasSignIn,
}

impl std::fmt::Display for AddressError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Empty => "Type the address you use to open Promptly in your browser.",
            Self::NotAnAddress => "That doesn't look like a web address. It should look like promptly.example.com.",
            Self::NeedsHttps => "That address starts with http. Promptly needs a secure address, one that starts with https.",
            Self::HasSignIn => "Leave out any name or password. Just the address, like promptly.example.com.",
        })
    }
}

/// This computer itself. The only place plain http is accepted, the same rule as
/// Promptly's other apps.
fn is_this_computer(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(d) => *d == "localhost" || d.ends_with(".localhost"),
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    }
}

/// Turns what was typed into an origin: `https://host[:port]`, or `http://` on this computer
/// only. Forgiving about what people paste: no scheme means https, and a path, query or
/// fragment (a copied `https://home.example.org/chat?x=1`) is dropped. A name or password in
/// the address is refused rather than dropped, since it's never what was meant.
pub fn normalise(input: &str) -> Result<String, AddressError> {
    let typed = input.trim();
    if typed.is_empty() {
        return Err(AddressError::Empty);
    }
    if typed
        .chars()
        .any(|c| c.is_whitespace() || c.is_control() || c == '\\')
    {
        return Err(AddressError::NotAnAddress);
    }
    let with_scheme = if typed.contains("://") {
        typed.to_string()
    } else {
        format!("https://{typed}")
    };
    let url = Url::parse(&with_scheme).map_err(|_| AddressError::NotAnAddress)?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(AddressError::NotAnAddress);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(AddressError::HasSignIn);
    }
    let host = url.host().ok_or(AddressError::NotAnAddress)?;
    if let Host::Domain(d) = &host {
        // "promptly" alone, or "promptly..com": a typo, not a server.
        if d.is_empty()
            || d.split('.').any(str::is_empty)
            || (!d.contains('.') && *d != "localhost")
        {
            return Err(AddressError::NotAnAddress);
        }
    }
    if url.scheme() == "http" && !is_this_computer(&host) {
        return Err(AddressError::NeedsHttps);
    }
    Ok(url.origin().ascii_serialization())
}

/// The public, signed-out endpoint every Promptly server has.
pub fn health_url(origin: &str) -> String {
    format!("{origin}/api/health")
}

/// Largest health answer we'll read. The real one is a few hundred bytes.
pub const HEALTH_MAX_BYTES: usize = 64 * 1024;

/// Is this a Promptly server answering? A server that's up but unwell (503, "degraded")
/// still counts: it is Promptly, and its own pages say what's wrong better than we can.
pub fn is_promptly_health(status: u16, body: &[u8]) -> bool {
    if !(status == 200 || status == 503) || body.len() > HEALTH_MAX_BYTES {
        return false;
    }
    serde_json::from_slice::<serde_json::Value>(body)
        .is_ok_and(|v| v["service"] == "promptly-backend")
}

/// The public, signed-out endpoint the server's own sign-in page reads: is single sign-on
/// on, and which site does its button lead to?
pub fn sso_status_url(origin: &str) -> String {
    format!("{origin}/api/auth/sso-status")
}

/// The sign-in provider's origin from that answer, as text still to be checked
/// (`Pin::provider`). `None` when single sign-on is off, the answer isn't the expected shape,
/// or the server doesn't name one.
pub fn provider_from_sso_status(status: u16, body: &[u8]) -> Option<String> {
    if status != 200 || body.len() > HEALTH_MAX_BYTES {
        return None;
    }
    let v = serde_json::from_slice::<serde_json::Value>(body).ok()?;
    if v["enabled"] != true {
        return None;
    }
    v["provider_origin"].as_str().map(str::to_string)
}

/// Why the address on the first screen didn't work out, once we tried it.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum CheckError {
    Unreachable,
    NotTrusted,
    NotPromptly,
}

impl std::fmt::Display for CheckError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::Unreachable => "Couldn't reach that address. Check the spelling, and that this computer is online.",
            Self::NotTrusted => "This computer doesn't trust that server's security certificate, so it's not safe to connect.",
            Self::NotPromptly => "Something answered at that address, but it isn't Promptly. Check the address and try again.",
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_people_type_becomes_an_origin() {
        for (typed, origin) in [
            ("home.example.org", "https://home.example.org"),
            ("  home.example.org  ", "https://home.example.org"),
            ("https://home.example.org/", "https://home.example.org"),
            (
                "HTTPS://Home.Example.ORG:8443",
                "https://home.example.org:8443",
            ),
            ("https://home.example.org:443", "https://home.example.org"),
            // Pasted from the browser's address bar.
            (
                "https://home.example.org/chat/123?tab=files#top",
                "https://home.example.org",
            ),
            ("home.example.org/login", "https://home.example.org"),
            ("home.example.org:8443", "https://home.example.org:8443"),
            ("192.168.1.20:8443", "https://192.168.1.20:8443"),
            ("http://localhost:8093", "http://localhost:8093"),
            ("http://127.0.0.1:8093/", "http://127.0.0.1:8093"),
            ("http://app.localhost", "http://app.localhost"),
            ("http://[::1]:8093", "http://[::1]:8093"),
            ("localhost:8093", "https://localhost:8093"),
        ] {
            assert_eq!(normalise(typed).as_deref(), Ok(origin), "{typed}");
        }
    }

    #[test]
    fn plain_http_only_on_this_computer() {
        for typed in [
            "http://home.example.org",
            "http://192.168.1.20:8091",
            "http://localhost.example.org",
            "http://10.0.0.5",
        ] {
            assert_eq!(normalise(typed), Err(AddressError::NeedsHttps), "{typed}");
        }
    }

    #[test]
    fn things_that_are_not_addresses() {
        assert_eq!(normalise(""), Err(AddressError::Empty));
        assert_eq!(normalise("   "), Err(AddressError::Empty));
        for typed in [
            "promptly",
            "my promptly server",
            "ftp://home.example.org",
            "file:///c:/windows/system32/calc.exe",
            "javascript://home.example.org/%0aalert(1)",
            "https://",
            "https://home.example.org:notaport",
            "https://home.example.org:99999",
            "home..example.org",
            "home.example.org\\@evil.example.net",
            "https://home.example.org\n.evil.example.net",
        ] {
            assert_eq!(normalise(typed), Err(AddressError::NotAnAddress), "{typed}");
        }
        for typed in [
            "https://sam:secret@home.example.org",
            "sam@home.example.org",
            "https://home.example.org@evil.example.net/",
        ] {
            assert_eq!(normalise(typed), Err(AddressError::HasSignIn), "{typed}");
        }
    }

    #[test]
    fn the_messages_are_plain_words() {
        let all = [
            AddressError::Empty,
            AddressError::NotAnAddress,
            AddressError::NeedsHttps,
            AddressError::HasSignIn,
        ]
        .map(|e| e.to_string());
        let checks = [
            CheckError::Unreachable,
            CheckError::NotTrusted,
            CheckError::NotPromptly,
        ]
        .map(|e| e.to_string());
        for text in all.into_iter().chain(checks) {
            assert!(text.ends_with('.'), "{text}");
            for jargon in ["URL", "origin", "scheme", "invalid", "error", "TLS", "host"] {
                assert!(!text.contains(jargon), "{text}");
            }
        }
    }

    #[test]
    fn only_promptly_counts_as_promptly() {
        let ok = br#"{"status":"ok","service":"promptly-backend","components":{"postgres":{"ok":true}}}"#;
        let degraded = br#"{"status":"degraded","service":"promptly-backend","components":{}}"#;
        assert!(is_promptly_health(200, ok));
        assert!(is_promptly_health(503, degraded));
        assert!(!is_promptly_health(404, ok));
        assert!(!is_promptly_health(302, ok));
        assert!(!is_promptly_health(200, b"<html>It works!</html>"));
        assert!(!is_promptly_health(200, br#"{"status":"ok"}"#));
        assert!(!is_promptly_health(200, br#"{"service":"something-else"}"#));
        assert!(!is_promptly_health(
            200,
            br#"{"service":["promptly-backend"]}"#
        ));
        assert!(!is_promptly_health(200, b""));
        let mut huge = ok.to_vec();
        huge.resize(HEALTH_MAX_BYTES + 1, b' ');
        assert!(!is_promptly_health(200, &huge));
    }

    #[test]
    fn the_sign_in_provider_comes_from_the_servers_public_answer() {
        assert_eq!(
            sso_status_url("https://home.example.org"),
            "https://home.example.org/api/auth/sso-status"
        );
        let on = br#"{"enabled":true,"button_label":"Sign in with Home","provider_origin":"https://login.example.com"}"#;
        assert_eq!(
            provider_from_sso_status(200, on).as_deref(),
            Some("https://login.example.com")
        );
        for (status, body) in [
            (
                200,
                &br#"{"enabled":false,"provider_origin":"https://login.example.com"}"#[..],
            ),
            (
                200,
                &br#"{"enabled":true,"button_label":"x","provider_origin":null}"#[..],
            ),
            (200, &br#"{"enabled":true}"#[..]),
            (
                200,
                &br#"{"enabled":"true","provider_origin":"https://login.example.com"}"#[..],
            ),
            (
                200,
                &br#"{"enabled":true,"provider_origin":["https://login.example.com"]}"#[..],
            ),
            (200, &b"<html>"[..]),
            (200, &b""[..]),
            (404, on),
            (503, on),
        ] {
            assert_eq!(
                provider_from_sso_status(status, body),
                None,
                "{status} {}",
                String::from_utf8_lossy(body)
            );
        }
        let mut huge = on.to_vec();
        huge.resize(HEALTH_MAX_BYTES + 1, b' ');
        assert_eq!(provider_from_sso_status(200, &huge), None);
    }

    #[test]
    fn health_address() {
        assert_eq!(
            health_url("https://home.example.org"),
            "https://home.example.org/api/health"
        );
    }
}
