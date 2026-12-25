//! Reads the bookmarks and the history of another browser. Its files stay as they are: a database
//! is copied first, because the browser may have it open.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::Connection;
use serde::Deserialize;
use url::Url;

use super::find::{Kind, Source};
use crate::web::history::Visit;

/// A bookmark, or a folder when it has no address.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Node {
    pub title: String,
    pub url: Option<String>,
    pub kids: Vec<Node>,
}

/// The bookmarks of a browser, by the place they are in.
#[derive(Debug, Default, PartialEq)]
pub struct Found {
    pub bar: Vec<Node>,
    pub other: Vec<Node>,
    pub menu: Vec<Node>,
    pub mobile: Vec<Node>,
}

/// Folders in folders in folders: what is deeper goes in the last one.
pub const DEEPEST: usize = 40;
/// The newest visits. Years of them, for most people.
pub const MOST_VISITS: usize = 200_000;
const LARGEST_FILE: u64 = 200 * 1024 * 1024;

const DAMAGED: &str = "The file is damaged.";
const BUSY: &str = "It could not be opened. Close that browser and try again.";

pub fn bookmarks(from: &Source, work: &Path) -> Result<Found, String> {
    match from.kind {
        Kind::Chromium => {
            let mut found = Found::default();
            let (mut read, mut wrong) = (false, None);
            // The second holds those of an account the person signed in to Chrome with.
            for name in ["Bookmarks", "AccountBookmarks"] {
                match text_of(&from.dir.join(name)) {
                    Ok(Some(text)) => match chromium(&text, &mut found) {
                        Ok(()) => read = true,
                        Err(e) => wrong = Some(e),
                    },
                    Ok(None) => {}
                    Err(e) => wrong = Some(e),
                }
            }
            match wrong {
                Some(e) if !read => Err(e),
                _ => Ok(found),
            }
        }
        Kind::Firefox => {
            let Some(copy) = Copy::of(&from.dir.join("places.sqlite"), work)? else {
                return Ok(Found::default());
            };
            firefox(&copy.open()?).map_err(|_| DAMAGED.to_owned())
        }
    }
}

/// What the person opened, newest first, and whether there was more than is taken.
pub fn history(from: &Source, work: &Path, now_ms: i64) -> Result<(Vec<Visit>, bool), String> {
    // As Chrome and Firefox choose what their own history shows: no parts of pages, and of a
    // chain of addresses that lead on to each other only the last.
    let (name, sql) = match from.kind {
        Kind::Chromium => (
            "History",
            "SELECT u.url, u.title, v.visit_time / 1000 - 11644473600000 FROM visits v JOIN urls u ON u.id = v.url
             WHERE u.hidden = 0 AND (v.transition & 0x20000000) != 0 AND (v.transition & 0xFF) NOT IN (3, 4, 10)
             ORDER BY v.visit_time DESC LIMIT ?1",
        ),
        Kind::Firefox => (
            "places.sqlite",
            "SELECT p.url, p.title, v.visit_date / 1000 FROM moz_historyvisits v JOIN moz_places p ON p.id = v.place_id
             WHERE p.hidden = 0 AND v.visit_type NOT IN (0, 4, 7, 8)
             ORDER BY v.visit_date DESC LIMIT ?1",
        ),
    };
    let Some(copy) = Copy::of(&from.dir.join(name), work)? else {
        return Ok((Vec::new(), false));
    };
    let db = copy.open()?;
    let read = || -> rusqlite::Result<(Vec<Visit>, bool)> {
        let mut ask = db.prepare(sql)?;
        let mut rows = ask.query([MOST_VISITS as i64 + 1])?;
        let (mut all, mut n) = (Vec::new(), 0);
        while let Some(row) = rows.next()? {
            n += 1;
            if n > MOST_VISITS {
                return Ok((all, true));
            }
            // One line that makes no sense does not cost the person the others.
            let (Ok(url), Ok(at_ms)) = (row.get::<_, String>(0), row.get::<_, i64>(2)) else {
                continue;
            };
            let title = row.get::<_, Option<String>>(1).ok().flatten();
            let Some(url) = visited(&url) else { continue };
            // A day ahead at most: clocks differ, but nobody was there next year.
            if at_ms > 0 && at_ms < now_ms + 86_400_000 {
                all.push(Visit {
                    url,
                    title: clean(&title.unwrap_or_default(), 300),
                    at_ms,
                });
            }
        }
        Ok((all, false))
    };
    read().map_err(|_| DAMAGED.to_owned())
}

