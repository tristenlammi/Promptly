//! The pages of the history in memory while the address box is in use: small, and read from one
//! end to the other for every key, which is quicker than asking the database. Also how well a
//! page matches what is typed. No web view and no disk here, so all of it can be tested.

use std::collections::HashMap;

use memchr::memmem::Finder;
use serde::Serialize;
use url::Url;

/// More pages than this are only in the list, not in what is suggested.
pub const MOST: usize = 100_000;
const DAY: f32 = 86_400_000.0;
/// Of a page's title and address, this much is looked at.
const LOOKED_AT: usize = 240;

#[derive(Debug, Clone, PartialEq)]
pub struct Page {
    pub id: i64,
    pub url: String,
    pub title: String,
    pub visits: u32,
    pub typed: u32,
    pub last: i64,
}

/// A page as it is searched: its address without `https://www.`, a line break, its title.
struct Row {
    id: i64,
    last: i64,
    start: u32,
    len: u16,
    url: u16,
    host: u16,
    visits: u16,
    typed: u16,
    from: u8,
}

/// How an address began.
const HTTPS: u8 = 1;
const WWW: u8 = 2;

struct Site {
    visits: u32,
    typed: u32,
    last: i64,
    /// How its address begins, by the page of it that is used most.
    from: u8,
    most: u32,
}

#[derive(Default)]
pub struct Index {
    text: String,
    rows: Vec<Row>,
    /// By name, and port when there is one: on a home server each is a site of its own.
    sites: HashMap<Box<str>, Site>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Found {
    pub id: i64,
    pub score: f32,
}

/// An address that begins with what is typed, for the rest of it to be filled in.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Start {
    /// Without `https://www.`.
    pub text: String,
    /// Empty for a page: the address as it is written is the store's to say.
    pub url: String,
    pub page: Option<i64>,
    pub score: f32,
    pub visits: u32,
    pub typed: u32,
}

/// Small letters without their accents, so that "zurich" finds Zürich.
pub fn fold(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii() {
            out.push(c.to_ascii_lowercase());
        } else {
            out.push(plain(c.to_lowercase().next().unwrap_or(c)));
        }
    }
    out
}

fn plain(c: char) -> char {
    match c {
        'à'..='å' | 'ā' | 'ă' | 'ą' => 'a',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' => 'c',
        'ď' | 'đ' => 'd',
        'è'..='ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
        'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
        'ì'..='ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => 'i',
        'ĺ' | 'ļ' | 'ľ' | 'ł' => 'l',
        'ñ' | 'ń' | 'ņ' | 'ň' => 'n',
        'ò'..='ö' | 'ø' | 'ō' | 'ŏ' | 'ő' => 'o',
        'ŕ' | 'ŗ' | 'ř' => 'r',
        'ś' | 'ŝ' | 'ş' | 'š' | 'ș' => 's',
        'ţ' | 'ť' | 'ț' => 't',
        'ù'..='ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' => 'u',
        'ý' | 'ÿ' => 'y',
        'ź' | 'ż' | 'ž' => 'z',
        c => c,
    }
}

/// The words somebody looks for.
pub fn words(text: &str) -> Vec<String> {
    let mut words: Vec<String> = fold(text)
        .split_whitespace()
        .take(8)
        .map(str::to_owned)
        .collect();
    if let [one] = &mut words[..] {
        *one = bare_typed(one).0.to_owned();
        if one.is_empty() {
            words.clear();
        }
    }
    words
}

/// An address without how it begins, and that beginning.
fn bare(url: &str) -> (&str, u8) {
    let (rest, https) = match url.strip_prefix("https://") {
        Some(rest) => (rest, HTTPS),
        None => (url.strip_prefix("http://").unwrap_or(url), 0),
    };
    match rest.strip_prefix("www.") {
        Some(rest) if rest.contains('.') => (rest, https | WWW),
        _ => (rest, https),
    }
}

/// The same of what is being typed, where nothing may stand after `www.` yet.
fn bare_typed(typed: &str) -> (&str, u8) {
    let (rest, from) = bare(typed);
    match rest.strip_prefix("www.") {
        Some(rest) => (rest, from | WWW),
        None => (rest, from),
    }
}

fn whole(from: u8, rest: &str) -> String {
    let scheme = if from & HTTPS > 0 { "https" } else { "http" };
    let www = if from & WWW > 0 { "www." } else { "" };
    format!("{scheme}://{www}{rest}")
}

fn cut(text: &str) -> &str {
    let mut at = text.len().min(LOOKED_AT);
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    &text[..at]
}

