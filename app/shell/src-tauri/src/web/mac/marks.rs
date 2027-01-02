//! The browser's bookmarks. Chromium keeps them for an extension to ask for; WebKit has none, so
//! they are kept here, in a file of each profile, and everything is numbered and counted as
//! Chromium does it: the Passwords extension syncs them with the same words as everywhere.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::super::{bridge, dir, Space};
use crate::state::lock;

const FILE: &str = "bookmarks.json";
/// The two folders that are always there.
const BAR: &str = "1";
const OTHER: &str = "2";
const MOST: usize = 50_000;
const LONGEST: usize = 8_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
struct Mark {
    id: u64,
    #[serde(default)]
    title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    url: Option<String>,
    /// In milliseconds since 1970.
    #[serde(default)]
    added: i64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    children: Vec<Mark>,
}

/// Where one is: the place in the bar or the other folder, and so on down.
type Way = Vec<usize>;

#[derive(Debug, Serialize, Deserialize)]
struct Marks {
    last: u64,
    roots: [Mark; 2],
}

impl Default for Marks {
    fn default() -> Self {
        let root = |id, title: &str| Mark {
            id,
            title: title.into(),
            url: None,
            added: 0,
            children: vec![],
        };
        Self {
            last: 3,
            roots: [root(1, "Bookmarks bar"), root(2, "Other bookmarks")],
        }
    }
}

const GONE: &str = "Can't find bookmark for id.";

impl Marks {
    fn way(&self, id: &str) -> Result<Way, String> {
        fn look(all: &[Mark], id: u64, way: &mut Way) -> bool {
            all.iter().enumerate().any(|(n, m)| {
                way.push(n);
                let found = m.id == id || look(&m.children, id, way);
                if !found {
                    way.pop();
                }
                found
            })
        }
        let mut way = Way::new();
        let id = id.parse().map_err(|_| GONE)?;
        match look(&self.roots, id, &mut way) {
            true => Ok(way),
            false => Err(GONE.into()),
        }
    }

    fn at(&self, way: &[usize]) -> Option<&Mark> {
        let (first, rest) = way.split_first()?;
        let root = self.roots.get(*first)?;
        rest.iter().try_fold(root, |m, n| m.children.get(*n))
    }

    fn at_mut(&mut self, way: &[usize]) -> Option<&mut Mark> {
        let (first, rest) = way.split_first()?;
        let root = self.roots.get_mut(*first)?;
        rest.iter().try_fold(root, |m, n| m.children.get_mut(*n))
    }

    fn size(&self) -> usize {
        fn of(all: &[Mark]) -> usize {
            all.iter().map(|m| 1 + of(&m.children)).sum()
        }
        of(&self.roots)
    }

    /// One as an extension is told of it. `deep`: with all that is in it.
    fn told(&self, way: &[usize], deep: bool) -> Value {
        let Some(m) = self.at(way) else {
            return Value::Null;
        };
        let (n, above) = way.split_last().map_or((0, &[][..]), |(n, a)| (*n, a));
        let parent = self.at(above).map_or(0, |p| p.id);
        let mut v = json!({
            "id": m.id.to_string(), "parentId": parent.to_string(), "index": n,
            "title": m.title, "dateAdded": m.added,
        });
        if let Some(url) = &m.url {
            v["url"] = json!(url);
        } else if deep {
            v["children"] = (0..m.children.len())
                .map(|n| self.told(&[way, &[n]].concat(), true))
                .collect();
        }
        v
    }

    fn tree(&self) -> Value {
        let roots: Vec<Value> = (0..2).map(|n| self.told(&[n], true)).collect();
        json!([{ "id": "0", "title": "", "children": roots }])
    }

    fn search(&self, url: &str) -> Value {
        fn look(at: &Marks, m: &Mark, way: &mut Way, url: &str, found: &mut Vec<Value>) {
            if m.url.as_deref() == Some(url) {
                found.push(at.told(way, false));
            }
            for (n, c) in m.children.iter().enumerate() {
                way.push(n);
                look(at, c, way, url, found);
                way.pop();
            }
        }
        let mut found = Vec::new();
        for (n, root) in self.roots.iter().enumerate() {
            look(self, root, &mut vec![n], url, &mut found);
        }
        found.into()
    }

