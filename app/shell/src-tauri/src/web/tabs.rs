//! The tabs of the browser side: which there are, in what order, what is pinned, grouped or
//! split, and which one is in front. No web view is touched here, so all of it can be tested.

use serde::{Deserialize, Serialize};
use url::Url;

/// At most this many pages side by side.
pub const MOST_IN_A_SPLIT: usize = 3;
const CLOSED_KEPT: usize = 25;

/// How much of a tab there is.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Life {
    /// Only its line in the list. Its page is loaded when it is looked at.
    #[default]
    Resting,
    Live,
    /// Its page is there but does nothing, and is back at once.
    Paused,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Tab {
    pub id: u32,
    pub url: String,
    pub title: String,
    pub pinned: bool,
    /// Where a pinned tab was pinned: it stays on that site.
    pub home: Option<String>,
    pub group: Option<u32>,
    /// Which of the person's Promptly apps it was opened as, such as `tasks`.
    pub app: Option<String>,
    #[serde(skip_deserializing)]
    pub icon: Option<String>,
    #[serde(skip_deserializing)]
    pub loading: bool,
    #[serde(skip_deserializing)]
    pub back: bool,
    #[serde(skip_deserializing)]
    pub forward: bool,
    #[serde(skip_deserializing)]
    pub sound: bool,
    pub muted: bool,
    /// The chat beside it, while it is in no group: a group's tabs share one.
    pub chat: Option<String>,
    /// An agent opened it, and may close it again.
    pub by_agent: bool,
    /// How far down its page was, for when it has to be loaded again.
    pub scroll: f64,
    /// What it is called on every computer, when it is kept in step (`sync`).
    pub sid: Option<String>,
    /// It came from another device, and nobody has looked at it here yet.
    pub unopened: bool,
    #[serde(skip)]
    pub life: Life,
    /// Why its page is not there.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub trouble: Option<super::trouble::Trouble>,
    /// How large its site is shown, 1 being as it is by itself. 0: not said yet.
    #[serde(skip_deserializing)]
    pub zoom: f64,
    /// What it says of the language it is in: by its own mark, and some of its words.
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub tongue: Option<(String, String)>,
    /// It is shown in another language (`turn`).
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub turned: Option<super::turn::Turned>,
    /// It was let use the microphone, the camera or the screen since it was loaded.
    #[serde(skip)]
    pub calling: bool,
    /// When it was last in front, in seconds since the app started.
    #[serde(skip)]
    pub seen: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Group {
    pub id: u32,
    pub name: String,
    /// One of the app's tile colours, 1 to 6.
    pub colour: u8,
    pub open: bool,
    /// The chat beside its tabs.
    pub chat: Option<String>,
    /// The project it is tied to. Its chat is that project's own then.
    pub project: Option<String>,
    /// As a tab's.
    #[serde(default)]
    pub sid: Option<String>,
}

/// The tabs of a project whose group was closed: they come back with the project.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Kept {
    pub project: String,
    pub name: String,
    pub colour: u8,
    /// Address and title.
    pub tabs: Vec<(String, String)>,
}

/// Pages side by side, from left to right, and each one's share of the width.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Split {
    pub tabs: Vec<u32>,
    pub sizes: Vec<f64>,
}

