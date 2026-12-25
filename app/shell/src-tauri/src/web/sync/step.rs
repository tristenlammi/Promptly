//! Between the tabs on this computer (`Book`) and what is the same on all of them (`Doc`): what
//! the person did here goes into the one, what was done elsewhere into the other. In one go and
//! without a web view, so that nothing can come between, and all of it can be tested.

use std::collections::{BTreeMap, HashSet};

use serde::{Deserialize, Serialize};
use url::Url;

use super::super::space::{whose, PRIVATE_FROM};
use super::super::tabs::{Book, Group, Life, Tab};
use super::merge::{Doc, Entry, Group as Named, Seen, View};
use crate::checks::clamp_text;

/// The start of an address in the person's own Promptly. Each computer may reach that server by
/// another name, so it is put back in front there.
const OWN: &str = "promptly:/";

/// **Whether a tab may leave this computer**: be sent, be shared, be listed on another one. The
/// one place that says so. Anything that is to stay here has to say it here. A tab of a private
/// window never may; its number says that it is one.
pub fn may_leave(t: &Tab) -> bool {
    whose(t.id) < PRIVATE_FROM && !t.by_agent && web(&t.url)
}

/// A page of the web, and an address with no password in it.
pub fn web(url: &str) -> bool {
    url.len() <= 4096
        && Url::parse(url).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
        })
}

/// A page that came from another computer, on a tab that does not show it, or shows where it led.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Came {
    page: String,
    /// What the tab shows instead. Empty: it has not been loaded yet.
    here: String,
    /// It was in use when the page came. It follows once it is not.
    follow: bool,
}

pub type Cames = BTreeMap<String, Came>;

#[derive(Debug, Default, PartialEq)]
pub struct Done {
    pub changed: bool,
    /// Tabs that were closed elsewhere, and so here.
    pub closed: Vec<u32>,
    /// New pinned ones, whose pages are to be loaded.
    pub pins: Vec<u32>,
    /// Tabs whose pages are in memory but not in sight. Were they not, they would follow too.
    pub wants: Vec<u32>,
}

/// What does not change during a step.
pub struct Here<'a> {
    /// The person's Promptly server, by the name it has on this computer.
    pub home: &'a Url,
    /// This computer, among those that share.
    pub me: &'a str,
    /// Milliseconds since 1970.
    pub now: i64,
}

impl Here<'_> {
    fn outward(&self, url: &str) -> String {
        match Url::parse(url) {
            Ok(u) if u.origin() == self.home.origin() => {
                format!(
                    "{OWN}{}",
                    u[url::Position::BeforePath..].trim_start_matches('/')
                )
            }
            _ => url.to_owned(),
        }
    }

    /// Empty for anything that is no page of the web: such a tab shows nothing.
    fn inward(&self, url: &str) -> String {
        let whole = match url.strip_prefix(OWN) {
            Some(path) => self.home.join(&format!("/{path}")).map(String::from),
            None => Ok(url.to_owned()),
        };
        whole.ok().filter(|u| web(u)).unwrap_or_default()
    }

    /// What of a tab is the same everywhere: a pinned one's own page, and otherwise where it is.
    fn page(&self, t: &Tab) -> String {
        self.outward(t.home.as_deref().filter(|_| t.pinned).unwrap_or(&t.url))
    }
}

/// `mine`: the document as this computer last had it. `there`: the newest there is, if that is
/// another. Answers the one that is true now; when it is not the newest, the others need it.
pub fn step(
    book: &mut Book,
    mine: &Doc,
    there: Option<&Doc>,
    came: &mut Cames,
    here: &Here,
    mut name: impl FnMut() -> String,
) -> (Doc, Done) {
    let mut done = Done::default();
    let mut doc = mine.clone();
    recognise(book, &mut doc, there.unwrap_or(mine), here, &mut name);
    let view = view(book, &doc, came, here);
    doc.record(here.me, here.now, &view);
    if let Some(there) = there {
        doc = doc.merge(there, here.me);
    }
    follow(book, &doc, came, here, &mut done);
    (doc, done)
}

