//! Decides what is made of the bookmarks that were read: what is there already is left out, and
//! folders of the same name become one.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use url::Url;

use super::read::{clean, Found, Node};

/// The browser's own bookmarks, as `passwords::bookmarks` says them.
#[derive(Debug, Clone, Deserialize)]
pub struct Mark {
    pub id: String,
    #[serde(default)]
    pub title: String,
    pub url: Option<String>,
    #[serde(default)]
    pub children: Option<Vec<Mark>>,
}

/// Where something goes: into a folder that is there, or one that is made first.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Parent {
    Had(String),
    Made(usize),
}

/// One bookmark or folder to make. Folders come before what is in them.
#[derive(Debug, Clone, PartialEq)]
pub struct Make {
    pub parent: Parent,
    pub title: String,
    pub url: Option<String>,
}

/// What does not come along.
#[derive(Debug, Default, Clone, PartialEq, Serialize)]
pub struct Skipped {
    /// It is among the person's bookmarks already.
    pub already: usize,
    /// A little program instead of an address (`javascript:`).
    pub scripts: usize,
    /// An address of the other browser itself, or of a file on this computer.
    pub other: usize,
    pub long: usize,
}

/// As much as the vault keeps of one (`frontend/src/passwords/core/bookmarks.ts`).
const LONGEST_URL: usize = 16_384;
const LONGEST_TITLE: usize = 1000;

/// `folder`: the name of the folder on the bar that all of it goes in. Without it each goes to
/// the same place as where it was.
pub fn plan(
    had: &[Mark],
    found: Found,
    folder: Option<&str>,
) -> Result<(Vec<Make>, Skipped), String> {
    let [bar, rest @ ..] = had else {
        return Err("Your bookmarks could not be read.".into());
    };
    let other = rest.first().unwrap_or(bar);
    let mut p = Plan::default();
    p.know(had, None);
    let bar = Parent::Had(bar.id.clone());
    let other = Parent::Had(other.id.clone());
    if let Some(name) = folder {
        p.add(&bar, &[name], found.bar);
        p.add(&bar, &[name, "Other bookmarks"], found.other);
        p.add(&bar, &[name, "Bookmarks menu"], found.menu);
        p.add(&bar, &[name, "Mobile bookmarks"], found.mobile);
    } else {
        p.add(&bar, &[], found.bar);
        p.add(&other, &[], found.other);
        // By these names the vault knows Firefox's own places (`STAND_INS` in the extension).
        p.add(&other, &["Bookmarks menu"], found.menu);
        p.add(&other, &["Mobile bookmarks"], found.mobile);
    }
    Ok((p.make, p.skipped))
}

#[derive(Default)]
struct Plan {
    make: Vec<Make>,
    skipped: Skipped,
    /// The addresses of all there were before.
    urls: HashSet<Vec<u8>>,
    folders: HashMap<(Parent, String), Parent>,
    /// What this import puts in each folder, so that nothing is in one twice.
    put: HashSet<(Parent, String, String)>,
}

impl Plan {
    fn know(&mut self, list: &[Mark], parent: Option<&str>) {
        for m in list {
            if let Some(url) = &m.url {
                self.urls.insert(key(url));
                continue;
            }
            if let Some(parent) = parent {
                let at = (Parent::Had(parent.to_owned()), m.title.clone());
                (self.folders.entry(at)).or_insert_with(|| Parent::Had(m.id.clone()));
            }
            self.know(m.children.as_deref().unwrap_or_default(), Some(&m.id));
        }
    }

    /// Puts `nodes` in the last of these folders, each in the one before. They are only made when
    /// something goes in.
    fn add(&mut self, start: &Parent, folders: &[&str], nodes: Vec<Node>) {
        let nodes = self.fit(nodes);
        if nodes.is_empty() {
            return;
        }
        let into = (folders.iter()).fold(start.clone(), |at, name| self.folder(at, name));
        for node in nodes {
            self.one(into.clone(), node);
        }
    }

    /// Only what comes along: without folders that would be empty.
    fn fit(&mut self, nodes: Vec<Node>) -> Vec<Node> {
        let mut left = Vec::new();
        for mut n in nodes {
            n.title = clean(&n.title, LONGEST_TITLE);
            let Some(text) = &n.url else {
                n.kids = self.fit(n.kids);
                if !n.kids.is_empty() {
                    if n.title.is_empty() {
                        n.title = "Folder".into();
                    }
                    left.push(n);
                }
                continue;
            };
            let text = text.trim();
            let script = text
                .get(..11)
                .is_some_and(|s| s.eq_ignore_ascii_case("javascript:"));
            let url = Url::parse(text).ok();
            let web = |u: &Url| matches!(u.scheme(), "http" | "https") && u.host_str().is_some();
            match url.filter(web) {
                _ if script => self.skipped.scripts += 1,
                None => self.skipped.other += 1,
                Some(url) if url.as_str().len() > LONGEST_URL => self.skipped.long += 1,
                Some(url) if self.urls.contains(&key(url.as_str())) => self.skipped.already += 1,
                Some(url) => {
                    if n.title.is_empty() {
                        n.title = url.host_str().unwrap_or_default().to_owned();
                    }
                    n.url = Some(url.into());
                    left.push(n);
                }
            }
        }
        left
    }

    fn folder(&mut self, parent: Parent, title: &str) -> Parent {
        let at = (parent, title.to_owned());
        if let Some(had) = self.folders.get(&at) {
            return had.clone();
        }
        let new = Parent::Made(self.make.len());
        self.make.push(Make {
            parent: at.0.clone(),
            title: at.1.clone(),
            url: None,
        });
        self.folders.insert(at, new.clone());
        new
    }

