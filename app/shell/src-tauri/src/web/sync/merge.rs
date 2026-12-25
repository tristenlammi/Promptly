//! What is the same on every computer, as one document that each of them changes on its own and
//! merges with the others': the pinned tabs, and the named groups with theirs. No tab is lost by it.
//!
//! Every change has a mark of its own, a `Dot`: which computer made it, and its how-manieth that
//! was. A document also says up to which mark of each computer it knows (`seen`). That is enough
//! to tell "closed there" from "not heard of there", and "changed since" from "changed before",
//! without a clock and without keeping what is gone: a tab that is missing on one side is gone
//! when that side knew the marks it lives by, and it lives on when it was changed since.
//! (An observed-remove set whose entries hold last-writer registers.)
//!
//! The clock only chooses which of two pages a tab shows when both computers took it elsewhere
//! without knowing of each other. The other page gets a tab of its own beside it.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

/// Which computer, and its how-manieth change.
pub type Dot = (String, u64);

/// Between two neighbours, so that one can be put between them without touching either.
const STEP: i64 = 1 << 20;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Doc {
    pub v: u8,
    pub seen: BTreeMap<String, u64>,
    pub tabs: BTreeMap<String, Entry>,
    pub groups: BTreeMap<String, Named>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// The changes it lives by.
    pub alive: BTreeSet<Dot>,
    pub page: Page,
    pub place: Place,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Page {
    pub by: Dot,
    /// Milliseconds since 1970, by the clock of the computer that wrote it.
    pub at: i64,
    pub url: String,
    pub title: String,
    /// Which of the person's Promptly apps it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub by: Dot,
    pub at: i64,
    /// `None`: it is pinned.
    pub group: Option<String>,
    pub pos: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Named {
    pub alive: BTreeSet<Dot>,
    pub by: Dot,
    pub at: i64,
    pub name: String,
    pub colour: u8,
}

/// The same part of the browser as it is on this computer now, in its order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct View {
    pub tabs: Vec<Seen>,
    pub groups: Vec<Group>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Seen {
    pub id: String,
    pub url: String,
    pub title: String,
    pub app: Option<String>,
    pub group: Option<String>,
    /// Its page is not to be told on: it is one that stays here, or the person has yet to
    /// follow the others to theirs.
    pub still: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Group {
    pub id: String,
    pub name: String,
    pub colour: u8,
}

impl Doc {
    pub fn knows(&self, dot: &Dot) -> bool {
        self.seen.get(&dot.0).is_some_and(|n| *n >= dot.1)
    }

    fn mark(&mut self, me: &str) -> Dot {
        let n = self.seen.entry(me.to_owned()).or_insert(0);
        *n += 1;
        (me.to_owned(), *n)
    }

    /// The tabs of a group (`None`: the pinned ones), in order.
    pub fn of(&self, group: Option<&str>) -> Vec<&str> {
        let mut all: Vec<(i64, &str)> = (self.tabs.iter())
            .filter(|(_, t)| t.place.group.as_deref() == group)
            .map(|(id, t)| (t.place.pos, id.as_str()))
            .collect();
        all.sort_unstable();
        all.into_iter().map(|(_, id)| id).collect()
    }

    /// A tab in it changed, so it is not to go with a group that was closed elsewhere meanwhile.
    fn touch(&mut self, group: Option<&str>, dot: &Dot) {
        if let Some(g) = group.and_then(|g| self.groups.get_mut(g)) {
            g.alive = [dot.clone()].into();
        }
    }

    /// Writes down what the person did on this computer since the document was last true of it.
    pub fn record(&mut self, me: &str, now: i64, view: &View) {
        self.v = 1;
        self.tabs
            .retain(|id, _| view.tabs.iter().any(|t| t.id == *id));
        for g in &view.groups {
            let same = |x: &Named| x.name == g.name && x.colour == g.colour;
            if self.groups.get(&g.id).is_some_and(same) {
                continue;
            }
            let by = self.mark(me);
            let one = Named {
                alive: [by.clone()].into(),
                by,
                at: now,
                name: g.name.clone(),
                colour: g.colour,
            };
            self.groups.insert(g.id.clone(), one);
        }
        for t in &view.tabs {
            let page = |by: Dot| Page {
                by,
                at: now,
                url: t.url.clone(),
                title: t.title.clone(),
                app: t.app.clone(),
            };
            let Some(had) = self.tabs.get(&t.id) else {
                let by = self.mark(me);
                let one = Entry {
                    alive: [by.clone()].into(),
                    page: page(by.clone()),
                    place: Place {
                        by: by.clone(),
                        at: now,
                        group: t.group.clone(),
                        // Its place is given below.
                        pos: i64::MIN,
                    },
                };
                self.tabs.insert(t.id.clone(), one);
                self.touch(t.group.as_deref(), &by);
                continue;
            };
            // A title alone is no change ("(3) Inbox"), but one that had not come in yet is.
            let named = had.page.url == t.url
                && nameless(&had.page)
                && !t.title.is_empty()
                && t.title != had.page.title;
            if !t.still && (had.page.url != t.url || named) {
                let by = self.mark(me);
                let new = page(by.clone());
                if let Some(e) = self.tabs.get_mut(&t.id) {
                    (e.alive, e.page) = ([by.clone()].into(), new);
                }
                self.touch(t.group.as_deref(), &by);
            }
            if self.tabs[&t.id].place.group != t.group {
                self.put(me, now, &t.id, t.group.clone(), i64::MIN);
            }
        }
        let mut lists: Vec<Option<&str>> = view.tabs.iter().map(|t| t.group.as_deref()).collect();
        lists.sort_unstable();
        lists.dedup();
        for group in lists {
            let of = view.tabs.iter().filter(|t| t.group.as_deref() == group);
            let order: Vec<&str> = of.map(|t| t.id.as_str()).collect();
            self.order(me, now, group, &order);
        }
        self.drop_empty();
    }

    fn put(&mut self, me: &str, now: i64, id: &str, group: Option<String>, pos: i64) {
        // Its first place is part of the same change that made it.
        let fresh = (self.tabs.get(id))
            .is_some_and(|e| e.place.pos == i64::MIN && self.seen.get(me) == Some(&e.place.by.1));
        let by = match fresh {
            true => (me.to_owned(), self.seen[me]),
            false => self.mark(me),
        };
        self.touch(group.as_deref(), &by);
        if let Some(e) = self.tabs.get_mut(id) {
            e.alive = [by.clone()].into();
            e.place = Place {
                by,
                at: now,
                group,
                pos,
            };
        }
    }

    /// Gives as few tabs as possible a new place, so that the group is in this order.
    fn order(&mut self, me: &str, now: i64, group: Option<&str>, order: &[&str]) {
        let pos: Vec<i64> = order.iter().map(|id| self.tabs[*id].place.pos).collect();
        let stay = longest_rising(&pos);
        if stay.len() == order.len() {
            return;
        }
        let mut new = pos.clone();
        let mut left: Option<i64> = None;
        let mut fits = true;
        let mut at = 0;
        while at < order.len() {
            if stay.contains(&at) {
                left = Some(pos[at]);
                at += 1;
                continue;
            }
            let end = (at..order.len())
                .find(|i| stay.contains(i))
                .unwrap_or(order.len());
            let n = (end - at) as i64;
            let right = pos.get(end).copied();
            let (from, step) = match (left, right) {
                (Some(l), Some(r)) => (l, (r - l) / (n + 1)),
                (Some(l), None) => (l, STEP),
                (None, Some(r)) => (r - STEP * (n + 1), STEP),
                (None, None) => (0, STEP),
            };
            fits &= step > 0;
            for (k, new) in new[at..end].iter_mut().enumerate() {
                *new = from + step * (k as i64 + 1);
            }
            left = Some(from + step * n);
            at = end;
        }
        for (i, id) in order.iter().enumerate() {
            // No room between two of them: all of the group is spread out anew.
            let to = if fits { new[i] } else { STEP * (i as i64 + 1) };
            if to != pos[i] {
                self.put(me, now, id, group.map(str::to_owned), to);
            }
        }
    }

    fn drop_empty(&mut self) {
        let tabs = &self.tabs;
        self.groups.retain(|id, _| {
            tabs.values()
                .any(|t| t.place.group.as_deref() == Some(id.as_str()))
        });
    }

    /// Both sides' changes. `me` merges, and has a mark of its own for what comes of it.
    pub fn merge(&self, other: &Doc, me: &str) -> Doc {
        let mut out = Doc {
            v: 1,
            seen: self.seen.clone(),
            ..Default::default()
        };
        for (who, n) in &other.seen {
            let had = out.seen.entry(who.clone()).or_insert(0);
            *had = (*had).max(*n);
        }
        let mut beside: Vec<(String, Entry)> = Vec::new();
        for id in both(&self.tabs, &other.tabs) {
            let (a, b) = (self.tabs.get(id), other.tabs.get(id));
            let alive = self.living(other, a.map(|e| &e.alive), b.map(|e| &e.alive));
            if alive.is_empty() {
                continue;
            }
            let entry = match (a, b) {
                (Some(a), Some(b)) => {
                    let (page, lost) = self.later(
                        other,
                        (&a.page, &a.page.by, a.page.at),
                        (&b.page, &b.page.by, b.page.at),
                    );
                    let (place, _) = self.later(
                        other,
                        (&a.place, &a.place.by, a.place.at),
                        (&b.place, &b.place.by, b.place.at),
                    );
                    if let Some(lost) = lost.filter(|l| l.url != page.url) {
                        let one = Entry {
                            alive: BTreeSet::new(),
                            page: lost.clone(),
                            place: place.clone(),
                        };
                        beside.push((format!("{id}~{}{}", lost.by.0, lost.by.1), one));
                    }
                    Entry {
                        alive,
                        page: page.clone(),
                        place: place.clone(),
                    }
                }
                (Some(e), None) | (None, Some(e)) => Entry { alive, ..e.clone() },
                (None, None) => continue,
            };
            out.tabs.insert(id.clone(), entry);
        }
        for (id, mut one) in beside {
            if !out.tabs.contains_key(&id) {
                one.alive = [out.mark(me)].into();
                out.tabs.insert(id, one);
            }
        }
        for id in both(&self.groups, &other.groups) {
            let (a, b) = (self.groups.get(id), other.groups.get(id));
            let alive = self.living(other, a.map(|e| &e.alive), b.map(|e| &e.alive));
            let one = match (a, b) {
                (Some(a), Some(b)) => self.later(other, (a, &a.by, a.at), (b, &b.by, b.at)).0,
                (Some(g), None) | (None, Some(g)) => g,
                (None, None) => continue,
            };
            // One that was closed there, with a tab in it that lives on: it does too.
            let wanted = (out.tabs.values()).any(|t| t.place.group.as_ref() == Some(id));
            if wanted {
                let alive = match alive.is_empty() {
                    true => [out.mark(me)].into(),
                    false => alive,
                };
                out.groups.insert(
                    id.clone(),
                    Named {
                        alive,
                        ..one.clone()
                    },
                );
            }
        }
        out
    }

    /// The marks something still lives by: those both have, and those one side has not heard of.
    fn living(
        &self,
        other: &Doc,
        a: Option<&BTreeSet<Dot>>,
        b: Option<&BTreeSet<Dot>>,
    ) -> BTreeSet<Dot> {
        let none = BTreeSet::new();
        let (a, b) = (a.unwrap_or(&none), b.unwrap_or(&none));
        a.iter()
            .filter(|d| b.contains(*d) || !other.knows(d))
            .chain(b.iter().filter(|d| a.contains(*d) || !self.knows(d)))
            .cloned()
            .collect()
    }

    /// Which of two holds, and the other one when neither side knew of the other's.
    fn later<'a, T>(
        &self,
        other: &Doc,
        a: (&'a T, &Dot, i64),
        b: (&'a T, &Dot, i64),
    ) -> (&'a T, Option<&'a T>) {
        if a.1 == b.1 {
            return (b.0, None);
        }
        match (other.knows(a.1), self.knows(b.1)) {
            (true, false) => (b.0, None),
            (false, true) => (a.0, None),
            _ if (a.2, a.1) > (b.2, b.1) => (a.0, Some(b.0)),
            _ => (b.0, Some(a.0)),
        }
    }
}

/// It has only its site's name for a title: the page had not said its own.
fn nameless(p: &Page) -> bool {
    p.title.is_empty() || p.url.split('/').nth(2) == Some(p.title.as_str())
}

fn both<'a, T>(a: &'a BTreeMap<String, T>, b: &'a BTreeMap<String, T>) -> BTreeSet<&'a String> {
    a.keys().chain(b.keys()).collect()
}

/// Which of these can stay where they are when the rest are moved: the most that already rise.
fn longest_rising(v: &[i64]) -> BTreeSet<usize> {
    // For each length, the end of the rising row with the lowest end.
    let mut ends: Vec<usize> = Vec::new();
    let mut before: Vec<Option<usize>> = vec![None; v.len()];
    for (i, x) in v.iter().enumerate().filter(|(_, x)| **x != i64::MIN) {
        let n = ends.partition_point(|e| v[*e] < *x);
        before[i] = n.checked_sub(1).map(|p| ends[p]);
        match ends.get_mut(n) {
            Some(e) => *e = i,
            None => ends.push(i),
        }
    }
    std::iter::successors(ends.last().copied(), |i| before[*i]).collect()
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Numbers that are different every time and the same on every run.
    pub struct Dice(pub u64);
    impl Dice {
        pub fn roll(&mut self, n: usize) -> usize {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % n.max(1) as u64) as usize
        }
    }

    fn tab(id: &str, url: &str, group: Option<&str>) -> Seen {
        Seen {
            id: id.into(),
            url: url.into(),
            title: format!("Title of {url}"),
            app: None,
            group: group.map(Into::into),
            still: false,
        }
    }

    fn group(id: &str, name: &str) -> Group {
        Group {
            id: id.into(),
            name: name.into(),
            colour: 1,
        }
    }

    /// What a computer shows of a document.
    fn shows(d: &Doc) -> View {
        let groups: Vec<Group> = (d.groups.iter())
            .map(|(id, g)| Group {
                id: id.clone(),
                name: g.name.clone(),
                colour: g.colour,
            })
            .collect();
        let lists = std::iter::once(None).chain(groups.iter().map(|g| Some(g.id.as_str())));
        let tabs = lists
            .flat_map(|g| d.of(g))
            .map(|id| {
                let e = &d.tabs[id];
                Seen {
                    id: id.into(),
                    url: e.page.url.clone(),
                    title: e.page.title.clone(),
                    app: None,
                    group: e.place.group.clone(),
                    still: false,
                }
            })
            .collect();
        View { tabs, groups }
    }

    fn start(tabs: &[(&str, Option<&str>)]) -> Doc {
        let mut d = Doc::default();
        let view = View {
            tabs: tabs
                .iter()
                .map(|(id, g)| tab(id, &format!("https://{id}.example/"), *g))
                .collect(),
            groups: vec![group("g", "Trip")],
        };
        d.record("a", 1, &view);
        d
    }

    fn urls(d: &Doc) -> Vec<String> {
        shows(d).tabs.into_iter().map(|t| t.url).collect()
    }

    #[test]
    fn nothing_changed_is_no_change() {
        let d = start(&[("p", None), ("x", Some("g")), ("y", Some("g"))]);
        let mut same = d.clone();
        same.record("a", 9, &shows(&d));
        assert_eq!(same, d);
        assert_eq!(d.merge(&d, "b"), d);
        // A title that goes on changing is none either.
        let mut view = shows(&d);
        view.tabs[0].title = "(3) Inbox".into();
        same.record("a", 9, &view);
        assert_eq!(same, d);
        let text = serde_json::to_string(&d).unwrap();
        assert_eq!(serde_json::from_str::<Doc>(&text).unwrap(), d);
    }

    #[test]
    fn both_add_to_a_group_and_both_are_there() {
        let d = start(&[("x", Some("g"))]);
        let (mut a, mut b) = (d.clone(), d.clone());
        let (mut va, mut vb) = (shows(&a), shows(&b));
        va.tabs.push(tab("one", "https://one.example/", Some("g")));
        vb.tabs.push(tab("two", "https://two.example/", Some("g")));
        a.record("a", 2, &va);
        b.record("b", 3, &vb);
        let m = a.merge(&b, "a");
        assert_eq!(m.tabs.len(), 3);
        assert_eq!(m, b.merge(&a, "b"));
        assert_eq!(m.of(Some("g"))[0], "x");
    }

    #[test]
    fn closed_there_is_closed_here_unless_it_was_changed_here() {
        let d = start(&[("x", Some("g")), ("y", Some("g"))]);
        let (mut a, mut b) = (d.clone(), d.clone());
        let mut v = shows(&a);
        v.tabs.clear();
        v.groups.clear();
        a.record("a", 5, &v);
        assert!(a.tabs.is_empty() && a.groups.is_empty());
        assert!(d.merge(&a, "b").tabs.is_empty());
        // Meanwhile, and earlier by the clock, one of them went elsewhere on the other computer.
        let mut v = shows(&b);
        v.tabs[1].url = "https://y.example/further".into();
        b.record("b", 2, &v);
        for m in [a.merge(&b, "a"), b.merge(&a, "b")] {
            assert_eq!(urls(&m), ["https://y.example/further"]);
            assert_eq!(m.groups["g"].name, "Trip");
        }
    }

    #[test]
    fn one_tab_taken_to_two_pages_is_two_tabs() {
        let d = start(&[("x", Some("g"))]);
        let (mut a, mut b) = (d.clone(), d.clone());
        for (d, me, at) in [(&mut a, "a", 7), (&mut b, "b", 6)] {
            let mut v = shows(d);
            v.tabs[0].url = format!("https://{me}.example/");
            d.record(me, at, &v);
        }
        let m = a.merge(&b, "a");
        assert_eq!(urls(&m), ["https://a.example/", "https://b.example/"]);
        // The other one comes to the same, and there is no third however often they merge.
        let n = m.merge(&b.merge(&a, "b"), "a");
        assert_eq!(urls(&n), urls(&m));
        assert_eq!(n.merge(&m, "a"), n);
        // Both to the same page is no conflict.
        let mut c = d.clone();
        let mut v = shows(&c);
        v.tabs[0].url = "https://a.example/".into();
        c.record("c", 8, &v);
        assert_eq!(urls(&a.merge(&c, "a")), ["https://a.example/"]);
    }

    #[test]
    fn moving_one_moves_no_other() {
        let d = start(&[("w", None), ("x", None), ("y", None), ("z", None)]);
        let mut v = shows(&d);
        let t = v.tabs.remove(3);
        v.tabs.insert(1, t);
        let mut m = d.clone();
        m.record("a", 2, &v);
        assert_eq!(m.of(None), ["w", "z", "x", "y"]);
        let moved = |id: &str| m.tabs[id].place != d.tabs[id].place;
        assert_eq!(["w", "x", "y", "z"].map(moved), [false, false, false, true]);
        // Even when there is no room left between two of them.
        for _ in 0..200 {
            let mut v = shows(&m);
            let t = v.tabs.remove(3);
            v.tabs.insert(1, t);
            let want: Vec<String> = v.tabs.iter().map(|t| t.id.clone()).collect();
            m.record("a", 2, &v);
            assert_eq!(m.of(None), want);
        }
    }

    #[test]
    fn into_a_group_that_is_closed_elsewhere() {
        let d = start(&[("p", None), ("x", Some("g"))]);
        let (mut a, mut b) = (d.clone(), d.clone());
        let mut v = shows(&a);
        v.tabs.retain(|t| t.group.is_none());
        v.groups.clear();
        a.record("a", 2, &v);
        let mut v = shows(&b);
        v.tabs[0].group = Some("g".into());
        b.record("b", 2, &v);
        let m = a.merge(&b, "a");
        assert_eq!(m.of(Some("g")), ["p"]);
        assert_eq!(m.groups["g"].name, "Trip");
    }

    /// Several computers that change what they show and meet the server when they feel like it.
    /// What each page's fate has to be is kept beside it: a page is only gone when somebody who
    /// saw it closed it or left it.
    #[test]
    fn whatever_the_order_nothing_is_lost_and_all_end_up_the_same() {
        let mut met = 0;
        for seed in 1..=1500u64 {
            let mut dice = Dice(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
            let n = 2 + dice.roll(3);
            let me = |i: usize| format!("c{i}");
            let mut own: Vec<Doc> = vec![Doc::default(); n];
            let mut server: Option<(u64, Doc)> = None;
            let mut base = vec![0u64; n];
            let (mut made, mut now) = (0u32, 0i64);
            // Every address there ever was, and those somebody did away with.
            let mut all: HashSet<String> = HashSet::new();
            let mut done: HashSet<String> = HashSet::new();
            let meet = |i: usize,
                        own: &mut Vec<Doc>,
                        server: &mut Option<(u64, Doc)>,
                        base: &mut Vec<u64>| {
                if let Some((rev, there)) = server.as_ref().filter(|s| s.0 > base[i]) {
                    own[i] = own[i].merge(there, &me(i));
                    base[i] = *rev;
                }
                if server.as_ref().is_none_or(|s| s.1 != own[i]) {
                    let rev = base[i] + 1;
                    *server = Some((rev, own[i].clone()));
                    base[i] = rev;
                    return true;
                }
                false
            };
            for _ in 0..12 + dice.roll(40) {
                let i = dice.roll(n);
                // Their clocks are not the same either.
                now += 1;
                let clock = now + [0, -30, 500, 7][i];
                let mut v = shows(&own[i]);
                let at = dice.roll(v.tabs.len());
                match dice.roll(10) {
                    0..=2 => {
                        made += 1;
                        let url = format!("https://site{made}.example/");
                        all.insert(url.clone());
                        let g = match dice.roll(3) {
                            0 => None,
                            1 if !v.groups.is_empty() => {
                                Some(v.groups[dice.roll(v.groups.len())].id.clone())
                            }
                            _ => {
                                let id = format!("g{made}");
                                v.groups.push(group(&id, &id));
                                Some(id)
                            }
                        };
                        let new = tab(&format!("t{made}"), &url, g.as_deref());
                        v.tabs.insert(dice.roll(v.tabs.len() + 1), new);
                    }
                    3 if !v.tabs.is_empty() => {
                        done.insert(v.tabs.remove(at).url);
                    }
                    4 if !v.groups.is_empty() => {
                        let g = v.groups.remove(dice.roll(v.groups.len())).id;
                        for t in v.tabs.iter().filter(|t| t.group.as_ref() == Some(&g)) {
                            done.insert(t.url.clone());
                        }
                        v.tabs.retain(|t| t.group.as_ref() != Some(&g));
                    }
                    5 if !v.tabs.is_empty() => {
                        made += 1;
                        let url = format!("https://page{made}.example/");
                        all.insert(url.clone());
                        done.insert(std::mem::replace(&mut v.tabs[at].url, url));
                    }
                    6 if !v.tabs.is_empty() => {
                        let mut t = v.tabs.remove(at);
                        if !v.groups.is_empty() && dice.roll(2) == 0 {
                            t.group = Some(v.groups[dice.roll(v.groups.len())].id.clone());
                        }
                        v.tabs.insert(dice.roll(v.tabs.len() + 1), t);
                    }
                    7 if !v.groups.is_empty() => {
                        let g = dice.roll(v.groups.len());
                        v.groups[g].name = format!("name{now}");
                    }
                    _ => {
                        met += usize::from(meet(i, &mut own, &mut server, &mut base));
                        continue;
                    }
                }
                v.groups
                    .retain(|g| v.tabs.iter().any(|t| t.group.as_ref() == Some(&g.id)));
                own[i].record(&me(i), clock, &v);
                // It is in the document as the person has it.
                let mut want: Vec<_> = v.tabs.iter().map(|t| (&t.group, &t.id)).collect();
                want.sort_by_key(|t| t.0);
                let after = shows(&own[i]);
                let mut have: Vec<_> = after.tabs.iter().map(|t| (&t.group, &t.id)).collect();
                have.sort_by_key(|t| t.0);
                assert_eq!(have, want, "seed {seed}");
            }
            // Everybody meets everybody, until nobody has anything to say.
            for round in 0.. {
                let mut said = false;
                for i in 0..n {
                    said |= meet(i, &mut own, &mut server, &mut base);
                }
                if !said {
                    break;
                }
                assert!(round < 5, "seed {seed} does not come to rest");
            }
            for d in &own {
                assert_eq!(d, &own[0], "seed {seed}");
            }
            let have: HashSet<String> = urls(&own[0]).into_iter().collect();
            for url in all.difference(&done) {
                assert!(have.contains(url), "seed {seed} lost {url}");
            }
            for t in own[0].tabs.values() {
                let g = t.place.group.as_ref();
                assert!(g.is_none_or(|g| own[0].groups.contains_key(g)));
            }
        }
        assert!(met > 1000);
    }

    /// One closes, one does nothing: it does not come back by any way round.
    #[test]
    fn what_was_closed_and_left_alone_stays_closed() {
        for seed in 1..=300u64 {
            let mut dice = Dice(seed * 7919 + 1);
            let ids: Vec<String> = (0..8).map(|i| format!("t{i}")).collect();
            let tabs: Vec<(&str, Option<&str>)> = ids
                .iter()
                .map(|i| (i.as_str(), (dice.roll(2) == 0).then_some("g")))
                .collect();
            let d = start(&tabs);
            let mut own = [d.clone(), d.clone(), d];
            let mut closed = HashSet::new();
            for _ in 0..30 {
                let i = dice.roll(3);
                if dice.roll(3) == 0 {
                    let mut v = shows(&own[i]);
                    if !v.tabs.is_empty() {
                        closed.insert(v.tabs.remove(dice.roll(v.tabs.len())).id);
                    }
                    own[i].record(&format!("c{i}"), 5, &v);
                } else {
                    let from = own[dice.roll(3)].clone();
                    own[i] = own[i].merge(&from, &format!("c{i}"));
                }
            }
            let all = own[0].merge(&own[1], "c0").merge(&own[2], "c0");
            let left: HashSet<String> = all.tabs.keys().cloned().collect();
            assert!(left.is_disjoint(&closed), "seed {seed}");
            assert_eq!(left.len() + closed.len(), 8, "seed {seed}");
        }
    }
}