/// Gives what is to be shared a name, or the one it already has elsewhere: somebody who had the
/// same sites pinned on two computers does not want each of them twice.
fn recognise(
    book: &mut Book,
    doc: &mut Doc,
    known: &Doc,
    here: &Here,
    name: &mut impl FnMut() -> String,
) {
    let mut groups: HashSet<String> = book.groups.iter().filter_map(|g| g.sid.clone()).collect();
    for at in 0..book.groups.len() {
        let g = &book.groups[at];
        let id = g.id;
        let any = (book.tabs.iter()).any(|t| t.group == Some(id) && may_leave(t));
        if g.sid.is_some() || g.name.trim().is_empty() || !any {
            continue;
        }
        let same = |x: &str| x.trim().to_lowercase() == g.name.trim().to_lowercase();
        let had = (known.groups.iter()).find(|(id, x)| same(&x.name) && !groups.contains(*id));
        let sid = had.map_or_else(&mut *name, |(id, _)| id.clone());
        groups.insert(sid.clone());
        book.groups[at].sid = Some(sid);
    }
    let shared: BTreeMap<u32, String> = (book.groups.iter())
        .filter_map(|g| Some((g.id, g.sid.clone()?)))
        .collect();
    let mut taken: HashSet<String> = book.tabs.iter().filter_map(|t| t.sid.clone()).collect();
    for t in &mut book.tabs {
        let group = t.group.and_then(|g| shared.get(&g));
        if !t.pinned && group.is_none() {
            t.sid = None;
        }
        if t.sid.is_some() || !(t.pinned || group.is_some()) || !may_leave(t) {
            continue;
        }
        let page = here.page(t);
        let had = (known.tabs.iter()).find(|(id, x)| {
            x.page.url == page && x.place.group.as_ref() == group && !taken.contains(*id)
        });
        let sid = had.map_or_else(&mut *name, |(id, _)| id.clone());
        taken.insert(sid.clone());
        t.sid = Some(sid);
    }
    // What came before but was not written down, or is recognised now: as it is known there.
    for t in book.tabs.iter().filter_map(|t| t.sid.as_ref()) {
        if let Some(e) = known.tabs.get(t).filter(|_| !doc.tabs.contains_key(t)) {
            doc.tabs.insert(t.clone(), e.clone());
        }
    }
    for g in shared.values() {
        if let Some(e) = known.groups.get(g).filter(|_| !doc.groups.contains_key(g)) {
            doc.groups.insert(g.clone(), e.clone());
        }
    }
}

fn view(book: &Book, doc: &Doc, came: &mut Cames, here: &Here) -> View {
    let mut out = View::default();
    let sid = |id: Option<u32>| {
        let g = book.groups.iter().find(|g| Some(g.id) == id)?;
        g.sid.clone()
    };
    for t in &book.tabs {
        let Some(id) = t.sid.clone() else { continue };
        let url = here.page(t);
        let mut still = !may_leave(t);
        if let (Some(e), false) = (doc.tabs.get(&id), t.pinned) {
            match came.get_mut(&id).filter(|c| c.page == e.page.url) {
                // Loaded for the first time, it went on by itself: a page that leads elsewhere.
                // Each computer finds its own way there.
                Some(c) if c.here.is_empty() && url != c.page && !t.back => {
                    c.here = url.clone();
                    still = true;
                }
                Some(c) => still |= c.here == url,
                None => {}
            }
        }
        out.tabs.push(Seen {
            id,
            url,
            title: t.title.clone(),
            app: t.app.clone(),
            group: sid(t.group).filter(|_| !t.pinned),
            still,
        });
    }
    out.groups = (book.groups.iter())
        .filter_map(|g| {
            Some(Named {
                id: g.sid.clone()?,
                name: g.name.clone(),
                colour: g.colour,
            })
        })
        .collect();
    out
}

