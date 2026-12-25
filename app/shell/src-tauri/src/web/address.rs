//! What is typed in the address box.

use url::Url;

/// What was typed in the address box: an address, or words to look for.
pub fn address(typed: &str) -> Option<Url> {
    known(typed).or_else(|| search(typed))
}

/// A search for these words, also when they look like an address.
pub fn search(typed: &str) -> Option<Url> {
    let typed = typed.trim();
    if typed.is_empty() {
        return None;
    }
    let mut url = Url::parse("https://www.google.com/search").ok()?;
    url.query_pairs_mut().append_pair("q", typed);
    Some(url)
}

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
    fn what_is_typed_is_an_address_or_a_search() {
        let go = |s: &str| address(s).map(|u| u.to_string()).unwrap_or_default();
        assert_eq!(go("example.com/a"), "https://example.com/a");
        assert_eq!(go("http://localhost:8093"), "http://localhost:8093/");
        assert_eq!(go("localhost:8093/x"), "http://localhost:8093/x");
        assert_eq!(go("192.168.1.4"), "http://192.168.1.4/");
        assert_eq!(go("192.168.1.10:7878"), "http://192.168.1.10:7878/");
        assert_eq!(go("nas:8080/x"), "http://nas:8080/x");
        assert_eq!(go("tower.local"), "http://tower.local/");
        assert_eq!(
            go("note: buy milk"),
            "https://www.google.com/search?q=note%3A+buy+milk"
        );
        assert_eq!(
            go("best pizza"),
            "https://www.google.com/search?q=best+pizza"
        );
        assert_eq!(
            go("javascript:alert(1)"),
            "https://www.google.com/search?q=javascript%3Aalert%281%29"
        );
        assert_eq!(address("  "), None);
        assert_eq!(known("pizza"), None);
        assert_eq!(
            search("192.168.1.4").map(|u| u.to_string()).as_deref(),
            Some("https://www.google.com/search?q=192.168.1.4")
        );
    }
}
