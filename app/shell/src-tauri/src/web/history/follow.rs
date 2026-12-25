//! What counts as a visit. The web views say what happens in each tab; this says which of it a
//! person would call "a page I was on". No web view and no disk here, so all of it can be tested.

use std::collections::{HashMap, VecDeque};

use url::Url;

/// A page left again sooner than this by itself was only passed through.
const PASSED: i64 = 2_000;
/// How long a page can still get its title, or turn out to be a search half typed.
const OPEN_FOR: i64 = 20_000;
/// How long after somebody went to an address its load may begin.
const MEANT_FOR: i64 = 30_000;
/// Longer addresses are data more than places.
const LONGEST: usize = 2_048;

#[derive(Debug, Clone, PartialEq)]
pub struct Visit {
    pub url: String,
    pub title: String,
    pub at_ms: i64,
    pub typed: bool,
}

/// What a load is.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Kind {
    New,
    Reload,
    BackOrForward,
}

#[derive(Debug)]
pub enum Step {
    /// The person goes somewhere by the app itself: the address box, a bookmark, a link that
    /// opens a tab. A load nobody meant is a tab from last time that comes back.
    Meant {
        url: String,
        typed: bool,
    },
    /// An agent takes this tab somewhere.
    Agents,
    Starts {
        nav: u64,
        url: String,
        kind: Kind,
        /// A click or a key on the page, or the app itself.
        by_hand: bool,
        redirected: bool,
        /// An agent did something in this tab just now.
        agent: bool,
    },
    /// The page is there.
    There {
        url: String,
    },
    /// It could not be loaded, or the site said there is no such page.
    Failed {
        nav: u64,
    },
    /// The address changed without a load.
    Moved {
        url: String,
        title: String,
        agent: bool,
    },
    Title(String),
    Gone,
}

/// What is to be written down.
#[derive(Debug, PartialEq)]
pub enum Note {
    Visit(Visit),
    /// The title of a page that was written down before it had one.
    Title {
        url: String,
        title: String,
    },
}

struct Load {
    nav: u64,
    kind: Kind,
    typed: bool,
    /// Nobody asked for it: the page before it sent the person on.
    sent_on: bool,
    /// The person went there by the app, and typed it or not.
    meant: Option<bool>,
    agent: bool,
}

struct Page {
    visit: Visit,
    nav: u64,
    /// Not by a load.
    moved: bool,
    counts: bool,
    /// An agent's, or no page at all: nothing it turns into counts either.
    barred: bool,
    written: bool,
}

#[derive(Default)]
struct Tab {
    load: Option<Load>,
    page: Option<Page>,
    /// It has shown a page since it was made.
    used: bool,
    agents: bool,
}

#[derive(Default)]
pub struct Follow {
    tabs: HashMap<u32, Tab>,
    meant: VecDeque<(String, bool, i64)>,
}

/// The address as it is kept, or `None` when it is not a page of the web. A name and password in
/// it are never kept.
pub fn keepable(url: &str) -> Option<String> {
    let mut url = Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") || url.host_str().is_none_or(str::is_empty) {
        return None;
    }
    if !url.username().is_empty() || url.password().is_some() {
        url.set_username("").ok()?;
        url.set_password(None).ok()?;
    }
    let url = url.to_string();
    (url.len() <= LONGEST).then_some(url)
}

/// The same page, apart from a place on it (`#more`). What stands after `#/` or `#!` is a page
/// of its own, in apps that are one page.
fn same_page(a: &str, b: &str) -> bool {
    let plain = |u: &str| match u.split_once('#') {
        Some((page, at)) if !at.starts_with(['/', '!']) => page.to_owned(),
        _ => u.to_owned(),
    };
    plain(a) == plain(b)
}

/// Is the one a search that was still being typed when it became the other? Everything is the
/// same but for one value, which grew or shrank.
fn typing_on(a: &str, b: &str) -> bool {
    let (Ok(a), Ok(b)) = (Url::parse(a), Url::parse(b)) else {
        return false;
    };
    if a.origin() != b.origin() || a.path() != b.path() || a.query() == b.query() {
        return false;
    }
    let list = |u: &Url| -> HashMap<String, String> { u.query_pairs().into_owned().collect() };
    let (a, b) = (list(&a), list(&b));
    let names: std::collections::HashSet<&String> = a.keys().chain(b.keys()).collect();
    let mut changed = names.into_iter().filter(|n| a.get(*n) != b.get(*n));
    let (Some(one), None) = (changed.next(), changed.next()) else {
        return false;
    };
    match (a.get(one), b.get(one)) {
        (Some(a), Some(b)) => a.starts_with(b.as_str()) || b.starts_with(a.as_str()),
        _ => true,
    }
}

