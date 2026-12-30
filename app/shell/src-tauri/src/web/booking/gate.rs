//! Where a booking may go: the public web, and nowhere else. Not the machines on the home
//! network (a router, a NAS), not this computer, and not the person's own Promptly, whether the
//! server asks for it, a link leads there or a page loads something from there.
//!
//! Addresses are looked at twice. By name here, so that the agent hears why; and by number where
//! the connection is made (`proxy.rs`), as any name can be made to lead to a machine at home.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use url::{Host, Url};

use crate::web::shield::record::is_home;

pub const NOT_WEB: &str =
    "That is not a web address. A booking can only open pages of the public web.";
pub const AT_HOME: &str = "That is on the person's own network or their own computer. A booking can only open pages of the public web.";
pub const OWN: &str = "That is the person's own Promptly. A booking can't open it.";

/// Only in a debug build, and only when asked for: pages of this computer, for the tests.
pub fn local_too() -> bool {
    cfg!(debug_assertions) && std::env::var_os("PP_BOOKING_LOCAL").is_some_and(|v| v == "1")
}

fn bare(host: &str) -> String {
    host.trim_end_matches('.').to_ascii_lowercase()
}

/// May a page of a booking be at this address? Otherwise why not.
pub fn may_open(url: &Url, own: Option<&Url>, local: bool) -> Result<(), &'static str> {
    if !crate::checks::is_web(url) {
        return Err(NOT_WEB);
    }
    may_reach(url.host_str().unwrap_or(""), own, local)
}

/// The same for a host alone.
pub fn may_reach(host: &str, own: Option<&Url>, local: bool) -> Result<(), &'static str> {
    let host = bare(host);
    // Whatever the port: what else runs there is theirs as well.
    let theirs = own.and_then(Url::host_str).map(bare);
    if theirs.is_some_and(|own| own == host) && !(local && is_this_computer(&host)) {
        return Err(OWN);
    }
    if local && is_this_computer(&host) {
        return Ok(());
    }
    match Host::parse(&host) {
        Ok(Host::Ipv4(ip)) if is_public(ip.into()) => Ok(()),
        Ok(Host::Ipv6(ip)) if is_public(ip.into()) => Ok(()),
        Ok(Host::Domain(name)) if !is_home(&name) => Ok(()),
        Err(_) => Err(NOT_WEB),
        _ => Err(AT_HOME),
    }
}

fn is_this_computer(host: &str) -> bool {
    host == "localhost" || host == "127.0.0.1"
}

/// The tests' own pages, when `local`.
pub fn may_connect(ip: IpAddr, local: bool) -> bool {
    is_public(ip) || (local && ip == IpAddr::V4(Ipv4Addr::LOCALHOST))
}

/// An address of the internet, and not of a network of somebody's own or of nobody.
pub fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => public4(ip),
        IpAddr::V6(ip) => public6(ip),
    }
}

fn public4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(ip.is_private()
        || ip.is_loopback()
        || ip.is_link_local()
        || ip.is_documentation()
        || ip.is_multicast()
        || a == 0
        || a >= 240
        // Shared by the customers of a provider, and used by networks such as Tailscale.
        || (a == 100 && (64..128).contains(&b))
        || (a == 192 && b == 0 && c == 0)
        || (a == 192 && b == 88 && c == 99)
        || (a == 198 && (b == 18 || b == 19)))
}

fn public6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    let four = |hi: u16, lo: u16| public4(Ipv4Addr::from(u32::from(hi) << 16 | u32::from(lo)));
    if ip.to_ipv4_mapped().is_some() {
        return four(s[6], s[7]);
    }
    // An old address on its way through a network of the new kind.
    if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return four(s[6], s[7]);
    }
    if s[0] == 0x2002 {
        return four(s[1], s[2]);
    }
    // What is given out to the public begins with these. Not the ones for tunnels, tests and books.
    s[0] & 0xe000 == 0x2000
        && !(s[0] == 0x2001 && (s[1] < 0x200 || s[1] == 0xdb8))
        && !(s[0] == 0x3fff && s[1] < 0x1000)
}