/// How much a page is used: often, lately, and by typing its address, which says most.
pub fn worth(visits: u32, typed: u32, last: i64, now: i64) -> f32 {
    let days = (now - last).max(0) as f32 / DAY;
    let lately = 0.2 + 0.8 / (1.0 + days / 10.0);
    let often = (1.0 + visits as f32 + 4.0 * typed as f32).log2();
    lately * (often + if typed > 0 { 1.5 } else { 0.0 })
}

/// How good the best place is where a word stands in a page, from 0 (nowhere) to 1.
fn place(word: &Finder, text: &str, host: usize, url: usize) -> f32 {
    let short = word.needle().len() < 3;
    let bytes = text.as_bytes();
    let mut best = 0.0f32;
    for at in word.find_iter(bytes) {
        let begins = at == 0 || !bytes[at - 1].is_ascii_alphanumeric() && bytes[at - 1] < 0x80;
        let here = match (begins, at) {
            (true, 0) => 1.0,
            (true, at) if at < host => 0.85,
            (true, at) if at == url + 1 => 0.85,
            (true, at) if at > url => 0.75,
            (true, _) => 0.55,
            // One or two letters stand in the middle of nearly everything.
            _ if short => 0.0,
            (false, at) if at < host => 0.4,
            (false, at) if at > url => 0.3,
            (false, _) => 0.2,
        };
        best = best.max(here);
        // Nothing better comes after the address's own beginning, or after a title's word.
        if best >= 0.85 || (at > url && best >= 0.75) {
            break;
        }
    }
    best
}

impl Index {
    pub fn new(pages: &[Page]) -> Self {
        let mut index = Self {
            text: String::with_capacity(pages.iter().map(|p| p.url.len() + p.title.len()).sum()),
            rows: Vec::with_capacity(pages.len()),
            sites: HashMap::new(),
        };
        for p in pages {
            index.push(p);
            index.count(p, p.visits, p.typed);
        }
        index
    }

    fn push(&mut self, p: &Page) {
        let row = self.write(p);
        self.rows.push(row);
    }

    fn write(&mut self, p: &Page) -> Row {
        let url = fold(&p.url);
        let (rest, from) = bare(&url);
        let rest = cut(rest);
        let start = self.text.len();
        self.text.push_str(rest);
        self.text.push('\n');
        // A page without a title has its address for one.
        if !p.title.contains("://") {
            self.text.push_str(cut(&fold(&p.title)));
        }
        Row {
            id: p.id,
            last: p.last,
            start: start as u32,
            len: (self.text.len() - start) as u16,
            url: rest.len() as u16,
            host: rest.find(['/', '?', '#']).unwrap_or(rest.len()) as u16,
            visits: p.visits.min(u16::MAX.into()) as u16,
            typed: p.typed.min(u16::MAX.into()) as u16,
            from,
        }
    }

    fn count(&mut self, p: &Page, visits: u32, typed: u32) {
        let url = fold(&p.url);
        let (rest, from) = bare(&url);
        let host = &rest[..rest.find(['/', '?', '#']).unwrap_or(rest.len())];
        if !self.sites.contains_key(host) {
            let new = Site {
                visits: 0,
                typed: 0,
                last: 0,
                from,
                most: 0,
            };
            self.sites.insert(host.into(), new);
        }
        if let Some(s) = self.sites.get_mut(host) {
            s.visits += visits;
            s.typed += typed;
            s.last = s.last.max(p.last);
            if p.visits > s.most {
                (s.most, s.from) = (p.visits, from);
            }
        }
    }

    /// A page was visited, or got another title.
    pub fn touch(&mut self, p: &Page) {
        let row = self.write(p);
        let (visits, typed) = match self.rows.iter_mut().find(|r| r.id == p.id) {
            Some(had) => {
                let more = (
                    row.visits.saturating_sub(had.visits),
                    row.typed.saturating_sub(had.typed),
                );
                *had = row;
                more
            }
            None => {
                let all = (row.visits, row.typed);
                self.rows.push(row);
                all
            }
        };
        self.count(p, visits.into(), typed.into());
    }

    fn of(&self, r: &Row) -> &str {
        &self.text[r.start as usize..r.start as usize + r.len as usize]
    }