/// Makes this computer's tabs what the document says. One that is in use is left alone.
fn follow(book: &mut Book, doc: &Doc, came: &mut Cames, here: &Here, done: &mut Done) {
    let shown = book.shown();
    // `None`: it can be changed. Otherwise whether that is only because its page is in memory.
    let in_use = |t: &Tab| match (shown.contains(&t.id), t.life) {
        (true, _) => Some(false),
        (false, Life::Resting) => None,
        (false, _) => Some(true),
    };
    let ids: Vec<u32> = book.tabs.iter().map(|t| t.id).collect();
    for id in ids {
        let gone = |t: &&Tab| (t.sid.as_ref()).is_some_and(|s| !doc.tabs.contains_key(s));
        let Some(t) = book.get(id).filter(gone) else {
            continue;
        };
        done.changed = true;
        match in_use(t) {
            None => {
                book.close(id);
                done.closed.push(id);
            }
            // Closed elsewhere, but the person is reading it here: it is a tab of its own now.
            Some(unseen) => {
                if unseen {
                    done.wants.push(id);
                }
                if let Some(t) = book.get_mut(id) {
                    (t.sid, t.home, t.group, t.pinned) = (None, None, None, false);
                }
            }
        }
    }
    for (sid, g) in &doc.groups {
        let (name, colour) = (clamp_text(&g.name, 40), g.colour.clamp(1, 6));
        match (book.groups.iter_mut()).find(|x| x.sid.as_ref() == Some(sid)) {
            Some(x) if x.name == name && x.colour == colour => {}
            Some(x) => {
                (x.name, x.colour) = (name, colour);
                done.changed = true;
            }
            None => {
                let id = book.new_id();
                book.groups.push(Group {
                    id,
                    name,
                    colour,
                    // Folded: it came by itself, and is not to push the person's own tabs away.
                    open: false,
                    chat: None,
                    project: None,
                    sid: Some(sid.clone()),
                });
                done.changed = true;
            }
        }
    }
    let groups: BTreeMap<String, u32> = (book.groups.iter())
        .filter_map(|g| Some((g.sid.clone()?, g.id)))
        .collect();
    let lists: Vec<Vec<&str>> = std::iter::once(None)
        .chain(doc.groups.keys().map(|g| Some(g.as_str())))
        .map(|g| doc.of(g))
        .collect();
    for sid in lists.iter().flatten() {
        one(
            book,
            sid,
            &doc.tabs[*sid],
            &groups,
            came,
            here,
            done,
            &in_use,
        );
    }
    // And no page of before is kept.
    came.retain(|sid, c| (doc.tabs.get(sid)).is_some_and(|e| e.page.url == c.page));
    for g in &mut book.groups {
        g.sid.take_if(|s| !doc.groups.contains_key(s));
    }
    if done.changed {
        book.settle();
    }
    for list in lists {
        reorder(book, &list, done);
    }
}