    fn one(&mut self, parent: Parent, node: Node) {
        let Some(url) = node.url else {
            let at = self.folder(parent, &node.title);
            for kid in node.kids {
                self.one(at.clone(), kid);
            }
            return;
        };
        let it = (parent.clone(), node.title.clone(), url.clone());
        if !self.put.insert(it) {
            self.skipped.already += 1;
            return;
        }
        self.make.push(Make {
            parent,
            title: node.title,
            url: Some(url),
        });
    }
}

/// An address to compare by. Browsers do not agree on which letters are written as `%7C`.
fn key(url: &str) -> Vec<u8> {
    let whole = Url::parse(url).map_or_else(|_| url.to_owned(), String::from);
    let bytes = whole.as_bytes();
    let hex = |i: usize| char::from(*bytes.get(i)?).to_digit(16);
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match (bytes[i], hex(i + 1), hex(i + 2)) {
            (b'%', Some(a), Some(b)) => {
                out.push((a * 16 + b) as u8);
                i += 3;
            }
            (b, ..) => {
                out.push(b);
                i += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(title: &str, url: &str) -> Node {
        Node {
            title: title.into(),
            url: Some(url.into()),
            kids: vec![],
        }
    }
    fn folder(title: &str, kids: Vec<Node>) -> Node {
        Node {
            title: title.into(),
            url: None,
            kids,
        }
    }
    fn roots(bar: &str, other: &str) -> Vec<Mark> {
        let text = format!(
            r#"[{{"id":"1","title":"Favorites bar","children":[{bar}]}},{{"id":"2","title":"Other","children":[{other}]}}]"#
        );
        serde_json::from_str(&text).unwrap()
    }
    /// Makes them, as the browser does.
    fn made(had: &[Mark], make: &[Make]) -> Vec<Mark> {
        fn put(list: &mut [Mark], id: &str, new: &Mark) -> bool {
            list.iter_mut().any(|m| {
                if m.id == id {
                    m.children.get_or_insert_default().push(new.clone());
                    return true;
                }
                (m.children.as_mut()).is_some_and(|c| put(c, id, new))
            })
        }
        let mut all = had.to_vec();
        for (i, m) in make.iter().enumerate() {
            let parent = match &m.parent {
                Parent::Had(id) => id.clone(),
                Parent::Made(n) => {
                    assert!(*n < i, "a folder comes before what is in it");
                    format!("n{n}")
                }
            };
            let new = Mark {
                id: format!("n{i}"),
                title: m.title.clone(),
                url: m.url.clone(),
                children: m.url.is_none().then(Vec::new),
            };
            assert!(put(&mut all, &parent, &new));
        }
        all
    }
    fn says(list: &[Mark]) -> String {
        let one = |m: &Mark| match &m.children {
            Some(c) => format!("{}[{}]", m.title, says(c)),
            None => m.title.clone(),
        };
        list.iter().map(one).collect::<Vec<_>>().join(" ")
    }
    fn some() -> Found {
        Found {
            bar: vec![
                page("A", "https://a.example"),
                folder(
                    "Work",
                    vec![page("B", "https://b.example/x|y"), folder("Empty", vec![])],
                ),
                page("", "https://noname.example/"),
                page("Script", " JavaScript:alert(1)"),
                page("Settings", "chrome://settings/"),
                page("File", "file:///C:/x.html"),
                page("None", ""),
                folder("Work", vec![page("C", "https://c.example/")]),
            ],
            other: vec![page("D", "https://d.example/")],
            menu: vec![],
            mobile: vec![
                page("E", "https://e.example/"),
                page("E", "https://e.example/"),
            ],
        }
    }

    #[test]
    fn in_a_folder_of_its_own_with_order_kept() {
        let had = roots("", "");
        let (make, skipped) = plan(&had, some(), Some("Chrome")).unwrap();
        let now = made(&had, &make);
        assert_eq!(
            says(&now),
            "Favorites bar[Chrome[A Work[B C] noname.example Other bookmarks[D] Mobile bookmarks[E]]] Other[]"
        );
        let want = Skipped {
            already: 1,
            scripts: 1,
            other: 3,
            long: 0,
        };
        assert_eq!(skipped, want);
        // Once more: nothing is there twice, in either place.
        for folder in [Some("Chrome"), None] {
            let (make, skipped) = plan(&now, some(), folder).unwrap();
            assert_eq!((make.len(), skipped.already), (0, 7));
        }
    }

    #[test]
    fn straight_on_the_bar_beside_what_is_there() {
        let had = roots(
            r#"{"id":"5","title":"Work","children":[{"id":"6","title":"Mine","url":"https://b.example/x%7Cy"}]}"#,
            "",
        );
        let (make, skipped) = plan(&had, some(), None).unwrap();
        assert_eq!(
            says(&made(&had, &make)),
            "Favorites bar[Work[Mine C] A noname.example] Other[D Mobile bookmarks[E]]"
        );
        assert_eq!(skipped.already, 2);
    }

    #[test]
    fn thousands_of_them_are_quick() {
        let had = roots("", "");
        let many = |n: usize| Found {
            bar: (0..n / 50)
                .map(|f| {
                    let of = |i| page(&format!("P{i}"), &format!("https://example.org/{f}/{i}"));
                    folder(&format!("F{f}"), (0..50).map(of).collect())
                })
                .collect(),
            ..Found::default()
        };
        let start = std::time::Instant::now();
        let (make, _) = plan(&had, many(50_000), Some("Chrome")).unwrap();
        assert_eq!(make.len(), 51_001);
        assert!(start.elapsed().as_secs() < 5);
    }
}