impl Page {
    fn write(self, out: &mut Vec<Note>) {
        if self.counts && !self.written {
            out.push(Note::Visit(self.visit));
        }
    }

    /// Gone before it was looked at, and not by its own load.
    fn passed(&self, now: i64) -> bool {
        self.moved && now - self.visit.at_ms < PASSED
    }
}

impl Follow {
    pub fn step(&mut self, tab: u32, step: Step, now: i64, out: &mut Vec<Note>) {
        match step {
            Step::Meant { url, typed } => {
                let Some(url) = keepable(&url) else { return };
                // Said twice, by the box and by the tab: once is enough, and typed stays typed.
                if self
                    .meant
                    .iter()
                    .any(|(u, _, at)| *u == url && now - at < 1_000)
                {
                    return;
                }
                self.meant.push_back((url, typed, now));
                if self.meant.len() > 64 {
                    self.meant.pop_front();
                }
            }
            Step::Agents => self.tabs.entry(tab).or_default().agents = true,
            Step::Starts {
                nav,
                url,
                kind,
                by_hand,
                redirected,
                agent,
            } => {
                let t = self.tabs.entry(tab).or_default();
                if redirected && t.load.as_ref().is_some_and(|l| l.nav == nav) {
                    return;
                }
                self.meant.retain(|(_, _, at)| now - at < MEANT_FOR);
                let meant = keepable(&url)
                    .and_then(|url| self.meant.iter().position(|(u, _, _)| *u == url))
                    .and_then(|at| self.meant.remove(at))
                    .map(|(_, typed, _)| typed);
                let quick = (t.page.as_ref()).filter(|p| now - p.visit.at_ms < PASSED);
                let sent_on = quick.is_some() && !by_hand && meant.is_none() && kind == Kind::New;
                t.load = Some(Load {
                    nav,
                    kind,
                    typed: sent_on && quick.is_some_and(|p| p.visit.typed),
                    sent_on,
                    meant,
                    agent: agent || std::mem::take(&mut t.agents),
                });
            }
            Step::There { url } => self.there(tab, &url, now, out),
            Step::Failed { nav } => {
                let Some(t) = self.tabs.get_mut(&tab) else {
                    return;
                };
                // The first load of a tab can begin before it is followed.
                let first = t.load.is_none();
                if let Some(p) = (t.page.as_mut()).filter(|p| p.nav == nav || (p.nav == 0 && first))
                {
                    (p.counts, p.barred) = (false, true);
                }
            }
            Step::Moved { url, title, agent } => {
                if let Some(url) = keepable(&url) {
                    self.moved(tab, url, title, agent, now, out);
                }
            }
            Step::Title(title) => {
                let Some(p) = self.tabs.get_mut(&tab).and_then(|t| t.page.as_mut()) else {
                    return;
                };
                if now - p.visit.at_ms > OPEN_FOR || p.visit.title == title {
                    return;
                }
                p.visit.title = title;
                if p.written && p.counts {
                    out.push(Note::Title {
                        url: p.visit.url.clone(),
                        title: p.visit.title.clone(),
                    });
                }
            }
            Step::Gone => {
                if let Some(p) = self.tabs.remove(&tab).and_then(|t| t.page) {
                    if !p.passed(now) {
                        p.write(out);
                    }
                }
            }
        }
    }