#[allow(clippy::too_many_arguments)]
fn one(
    book: &mut Book,
    sid: &str,
    e: &Entry,
    groups: &BTreeMap<String, u32>,
    came: &mut Cames,
    here: &Here,
    done: &mut Done,
    in_use: &impl Fn(&Tab) -> Option<bool>,
) {
    let url = here.inward(&e.page.url);
    let title = clamp_text(&e.page.title, 300);
    let pinned = e.place.group.is_none();
    let group = e.place.group.as_ref().and_then(|g| groups.get(g)).copied();
    let arrived = |came: &mut Cames| {
        let new = Came {
            page: e.page.url.clone(),
            here: String::new(),
            follow: false,
        };
        came.insert(sid.to_owned(), new);
    };
    let Some(at) = (book.tabs.iter()).position(|t| t.sid.as_deref() == Some(sid)) else {
        let id = book.new_id();
        book.tabs.push(Tab {
            id,
            home: pinned.then(|| url.clone()),
            url,
            title,
            pinned,
            group,
            app: e.page.app.clone(),
            sid: Some(sid.to_owned()),
            // A pinned one is loaded without anybody looking.
            unopened: !pinned,
            ..Default::default()
        });
        if pinned {
            done.pins.push(id);
        } else {
            arrived(came);
        }
        done.changed = true;
        return;
    };
    let t = &mut book.tabs[at];
    let (id, using) = (t.id, in_use(t));
    let shows = here.page(t);
    if (t.pinned, t.group) != (pinned, group) {
        // It leaves its page's place as it is: what was pinned stays on that page.
        (t.pinned, t.group) = (pinned, group);
        t.home = pinned.then(|| url.clone());
        done.changed = true;
    }
    if pinned {
        if shows != e.page.url && t.home.as_deref() != Some(url.as_str()) {
            t.home = Some(url.clone());
            done.changed = true;
        }
        return;
    }
    // One that is where nobody else may see stays there.
    if shows == e.page.url || (!t.url.is_empty() && !may_leave(t)) || url.is_empty() {
        return;
    }
    match came.get(sid).filter(|c| c.page == e.page.url) {
        Some(c) if c.here == shows && !c.follow => return,
        _ => {}
    }
    if let Some(unseen) = using {
        if unseen {
            done.wants.push(id);
        }
        let wait = Came {
            page: e.page.url.clone(),
            here: shows,
            follow: true,
        };
        came.insert(sid.to_owned(), wait);
        return;
    }
    (t.url, t.title, t.app) = (url, title, e.page.app.clone());
    (t.scroll, t.back, t.forward, t.unopened) = (0.0, false, false, true);
    arrived(came);
    done.changed = true;
}

/// Puts the shared tabs of one list in their order. Those that are only here keep their places.
fn reorder(book: &mut Book, order: &[&str], done: &mut Done) {
    let mine = |t: &Tab| (t.sid.as_deref()).and_then(|s| order.iter().position(|o| *o == s));
    let slots: Vec<usize> = (0..book.tabs.len())
        .filter(|i| mine(&book.tabs[*i]).is_some())
        .collect();
    let mut tabs: Vec<Tab> = slots.iter().map(|i| book.tabs[*i].clone()).collect();
    if tabs.is_sorted_by_key(mine) {
        return;
    }
    tabs.sort_by_key(mine);
    for (i, t) in slots.into_iter().zip(tabs) {
        book.tabs[i] = t;
    }
    done.changed = true;
}

#[cfg(test)]
mod tests {
    use super::super::merge::tests::Dice;
    use super::*;

    /// A computer with its own tabs, and what it last knew of the others'.
    struct Pc {
        me: String,
        home: Url,
        book: Book,
        doc: Doc,
        rev: u64,
        came: Cames,
        names: u32,
        now: i64,
    }

    #[derive(Default)]
    struct Server {
        rev: u64,
        doc: Doc,
    }

    impl Pc {
        fn new(me: &str) -> Self {
            Self {
                me: me.into(),
                home: format!("https://{me}.example.org/").parse().unwrap(),
                book: Book::default(),
                doc: Doc::default(),
                rev: 0,
                came: Cames::new(),
                names: 0,
                now: 0,
            }
        }

        fn open(&mut self, url: &str) -> u32 {
            let id = self.book.open(None, false);
            let t = self.book.get_mut(id).unwrap();
            (t.url, t.title) = (url.into(), format!("T {url}"));
            id
        }

        fn pin(&mut self, url: &str) -> u32 {
            let id = self.open(url);
            self.book.pin(id, true);
            id
        }

        fn group(&mut self, name: &str, urls: &[&str]) -> Vec<u32> {
            let ids: Vec<u32> = urls.iter().map(|u| self.open(u)).collect();
            let mut g = None;
            for id in &ids {
                g = self.book.group(*id, g);
            }
            let g = self.book.groups.iter_mut().find(|x| Some(x.id) == g);
            g.unwrap().name = name.into();
            ids
        }

