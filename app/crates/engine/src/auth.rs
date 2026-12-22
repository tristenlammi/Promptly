//! Who may connect: the token, where a browser says the page came from, and the host name
//! the request was sent to.

/// Compare two secrets in time that does not depend on where they differ.
pub fn same_secret(given: &str, expected: &str) -> bool {
    let a = given.as_bytes();
    let b = expected.as_bytes();
    // The length is not secret (it is fixed for a generated token).
    let mut diff = (a.len() != b.len()) as u8;
    for (i, expected_byte) in b.iter().enumerate() {
        let x = a.get(i).copied().unwrap_or(0);
        diff |= x ^ expected_byte;
    }
    diff == 0
}

/// A browser `Origin` the engine talks to: none at all (a program, not a page), the desktop
/// shell's own, or a page served from this computer.
pub fn origin_allowed(origin: Option<&str>) -> bool {
    let Some(origin) = origin else {
        return true;
    };
    let origin = origin.trim().to_ascii_lowercase();
    if matches!(
        origin.as_str(),
        "tauri://localhost" | "http://tauri.localhost" | "https://tauri.localhost"
    ) {
        return true;
    }
    for host in ["http://localhost", "http://127.0.0.1"] {
        if let Some(rest) = origin.strip_prefix(host) {
            if rest.is_empty() {
                return true;
            }
            if let Some(port) = rest.strip_prefix(':') {
                return !port.is_empty()
                    && port.len() <= 5
                    && port.bytes().all(|b| b.is_ascii_digit());
            }
        }
    }
    false
}

/// A `Host` header the engine answers: `127.0.0.1` or `localhost`, with or without a port.
/// Anything else (or none) is a page that reached this port through a name of its own (DNS
/// rebinding) and is refused.
pub fn host_allowed(host: Option<&str>) -> bool {
    let Some(host) = host else {
        return false;
    };
    let host = host.trim().to_ascii_lowercase();
    for name in ["127.0.0.1", "localhost"] {
        if let Some(rest) = host.strip_prefix(name) {
            if rest.is_empty() {
                return true;
            }
            if let Some(port) = rest.strip_prefix(':') {
                return !port.is_empty()
                    && port.len() <= 5
                    && port.bytes().all(|b| b.is_ascii_digit());
            }
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hosts() {
        for ok in ["127.0.0.1", "127.0.0.1:4100", "localhost", "LOCALHOST:5173"] {
            assert!(host_allowed(Some(ok)), "{ok} refused");
        }
        for bad in [
            None,
            Some(""),
            Some("evil.example"),
            Some("evil.example:4100"),
            Some("localhost.evil.example"),
            Some("127.0.0.1.nip.io"),
            Some("127.0.0.1:"),
            Some("127.0.0.1:80x"),
            Some("0.0.0.0:4100"),
        ] {
            assert!(!host_allowed(bad), "{bad:?} let through");
        }
    }

    #[test]
    fn secrets() {
        assert!(same_secret("abc", "abc"));
        assert!(!same_secret("abd", "abc"));
        assert!(!same_secret("ab", "abc"));
        assert!(!same_secret("abcd", "abc"));
        assert!(!same_secret("", "abc"));
    }

    #[test]
    fn origins() {
        for ok in [
            None,
            Some("tauri://localhost"),
            Some("http://tauri.localhost"),
            Some("https://tauri.localhost"),
            Some("http://localhost"),
            Some("http://localhost:5173"),
            Some("http://127.0.0.1:41234"),
            Some("HTTP://LOCALHOST:1"),
        ] {
            assert!(origin_allowed(ok), "{ok:?} refused");
        }
        for bad in [
            "http://evil.example",
            "http://localhost.evil.example",
            "http://localhost:80.evil.example",
            "http://127.0.0.1.nip.io",
            "https://localhost:443/x",
            "null",
            "http://localhost:",
            "file://",
        ] {
            assert!(!origin_allowed(Some(bad)), "{bad} let through");
        }
    }
}