/// An address as the history keeps it: of the web, and without a name and password in it.
fn visited(url: &str) -> Option<String> {
    if url.len() > 8 * 1024 {
        return None;
    }
    let mut url = Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let _ = url.set_username("");
    let _ = url.set_password(None);
    Some(url.into())
}

/// A title without line ends and the like, which no browser shows.
pub fn clean(title: &str, most: usize) -> String {
    let plain: String = title
        .chars()
        .map(|c| match c {
            '\u{2028}' | '\u{2029}' => ' ',
            c if c.is_control() => ' ',
            c => c,
        })
        .collect();
    plain.trim().chars().take(most).collect()
}

/// `None`: there is no such file, which is a browser without any.
fn text_of(path: &Path) -> Result<Option<Vec<u8>>, String> {
    match std::fs::metadata(path) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Ok(m) if m.len() > LARGEST_FILE => return Err("The file is too large.".into()),
        _ => {}
    }
    std::fs::read(path).map(Some).map_err(|_| BUSY.into())
}

/// A bookmarks file the person chose.
pub fn file(path: &Path) -> Result<Found, String> {
    let bytes = text_of(path)?.ok_or("That file is not there any more.")?;
    super::html::parse(&super::html::decode(&bytes))
}

// ---- Chrome, Edge, Brave ---------------------------------------------------------------------------

#[derive(Default, Deserialize)]
#[serde(default)]
struct File {
    roots: Places,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Places {
    bookmark_bar: Mark,
    other: Mark,
    synced: Mark,
}

#[derive(Default, Deserialize)]
#[serde(default)]
struct Mark {
    name: String,
    url: Option<String>,
    children: Vec<Mark>,
}

fn chromium(text: &[u8], found: &mut Found) -> Result<(), String> {
    let file: File = serde_json::from_slice(text).map_err(|_| DAMAGED)?;
    fn all(list: Vec<Mark>) -> Vec<Node> {
        list.into_iter()
            .map(|m| Node {
                title: m.name,
                url: m.url,
                kids: all(m.children),
            })
            .collect()
    }
    found.bar.extend(all(file.roots.bookmark_bar.children));
    found.other.extend(all(file.roots.other.children));
    found.mobile.extend(all(file.roots.synced.children));
    Ok(())
}

// ---- Firefox ---------------------------------------------------------------------------------------

fn firefox(db: &Connection) -> rusqlite::Result<Found> {
    struct Line {
        id: i64,
        folder: bool,
        title: String,
        url: Option<String>,
    }
    let mut places: HashMap<String, i64> = HashMap::new();
    let mut inside: HashMap<i64, Vec<Line>> = HashMap::new();
    let mut ask = db.prepare(
        "SELECT b.id, b.parent, b.type, b.title, b.guid, p.url FROM moz_bookmarks b
         LEFT JOIN moz_places p ON p.id = b.fk WHERE b.type IN (1, 2) ORDER BY b.parent, b.position, b.id",
    )?;
    let mut rows = ask.query([])?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        let guid: Option<String> = row.get(4).unwrap_or_default();
        if let Some(guid) = guid.filter(|g| g.ends_with("_____")) {
            places.insert(guid, id);
        }
        let folder = row.get::<_, i64>(2)? == 2;
        let line = Line {
            id,
            folder,
            title: row
                .get::<_, Option<String>>(3)
                .ok()
                .flatten()
                .unwrap_or_default(),
            // One without an address is not a folder.
            url: (!folder).then(|| row.get(5).ok().flatten().unwrap_or_default()),
        };
        inside.entry(row.get(1)?).or_default().push(line);
    }
    // Taken out as they are used, so that a folder that says it is in itself ends.
    fn fill(id: i64, depth: usize, inside: &mut HashMap<i64, Vec<Line>>, into: &mut Vec<Node>) {
        for line in inside.remove(&id).unwrap_or_default() {
            if line.folder && depth >= DEEPEST {
                fill_flat(line.id, inside, into);
                continue;
            }
            let mut node = Node {
                title: line.title,
                url: line.url,
                kids: Vec::new(),
            };
            if line.folder {
                fill(line.id, depth + 1, inside, &mut node.kids);
            }
            into.push(node);
        }
    }
    fn fill_flat(id: i64, inside: &mut HashMap<i64, Vec<Line>>, into: &mut Vec<Node>) {
        let mut next = vec![id];
        while let Some(id) = next.pop() {
            for line in inside.remove(&id).unwrap_or_default() {
                if line.folder {
                    next.push(line.id);
                } else {
                    into.push(Node {
                        title: line.title,
                        url: line.url,
                        kids: Vec::new(),
                    });
                }
            }
        }
    }
    let mut place = |guid: &str| {
        let mut list = Vec::new();
        if let Some(id) = places.get(guid) {
            fill(*id, 1, &mut inside, &mut list);
        }
        list
    };
    Ok(Found {
        bar: place("toolbar_____"),
        other: place("unfiled_____"),
        menu: place("menu________"),
        mobile: place("mobile______"),
    })
}