        fn meet(&mut self, server: &mut Server) -> Done {
            let there = (server.rev > self.rev).then(|| server.doc.clone());
            self.now += 1;
            let here = Here {
                home: &self.home,
                me: &self.me,
                now: self.now,
            };
            let (names, me) = (&mut self.names, self.me.clone());
            let name = || {
                *names += 1;
                format!("{me}{names}")
            };
            let (doc, done) = step(
                &mut self.book,
                &self.doc,
                there.as_ref(),
                &mut self.came,
                &here,
                name,
            );
            self.rev = server.rev;
            if doc != server.doc {
                server.rev += 1;
                (server.doc, self.rev) = (doc.clone(), server.rev);
            }
            self.doc = doc;
            done
        }

        /// The pinned tabs, then each named group with its tabs, by name.
        fn shows(&self) -> Vec<String> {
            let mut out: Vec<String> = (self.book.tabs.iter())
                .filter(|t| t.pinned)
                .map(|t| t.home.clone().unwrap())
                .collect();
            let mut groups: Vec<_> = self.book.groups.iter().collect();
            groups.sort_by_key(|g| g.name.clone());
            for g in groups.iter().filter(|g| !g.name.is_empty()) {
                out.push(format!("[{}]", g.name));
                let of = self.book.tabs.iter().filter(|t| t.group == Some(g.id));
                out.extend(of.map(|t| t.url.clone()));
            }
            out
        }

        fn at(&mut self, url: &str) -> &mut Tab {
            (self.book.tabs.iter_mut())
                .find(|t| t.url == url)
                .unwrap_or_else(|| panic!("no {url}"))
        }
    }

    fn pair() -> (Pc, Pc, Server) {
        (Pc::new("a"), Pc::new("b"), Server::default())
    }

    #[test]
    fn what_may_leave() {
        let at = |url: &str| Tab {
            url: url.into(),
            ..Default::default()
        };
        assert!(may_leave(&at("https://example.org/a?b#c")));
        assert!(may_leave(&at("http://192.168.1.10:8080/")));
        for no in [
            "",
            "about:blank",
            "file:///c:/x",
            "chrome-extension://abc/vault.html",
            "https://me:secret@example.org/",
            "https://me@example.org/",
            "javascript:alert(1)",
        ] {
            assert!(!may_leave(&at(no)), "{no}");
        }
        let agent = Tab {
            by_agent: true,
            ..at("https://example.org/")
        };
        assert!(!may_leave(&agent));
    }

    #[test]
    fn nothing_of_a_private_window_may_leave() {
        let mut t = Tab {
            url: "https://example.org/".into(),
            ..Tab::default()
        };
        // The first private window's first tab has this number, and later windows higher ones.
        for id in [PRIVATE_FROM << 22, (PRIVATE_FROM << 22) + 1, u32::MAX] {
            t.id = id;
            assert!(!may_leave(&t), "{id}");
        }
        // The last tab that any profile could have.
        t.id = (PRIVATE_FROM << 22) - 1;
        assert!(may_leave(&t));
        // Not even pinned, or in a named group: such a book shares nothing.
        let mut pc = Pc::new("a");
        pc.book.next = PRIVATE_FROM << 22;
        pc.pin("https://secret.example/");
        pc.group("Trip", &["https://secret.example/2"]);
        let mut server = Server::default();
        pc.meet(&mut server);
        assert!(!format!("{:?}", server.doc).contains("secret"));
    }

    #[test]
    fn pins_and_named_groups_only() {
        let (mut a, mut b, mut s) = pair();
        a.pin("https://pin.example/");
        a.group("Trip", &["https://one.example/", "https://two.example/"]);
        a.group("", &["https://nameless.example/"]);
        a.open("https://loose.example/");
        a.meet(&mut s);
        let done = b.meet(&mut s);
        assert_eq!(done.pins.len(), 1);
        let want = [
            "https://pin.example/",
            "[Trip]",
            "https://one.example/",
            "https://two.example/",
        ];
        assert_eq!(b.shows(), want);
        assert_eq!(b.book.tabs.len(), 3);
        // And nothing more to say, either way.
        let rev = s.rev;
        for _ in 0..3 {
            assert!(!a.meet(&mut s).changed && !b.meet(&mut s).changed);
        }
        assert_eq!(s.rev, rev);
    }