    /// The pages that have every word, the best ones first. With no words: those used most.
    pub fn find(&self, text: &str, now: i64, most: usize) -> Vec<Found> {
        let words = words(text);
        let finders: Vec<Finder> = words.iter().map(|w| Finder::new(w.as_str())).collect();
        let mut found: Vec<Found> = Vec::new();
        'rows: for r in &self.rows {
            let mut fits = 0.0;
            if !finders.is_empty() {
                let text = self.of(r);
                for w in &finders {
                    let here = place(w, text, r.host.into(), r.url.into());
                    if here == 0.0 {
                        continue 'rows;
                    }
                    fits += here;
                }
                fits /= finders.len() as f32;
            }
            let used = worth(r.visits.into(), r.typed.into(), r.last, now);
            let score = if finders.is_empty() {
                used
            } else {
                fits * (1.0 + used)
            };
            found.push(Found { id: r.id, score });
        }
        best(&mut found, most, |f| f.score);
        found
    }

    /// The sites, or with a `/` in it the pages, whose address begins with this.
    pub fn starts(&self, typed: &str, now: i64, most: usize) -> Vec<Start> {
        let typed = fold(typed.trim_start());
        let (rest, from) = bare_typed(&typed);
        let scheme = typed.contains("://");
        if rest.is_empty() || rest.contains(char::is_whitespace) {
            return vec![];
        }
        // Somebody who types `http://` means that.
        let fits = |had: u8| !scheme || had & HTTPS == from & HTTPS;
        let mut found: Vec<Start> = Vec::new();
        if !rest.contains('/') {
            for (host, s) in &self.sites {
                if host.starts_with(rest) && fits(s.from) {
                    found.push(Start {
                        text: host.to_string(),
                        url: whole(s.from, host) + "/",
                        page: None,
                        score: worth(s.visits, s.typed, s.last, now),
                        visits: s.visits,
                        typed: s.typed,
                    });
                }
            }
        } else {
            for r in &self.rows {
                let url = &self.of(r)[..r.url.into()];
                // A cut address, or one with more than a place in it, is no place to begin.
                if url.starts_with(rest)
                    && url.len() < LOOKED_AT
                    && !url.contains(['?', '#'])
                    && fits(r.from)
                {
                    found.push(Start {
                        text: url.to_owned(),
                        url: String::new(),
                        page: Some(r.id),
                        score: worth(r.visits.into(), r.typed.into(), r.last, now),
                        visits: r.visits.into(),
                        typed: r.typed.into(),
                    });
                }
            }
        }
        best(&mut found, most, |s| s.score);
        found
    }

    /// An address typed without `http://` or `https://`: as the person's visits there began. On a
    /// home network that is the only way to know.
    pub fn as_before(&self, mut url: Url) -> Url {
        let host = fold(url.host_str().unwrap_or(""));
        let host = match url.port() {
            Some(port) => format!("{host}:{port}"),
            None => host,
        };
        let name = host.strip_prefix("www.").unwrap_or(&host);
        if let Some(s) = self.sites.get(name) {
            let scheme = if s.from & HTTPS > 0 { "https" } else { "http" };
            let _ = url.set_scheme(scheme);
        }
        url
    }
}