// ---- a copy of a database --------------------------------------------------------------------------

/// A database and what has yet to be written into it, copied. Gone again when this is dropped.
struct Copy {
    dir: PathBuf,
    name: String,
}

const PARTS: [&str; 4] = ["", "-wal", "-journal", "-shm"];

impl Copy {
    fn of(path: &Path, work: &Path) -> Result<Option<Self>, String> {
        if !path.is_file() {
            return Ok(None);
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        // One left by a crash would be taken for a part of this one.
        remove(work, &name);
        std::fs::create_dir_all(work).map_err(|_| "There was no room to read it.")?;
        let copy = Self {
            dir: work.to_owned(),
            name: name.into_owned(),
        };
        for part in &PARTS[..3] {
            let from = path.with_file_name(format!("{}{part}", copy.name));
            match std::fs::copy(&from, copy.dir.join(format!("{}{part}", copy.name))) {
                Ok(_) => {}
                Err(e) if !part.is_empty() && e.kind() == std::io::ErrorKind::NotFound => {}
                Err(e) if e.kind() == std::io::ErrorKind::StorageFull => {
                    return Err("There is not enough room on this computer to read it.".into())
                }
                Err(_) => return Err(BUSY.into()),
            }
        }
        Ok(Some(copy))
    }

    fn open(&self) -> Result<Connection, String> {
        let db = Connection::open(self.dir.join(&self.name)).map_err(|_| BUSY)?;
        // Nothing the file itself says is to be run.
        let _ = db.pragma_update(None, "trusted_schema", false);
        Ok(db)
    }
}

impl Drop for Copy {
    fn drop(&mut self) {
        remove(&self.dir, &self.name);
    }
}

fn remove(dir: &Path, name: &str) {
    for part in PARTS {
        match std::fs::remove_file(dir.join(format!("{name}{part}"))) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                tracing::warn!(
                    "a copy made for an import could not be removed: {}",
                    e.kind()
                );
            }
            _ => {}
        }
    }
    // Only when it is empty.
    let _ = std::fs::remove_dir(dir);
}

#[cfg(test)]
#[path = "read_tests.rs"]
mod tests;