impl Split {
    fn even(tabs: Vec<u32>) -> Self {
        let share = 1.0 / tabs.len().max(1) as f64;
        Self {
            sizes: vec![share; tabs.len()],
            tabs,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Closed {
    url: String,
    title: String,
    at: usize,
    /// The whole group: closing its last tab does away with it.
    group: Option<Group>,
    pinned: bool,
    chat: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Book {
    pub tabs: Vec<Tab>,
    pub groups: Vec<Group>,
    pub splits: Vec<Split>,
    pub active: Option<u32>,
    pub closed: Vec<Closed>,
    pub kept: Vec<Kept>,
    pub next: u32,
    /// The page that is only looked at, over the one in front. It is in no list, and found by its
    /// number like the others.
    #[serde(skip)]
    pub peek: Option<Tab>,
    /// Which copy of what the computers share these tabs belong to (`sync`).
    pub synced: Option<String>,
}

/// What a group of a site's tabs is called.
fn site_name(url: &str) -> Option<String> {
    let url = Url::parse(url).ok()?;
    let host = url
        .host_str()
        .filter(|_| matches!(url.scheme(), "http" | "https"))?;
    let host = host.strip_prefix("www.").unwrap_or(host);
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

impl Book {
    /// Makes sense of what was read from disk, whatever it says.
    pub fn mend(mut self) -> Self {
        self.next = self
            .tabs
            .iter()
            .map(|t| t.id)
            .chain(self.groups.iter().map(|g| g.id))
            .max()
            .unwrap_or(0)
            .max(self.next);
        let mut had = std::collections::HashSet::new();
        self.tabs.retain(|t| had.insert(t.id));
        // Pinned ones come first.
        self.tabs.sort_by_key(|t| !t.pinned);
        let ids: Vec<u32> = self.tabs.iter().map(|t| t.id).collect();
        let mut taken = std::collections::HashSet::new();
        for s in &mut self.splits {
            s.tabs.retain(|t| ids.contains(t) && taken.insert(*t));
            s.tabs.truncate(MOST_IN_A_SPLIT);
            if s.sizes.len() != s.tabs.len() || s.sizes.iter().any(|v| !(0.05..=1.0).contains(v)) {
                *s = Split::even(std::mem::take(&mut s.tabs));
            }
        }
        self.splits.retain(|s| s.tabs.len() > 1);
        self.tidy_groups();
        if !self.active.is_some_and(|a| ids.contains(&a)) {
            self.active = ids.first().copied();
        }
        self
    }

    pub fn get(&self, id: u32) -> Option<&Tab> {
        self.tabs.iter().chain(&self.peek).find(|t| t.id == id)
    }

    pub fn get_mut(&mut self, id: u32) -> Option<&mut Tab> {
        (self.tabs.iter_mut().chain(&mut self.peek)).find(|t| t.id == id)
    }

    fn at(&self, id: u32) -> Option<usize> {
        self.tabs.iter().position(|t| t.id == id)
    }

    fn pins(&self) -> usize {
        self.tabs.iter().filter(|t| t.pinned).count()
    }

    pub fn new_id(&mut self) -> u32 {
        self.next += 1;
        self.next
    }

    /// The tabs whose pages are to be seen, from left to right.
    pub fn shown(&self) -> Vec<u32> {
        let Some(active) = self.active else {
            return vec![];
        };
        self.split_of(active)
            .map_or_else(|| vec![active], |s| s.tabs.clone())
    }

    pub fn split_of(&self, id: u32) -> Option<&Split> {
        self.splits.iter().find(|s| s.tabs.contains(&id))
    }

    /// A new tab, below the one it came from and in its group.
    pub fn open(&mut self, url: Option<&Url>, front: bool) -> u32 {
        let id = self.new_id();
        let from = self.active.and_then(|a| self.at(a));
        let group = from
            .map(|p| &self.tabs[p])
            .filter(|_| url.is_some())
            .and_then(|t| t.group);
        let at = match (from, url) {
            // One opened by hand goes to the end, one from a page next to that page.
            (Some(p), Some(_)) => (p + 1).max(self.pins()),
            _ => self.tabs.len(),
        };
        self.tabs.insert(
            at,
            Tab {
                id,
                url: url.map(Url::to_string).unwrap_or_default(),
                title: url
                    .and_then(|u| u.host_str())
                    .unwrap_or("New tab")
                    .to_owned(),
                group,
                ..Default::default()
            },
        );
        if front {
            self.active = Some(id);
        }
        id
    }

    /// A page to look at over the one in front, in the place of the one before it.
    pub fn look_at(&mut self, url: &Url) -> u32 {
        let id = self.new_id();
        self.peek = Some(Tab {
            id,
            url: url.to_string(),
            title: url.host_str().unwrap_or("").to_owned(),
            ..Default::default()
        });
        id
    }

    /// It becomes a tab, in front, below the one it was opened from and in its group.
    pub fn keep_look(&mut self) -> Option<u32> {
        let mut tab = self.peek.take()?;
        let from = self.active.and_then(|a| self.at(a));
        tab.group = from.and_then(|p| self.tabs[p].group);
        let at = from.map_or(self.tabs.len(), |p| (p + 1).max(self.pins()));
        let id = tab.id;
        self.tabs.insert(at, tab);
        self.active = Some(id);
        Some(id)
    }

    /// Takes a tab away. The one beside it comes to the front, in its split if it was in one.
    pub fn close(&mut self, id: u32) {
        let Some(at) = self.at(id) else { return };
        let beside = self.split_of(id).and_then(|s| {
            let p = s.tabs.iter().position(|t| *t == id)?;
            s.tabs
                .get(p + 1)
                .or(p.checked_sub(1).and_then(|p| s.tabs.get(p)))
                .copied()
        });
        self.unsplit(id);
        // The last tab of a project's group: the group goes, and the project remembers it.
        let group = self.tabs[at].group;
        if self.tabs.iter().filter(|t| t.group == group).count() == 1 {
            // Unless the whole group was kept just now.
            let mine = |g: &&Group| Some(g.id) == group && g.project.is_some();
            let project = (self.groups.iter())
                .find(mine)
                .map(|g| (g.id, g.project.clone()));
            if let Some((g, project)) = project {
                if !(self.kept.iter()).any(|k| Some(&k.project) == project.as_ref()) {
                    self.keep(g);
                }
            }
        }
        let gone = self.tabs.remove(at);
        if !gone.url.is_empty() {
            self.closed.push(Closed {
                url: gone.home.filter(|_| gone.pinned).unwrap_or(gone.url),
                title: gone.title,
                at,
                group: self
                    .groups
                    .iter()
                    .find(|g| Some(g.id) == gone.group)
                    .cloned(),
                pinned: gone.pinned,
                chat: gone.chat,
            });
            if self.closed.len() > CLOSED_KEPT {
                self.closed.remove(0);
            }
        }
        if self.active == Some(id) {
            let folded = |t: &Tab| {
                t.group
                    .is_some_and(|g| self.groups.iter().any(|x| x.id == g && !x.open))
            };
            let near = self.tabs[at.min(self.tabs.len())..]
                .iter()
                .chain(self.tabs[..at.min(self.tabs.len())].iter().rev());
            self.active = beside.or_else(|| {
                near.clone()
                    .find(|t| !t.pinned && !folded(t))
                    .or_else(|| near.clone().next())
                    .map(|t| t.id)
            });
        }
        self.tidy_groups();
    }

    /// Closed tabs of these addresses can no longer be brought back. Were there any?
    pub fn forget_closed(&mut self, of: impl Fn(&str) -> bool) -> bool {
        let had = self.closed.len();
        self.closed.retain(|c| !of(&c.url));
        self.closed.len() < had
    }

    /// Every address there is a tab for, or can be again.
    pub fn addresses(&self) -> impl Iterator<Item = &str> {
        let open = (self.tabs.iter()).flat_map(|t| [Some(&t.url), t.home.as_ref()]);
        let kept = (self.kept.iter()).flat_map(|k| k.tabs.iter().map(|(url, _)| Some(url)));
        (open.chain(kept).flatten())
            .chain(self.closed.iter().map(|c| &c.url))
            .map(String::as_str)
    }

    /// Brings back the tab closed last.
    pub fn reopen(&mut self) -> Option<u32> {
        let was = self.closed.pop()?;
        let id = self.new_id();
        let pins = self.pins();
        let at = if was.pinned {
            was.at.min(pins)
        } else {
            was.at.clamp(pins, self.tabs.len())
        };
        let group = was.group.map(|mut g| {
            let id = g.id;
            if !self.groups.iter().any(|x| x.id == id) {
                let tied = |x: &Group| g.project.is_some() && x.project == g.project;
                if self.groups.iter().any(tied) {
                    (g.project, g.chat) = (None, None);
                }
                self.kept.retain(|k| Some(&k.project) != g.project.as_ref());
                self.groups.push(g);
            }
            id
        });
        self.tabs.insert(
            at,
            Tab {
                id,
                home: was.pinned.then(|| was.url.clone()),
                url: was.url,
                title: was.title,
                pinned: was.pinned,
                chat: was.chat,
                group,
                ..Default::default()
            },
        );
        self.active = Some(id);
        self.tidy_groups();
        Some(id)
    }

    /// Brings a tab to the front. Its group opens.
    pub fn select(&mut self, id: u32) -> bool {
        let Some(group) = self.at(id).map(|at| self.tabs[at].group) else {
            return false;
        };
        if let Some(g) = self.groups.iter_mut().find(|g| Some(g.id) == group) {
            g.open = true;
        }
        self.active = Some(id);
        true
    }

    pub fn pin(&mut self, id: u32, on: bool) {
        let Some(at) = self.at(id) else { return };
        if self.tabs[at].pinned == on || (on && self.tabs[at].url.is_empty()) {
            return;
        }
        // Out of its group; one that was alone there keeps their chat.
        let group = self.tabs[at].group;
        let alone = group.is_some() && self.tabs.iter().filter(|t| t.group == group).count() == 1;
        let chat = (self.groups.iter())
            .find(|g| alone && Some(g.id) == group && g.project.is_none())
            .and_then(|g| g.chat.clone());
        let mut t = self.tabs.remove(at);
        t.chat = t.chat.or(chat);
        t.pinned = on;
        t.home = on.then(|| t.url.clone());
        t.group = None;
        let to = self.pins();
        self.tabs.insert(to, t);
        self.tidy_groups();
    }

    /// Moves a tab in front of another (`None`: to the end), into a group or out of one.
    pub fn place(&mut self, id: u32, before: Option<u32>, group: Option<u32>) {
        if before == Some(id) {
            return;
        }
        let Some(at) = self.at(id) else { return };
        let mut t = self.tabs.remove(at);
        t.group = group.filter(|g| !t.pinned && self.groups.iter().any(|x| x.id == *g));
        let pins = self.pins();
        let to = before.and_then(|b| self.at(b)).unwrap_or(if t.pinned {
            pins
        } else {
            self.tabs.len()
        });
        let to = if t.pinned { to.min(pins) } else { to.max(pins) };
        self.tabs.insert(to, t);
        self.tidy_groups();
    }

    /// Moves a whole group in front of a tab (`None`: to the end). Never into another group:
    /// then it goes before that one.
    pub fn place_group(&mut self, group: u32, before: Option<u32>) {
        let own = |t: &Tab| t.group == Some(group);
        if before.and_then(|b| self.get(b)).is_some_and(own) {
            return;
        }
        let (taken, mut rest): (Vec<Tab>, Vec<Tab>) =
            std::mem::take(&mut self.tabs).into_iter().partition(own);
        let to = before
            .and_then(|b| rest.iter().position(|t| t.id == b))
            .map(|p| match rest[p].group {
                None => p,
                of => rest.iter().position(|t| t.group == of).unwrap_or(p),
            })
            .unwrap_or(rest.len())
            .max(rest.iter().filter(|t| t.pinned).count());
        rest.splice(to..to, taken);
        self.tabs = rest;
        self.tidy_groups();
    }

    /// Puts a tab in a group: a new one when none is named. Says which.
    pub fn group(&mut self, id: u32, group: Option<u32>) -> Option<u32> {
        // A split goes into a group as a whole.
        let beside = self.split_of(id).map(|s| s.tabs.clone());
        let at = self.at(id)?;
        let into = match group.filter(|g| self.groups.iter().any(|x| x.id == *g)) {
            Some(g) => g,
            None => {
                let g = self.new_id();
                // It takes the chat of the tab it is made from along.
                let chat = self.chat_of(id);
                let used: Vec<u8> = self.groups.iter().map(|g| g.colour).collect();
                let colour = (1..=6).find(|c| !used.contains(c)).unwrap_or(1);
                self.groups.push(Group {
                    id: g,
                    name: String::new(),
                    colour,
                    open: true,
                    chat,
                    project: None,
                    sid: None,
                });
                g
            }
        };
        if self.tabs[at].pinned {
            self.pin(id, false);
        }
        let at = self.at(id)?;
        let last = self
            .tabs
            .iter()
            .rposition(|t| t.group == Some(into) && t.id != id);
        let mut t = self.tabs.remove(at);
        t.group = Some(into);
        let to = last.map_or(at, |l| if l > at { l } else { l + 1 });
        self.tabs.insert(to, t);
        if let Some(mut ids) = beside {
            ids.retain(|t| self.get(*t).is_some_and(|t| !t.pinned));
            self.together(&ids, id, Some(into));
        }
        self.tidy_groups();
        Some(into)
    }

    /// Tabs that are there twice, but for one of each, and new ones left behind. `keep`: a tab that
    /// something goes on in.
    pub fn spare(&self, keep: impl Fn(&Tab) -> bool) -> Vec<u32> {
        let free = |t: &Tab| {
            !t.pinned
                && self.active != Some(t.id)
                && self.split_of(t.id).is_none()
                && t.chat.is_none()
                && !keep(t)
        };
        // What stays: the one in front, a pinned one, one in a group, and then the first.
        let rank = |t: &Tab| (!free(t), t.pinned, t.group.is_some());
        (self.tabs.iter().enumerate())
            .filter(|(at, t)| {
                free(t)
                    && (t.url.is_empty()
                        || self.tabs.iter().enumerate().any(|(i, o)| {
                            i != *at
                                && o.url == t.url
                                && (rank(o) > rank(t) || rank(o) == rank(t) && i < *at)
                        }))
            })
            .map(|(_, t)| t.id)
            .collect()
    }

    /// Puts loose tabs of the same site into a group with its name. How many groups got some.
    pub fn by_site(&mut self) -> usize {
        let mut sites: Vec<(String, Vec<u32>)> = vec![];
        for t in &self.tabs {
            let loose = !t.pinned && t.group.is_none() && t.chat.is_none();
            let Some(site) = site_name(&t.url).filter(|_| loose && self.split_of(t.id).is_none())
            else {
                continue;
            };
            match sites.iter_mut().find(|(s, _)| *s == site) {
                Some((_, ids)) => ids.push(t.id),
                None => sites.push((site, vec![t.id])),
            }
        }
        let mut into = 0;
        for (site, ids) in sites {
            let had = (self.groups.iter())
                .find(|g| g.project.is_none() && g.name.eq_ignore_ascii_case(&site))
                .map(|g| g.id);
            if ids.len() < 2 && had.is_none() {
                continue;
            }
            let mut group = had;
            for id in ids {
                group = self.group(id, group).or(group);
            }
            if let Some(g) = (self.groups.iter_mut()).find(|g| Some(g.id) == group) {
                if had.is_none() {
                    g.name = site;
                }
                into += 1;
            }
        }
        into
    }

    /// Everything where it was in `before`, with what happened to the tabs since. `closed` are the
    /// ones that come back; others that are gone by now stay gone.
    pub fn put_back(&mut self, before: Book, closed: &[u32]) {
        let mut now = std::mem::take(&mut self.tabs);
        for was in &before.tabs {
            if let Some(at) = now.iter().position(|t| t.id == was.id) {
                let mut t = now.remove(at);
                (t.group, t.pinned) = (was.group, was.pinned);
                self.tabs.push(t);
            } else if closed.contains(&was.id) {
                self.tabs.push(Tab {
                    life: Life::Resting,
                    loading: false,
                    trouble: None,
                    ..was.clone()
                });
                if let Some(p) = self.closed.iter().rposition(|c| c.url == was.url) {
                    self.closed.remove(p);
                }
            }
        }
        // What was opened since. A group made since then is one of the tidying's.
        let had = |g: &u32| before.groups.iter().any(|x| x.id == *g);
        self.tabs.extend(now.into_iter().map(|mut t| {
            t.group = t.group.filter(had);
            t
        }));
        self.groups = before.groups;
        self.tabs.sort_by_key(|t| !t.pinned);
        self.tidy_groups();
    }

    /// Takes a group apart; its tabs stay.
    pub fn ungroup(&mut self, group: u32) {
        // Its chat stays with one of them. A project's stays with the project.
        let chat = (self.groups.iter())
            .find(|g| g.id == group && g.project.is_none())
            .and_then(|g| g.chat.clone());
        let heir = self.front_of_group(group);
        if let Some(t) = heir.and_then(|id| self.get_mut(id)) {
            t.chat = chat;
        }
        for t in &mut self.tabs {
            if t.group == Some(group) {
                t.group = None;
            }
        }
        self.tidy_groups();
    }

    /// After tabs were changed from outside (`sync`): pins first, groups together.
    pub fn settle(&mut self) {
        self.tabs.sort_by_key(|t| !t.pinned);
        self.tidy_groups();
    }

    /// A group's tabs lie together, and a group with none is gone.
    fn tidy_groups(&mut self) {
        let have: Vec<u32> = self.groups.iter().map(|g| g.id).collect();
        for t in &mut self.tabs {
            t.group = t.group.filter(|g| have.contains(g) && !t.pinned);
            // A tab that comes into a group without a chat brings its own; otherwise that one
            // is still in the list of earlier chats.
            if let Some(chat) = t.group.and(t.chat.take_if(|_| t.group.is_some())) {
                if let Some(g) = self.groups.iter_mut().find(|g| Some(g.id) == t.group) {
                    g.chat.get_or_insert(chat);
                }
            }
        }
        self.groups
            .retain(|g| self.tabs.iter().any(|t| t.group == Some(g.id)));
        let mut out: Vec<Tab> = Vec::with_capacity(self.tabs.len());
        for t in std::mem::take(&mut self.tabs) {
            match t
                .group
                .and_then(|g| out.iter().rposition(|o| o.group == Some(g)))
            {
                Some(p) => out.insert(p + 1, t),
                None => out.push(t),
            }
        }
        self.tabs = out;
        self.tidy_splits();
    }

    /// Pages side by side are of one group, or all of none: one that went to another group is
    /// no longer in the split.
    fn tidy_splits(&mut self) {
        for s in &mut self.splits {
            let of = |id: u32| self.tabs.iter().find(|t| t.id == id).map(|t| t.group);
            let lead = self
                .active
                .filter(|a| s.tabs.contains(a))
                .or(s.tabs.first().copied());
            let Some(group) = lead.and_then(of) else {
                continue;
            };
            if s.tabs.iter().any(|t| of(*t).is_some_and(|g| g != group)) {
                let stay = s.tabs.iter().copied().filter(|t| of(*t) == Some(group));
                *s = Split::even(stay.collect());
            }
        }
        self.splits.retain(|s| s.tabs.len() > 1);
    }

    /// The chat a tab belongs to: its group's, its own, or that of a page beside it.
    pub fn chat_of(&self, id: u32) -> Option<String> {
        let t = self.get(id)?;
        if let Some(g) = t.group {
            return self.groups.iter().find(|x| x.id == g)?.chat.clone();
        }
        t.chat.clone().or_else(|| {
            let split = self.split_of(id)?;
            (split.tabs.iter()).find_map(|t| self.get(*t).and_then(|t| t.chat.clone()))
        })
    }

    /// Gives a tab's place a chat, or takes the one it has away.
    pub fn set_chat(&mut self, id: u32, chat: Option<String>) {
        let Some(group) = self.get(id).map(|t| t.group) else {
            return;
        };
        if let Some(g) = self.groups.iter_mut().find(|g| Some(g.id) == group) {
            if g.project.is_none() {
                g.chat = chat;
            }
            return;
        }
        let beside = self.split_of(id).map_or(vec![id], |s| s.tabs.clone());
        for t in &mut self.tabs {
            if t.id == id {
                t.chat = chat.clone();
            } else if beside.contains(&t.id) {
                t.chat = None;
            }
        }
    }

    /// Every tab of a chat, in the order of the list.
    pub fn of_chat(&self, chat: &str) -> Vec<u32> {
        (self.tabs.iter().map(|t| t.id))
            .filter(|id| self.chat_of(*id).as_deref() == Some(chat))
            .collect()
    }

    /// Every chat that has tabs.
    pub fn chats(&self) -> Vec<String> {
        let mut all: Vec<String> = (self.tabs.iter())
            .filter_map(|t| self.chat_of(t.id))
            .collect();
        all.sort();
        all.dedup();
        all
    }

    /// The tab of a chat that is in front, or that was last.
    pub fn front_of(&self, chat: &str) -> Option<u32> {
        self.latest(&self.of_chat(chat))
    }

    fn front_of_group(&self, group: u32) -> Option<u32> {
        let of = self.tabs.iter().filter(|t| t.group == Some(group));
        self.latest(&of.map(|t| t.id).collect::<Vec<_>>())
    }

    fn latest(&self, ids: &[u32]) -> Option<u32> {
        self.active
            .filter(|a| ids.contains(a))
            .or_else(|| (ids.iter().rev().copied()).max_by_key(|id| self.get(*id).map(|t| t.seen)))
    }

    /// A new tab an agent opens in its chat's place. A lone tab becomes a group with it, so
    /// that what belongs together lies together. It is not brought to the front.
    pub fn open_for(&mut self, chat: &str, url: &Url) -> u32 {
        let have = self.of_chat(chat);
        let group = have
            .iter()
            .find_map(|id| self.get(*id).and_then(|t| t.group))
            .or_else(|| {
                let lone = have
                    .iter()
                    .copied()
                    .find(|id| self.get(*id).is_some_and(|t| !t.pinned))?;
                self.group(lone, None)
            });
        let was = self.active;
        let id = self.open(None, false);
        self.active = was;
        if let Some(t) = self.get_mut(id) {
            t.url = url.to_string();
            t.title = url.host_str().unwrap_or("New tab").to_owned();
            t.by_agent = true;
            t.chat = Some(chat.to_owned());
        }
        match (group, have.is_empty()) {
            (Some(g), _) => {
                self.group(id, Some(g));
            }
            // Beside a pinned tab, which is in no group: the new ones are.
            (None, false) => {
                self.group(id, None);
            }
            (None, true) => {}
        }
        id
    }

    /// Shows some tabs of one place side by side, from left to right.
    pub fn line_up(&mut self, ids: &[u32]) -> bool {
        let group = |id: u32| self.get(id).map(|t| t.group);
        let mut had = std::collections::HashSet::new();
        let fine = (2..=MOST_IN_A_SPLIT).contains(&ids.len())
            && ids.iter().all(|id| had.insert(*id))
            && ids.iter().all(|id| self.at(*id).is_some())
            && ids.windows(2).all(|w| group(w[0]) == group(w[1]));
        if !fine {
            return false;
        }
        for id in ids {
            self.unsplit(*id);
        }
        self.gather(ids, ids[0]);
        self.splits.push(Split::even(ids.to_vec()));
        true
    }

    /// Ties a group to a project, whose own chat is beside it from now on; or unties it.
    pub fn tie(&mut self, group: u32, to: Option<(String, String)>, name: Option<String>) {
        if let Some((project, _)) = &to {
            // One place for each project.
            for g in &mut self.groups {
                if g.project.as_ref() == Some(project) && g.id != group {
                    (g.project, g.chat) = (None, None);
                }
            }
            self.kept.retain(|k| k.project != *project);
        }
        if let Some(g) = self.groups.iter_mut().find(|g| g.id == group) {
            (g.project, g.chat) = to.unzip();
            if g.name.is_empty() {
                g.name = name.unwrap_or_default();
            }
        }
    }

    /// Before a group that is tied to a project is closed: its tabs are kept for the project.
    pub fn keep(&mut self, group: u32) {
        let Some(g) = self.groups.iter().find(|g| g.id == group) else {
            return;
        };
        let Some(project) = g.project.clone() else {
            return;
        };
        let tabs = (self.tabs.iter())
            .filter(|t| t.group == Some(group) && !t.url.is_empty())
            .map(|t| (t.url.clone(), t.title.clone()))
            .collect();
        let kept = Kept {
            name: g.name.clone(),
            colour: g.colour,
            project: project.clone(),
            tabs,
        };
        self.kept.retain(|k| k.project != project);
        if !kept.tabs.is_empty() {
            self.kept.push(kept);
        }
    }

    /// Brings a project's tabs to the front: its group, or the ones that were kept. Without
    /// either, a new group with one empty tab. Says which tab is in front.
    pub fn open_project(&mut self, project: &str, chat: &str, name: &str) -> Option<u32> {
        let open = (self.groups.iter()).find(|g| g.project.as_deref() == Some(project));
        if let Some(id) = open.map(|g| g.id) {
            let front = self.front_of_group(id)?;
            self.select(front);
            return Some(front);
        }
        let kept = self.kept.iter().position(|k| k.project == project);
        let kept = kept.map(|p| self.kept.remove(p));
        let tabs = match &kept {
            Some(k) => k.tabs.clone(),
            None => vec![Default::default()],
        };
        let mut group = None;
        let mut first = None;
        for (url, title) in tabs {
            let id = self.open(None, false);
            if let Some(t) = self.get_mut(id) {
                if !url.is_empty() {
                    (t.url, t.title) = (url, title);
                }
            }
            group = self.group(id, group);
            first = first.or(Some(id));
        }
        let g = self.groups.iter_mut().find(|g| Some(g.id) == group)?;
        (g.project, g.chat) = (Some(project.to_owned()), Some(chat.to_owned()));
        g.name = name.to_owned();
        if let Some(k) = kept {
            (g.name, g.colour) = (k.name, k.colour);
        }
        self.select(first?);
        first
    }

    /// May this tab be shown beside the one in front? Not when they are of different groups.
    pub fn fits(&self, id: u32) -> bool {
        let of = |id: u32| self.get(id).map(|t| t.group);
        self.active.is_some_and(|a| of(a) == of(id))
    }

    /// Shows a tab beside the one in front, as the `at`th page from the left. One that is in
    /// that split already changes its place. False when there is no room.
    pub fn split(&mut self, id: u32, at: usize) -> bool {
        let Some(active) = self.active.filter(|_| self.at(id).is_some()) else {
            return false;
        };
        let now = self.shown();
        if now == [id] || !self.fits(id) {
            return false;
        }
        let moving = now.contains(&id);
        if !moving && now.len() >= MOST_IN_A_SPLIT {
            return false;
        }
        let mut tabs = now;
        let mut at = at;
        if moving {
            let was = tabs.iter().position(|t| *t == id).unwrap_or(0);
            tabs.remove(was);
            if at > was {
                at -= 1;
            }
        } else {
            self.unsplit(id);
        }
        tabs.insert(at.min(tabs.len()), id);
        self.splits.retain(|s| !s.tabs.contains(&active));
        self.gather(&tabs, active);
        self.splits.push(Split::even(tabs));
        self.active = Some(id);
        true
    }

    /// Puts the tabs of a split next to each other, in its order, where `anchor` is: in the list
    /// they are one line. A pinned one keeps its place among the pins.
    fn gather(&mut self, tabs: &[u32], anchor: u32) {
        let loose = |b: &Self, id: u32| b.get(id).is_some_and(|t| !t.pinned);
        let ids: Vec<u32> = tabs.iter().copied().filter(|t| loose(self, *t)).collect();
        let anchor = if loose(self, anchor) {
            Some(anchor)
        } else {
            ids.first().copied()
        };
        let Some(anchor) = anchor else { return };
        let group = self.get(anchor).and_then(|t| t.group);
        self.together(&ids, anchor, group);
    }

    /// `ids` one after the other, right where `anchor` (one of them) is.
    fn together(&mut self, ids: &[u32], anchor: u32, group: Option<u32>) {
        let mut taken: Vec<Tab> = ids
            .iter()
            .filter_map(|id| self.tabs.iter().find(|t| t.id == *id).cloned())
            .collect();
        let to = self
            .tabs
            .iter()
            .take_while(|t| t.id != anchor)
            .filter(|t| !ids.contains(&t.id))
            .count();
        self.tabs.retain(|t| !ids.contains(&t.id));
        for t in &mut taken {
            t.group = group;
        }
        self.tabs.splice(to..to, taken);
        self.tidy_groups();
    }

    /// Moves a whole split in the list.
    pub fn place_split(&mut self, id: u32, before: Option<u32>, group: Option<u32>) {
        let Some(split) = self.split_of(id).cloned() else {
            return self.place(id, before, group);
        };
        if before.is_some_and(|b| split.tabs.contains(&b)) {
            return;
        }
        let ids: Vec<u32> = split
            .tabs
            .into_iter()
            .filter(|t| self.get(*t).is_some_and(|t| !t.pinned))
            .collect();
        let Some(first) = ids.first().copied() else {
            return;
        };
        // On its way to another group the first one is of a different group than the rest.
        let splits = std::mem::take(&mut self.splits);
        self.place(first, before, group);
        let group = self.get(first).and_then(|t| t.group);
        self.together(&ids, first, group);
        self.splits = splits;
        self.tidy_splits();
    }

    /// Every page of the split is a tab of its own again.
    pub fn take_apart(&mut self, id: u32) {
        self.splits.retain(|s| !s.tabs.contains(&id));
    }

    /// Takes a tab out of its split. The others share its room.
    /// Puts `new` in the place that `old` has in its split.
    pub fn stand_in(&mut self, old: u32, new: u32) {
        let Some(at) = self.splits.iter().position(|s| s.tabs.contains(&old)) else {
            return;
        };
        let group = self.get(old).and_then(|t| t.group);
        self.unsplit(new);
        let mut splits = std::mem::take(&mut self.splits);
        if let Some(t) = splits[at].tabs.iter_mut().find(|t| **t == old) {
            *t = new;
        }
        let ids: Vec<u32> = splits[at].tabs.clone();
        if let Some(t) = self.get_mut(new) {
            t.group = group;
        }
        self.gather(&ids, new);
        self.splits = splits;
        self.active = Some(new);
        self.tidy_splits();
    }

    /// Takes a page out of its split and leaves the others in front.
    pub fn step_out(&mut self, id: u32) {
        let beside = self.split_of(id).and_then(|s| {
            let p = s.tabs.iter().position(|t| *t == id)?;
            s.tabs
                .get(p + 1)
                .or(p.checked_sub(1).and_then(|p| s.tabs.get(p)))
                .copied()
        });
        self.unsplit(id);
        if self.active == Some(id) {
            self.active = beside.or(self.active);
        }
    }

    pub fn unsplit(&mut self, id: u32) {
        for s in &mut self.splits {
            if let Some(p) = s.tabs.iter().position(|t| *t == id) {
                s.tabs.remove(p);
                s.sizes.remove(p);
                let all: f64 = s.sizes.iter().sum();
                for v in &mut s.sizes {
                    *v /= all;
                }
            }
        }
        self.splits.retain(|s| s.tabs.len() > 1);
    }

    /// The shares of the split in front, as they were dragged.
    pub fn resize(&mut self, sizes: &[f64]) {
        let all: f64 = sizes.iter().sum();
        let Some(active) = self.active.filter(|_| all > 0.0) else {
            return;
        };
        if let Some(s) = self.splits.iter_mut().find(|s| s.tabs.contains(&active)) {
            if s.sizes.len() == sizes.len() && sizes.iter().all(|v| v / all >= 0.05) {
                s.sizes = sizes.iter().map(|v| v / all).collect();
            }
        }
    }
}

// ---- what is one site ---------------------------------------------------------------------------

/// Second-level names that are not a site of their own (`co.uk`), and homes of many sites.
const SHARED: [&str; 12] = [
    "co", "com", "net", "org", "gov", "edu", "ac", "id", "asn", "ne", "or", "go",
];
const HOSTS: [&str; 8] = [
    "github.io",
    "gitlab.io",
    "pages.dev",
    "workers.dev",
    "netlify.app",
    "vercel.app",
    "web.app",
    "blogspot.com",
];

/// The part of a host that one owner has: `m.facebook.com` and `facebook.com` are one site.
pub fn site(url: &Url) -> String {
    let host = url.host_str().unwrap_or("").to_ascii_lowercase();
    if url.domain().is_none() {
        // An address in numbers: each port is a thing of its own on a home network.
        return format!("{host}:{}", url.port_or_known_default().unwrap_or(0));
    }
    let parts: Vec<&str> = host.split('.').collect();
    let n = parts.len();
    let mut keep = 2;
    if n > 2
        && ((parts[n - 1].len() == 2 && SHARED.contains(&parts[n - 2]))
            || HOSTS.iter().any(|h| host.ends_with(&format!(".{h}"))))
    {
        keep = 3;
    }
    parts[n.saturating_sub(keep)..].join(".")
}

/// Is this a stop on the way to being signed in ("Log in with Google")?
fn signs_in(url: &Url) -> bool {
    let first = url.host_str().unwrap_or("").split('.').next().unwrap_or("");
    let named = matches!(
        first,
        "accounts"
            | "account"
            | "login"
            | "signin"
            | "auth"
            | "sso"
            | "id"
            | "idp"
            | "idmsa"
            | "appleid"
            | "oauth"
            | "secure"
            | "identity"
    );
    named
        || url.query_pairs().any(|(k, _)| {
            matches!(
                k.as_ref(),
                "redirect_uri" | "client_id" | "SAMLRequest" | "return_to" | "continue"
            )
        })
}

/// Would this take a pinned tab away from its site? Then it belongs in a tab of its own.
/// `clicked`: the person did it, not a script of the page's. `posts`: a form was sent.
pub fn leaves_pin(home: &str, now: &str, to: &Url, clicked: bool, posts: bool) -> bool {
    if !clicked || posts || !matches!(to.scheme(), "http" | "https") {
        return false;
    }
    let Ok(home) = Url::parse(home) else {
        return false;
    };
    // Somewhere else already (signing in): it finds its own way back.
    let away = Url::parse(now).is_ok_and(|n| site(&n) != site(&home));
    !away && site(to) != site(&home) && !signs_in(to)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_looked_at_is_in_no_list_until_it_is_kept() {
        let mut b = book(2);
        let group = b.group(1, None);
        let id = b.look_at(&url("https://look.example/a"));
        assert_eq!((b.tabs.len(), b.active), (2, Some(1)));
        assert!(b.get(id).is_some() && !b.select(id));
        b.get_mut(id).unwrap().title = "Look".into();
        assert!(!serde_json::to_string(&b).unwrap().contains("look.example"));
        b.close(id);
        assert!(b.closed.is_empty());
        assert_eq!(b.keep_look(), Some(id));
        assert_eq!((b.active, b.peek.is_none()), (Some(id), true));
        let ids: Vec<u32> = b.tabs.iter().map(|t| t.id).collect();
        assert_eq!(ids, [1, id, 2]);
        assert_eq!((b.tabs[1].group, b.tabs[1].title.as_str()), (group, "Look"));
        assert_eq!(b.keep_look(), None);
    }

    #[test]
    fn tidying_and_back() {
        let mut b = Book::default();
        let open = |b: &mut Book, s: &str| b.open(Some(&url(s)), false);
        let first = open(&mut b, "https://www.site.example/a");
        let other = open(&mut b, "https://elsewhere.example/");
        let twin = open(&mut b, "https://www.site.example/a");
        let second = open(&mut b, "https://site.example/b");
        let busy = open(&mut b, "https://elsewhere.example/");
        let empty = b.open(None, false);
        b.active = Some(twin);
        // The one in front stays, whichever was first; one at work stays too.
        assert_eq!(b.spare(|t| t.id == busy), [first, other, empty]);
        let before = b.clone();
        for id in [first, other, empty] {
            b.close(id);
        }
        assert_eq!(b.by_site(), 1);
        assert_eq!(b.groups[0].name, "site.example");
        assert_eq!(b.get(second).unwrap().group, b.get(twin).unwrap().group);
        assert_eq!(b.get(busy).unwrap().group, None);
        // One more of that site goes to the group that is there.
        let third = open(&mut b, "https://site.example/c");
        b.get_mut(third).unwrap().group = None;
        assert_eq!((b.by_site(), b.groups.len()), (1, 1));
        // Somebody closes one, and then wants it all as it was.
        b.close(second);
        b.put_back(before, &[first, other, empty]);
        let ids: Vec<u32> = b.tabs.iter().map(|t| t.id).collect();
        assert_eq!(ids, [first, other, twin, busy, empty, third]);
        assert!(b.groups.is_empty() && b.tabs.iter().all(|t| t.group.is_none()));
        assert_eq!(b.closed.len(), 1);
    }

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    /// Tabs 1 to `n`, the first in front.
    fn book(n: u32) -> Book {
        let mut b = Book::default();
        for i in 1..=n {
            b.open(Some(&url(&format!("https://s{i}.example/"))), false);
        }
        b.tabs.sort_by_key(|t| t.id);
        b.active = Some(1);
        b
    }

    fn order(b: &Book) -> Vec<u32> {
        b.tabs.iter().map(|t| t.id).collect()
    }

    #[test]
    fn a_link_opens_beside_its_page_and_in_its_group_and_a_new_tab_at_the_end() {
        let mut b = book(3);
        b.group(1, None);
        let link = b.open(Some(&url("https://x.example")), false);
        assert_eq!(order(&b), [1, link, 2, 3]);
        assert_eq!(b.get(link).unwrap().group, b.get(1).unwrap().group);
        let new = b.open(None, true);
        assert_eq!(order(&b).last(), Some(&new));
        assert_eq!((b.active, b.get(new).unwrap().group), (Some(new), None));
    }

    #[test]
    fn closing_shows_the_one_beside_it_and_it_can_come_back() {
        let mut b = book(3);
        b.active = Some(2);
        b.close(2);
        assert_eq!(b.active, Some(3));
        b.close(3);
        assert_eq!(b.active, Some(1));
        let back = b.reopen().unwrap();
        assert_eq!(b.get(back).unwrap().url, "https://s3.example/");
        assert_eq!(b.active, Some(back));
        b.reopen();
        assert_eq!(b.tabs[1].url, "https://s2.example/");
        assert!(b.reopen().is_none());
        for id in order(&b) {
            b.close(id);
        }
        assert_eq!((b.active, b.shown()), (None, vec![]));
    }

    fn chat(b: &Book, id: u32) -> Option<String> {
        b.chat_of(id)
    }

    #[test]
    fn a_chat_belongs_to_a_tab_and_then_to_its_group() {
        let mut b = book(4);
        b.set_chat(1, Some("a".into()));
        assert_eq!((chat(&b, 1), chat(&b, 2)), (Some("a".into()), None));
        // Beside each other they share it, and apart again it is the first one's.
        assert!(b.split(2, 1));
        assert_eq!(chat(&b, 2), Some("a".into()));
        b.take_apart(2);
        assert_eq!(chat(&b, 2), None);
        let g = b.group(1, None);
        b.group(3, g);
        assert_eq!(b.of_chat("a"), [1, 3]);
        // One that comes with a chat of its own takes the group's.
        b.set_chat(4, Some("b".into()));
        b.group(4, g);
        assert_eq!(b.chats(), ["a"]);
        b.active = Some(3);
        b.ungroup(g.unwrap());
        assert_eq!((b.of_chat("a"), b.groups.len()), (vec![3], 0));
        // Alone in its group and pinned, it keeps it.
        b.group(3, None);
        b.pin(3, true);
        assert_eq!(b.of_chat("a"), [3]);
        // And it is there again after the tab was closed.
        b.close(3);
        let back = b.reopen().unwrap();
        assert_eq!(b.of_chat("a"), [back]);
    }

    #[test]
    fn what_an_agent_opens_lies_with_its_tab_and_behind_the_page_in_front() {
        let mut b = book(3);
        b.set_chat(2, Some("a".into()));
        let new = b.open_for("a", &url("https://x.example/p"));
        assert_eq!((b.active, order(&b)), (Some(1), vec![1, 2, new, 3]));
        assert_eq!(b.of_chat("a"), [2, new]);
        assert!(b.get(new).unwrap().by_agent && !b.get(2).unwrap().by_agent);
        assert_eq!(b.groups.len(), 1);
        let more = b.open_for("a", &url("https://y.example/"));
        assert_eq!(b.of_chat("a"), [2, new, more]);
        assert!(b.line_up(&[more, 2]));
        assert_eq!(b.split_of(2).unwrap().tabs, [more, 2]);
        assert!(!b.line_up(&[more, 3]) && !b.line_up(&[2, 2]) && !b.line_up(&[2]));
        assert_eq!(b.active, Some(1));

        // A pinned tab is in no group; what is opened from it makes one, with the same chat.
        let mut b = book(2);
        b.pin(1, true);
        b.set_chat(1, Some("p".into()));
        let one = b.open_for("p", &url("https://x.example/"));
        let two = b.open_for("p", &url("https://y.example/"));
        assert_eq!(b.of_chat("p"), [1, one, two]);
        assert_eq!(b.get(one).unwrap().group, b.get(two).unwrap().group);
        assert!(b.get(one).unwrap().group.is_some() && b.get(1).unwrap().pinned);
        // And when all its tabs are gone, it is a tab of its own.
        let lone = b.open_for("gone", &url("https://z.example/"));
        assert_eq!(
            (b.of_chat("gone"), b.get(lone).unwrap().group),
            (vec![lone], None)
        );
    }

    #[test]
    fn a_project_keeps_the_tabs_of_its_group() {
        let mut b = book(4);
        let g = b.group(1, None).unwrap();
        b.group(2, Some(g));
        b.set_chat(1, Some("a".into()));
        b.tie(
            g,
            Some(("site".into(), "main".into())),
            Some("Website".into()),
        );
        assert_eq!(
            (chat(&b, 2), b.groups[0].name.as_str()),
            (Some("main".into()), "Website")
        );
        // Its chat is the project's: none other can be put there.
        b.set_chat(2, Some("x".into()));
        assert_eq!(chat(&b, 2), Some("main".into()));
        b.keep(g);
        b.close(1);
        b.close(2);
        assert_eq!((b.groups.len(), b.kept.len()), (0, 1));
        assert!(b.open_project("site", "main", "x").is_some());
        assert_eq!(b.of_chat("main").len(), 2);
        assert_eq!((b.groups[0].name.as_str(), b.kept.len()), ("Website", 0));
        let front = b.active.unwrap();
        assert_eq!(chat(&b, front), Some("main".into()));
        // Open already: only brought to the front.
        b.active = Some(3);
        let n = b.tabs.len();
        assert_eq!(b.open_project("site", "main", "x"), Some(front));
        assert_eq!((b.tabs.len(), b.active), (n, Some(front)));
        // Tied to another group it leaves this one, and a new project gets an empty tab.
        let other = b.group(3, None).unwrap();
        b.tie(other, Some(("site".into(), "main".into())), None);
        assert_eq!(chat(&b, front), None);
        let new = b.open_project("new", "n", "New one").unwrap();
        assert_eq!(
            (b.get(new).unwrap().url.as_str(), chat(&b, new)),
            ("", Some("n".into()))
        );
        // All of it is still there when it is read from disk.
        let text = serde_json::to_string(&b).unwrap();
        let read = serde_json::from_str::<Book>(&text).unwrap().mend();
        assert_eq!(
            (read.chats(), read.groups.len()),
            (b.chats(), b.groups.len())
        );
    }

    #[test]
    fn pins_come_first_and_remember_their_home() {
        let mut b = book(4);
        b.pin(3, true);
        b.pin(2, true);
        assert_eq!(order(&b), [3, 2, 1, 4]);
        assert_eq!(
            b.get(3).unwrap().home.as_deref(),
            Some("https://s3.example/")
        );
        // Nothing gets between them, and none gets out by being moved.
        b.place(4, Some(3), None);
        assert_eq!(order(&b), [3, 2, 4, 1]);
        b.place(3, None, None);
        assert_eq!(order(&b), [2, 3, 4, 1]);
        // A closed one comes back pinned, at its home.
        b.get_mut(3).unwrap().url = "https://s3.example/deep".into();
        b.close(3);
        let back = b.reopen().unwrap();
        let t = b.get(back).unwrap();
        assert!(t.pinned && t.url == "https://s3.example/");
        b.pin(2, false);
        assert_eq!(order(&b), [back, 2, 4, 1]);
    }

    #[test]
    fn a_groups_tabs_stay_together_and_an_empty_group_goes() {
        let mut b = book(5);
        let g = b.group(2, None).unwrap();
        b.group(5, Some(g));
        assert_eq!(order(&b), [1, 2, 5, 3, 4]);
        b.place(3, Some(5), Some(g));
        assert_eq!(order(&b), [1, 2, 3, 5, 4]);
        // One dropped among them without joining does not tear them apart.
        b.place(4, Some(3), None);
        let at = |id| order(&b).iter().position(|x| *x == id).unwrap();
        assert_eq!((at(3) - at(2), at(5) - at(3)), (1, 1));
        b.ungroup(g);
        assert!(b.groups.is_empty() && b.tabs.iter().all(|t| t.group.is_none()));
        // The last tab of a group comes back into it.
        let g = b.group(4, None).unwrap();
        b.close(4);
        assert!(b.groups.is_empty());
        let back = b.reopen().unwrap();
        assert_eq!((b.groups.len(), b.get(back).unwrap().group), (1, Some(g)));
    }

    #[test]
    fn a_group_moves_as_a_whole() {
        let mut b = book(6);
        let ids = |b: &Book| b.tabs.iter().map(|t| t.id).collect::<Vec<_>>();
        let g = b.group(2, None).unwrap();
        b.group(3, Some(g));
        let other = b.group(5, None).unwrap();
        b.group(6, Some(other));
        assert_eq!(ids(&b), [1, 2, 3, 4, 5, 6]);
        b.place_group(g, Some(1));
        assert_eq!(ids(&b), [2, 3, 1, 4, 5, 6]);
        b.place_group(g, None);
        assert_eq!(ids(&b), [1, 4, 5, 6, 2, 3]);
        // Not into the other group, but before it.
        b.place_group(g, Some(6));
        assert_eq!(ids(&b), [1, 4, 2, 3, 5, 6]);
        // Nor in front of itself, or of what is pinned.
        b.place_group(g, Some(3));
        assert_eq!(ids(&b), [1, 4, 2, 3, 5, 6]);
        b.pin(1, true);
        b.place_group(g, Some(1));
        assert_eq!(ids(&b), [1, 2, 3, 4, 5, 6]);
        assert!(b.tabs[1..3].iter().all(|t| t.group == Some(g)));
        assert_eq!(b.groups.len(), 2);
    }

    #[test]
    fn a_split_is_of_one_group() {
        let mut b = book(6);
        let g = b.group(2, None).unwrap();
        b.group(4, Some(g));
        // One that is in the group and one that is not do not go together, from either side.
        assert!(!b.split(2, 1));
        b.select(2);
        assert!(!b.split(5, 0));
        assert!(b.split(4, 0));
        assert_eq!((b.shown(), order(&b)), (vec![4, 2], vec![1, 4, 2, 3, 5, 6]));
        // Moved as one it stays whole, out of the group and into another.
        b.place_split(4, None, None);
        assert_eq!((b.splits.len(), b.get(2).unwrap().group), (1, None));
        assert!(b.groups.is_empty());
        let h = b.group(5, None).unwrap();
        b.group(2, Some(h));
        assert_eq!((b.splits.len(), b.get(4).unwrap().group), (1, Some(h)));
        // One page of it that goes elsewhere leaves it.
        b.place(4, None, None);
        assert!(b.splits.is_empty());
        // Pinned tabs are of no group.
        b.pin(6, true);
        b.select(5);
        assert!(!b.fits(6));
        b.select(1);
        assert!(b.split(6, 1));
        // What an older version saved is put right.
        b.splits = vec![Split::even(vec![2, 1])];
        assert!(b.mend().splits.is_empty());
    }

    #[test]
    fn a_pinned_page_leaves_a_split_and_another_takes_its_place() {
        let mut b = book(5);
        b.pin(3, true);
        b.split(3, 1);
        b.split(2, 2);
        assert_eq!(b.shown(), [1, 3, 2]);
        b.resize(&[2.0, 1.0, 1.0]);
        // Something else opened from the pinned page stands where it stood, just as wide.
        b.select(3);
        let new = b.open(Some(&url("https://x.example")), true);
        b.stand_in(3, new);
        assert_eq!((b.shown(), b.active), (vec![1, new, 2], Some(new)));
        assert_eq!(b.split_of(1).unwrap().sizes, [0.5, 0.25, 0.25]);
        assert!(b.get(3).unwrap().pinned);
        // Back in, and out by its cross: still pinned, and the others stay in front.
        b.stand_in(new, 3);
        b.step_out(3);
        assert_eq!((b.shown(), b.active), (vec![1, 2], Some(2)));
        assert!(b.get(3).unwrap().pinned);
        // In a group the one that comes in is of the group.
        let mut b = book(4);
        let g = b.group(1, None).unwrap();
        b.group(2, Some(g));
        b.split(2, 1);
        b.stand_in(1, 4);
        assert_eq!((b.shown(), b.get(4).unwrap().group), (vec![4, 2], Some(g)));
    }

    #[test]
    fn up_to_three_pages_side_by_side() {
        let mut b = book(5);
        assert!(b.split(2, 1));
        assert_eq!(b.shown(), [1, 2]);
        assert!(b.split(3, 0));
        assert_eq!(b.shown(), [3, 1, 2]);
        assert!(!b.split(4, 1), "no room for a fourth");
        // Moving one that is there already.
        assert!(b.split(3, 3));
        assert_eq!(b.shown(), [1, 2, 3]);
        // They are one line of the list, and move as one.
        assert_eq!(order(&b), [1, 2, 3, 4, 5]);
        b.place_split(2, None, None);
        assert_eq!(order(&b), [4, 5, 1, 2, 3]);
        b.place_split(3, Some(5), None);
        assert_eq!(order(&b), [4, 1, 2, 3, 5]);
        // Another tab in front shows alone; coming back shows all three.
        b.select(4);
        assert_eq!(b.shown(), [4]);
        b.select(2);
        assert_eq!(b.shown(), [1, 2, 3]);
        b.resize(&[2.0, 1.0, 1.0]);
        assert_eq!(b.split_of(1).unwrap().sizes, [0.5, 0.25, 0.25]);
        b.resize(&[1.0, 0.0, 0.0]);
        assert_eq!(b.split_of(1).unwrap().sizes, [0.5, 0.25, 0.25]);
        let mut whole = b.clone();
        whole.take_apart(2);
        assert_eq!((whole.splits.len(), whole.shown()), (0, vec![2]));
        b.unsplit(3);
        assert_eq!(b.split_of(1).unwrap().sizes, [2.0 / 3.0, 1.0 / 3.0]);
        b.close(2);
        assert_eq!((b.shown(), b.splits.len()), (vec![1], 0));
    }

    #[test]
    fn a_tab_from_another_split_leaves_it() {
        let mut b = book(5);
        b.split(2, 1);
        b.select(3);
        b.split(4, 1);
        assert!(b.split(2, 2));
        assert_eq!(b.shown(), [3, 4, 2]);
        assert_eq!(b.splits.len(), 1);
        assert!(!b.split(99, 0));
        b.select(1);
        assert!(!b.split(1, 1), "not beside itself");
    }

    #[test]
    fn what_was_saved_is_mended() {
        let b: Book = serde_json::from_str(
            r#"{"tabs":[{"id":4,"url":"https://a.example","title":"A"},{"id":4},{"id":7,"pinned":true,"home":"https://b.example","group":9}],
                "active":99,"splits":[{"tabs":[4,7,50],"sizes":[1]},{"tabs":[7,4],"sizes":[0.5,0.5]}],"groups":[{"id":12,"name":"x","colour":1,"open":true}]}"#,
        )
        .unwrap();
        let b = b.mend();
        assert_eq!(order(&b), [7, 4]);
        assert_eq!((b.active, b.next), (Some(7), 12));
        assert_eq!(b.splits, [Split::even(vec![4, 7])]);
        assert!(b.groups.is_empty());
        // What the test before this one saved is read too.
        let old: Book = serde_json::from_str(r#"{"tabs":[{"id":1,"url":"","title":"New tab","icon":null,"loading":false,"back":false,"forward":false}],"active":1}"#).unwrap();
        assert_eq!(old.mend().shown(), [1]);
    }

    #[test]
    fn one_site_is_one_owner() {
        let s = |u: &str| site(&url(u));
        assert_eq!(s("https://m.facebook.com/x"), "facebook.com");
        assert_eq!(s("https://facebook.com"), "facebook.com");
        assert_eq!(s("https://news.bbc.co.uk"), "bbc.co.uk");
        assert_eq!(s("https://a.github.io"), "a.github.io");
        assert_ne!(s("http://192.168.1.4:80"), s("http://192.168.1.4:8080"));
        assert_eq!(s("http://localhost:3000"), "localhost");
    }

    #[test]
    fn a_pinned_tab_stays_on_its_site() {
        let home = "https://www.facebook.com/";
        let go = |to: &str| leaves_pin(home, home, &url(to), true, false);
        assert!(go("https://news.example/story"));
        assert!(!go("https://m.facebook.com/groups"));
        // Signing in with someone else's account, and the way back.
        assert!(!go("https://accounts.google.com/o/oauth2/v2/auth"));
        assert!(!go(
            "https://x.example/authorize?client_id=1&redirect_uri=y"
        ));
        assert!(!leaves_pin(
            home,
            "https://accounts.google.com/",
            &url("https://x.example"),
            true,
            false
        ));
        // A script's doing, or a form that was sent, is the page's own business.
        assert!(!leaves_pin(
            home,
            home,
            &url("https://pay.example"),
            false,
            false
        ));
        assert!(!leaves_pin(
            home,
            home,
            &url("https://pay.example"),
            true,
            true
        ));
    }
}