    #[test]
    fn the_same_things_on_both_are_not_there_twice() {
        let (mut a, mut b, mut s) = pair();
        for pc in [&mut a, &mut b] {
            pc.pin("https://mail.example/");
            pc.group("Work", &["https://both.example/"]);
        }
        a.group("Only a", &["https://a.example/"]);
        let g = b.book.groups[0].id;
        let id = b.open("https://extra.example/");
        b.book.group(id, Some(g));
        a.meet(&mut s);
        b.meet(&mut s);
        a.meet(&mut s);
        let want = [
            "https://mail.example/",
            "[Only a]",
            "https://a.example/",
            "[Work]",
            "https://both.example/",
            "https://extra.example/",
        ];
        assert_eq!(a.shows(), want);
        assert_eq!(b.shows(), want);
    }

    #[test]
    fn the_persons_own_promptly_is_reached_by_the_name_it_has_here() {
        let (mut a, mut b, mut s) = pair();
        let id = a.pin("https://a.example.org/tasks/?x=1#y");
        a.book.get_mut(id).unwrap().app = Some("tasks".into());
        a.meet(&mut s);
        assert_eq!(
            s.doc.tabs.values().next().unwrap().page.url,
            "promptly:/tasks/?x=1#y"
        );
        b.meet(&mut s);
        assert_eq!(b.shows(), ["https://b.example.org/tasks/?x=1#y"]);
        assert_eq!(b.book.tabs[0].app.as_deref(), Some("tasks"));
        assert!(!b.meet(&mut s).changed && !a.meet(&mut s).changed);
    }

    #[test]
    fn closed_there_closes_here_but_not_under_the_persons_eyes() {
        let (mut a, mut b, mut s) = pair();
        let ids = a.group(
            "Trip",
            &[
                "https://1.example/",
                "https://2.example/",
                "https://3.example/",
            ],
        );
        a.meet(&mut s);
        b.meet(&mut s);
        let (seen, live) = (b.at("https://1.example/").id, b.at("https://2.example/").id);
        b.book.active = Some(seen);
        b.at("https://2.example/").life = Life::Live;
        for id in ids {
            a.book.close(id);
        }
        a.meet(&mut s);
        let done = b.meet(&mut s);
        assert_eq!((done.closed.len(), done.wants), (1, vec![live]));
        let left: Vec<_> = (b.book.tabs.iter())
            .map(|t| (t.url.as_str(), t.group))
            .collect();
        assert_eq!(
            left,
            [("https://1.example/", None), ("https://2.example/", None)]
        );
        assert!(b.book.groups.is_empty());
        // Those two are only here now, and what was closed can be brought back.
        a.meet(&mut s);
        assert!(s.doc.tabs.is_empty() && a.book.tabs.is_empty());
        assert!(b.book.reopen().is_some());
        assert_eq!(b.shows(), ["[Trip]", "https://3.example/"]);
        b.meet(&mut s);
        a.meet(&mut s);
        assert_eq!(a.shows(), ["[Trip]", "https://3.example/"]);
    }