    fn create(&mut self, p: &Value, now: i64) -> Result<Value, String> {
        let folder = self.way(p["parentId"].as_str().unwrap_or(OTHER))?;
        if self.size() >= MOST {
            return Err("There are too many bookmarks.".into());
        }
        let url = match p["url"].as_str() {
            Some(url) => Some(address(url)?),
            None => None,
        };
        self.last += 1;
        let new = Mark {
            id: self.last,
            title: title(&p["title"]),
            url,
            added: now,
            children: vec![],
        };
        let into = self.at_mut(&folder).filter(|m| m.url.is_none());
        let into = into.ok_or("That is not a folder.")?;
        let most = into.children.len();
        let n = place(p, most)?.unwrap_or(most);
        into.children.insert(n, new);
        Ok(self.told(&[folder, vec![n]].concat(), false))
    }

    fn update(&mut self, id: &str, p: &Value) -> Result<Value, String> {
        let way = self.own(id)?;
        let url = p["url"].as_str().map(address).transpose()?;
        if let Some(m) = self.at_mut(&way) {
            if p["title"].is_string() {
                m.title = title(&p["title"]);
            }
            if let (Some(had), Some(url)) = (&mut m.url, url) {
                *had = url;
            }
        }
        Ok(self.told(&way, false))
    }

    /// Places are counted as they were before it was taken out.
    fn shift(&mut self, id: &str, p: &Value) -> Result<Value, String> {
        let way = self.own(id)?;
        let (was, above) = way.split_last().ok_or(GONE)?;
        let to = match p["parentId"].as_str() {
            Some(to) => self.way(to)?,
            None => above.to_vec(),
        };
        if to.starts_with(&way) {
            return Err("A folder cannot be moved into itself.".into());
        }
        let into = self.at(&to).filter(|m| m.url.is_none());
        let most = into.ok_or("That is not a folder.")?.children.len();
        let mut n = place(p, most)?.unwrap_or(most);
        if to == above && n > *was {
            n -= 1;
        }
        let into = self.at(&to).map(|m| m.id.to_string()).ok_or(GONE)?;
        let it = self.at_mut(above).ok_or(GONE)?.children.remove(*was);
        // Taking it out may have moved the folder it goes to.
        let to = self.way(&into)?;
        let all = &mut self.at_mut(&to).ok_or(GONE)?.children;
        let n = n.min(all.len());
        all.insert(n, it);
        Ok(self.told(&[to, vec![n]].concat(), false))
    }

    fn remove(&mut self, id: &str, deep: bool) -> Result<Value, String> {
        let way = self.own(id)?;
        let told = self.told(&way, false);
        let (n, above) = way.split_last().ok_or(GONE)?;
        if !deep && self.at(&way).is_some_and(|m| !m.children.is_empty()) {
            return Err("The folder is not empty.".into());
        }
        self.at_mut(above).ok_or(GONE)?.children.remove(*n);
        Ok(told)
    }

    /// One the person made, and not one of the folders that are always there.
    fn own(&self, id: &str) -> Result<Way, String> {
        match id {
            "0" | BAR | OTHER => Err("That folder stays as it is.".into()),
            _ => self.way(id),
        }
    }
}

fn title(v: &Value) -> String {
    crate::checks::clamp_text(v.as_str().unwrap_or_default(), 1_000)
}

fn address(url: &str) -> Result<String, String> {
    match url::Url::parse(url) {
        Ok(u) if u.as_str().len() <= LONGEST => Ok(u.to_string()),
        _ => Err("Invalid URL.".into()),
    }
}

fn place(p: &Value, most: usize) -> Result<Option<usize>, String> {
    match p["index"].as_u64() {
        None => Ok(None),
        Some(n) if n as usize <= most => Ok(Some(n as usize)),
        Some(_) => Err("Index out of bounds.".into()),
    }
}

/// Each profile's, once it was read.
static ALL: Mutex<Option<HashMap<PathBuf, Marks>>> = Mutex::new(None);

fn read(at: &Path) -> Marks {
    let Ok(text) = std::fs::read(at) else {
        return Marks::default();
    };
    serde_json::from_slice(&text).unwrap_or_else(|e| {
        tracing::warn!("the bookmarks could not be read, and are put aside: {e}");
        let _ = std::fs::rename(at, at.with_extension("damaged"));
        Marks::default()
    })
}

fn write(at: &Path, marks: &Marks) -> std::io::Result<()> {
    let part = at.with_extension("part");
    if let Some(folder) = at.parent() {
        std::fs::create_dir_all(folder)?;
    }
    std::fs::write(&part, serde_json::to_vec(marks)?)?;
    std::fs::rename(part, at)
}

