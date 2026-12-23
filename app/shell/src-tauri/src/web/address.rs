//! What is typed in the address box.

use url::Url;

/// What was typed in the address box: an address, or words to look for.
pub fn address(typed: &str) -> Option<Url> {
    let typed = typed.trim();
    if typed.is_empty() {
        return None;
    }
    if let Ok(url) = Url::parse(typed) {
        if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
            return Some(url);
        }
    }
    let host = typed.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.split(':').next().unwrap_or("");
    let local = name == "localhost" || name.parse::<std::net::Ipv4Addr>().is_ok();
    if !typed.contains(char::is_whitespace)
        && (local || (name.contains('.') && !name.ends_with('.')))
    {
        let scheme = if local { "http" } else { "https" };
        if let Ok(url) = Url::parse(&format!("{scheme}://{typed}")) {
            return Some(url);
        }
    }
    let mut url = Url::parse("https://www.google.com/search").ok()?;
    url.query_pairs_mut().append_pair("q", typed);
    Some(url)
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
        assert_eq!(
            go("best pizza"),
            "https://www.google.com/search?q=best+pizza"
        );
        assert_eq!(
            go("javascript:alert(1)"),
            "https://www.google.com/search?q=javascript%3Aalert%281%29"
        );
        assert_eq!(address("  "), None);
    }
}