/// A machine on this computer's own network can have a number of the internet as well. Those
/// begin like this computer's own.
pub fn is_beside(ip: Ipv6Addr, mine: Ipv6Addr) -> bool {
    ip.octets()[..7] == mine.octets()[..7]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn may(url: &str, local: bool) -> Result<(), &'static str> {
        let own = Url::parse("https://home.example.org:8443").unwrap();
        may_open(&Url::parse(url).unwrap(), Some(&own), local)
    }

    #[test]
    fn only_the_public_web() {
        for ok in [
            "https://www.barber.example/book?x=1",
            "http://barber.example.com:8080/",
            "https://8.8.8.8/",
            "https://[2606:4700:4700::1111]/",
        ] {
            assert_eq!(may(ok, false), Ok(()), "{ok}");
        }
        for no in [
            "http://192.168.1.1/",
            "http://10.0.0.2:5000/",
            "http://172.20.1.1/",
            "http://169.254.169.254/latest/meta-data",
            "http://100.100.1.1/",
            "http://127.0.0.1:8080/",
            "http://0.0.0.0/",
            // The same number written in other ways.
            "http://2130706433/",
            "http://0x7f.1/",
            "http://0300.0250.1.1/",
            "http://localhost:3000/",
            "http://localhost./",
            "http://api.localhost/",
            "http://nas/",
            "http://nas.local/",
            "http://nas.local./",
            "http://router.lan/",
            "http://fritz.home.arpa/",
            "http://box.internal/",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://[fd00::1]/",
            "http://[::ffff:192.168.1.1]/",
            "http://[64:ff9b::c0a8:101]/",
            "http://[2002:c0a8:101::1]/",
        ] {
            assert_eq!(may(no, false), Err(AT_HOME), "{no}");
        }
        for no in [
            "file:///c:/Windows/win.ini",
            "chrome-extension://abc/vault.html",
            "edge://settings",
            "javascript:alert(1)",
            "data:text/html,hi",
            "about:blank",
            "ftp://example.org/",
            "https://sam:secret@barber.example/",
        ] {
            assert_eq!(may(no, true), Err(NOT_WEB), "{no}");
        }
    }

    #[test]
    fn never_the_persons_own_promptly() {
        for no in [
            "https://home.example.org:8443/api/me",
            "https://HOME.example.org/",
            "http://home.example.org.:8443/rooms",
        ] {
            assert_eq!(may(no, false), Err(OWN), "{no}");
            assert_eq!(may(no, true), Err(OWN), "{no}");
        }
        assert_eq!(may("https://example.org/", false), Ok(()));
    }

    #[test]
    fn for_the_tests_this_computer_and_nothing_else_at_home() {
        assert_eq!(may("http://127.0.0.1:8199/", true), Ok(()));
        assert_eq!(may("http://localhost:8199/", true), Ok(()));
        assert_eq!(may("http://192.168.1.1/", true), Err(AT_HOME));
        assert_eq!(may("http://127.0.0.2/", true), Err(AT_HOME));
        assert!(may_connect("127.0.0.1".parse().unwrap(), true));
        for no in ["127.0.0.1", "10.1.1.1", "::1", "fe80::2", "::ffff:10.0.0.1"] {
            assert!(!may_connect(no.parse().unwrap(), false), "{no}");
        }
        assert!(!may_connect("::1".parse().unwrap(), true));
    }

    #[test]
    fn a_machine_beside_this_one_is_known_by_how_its_number_begins() {
        let mine = "2a02:1234:5678:9a01::5".parse().unwrap();
        assert!(is_beside("2a02:1234:5678:9a07:1::1".parse().unwrap(), mine));
        assert!(!is_beside("2a02:1234:5678:1a01::5".parse().unwrap(), mine));
    }
}