    fn there(&mut self, tab: u32, url: &str, now: i64, out: &mut Vec<Note>) {
        let url = keepable(url);
        let t = self.tabs.entry(tab).or_default();
        let first = !t.used;
        let load = t.load.take().unwrap_or(Load {
            nav: 0,
            kind: Kind::New,
            typed: false,
            sent_on: false,
            // Its first load can begin before the tab is followed. Then it is by its address, or,
            // as a redirect may have made that another, what was meant longest ago.
            meant: (self.meant.iter())
                .position(|(u, _, _)| Some(u) == url.as_ref())
                .or((!self.meant.is_empty()).then_some(0))
                .and_then(|at| self.meant.remove(at))
                .map(|(_, typed, _)| typed),
            agent: std::mem::take(&mut t.agents),
        });
        t.used = true;
        let before = t.page.take();
        let again = (before.as_ref())
            .is_some_and(|p| url.as_deref().is_some_and(|u| same_page(&p.visit.url, u)));
        // The page that sent the person on counts for nothing, unless it was written already.
        let was_counted = before.as_ref().is_some_and(|p| p.counts || p.written);
        if let Some(p) = before.filter(|p| !load.sent_on && !p.passed(now)) {
            p.write(out);
        }
        let Some(url) = url else { return };
        let counts = !load.agent
            && load.kind == Kind::New
            // A tab from last time that comes back is not a new visit.
            && (!first || load.meant.is_some())
            && (!load.sent_on || was_counted)
            && (!again || load.sent_on || load.meant == Some(true));
        t.page = Some(Page {
            visit: Visit {
                url,
                title: String::new(),
                at_ms: now,
                typed: load.typed || load.meant == Some(true),
            },
            nav: load.nav,
            moved: false,
            counts,
            barred: load.agent,
            written: false,
        });
    }

    fn moved(
        &mut self,
        tab: u32,
        url: String,
        title: String,
        agent: bool,
        now: i64,
        out: &mut Vec<Note>,
    ) {
        let Some(t) = self.tabs.get_mut(&tab) else {
            return;
        };
        let Some(p) = t.page.as_mut() else { return };
        if same_page(&p.visit.url, &url) {
            return;
        }
        let quick = now - p.visit.at_ms < PASSED;
        let half = p.moved && !p.written && typing_on(&p.visit.url, &url);
        let typed = quick && p.visit.typed;
        let next = Page {
            visit: Visit {
                url,
                title,
                at_ms: now,
                typed,
            },
            nav: p.nav,
            moved: true,
            // A page that came back from last time and at once makes its address another is still
            // not a new visit. Later moves are the person's.
            counts: !agent && !p.barred && (p.counts || !quick),
            barred: p.barred || agent,
            written: false,
        };
        if let Some(p) = t.page.replace(next) {
            if !quick && !half {
                p.write(out);
            }
        }
    }

    /// Hands over what has been there long enough to be sure of. `all`: also what is only just
    /// past being a redirect, because somebody wants to see the list now.
    pub fn ripe(&mut self, now: i64, all: bool, out: &mut Vec<Note>) {
        let after = if all { PASSED } else { OPEN_FOR };
        for t in self.tabs.values_mut() {
            if let Some(p) = t.page.as_mut().filter(|p| p.counts && !p.written) {
                if now - p.visit.at_ms >= after {
                    p.written = true;
                    out.push(Note::Visit(p.visit.clone()));
                }
            }
        }
    }

    /// In how long there is something to hand over, if nothing else happens.
    pub fn due(&self, now: i64) -> Option<i64> {
        (self.tabs.values())
            .filter_map(|t| t.page.as_ref().filter(|p| p.counts && !p.written))
            .map(|p| (p.visit.at_ms + OPEN_FOR - now).max(0))
            .min()
    }

    /// The app closes: everything that is not a page passed through.
    pub fn end(&mut self, now: i64, out: &mut Vec<Note>) {
        for t in self.tabs.values_mut() {
            if let Some(p) = t.page.as_mut().filter(|p| p.counts && !p.written) {
                if !p.passed(now) {
                    p.written = true;
                    out.push(Note::Visit(p.visit.clone()));
                }
            }
        }
    }