    #[test]
    fn a_page_in_sight_stays_and_follows_later() {
        let (mut a, mut b, mut s) = pair();
        a.group("Trip", &["https://1.example/"]);
        a.meet(&mut s);
        b.meet(&mut s);
        let id = b.at("https://1.example/").id;
        b.book.active = Some(id);
        a.at("https://1.example/").url = "https://1.example/next".into();
        a.meet(&mut s);
        let rev = s.rev;
        for _ in 0..3 {
            b.meet(&mut s);
        }
        // It is neither moved here nor moved back there.
        assert_eq!(b.book.get(id).unwrap().url, "https://1.example/");
        assert_eq!(s.rev, rev);
        let other = b.open("https://loose.example/");
        b.book.active = Some(other);
        b.meet(&mut s);
        assert_eq!(b.book.get(id).unwrap().url, "https://1.example/next");
        assert_eq!(s.rev, rev);
        // Had the person gone on from it, that would have been a change of theirs.
        b.book.active = Some(id);
        a.at("https://1.example/next").url = "https://1.example/a".into();
        a.meet(&mut s);
        b.meet(&mut s);
        b.book.get_mut(id).unwrap().url = "https://1.example/b".into();
        b.meet(&mut s);
        a.meet(&mut s);
        assert_eq!(a.shows(), ["[Trip]", "https://1.example/b"]);
    }

    #[test]
    fn a_page_that_leads_elsewhere_is_not_sent_round_and_round() {
        let (mut a, mut b, mut s) = pair();
        a.group("Trip", &["https://1.example/"]);
        a.meet(&mut s);
        b.meet(&mut s);
        let rev = s.rev;
        // The person looks at it, and the site takes them to its front page.
        let t = b.at("https://1.example/");
        (t.life, t.url) = (Life::Live, "https://1.example/home?session=5".into());
        let id = t.id;
        b.meet(&mut s);
        b.at("https://1.example/home?session=5").life = Life::Resting;
        b.meet(&mut s);
        assert_eq!(s.rev, rev);
        assert_eq!(
            b.book.get(id).unwrap().url,
            "https://1.example/home?session=5"
        );
        // From there they go on themselves.
        let t = b.book.get_mut(id).unwrap();
        (t.url, t.back) = ("https://1.example/found".into(), true);
        b.meet(&mut s);
        a.meet(&mut s);
        assert_eq!(a.shows(), ["[Trip]", "https://1.example/found"]);
    }

    #[test]
    fn a_tab_that_goes_where_nobody_may_see_is_not_closed_elsewhere() {
        let (mut a, mut b, mut s) = pair();
        a.group("Trip", &["https://1.example/"]);
        a.meet(&mut s);
        b.meet(&mut s);
        a.at("https://1.example/").url = "https://me:secret@1.example/".into();
        a.meet(&mut s);
        b.meet(&mut s);
        a.meet(&mut s);
        assert!(!serde_json::to_string(&s.doc).unwrap().contains("secret"));
        assert_eq!(b.shows(), ["[Trip]", "https://1.example/"]);
        assert_eq!(a.shows(), ["[Trip]", "https://me:secret@1.example/"]);
    }

    #[test]
    fn a_lost_file_of_tabs_closes_nothing() {
        let (mut a, mut b, mut s) = pair();
        a.group("Trip", &["https://1.example/", "https://2.example/"]);
        a.pin("https://pin.example/");
        a.meet(&mut s);
        b.meet(&mut s);
        // Its tabs are gone, so it starts as a new one would (`sync::pass`).
        let was = b.shows();
        b = Pc::new("b2");
        b.pin("https://pin.example/");
        b.meet(&mut s);
        a.meet(&mut s);
        assert_eq!(b.shows(), was);
        assert_eq!(a.shows(), was);
    }

    #[test]
    fn a_dangerous_address_is_shown_as_nothing() {
        let (mut a, mut b, mut s) = pair();
        a.group("Trip", &["https://1.example/", "https://2.example/"]);
        a.meet(&mut s);
        let sid = a.at("https://1.example/").sid.clone().unwrap();
        s.doc.tabs.get_mut(&sid).unwrap().page.url = "file:///c:/windows".into();
        b.meet(&mut s);
        b.meet(&mut s);
        assert_eq!(b.shows(), ["[Trip]", "", "https://2.example/"]);
        assert_eq!(s.doc.tabs.len(), 2);
    }

