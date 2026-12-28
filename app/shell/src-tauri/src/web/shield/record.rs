//! What the person chose about ads and trackers in one browser profile, and what that comes to for
//! an address. The ad blocker keeps settings of its own, in the engine; they are made from this
//! (`want`), so that a new version, or another profile, starts out as the person had it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::Url;

/// The ad blocker's own four modes, by its own numbers.
pub const OFF: u8 = 0;
pub const LIGHT: u8 = 1;
pub const NORMAL: u8 = 2;
pub const STRONG: u8 = 3;

/// What names on a home network end in (`isHomeHost` in `frontend/src/passwords/core/match.ts`).
const HOME_ENDS: [&str; 7] = [
    "local",
    "lan",
    "home",
    "internal",
    "localdomain",
    "localhost",
    "home.arpa",
];

/// Lists that are on until the person says no, and are not on by themselves.
const OURS: [&str; 1] = ["adguard-spyware-url"];

/// More sites than anyone sets by hand.
const MOST: usize = 2_000;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Record {
    /// Off altogether.
    pub off: bool,
    /// Sites that are not at `NORMAL`, by name. It goes for what is under the name too.
    pub sites: BTreeMap<String, u8>,
    /// Machines on the home network where it was turned on.
    pub home: BTreeSet<String>,
    /// Lists turned on or off, where that is not how they come.
    pub lists: BTreeMap<String, bool>,
    /// Sites that may open windows by themselves.
    pub popups: BTreeSet<String>,
    /// What the ad blocker was last given, and which lists it then had.
    pub given: Option<Given>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Given {
    pub id: String,
    pub want: Value,
    pub lists: Vec<String>,
}

/// A machine on a home network, by its address: an IP address, a single name, or a name under an
/// ending no public site has.
pub fn is_home(host: &str) -> bool {
    let under = |end: &str| host.strip_suffix(end).is_some_and(|h| h.ends_with('.'));
    host.starts_with('[')
        || host.parse::<std::net::Ipv4Addr>().is_ok()
        || !host.contains('.')
        || HOME_ENDS.iter().any(|end| under(end))
}

/// The name a site is kept under: `www.` is the same site to a person.
pub fn site_of(url: &str) -> Option<String> {
    let text = url.trim();
    let whole = match text.contains("://") {
        true => text.to_owned(),
        false => format!("https://{text}"),
    };
    let url = Url::parse(&whole).ok()?;
    let host = url.host_str()?.trim_end_matches('.');
    let web = matches!(url.scheme(), "http" | "https") && !host.is_empty();
    let bare = host.strip_prefix("www.").filter(|h| h.contains('.'));
    web.then(|| bare.unwrap_or(host).to_owned())
}

/// The name itself and every name above it.
fn above(host: &str) -> impl Iterator<Item = &str> {
    std::iter::successors(Some(host), |h| h.split_once('.').map(|(_, rest)| rest))
}

impl Record {
    /// What goes for a site.
    pub fn level(&self, host: &str) -> u8 {
        if is_home(host) {
            return if self.home.contains(host) {
                NORMAL
            } else {
                OFF
            };
        }
        above(host)
            .find_map(|h| self.sites.get(h).copied())
            .unwrap_or(NORMAL)
    }

    /// Sets a site. What was said of a name above or under it gives way, as in the ad blocker.
    pub fn set(&mut self, host: &str, level: u8) {
        if is_home(host) {
            self.home.remove(host);
            if level > OFF && self.home.len() < MOST {
                self.home.insert(host.to_owned());
            }
            return;
        }
        let under = format!(".{host}");
        self.sites
            .retain(|h, _| !h.ends_with(&under) && !above(host).any(|a| a == h));
        if level != NORMAL && level <= STRONG && self.sites.len() < MOST {
            self.sites.insert(host.to_owned(), level);
        }
    }

    /// Whether a page may open windows without a click.
    pub fn opens_windows(&self, host: &str) -> bool {
        is_home(host) || above(host).any(|h| self.popups.contains(h))
    }

    /// The same for the ad blocker: its modes, its lists, and the rule for the home network.
    pub fn want(&self) -> Value {
        let at = |level: u8| -> Vec<&str> {
            let of = self.sites.iter().filter(|(_, l)| **l == level);
            of.map(|(h, _)| h.as_str()).collect()
        };
        // A name that is off cannot have one under it that is on. The others under that one are
        // left alone by the rule for the home network, which goes by `ends`.
        let ends = HOME_ENDS
            .iter()
            .filter(|e| !self.home.iter().any(|h| above(h).any(|a| a == **e)));
        let mut none = at(OFF);
        none.extend(ends);
        none.sort_unstable();
        let mut lists = self.lists.clone();
        for id in OURS {
            lists.entry(id.to_owned()).or_insert(true);
        }
        json!({
            "none": none, "basic": at(LIGHT), "complete": at(STRONG),
            "home": self.home, "ends": HOME_ENDS, "lists": lists,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_home_network_is_known_by_its_addresses() {
        for h in [
            "192.168.1.10",
            "[fe80::1]",
            "nas",
            "localhost",
            "tower.local",
            "box.home.arpa",
        ] {
            assert!(is_home(h), "{h}");
            assert_eq!(Record::default().level(h), OFF, "{h}");
        }
        for h in [
            "example.org",
            "local.example.org",
            "mylocal",
            "1.2.3.example.org",
        ] {
            assert_eq!(is_home(h), h == "mylocal", "{h}");
        }
    }

    #[test]
    fn a_site_is_one_name() {
        let of = |t: &str| site_of(t);
        assert_eq!(
            of("https://www.example.org/a?b").as_deref(),
            Some("example.org")
        );
        assert_eq!(of("Example.ORG").as_deref(), Some("example.org"));
        assert_eq!(of("http://www.com/").as_deref(), Some("www.com"));
        assert_eq!(
            of("http://192.168.1.10:8080/").as_deref(),
            Some("192.168.1.10")
        );
        assert_eq!(of("chrome-extension://abc/x.html"), None);
        assert_eq!(of(""), None);
    }

    #[test]
    fn a_site_goes_for_what_is_under_it() {
        let mut r = Record::default();
        assert_eq!(r.level("shop.example.org"), NORMAL);
        r.set("example.org", OFF);
        assert_eq!(r.level("shop.example.org"), OFF);
        assert_eq!(r.level("notexample.org"), NORMAL);
        // Said of one part of it, the rest is as it comes again.
        r.set("shop.example.org", STRONG);
        assert_eq!(r.level("shop.example.org"), STRONG);
        assert_eq!(r.level("example.org"), NORMAL);
        r.set("example.org", LIGHT);
        assert_eq!(r.sites.len(), 1);
        r.set("example.org", NORMAL);
        assert_eq!(r, Record::default());
    }

    #[test]
    fn one_machine_at_home_can_be_on() {
        let mut r = Record::default();
        r.set("tower.local", NORMAL);
        assert_eq!(r.level("tower.local"), NORMAL);
        assert_eq!(r.level("nas.local"), OFF);
        let none = r.want()["none"].to_string();
        assert!(!none.contains("\"local\"") && none.contains("\"lan\""));
        // The others under `.local` stay off by the rule for the home network.
        let want = r.want();
        assert!(want["ends"].to_string().contains("\"local\""));
        assert_eq!(want["home"], json!(["tower.local"]));
        r.set("tower.local", OFF);
        assert_eq!(r, Record::default());
    }

    #[test]
    fn what_it_wants_says_each_site_once() {
        let mut r = Record::default();
        r.set("a.example", OFF);
        r.set("b.example", LIGHT);
        r.set("c.example", STRONG);
        let want = r.want();
        assert!(want["none"].to_string().contains("a.example"));
        assert_eq!(want["basic"], json!(["b.example"]));
        assert_eq!(want["complete"], json!(["c.example"]));
    }

    #[test]
    fn links_are_cleaned_until_the_person_says_no() {
        let mut r = Record::default();
        assert_eq!(r.want()["lists"], json!({ "adguard-spyware-url": true }));
        r.lists.insert("adguard-spyware-url".into(), false);
        assert_eq!(r.want()["lists"], json!({ "adguard-spyware-url": false }));
    }

    #[test]
    fn windows_open_where_they_may() {
        let mut r = Record::default();
        assert!(!r.opens_windows("example.org"));
        assert!(r.opens_windows("192.168.1.10"));
        r.popups.insert("example.org".into());
        assert!(r.opens_windows("pay.example.org"));
    }
}