    /// What was removed does not come back with the next write.
    pub fn forget(&mut self, gone: impl Fn(&Visit) -> bool) {
        for t in self.tabs.values_mut() {
            if let Some(p) = t.page.as_mut().filter(|p| gone(&p.visit)) {
                p.counts = false;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// One tab, and a clock that is moved by hand.
    #[derive(Default)]
    struct Browser {
        follow: Follow,
        now: i64,
        nav: u64,
        out: Vec<Note>,
    }

    impl Browser {
        fn step(&mut self, step: Step) -> &mut Self {
            self.follow.step(1, step, self.now, &mut self.out);
            self
        }
        fn wait(&mut self, ms: i64) -> &mut Self {
            self.now += ms;
            self.follow.ripe(self.now, false, &mut self.out);
            self
        }
        fn starts(&mut self, kind: Kind, by_hand: bool) -> &mut Self {
            self.starts_to("https://example.org/x", kind, by_hand)
        }
        fn starts_to(&mut self, url: &str, kind: Kind, by_hand: bool) -> &mut Self {
            self.nav += 1;
            let nav = self.nav;
            self.step(Step::Starts {
                nav,
                url: url.into(),
                kind,
                by_hand,
                redirected: false,
                agent: false,
            })
        }
        fn there(&mut self, url: &str) -> &mut Self {
            self.step(Step::There { url: url.into() })
        }
        fn typed(&mut self, url: &str) -> &mut Self {
            self.step(Step::Meant {
                url: url.into(),
                typed: true,
            })
            .starts_to(url, Kind::New, true)
        }
        fn click(&mut self, url: &str) -> &mut Self {
            self.starts(Kind::New, true).there(url)
        }
        fn moves(&mut self, url: &str) -> &mut Self {
            self.step(Step::Moved {
                url: url.into(),
                title: String::new(),
                agent: false,
            })
        }
        /// What was kept, with a star at what was typed.
        fn kept(&mut self) -> Vec<String> {
            let mut out = std::mem::take(&mut self.out);
            self.follow.end(self.now, &mut out);
            out.into_iter()
                .filter_map(|n| match n {
                    Note::Visit(v) => {
                        let star = if v.typed { "*" } else { "" };
                        Some(format!("{}{star}", v.url))
                    }
                    Note::Title { .. } => None,
                })
                .collect()
        }
    }

    const A: &str = "https://example.org/";

    #[test]
    fn what_is_typed_and_what_is_clicked() {
        let mut b = Browser::default();
        b.typed(A)
            .there(A)
            .wait(5_000)
            .click("https://example.org/a");
        assert_eq!(b.kept(), ["https://example.org/*", "https://example.org/a"]);
    }

    #[test]
    fn a_redirect_passed_through_is_left_out_and_its_typing_goes_on() {
        // By the server: only the last address is ever there.
        let mut b = Browser::default();
        b.typed("http://example.org/")
            .there("https://www.example.org/");
        assert_eq!(b.kept(), ["https://www.example.org/*"]);
        // By the page itself.
        let mut b = Browser::default();
        b.typed(A).there(A).wait(300).starts(Kind::New, false);
        b.there("https://example.org/en").wait(3_000);
        assert_eq!(b.kept(), ["https://example.org/en*"]);
        // One that was read first is a page.
        let mut b = Browser::default();
        b.typed(A).there(A).wait(9_000).starts(Kind::New, false);
        b.there("https://example.org/next");
        assert_eq!(
            b.kept(),
            ["https://example.org/*", "https://example.org/next"]
        );
    }

    #[test]
    fn a_quick_click_is_no_redirect() {
        let mut b = Browser::default();
        b.typed(A).there(A).wait(400).click("https://example.org/a");
        assert_eq!(b.kept(), ["https://example.org/*", "https://example.org/a"]);
        // Nor is a second address, typed at once.
        let mut b = Browser::default();
        b.typed(A).there(A).wait(400);
        b.typed("https://other.example/")
            .there("https://other.example/");
        assert_eq!(
            b.kept(),
            ["https://example.org/*", "https://other.example/*"]
        );
    }

    #[test]
    fn failed_loads_reloads_and_going_back_are_no_visits() {
        let mut b = Browser::default();
        b.typed(A).there(A);
        let nav = b.nav;
        b.step(Step::Failed { nav }).wait(60_000);
        assert!(b.kept().is_empty());

        let mut b = Browser::default();
        b.typed(A).there(A).wait(30_000);
        b.starts(Kind::Reload, false).there(A).wait(30_000);
        b.click("https://example.org/a").wait(30_000);
        b.starts(Kind::BackOrForward, false).there(A).wait(30_000);
        assert_eq!(b.kept(), ["https://example.org/*", "https://example.org/a"]);
    }

    #[test]
    fn a_download_does_not_undo_the_page_it_was_on() {
        let mut b = Browser::default();
        // The first load began before the tab was followed.
        b.step(Step::Meant {
            url: A.into(),
            typed: false,
        })
        .there(A)
        .wait(3_000);
        b.starts(Kind::New, true);
        let nav = b.nav;
        b.step(Step::Failed { nav });
        assert_eq!(b.kept(), [A]);
    }

    #[test]
    fn a_tab_from_last_time_is_no_visit_until_it_goes_on() {
        let mut b = Browser::default();
        b.starts(Kind::New, true).there(A).wait(500);
        // It makes its own address another at once.
        b.moves("https://example.org/#/home").wait(30_000);
        assert!(b.kept().is_empty());
        b.click("https://example.org/a");
        assert_eq!(b.kept(), ["https://example.org/a"]);
    }

    #[test]
    fn an_agents_pages_are_not_the_persons() {
        let mut b = Browser::default();
        b.step(Step::Agents)
            .starts(Kind::New, false)
            .there(A)
            .wait(9_000);
        b.moves("https://example.org/b").wait(9_000);
        assert!(b.kept().is_empty());
        b.click("https://example.org/mine");
        assert_eq!(b.kept(), ["https://example.org/mine"]);
    }

    #[test]
    fn pages_that_change_without_a_load_count_but_not_every_key() {
        let mut b = Browser::default();
        b.typed(A).there(A).wait(5_000);
        for q in ["p", "pi", "piz", "pizz", "pizza"] {
            b.moves(&format!("https://example.org/find?q={q}"))
                .wait(700);
        }
        b.wait(5_000)
            .moves("https://example.org/pizza/1")
            .wait(5_000);
        assert_eq!(
            b.kept(),
            [
                "https://example.org/*",
                "https://example.org/find?q=pizza",
                "https://example.org/pizza/1"
            ]
        );
        // Typed slowly, it is still one search.
        let mut b = Browser::default();
        b.typed(A).there(A).wait(5_000);
        for q in ["ca", "cats", "cats and", "cats and dogs"] {
            b.moves(&format!("https://example.org/?q={}", q.replace(' ', "+")));
            b.wait(4_000);
        }
        b.moves("https://example.org/?q=birds").wait(4_000);
        assert_eq!(
            b.kept(),
            [
                "https://example.org/*",
                "https://example.org/?q=cats+and+dogs",
                "https://example.org/?q=birds"
            ]
        );
    }

    #[test]
    fn a_place_on_a_page_is_the_page_and_a_route_is_not() {
        let mut b = Browser::default();
        b.typed(A).there(A).wait(5_000);
        b.moves("https://example.org/#more").wait(5_000);
        b.moves("https://example.org/#/settings").wait(5_000);
        assert_eq!(
            b.kept(),
            ["https://example.org/*", "https://example.org/#/settings"]
        );
    }

    #[test]
    fn a_title_that_comes_late_is_still_the_pages() {
        let mut b = Browser::default();
        b.typed(A).there(A).wait(3_000);
        // Somebody looks at the list.
        let (now, mut out) = (b.now, vec![]);
        b.follow.ripe(now, true, &mut out);
        assert!(matches!(&out[..], [Note::Visit(v)] if v.title.is_empty()));
        b.step(Step::Title("Example".into()));
        assert_eq!(
            b.out,
            [Note::Title {
                url: A.into(),
                title: "Example".into()
            }]
        );
        // The unread count of a page that stays open is not followed for ever.
        b.out.clear();
        b.wait(60_000).step(Step::Title("(3) Example".into()));
        assert!(b.out.is_empty());
    }

    #[test]
    fn only_pages_of_the_web_are_kept_and_never_a_password() {
        for no in [
            "about:blank",
            "chrome-extension://abc/vault.html",
            "data:text/html,x",
            "blob:https://example.org/1",
            "file:///c:/x",
            "edge://settings",
            "",
        ] {
            assert_eq!(keepable(no), None, "{no}");
        }
        assert_eq!(
            keepable("http://me:secret@192.168.1.10:7878/x").as_deref(),
            Some("http://192.168.1.10:7878/x")
        );
        assert_eq!(
            keepable(&format!("https://example.org/{}", "a".repeat(3000))),
            None
        );
    }

    #[test]
    fn what_was_removed_is_not_written_after_all() {
        let mut b = Browser::default();
        b.typed(A).there(A).wait(3_000);
        b.follow.forget(|v| v.url == A);
        assert!(b.kept().is_empty());
        assert_eq!(b.follow.due(b.now), None);
    }
}