    /// As the document's own test, but with whole browsers, some of whose tabs are in use.
    #[test]
    fn many_computers_in_any_order_end_up_with_the_same_and_lose_nothing() {
        for seed in 1..=600u64 {
            let mut dice = Dice(seed.wrapping_mul(0xD134_2543_DE82_EF95) | 1);
            let mut pcs: Vec<Pc> = (0..2 + dice.roll(2))
                .map(|i| Pc::new(&format!("pc{i}")))
                .collect();
            let mut s = Server::default();
            let mut all = HashSet::new();
            let mut done = HashSet::new();
            for n in 0..15 + dice.roll(40) {
                let i = dice.roll(pcs.len());
                let pc = &mut pcs[i];
                let shared: Vec<u32> = (pc.book.tabs.iter())
                    .filter(|t| t.pinned || t.group.is_some())
                    .map(|t| t.id)
                    .collect();
                let one = shared.get(dice.roll(shared.len())).copied();
                let url = format!("https://p{n}.example/");
                match (dice.roll(9), one) {
                    (0, _) => {
                        pc.pin(&url);
                        all.insert(url);
                    }
                    (1, _) => {
                        pc.group(&format!("g{n}"), &[&url]);
                        all.insert(url);
                    }
                    (2, _) if !pc.book.groups.is_empty() => {
                        let g = pc.book.groups[dice.roll(pc.book.groups.len())].id;
                        let id = pc.open(&url);
                        pc.book.group(id, Some(g));
                        all.insert(url);
                    }
                    (3, Some(id)) => {
                        let t = pc.book.get(id).unwrap();
                        done.insert(t.home.clone().unwrap_or(t.url.clone()));
                        // One in use may have been left behind by the others' page.
                        if let Some(e) = t.sid.as_ref().and_then(|s| pc.doc.tabs.get(s)) {
                            done.insert(e.page.url.clone());
                        }
                        pc.book.close(id);
                    }
                    (4, Some(id)) => {
                        let t = pc.book.get_mut(id).unwrap();
                        if !t.pinned {
                            done.insert(std::mem::replace(&mut t.url, url.clone()));
                            t.back = true;
                            if let Some(e) = t.sid.as_ref().and_then(|s| pc.doc.tabs.get(s)) {
                                done.insert(e.page.url.clone());
                            }
                            all.insert(url);
                        }
                    }
                    (5, Some(id)) => {
                        let same = pc.book.get(id).map(|t| (t.pinned, t.group)).unwrap();
                        let of: Vec<u32> = (pc.book.tabs.iter())
                            .filter(|t| (t.pinned, t.group) == same)
                            .map(|t| t.id)
                            .collect();
                        pc.book.place(id, Some(of[dice.roll(of.len())]), same.1);
                    }
                    (6, Some(id)) => {
                        pc.book.active = Some(id);
                        pc.book.get_mut(id).unwrap().life = Life::Live;
                    }
                    _ => {
                        pc.meet(&mut s);
                    }
                }
            }
            for pc in &mut pcs {
                pc.book.active = None;
                for t in &mut pc.book.tabs {
                    t.life = Life::Resting;
                }
            }
            for round in 0.. {
                let rev = s.rev;
                for pc in &mut pcs {
                    pc.meet(&mut s);
                }
                if s.rev == rev {
                    break;
                }
                assert!(round < 6, "seed {seed} does not come to rest");
            }
            for pc in &mut pcs {
                pc.meet(&mut s);
            }
            for pc in &pcs {
                assert_eq!(pc.shows(), pcs[0].shows(), "seed {seed}");
            }
            // Some are only on the computer that had them in sight when they were closed.
            let have: HashSet<String> = (pcs.iter())
                .flat_map(|pc| pc.book.tabs.iter())
                .flat_map(|t| [Some(t.url.clone()), t.home.clone()])
                .flatten()
                .collect();
            for url in all.difference(&done) {
                assert!(have.contains(url), "seed {seed} lost {url}");
            }
        }
    }
}