/// Does one thing with them, in the words of Chromium's `chrome.bookmarks`.
pub fn run(app: &Space, what: &str, args: &[Value]) -> Result<Value, String> {
    let at = dir(app).ok_or("There are no bookmarks in a private window.")?;
    let at = at.join(FILE);
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    let now = now.map_or(0, |d| d.as_millis() as i64);
    let (done, tells) = {
        let mut all = lock(&ALL);
        let marks =
            (all.get_or_insert_default().entry(at.clone())).or_insert_with_key(|at| read(at));
        let (done, tells) = one(marks, what, args, now)?;
        if !tells.is_empty() {
            write(&at, marks).map_err(|e| {
                tracing::warn!("the bookmarks could not be kept: {e}");
                "The bookmarks could not be saved."
            })?;
        }
        (done, tells)
    };
    for what in tells {
        bridge::say(
            app,
            json!({ "t": "macNews", "of": "bookmarks", "what": what }),
        );
    }
    Ok(done)
}

/// What comes of it, and what to tell those who listen.
fn one(
    marks: &mut Marks,
    what: &str,
    args: &[Value],
    now: i64,
) -> Result<(Value, Vec<&'static str>), String> {
    let none = Value::Null;
    let arg = |n: usize| args.get(n).unwrap_or(&none);
    let id = arg(0).as_str().unwrap_or_default();
    Ok(match what {
        "getTree" => (marks.tree(), vec![]),
        "get" => (json!([marks.told(&marks.way(id)?, false)]), vec![]),
        "getChildren" => {
            let way = marks.way(id)?;
            let n = marks.at(&way).map_or(0, |m| m.children.len());
            let all: Vec<Value> = (0..n)
                .map(|n| marks.told(&[&way[..], &[n]].concat(), false))
                .collect();
            (all.into(), vec![])
        }
        "search" => {
            let url = arg(0)["url"].as_str().ok_or("Only by address.")?;
            (marks.search(url), vec![])
        }
        "create" => (marks.create(arg(0), now)?, vec!["onCreated"]),
        "update" => (marks.update(id, arg(1))?, vec!["onChanged"]),
        "move" => (marks.shift(id, arg(1))?, vec!["onMoved"]),
        "remove" => (marks.remove(id, false)?, vec!["onRemoved"]),
        "removeTree" => (marks.remove(id, true)?, vec!["onRemoved"]),
        // Many at once, for an import: each with `id`, the folder it goes to, or `in`, the place in
        // this list of one made before it. Answers with their numbers.
        "make" => {
            let mut ids: Vec<Option<String>> = Vec::new();
            for m in arg(0).as_array().into_iter().flatten() {
                let made = m["in"].as_u64().and_then(|n| ids.get(n as usize)?.clone());
                let into = m["id"].as_str().map(str::to_owned).or(made);
                let new = into.and_then(|parent| {
                    let p = json!({ "parentId": parent, "title": m["title"], "url": m["url"] });
                    marks.create(&p, now).ok()
                });
                ids.push(new.and_then(|v| Some(v["id"].as_str()?.to_owned())));
            }
            (json!(ids), vec!["onImportEnded"])
        }
        "unmake" => {
            let ids = arg(0).as_array().into_iter().flatten();
            let gone = ids
                .filter_map(Value::as_str)
                .filter(|id| marks.remove(id, false).is_ok())
                .count();
            (json!(gone), vec!["onRemoved"])
        }
        _ => return Err("There is no such thing to do with a bookmark.".into()),
    })
}

/// Puts an address on the bar, or takes it off again. True: it is there now.
pub fn turn(app: &Space, url: &str, title: &str) -> Result<Value, String> {
    let had = run(app, "search", &[json!({ "url": url })])?;
    let had: Vec<&str> = (had.as_array().into_iter().flatten())
        .filter_map(|b| b["id"].as_str())
        .collect();
    if had.is_empty() {
        let new = json!({ "parentId": BAR, "title": title, "url": url });
        run(app, "create", &[new])?;
        return Ok(json!(true));
    }
    for id in had {
        run(app, "remove", &[json!(id)])?;
    }
    Ok(json!(false))
}

