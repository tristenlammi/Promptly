//! What is typed in the address box: is it an address? Other words are looked for (`search.rs`).

use url::Url;

/// Names a home network gives its machines. They have no certificate the web would know.
const AT_HOME: [&str; 5] = [".local", ".lan", ".home", ".internal", ".home.arpa"];

/// What was typed, when it is an address.
pub fn known(typed: &str) -> Option<Url> {
    let typed = typed.trim();
    if let Ok(url) = Url::parse(typed) {
        if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
            return Some(url);
        }
    }
    let host = typed.split(['/', '?', '#']).next().unwrap_or("");
    let (name, port) = host.split_once(':').unwrap_or((host, ""));
    let local = name == "localhost"
        || name.parse::<std::net::Ipv4Addr>().is_ok()
        || AT_HOME.iter().any(|end| name.ends_with(end))
        // `nas:8080`: a word with a port is a machine.
        || (!name.is_empty() && !name.contains('.') && port.parse::<u16>().is_ok_and(|p| p > 0));
    if !typed.contains(char::is_whitespace)
        && (local || (name.contains('.') && !name.ends_with('.')))
    {
        let scheme = if local { "http" } else { "https" };
        if let Ok(url) = Url::parse(&format!("{scheme}://{typed}")) {
            return Some(url);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_is_told_from_other_words() {
        let go = |s: &str| known(s).map(|u| u.to_string()).unwrap_or_default();
        assert_eq!(go("example.com/a"), "https://example.com/a");
        assert_eq!(go("http://localhost:8093"), "http://localhost:8093/");
        assert_eq!(go("localhost:8093/x"), "http://localhost:8093/x");
        assert_eq!(go("192.168.1.4"), "http://192.168.1.4/");
        assert_eq!(go("192.168.1.10:7878"), "http://192.168.1.10:7878/");
        assert_eq!(go("nas:8080/x"), "http://nas:8080/x");
        assert_eq!(go("tower.local"), "http://tower.local/");
        for words in [
            "note: buy milk",
            "best pizza",
            "javascript:alert(1)",
            "  ",
            "pizza",
        ] {
            assert_eq!(known(words), None, "{words}");
        }
    }
}