fn best<T>(all: &mut Vec<T>, most: usize, score: impl Fn(&T) -> f32) {
    let order = |a: &T, b: &T| score(b).total_cmp(&score(a));
    if all.len() > most && most > 0 {
        all.select_nth_unstable_by(most - 1, order);
        all.truncate(most);
    }
    all.sort_by(order);
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000;

    fn page(id: i64, url: &str, title: &str, visits: u32, typed: u32, days: i64) -> Page {
        Page {
            id,
            url: url.into(),
            title: title.into(),
            visits,
            typed,
            last: NOW - days * 86_400_000,
        }
    }

    fn found(pages: &[Page], text: &str) -> Vec<i64> {
        let all = Index::new(pages).find(text, NOW, 10);
        all.into_iter().map(|f| f.id).collect()
    }

    fn starts(pages: &[Page], text: &str) -> Vec<String> {
        let all = Index::new(pages).starts(text, NOW, 10);
        all.into_iter().map(|s| s.text).collect()
    }

    #[test]
    fn a_site_that_begins_with_it_goes_before_a_word_somewhere() {
        let pages = [
            page(1, "https://example.org/a/mail", "About post", 3, 0, 1),
            page(2, "https://mail.example/", "Inbox", 3, 0, 1),
            page(3, "https://news.example/x", "How mail works", 3, 0, 1),
            page(4, "https://airmail.example/", "Planes", 3, 0, 1),
        ];
        assert_eq!(found(&pages, "mail"), [2, 3, 1, 4]);
    }

    #[test]
    fn often_lately_and_typed_go_first() {
        let same = |id, visits, typed, days| {
            page(
                id,
                &format!("https://news.example/{id}"),
                "News",
                visits,
                typed,
                days,
            )
        };
        let pages = [
            same(1, 1, 0, 1),
            same(2, 30, 0, 1),
            same(3, 30, 0, 80),
            same(4, 10, 8, 1),
        ];
        assert_eq!(found(&pages, "news"), [4, 2, 3, 1]);
        // With nothing typed it is the same order: what is used most.
        assert_eq!(found(&pages, ""), [4, 2, 3, 1]);
    }

    #[test]
    fn every_word_has_to_be_there_with_or_without_accents() {
        let pages = [
            page(1, "https://example.org/1", "Trains to Zürich", 1, 0, 0),
            page(2, "https://example.org/2", "Trains to Bern", 1, 0, 0),
        ];
        assert_eq!(found(&pages, "zurich tra"), [1]);
        assert_eq!(found(&pages, "ZÜRICH"), [1]);
        assert_eq!(found(&pages, "trains oslo"), [] as [i64; 0]);
    }

    #[test]
    fn a_letter_or_two_count_only_where_a_word_begins() {
        let pages = [
            page(1, "https://example.org/", "Weather", 9, 0, 0),
            page(2, "https://thing.example/", "Stuff", 1, 0, 0),
        ];
        assert_eq!(found(&pages, "th"), [2]);
        assert_eq!(found(&pages, "the"), [1]);
    }

    #[test]
    fn ports_of_a_home_server_are_sites_of_their_own() {
        let pages = [
            page(1, "http://192.168.1.10/", "Router", 1, 0, 0),
            page(2, "http://192.168.1.10:7878/library", "Films", 30, 4, 0),
            page(3, "https://192.168.1.10:8443/", "Panel", 5, 1, 0),
        ];
        assert_eq!(
            starts(&pages, "192"),
            ["192.168.1.10:7878", "192.168.1.10:8443", "192.168.1.10"]
        );
        let index = Index::new(&pages);
        let first = &index.starts("192.168.1.10:8", NOW, 5)[0];
        assert_eq!(first.url, "https://192.168.1.10:8443/");
        // What was typed without a beginning goes where it went before.
        let url = |u: &str| index.as_before(Url::parse(u).unwrap()).to_string();
        assert_eq!(
            url("http://192.168.1.10:8443/x"),
            "https://192.168.1.10:8443/x"
        );
        assert_eq!(
            url("http://192.168.1.10:9000/"),
            "http://192.168.1.10:9000/"
        );
    }

    #[test]
    fn an_address_is_filled_in_with_or_without_its_beginning() {
        let pages = [
            page(1, "https://www.example.org/", "", 5, 2, 0),
            page(2, "https://www.example.org/Docs/Start", "", 5, 0, 0),
            page(3, "https://www.example.org/docs?token=1", "", 50, 0, 0),
            page(4, "http://extra.example/", "", 1, 0, 0),
        ];
        let index = Index::new(&pages);
        for typed in ["ex", "www.ex", "https://ex", "https://www.EX"] {
            let first = &index.starts(typed, NOW, 5)[0];
            assert_eq!(first.url, "https://www.example.org/", "{typed}");
        }
        assert_eq!(starts(&pages, "http://ex"), ["extra.example"]);
        // Past the site it is a page, and never one with something in its address.
        assert_eq!(starts(&pages, "example.org/do"), ["example.org/docs/start"]);
        assert!(starts(&pages, "ex am").is_empty());
        assert!(starts(&pages, "https://").is_empty());
    }

    #[test]
    fn a_visit_is_known_at_once() {
        let mut index = Index::new(&[page(1, "https://example.org/", "", 1, 0, 0)]);
        index.touch(&page(1, "https://example.org/", "Example", 2, 1, 0));
        index.touch(&page(2, "http://192.168.1.10:81/", "Lamp", 1, 1, 0));
        let of = |t: &str| {
            index
                .find(t, NOW, 5)
                .iter()
                .map(|f| f.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(of("example"), [1]);
        assert_eq!(of("lamp"), [2]);
        let first = &index.starts("exa", NOW, 5)[0];
        assert_eq!((first.visits, first.typed), (2, 1));
        assert_eq!(index.starts("192", NOW, 5).len(), 1);
    }

    #[test]
    fn long_and_odd_addresses_do_no_harm() {
        let long = format!("https://example.org/{}", "ü".repeat(900));
        let pages = [page(1, &long, &"ß漢字🙂".repeat(300), 1, 0, 0)];
        assert_eq!(found(&pages, "example"), [1]);
        assert_eq!(found(&pages, "漢字"), [1]);
        assert!(starts(&pages, "example.org/uu").is_empty());
    }
}