/// What the page asks to have done with them (`features/browser/marks`).
pub fn edit(app: &Space, a: &Value) -> Result<Value, String> {
    let mut at = json!({ "parentId": a["parent"] });
    if a["at"].is_u64() {
        at["index"] = a["at"].clone();
    }
    let id = a["id"].clone();
    match a["do"].as_str().unwrap_or_default() {
        "move" => run(app, "move", &[id.clone(), at]).map(|_| id),
        "add" => {
            (at["title"], at["url"]) = (a["title"].clone(), a["url"].clone());
            run(app, "create", &[at]).map(|m| m["id"].clone())
        }
        "folder" => {
            at["title"] = a["title"].clone();
            let made = run(app, "create", &[at])?["id"].clone();
            for id in a["ids"].as_array().into_iter().flatten() {
                run(app, "move", &[id.clone(), json!({ "parentId": made })])?;
            }
            Ok(made)
        }
        "set" => {
            let p = json!({ "title": a["title"], "url": a["url"] });
            run(app, "update", &[id.clone(), p]).map(|_| id)
        }
        "remove" => run(app, "removeTree", &[id.clone()]).map(|_| id),
        _ => Err("That cannot be done with a bookmark.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn titles(m: &Marks, id: &str) -> Vec<String> {
        let at = m.at(&m.way(id).unwrap()).unwrap();
        at.children.iter().map(|c| c.title.clone()).collect()
    }

    fn does(m: &mut Marks, what: &str, args: Value) -> Result<Value, String> {
        one(m, what, args.as_array().unwrap(), 7).map(|(v, _)| v)
    }

    fn filled() -> Marks {
        let mut m = Marks::default();
        for t in ["a", "b", "c"] {
            let p = json!([{ "parentId": "1", "title": t, "url": format!("https://{t}.example") }]);
            does(&mut m, "create", p).unwrap();
        }
        m
    }

    #[test]
    fn places_are_counted_before_anything_is_moved() {
        let mut m = filled();
        does(
            &mut m,
            "move",
            json!(["4", { "parentId": "1", "index": 2 }]),
        )
        .unwrap();
        assert_eq!(titles(&m, "1"), ["b", "a", "c"]);
        does(
            &mut m,
            "move",
            json!(["6", { "parentId": "1", "index": 0 }]),
        )
        .unwrap();
        assert_eq!(titles(&m, "1"), ["c", "b", "a"]);
        does(&mut m, "move", json!(["6", { "index": 3 }])).unwrap();
        assert_eq!(titles(&m, "1"), ["b", "a", "c"]);
        assert!(does(&mut m, "move", json!(["6", { "index": 4 }])).is_err());
    }

    #[test]
    fn a_folder_goes_with_what_is_in_it_and_never_into_itself() {
        let mut m = filled();
        let f = does(
            &mut m,
            "create",
            json!([{ "parentId": "1", "index": 0, "title": "f" }]),
        );
        let f = f.unwrap()["id"].as_str().unwrap().to_owned();
        does(&mut m, "move", json!(["5", { "parentId": f }])).unwrap();
        assert_eq!(titles(&m, "1"), ["f", "a", "c"]);
        assert!(does(&mut m, "move", json!([f, { "parentId": f }])).is_err());
        assert!(does(&mut m, "remove", json!([f])).is_err());
        does(&mut m, "move", json!([f, { "parentId": "2" }])).unwrap();
        assert_eq!(titles(&m, &f), ["b"]);
        does(&mut m, "removeTree", json!([f])).unwrap();
        assert!(titles(&m, "2").is_empty());
        for id in ["0", "1", "2", "99", "x"] {
            assert!(does(&mut m, "removeTree", json!([id])).is_err(), "{id}");
        }
    }

    #[test]
    fn an_import_makes_folders_and_what_goes_in_them() {
        let mut m = Marks::default();
        let list = json!([[
            { "id": "1", "title": "work" }, { "in": 0, "title": "x", "url": "https://x.example" },
            { "id": "1", "title": "bad", "url": "no address" }, { "in": 2, "title": "y" },
        ]]);
        let ids = does(&mut m, "make", list).unwrap();
        assert_eq!(ids, json!(["4", "5", null, null]));
        assert_eq!(
            does(&mut m, "unmake", json!([["5", "4", "5"]])).unwrap(),
            json!(2)
        );
    }

    #[test]
    fn they_are_told_as_chromium_tells_them() {
        let m = filled();
        let tree = m.tree();
        assert_eq!(tree[0]["children"][0]["children"][1]["parentId"], "1");
        assert_eq!(tree[0]["children"][0]["children"][1]["index"], 1);
        assert_eq!(tree[0]["children"][1]["children"], json!([]));
        assert_eq!(m.search("https://b.example/")[0]["title"], "b");
        let kept: Marks = serde_json::from_slice(&serde_json::to_vec(&m).unwrap()).unwrap();
        assert_eq!(kept.roots, m.roots);
    }
}
