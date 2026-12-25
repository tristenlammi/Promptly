//! The history on disk: one small database in the browser's folder. What is removed from it is
//! overwritten, not only marked as free.

use std::collections::HashSet;
use std::path::Path;

use rusqlite::{params, Connection, ErrorCode, OptionalExtension};

use super::follow::Visit;
use super::index::{fold, words, Page};

const FILE: &str = "history.db";

pub type Result<T> = rusqlite::Result<T>;

pub struct Store {
    conn: Connection,
}

/// One line of the list: a page, and when it was visited.
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct Line {
    pub page: i64,
    pub at: i64,
    pub url: String,
    pub title: String,
}

/// A page's visits from a moment on, up to another: how one line of a day is removed.
#[derive(Debug, Clone, Copy, serde::Deserialize)]
pub struct Span {
    pub page: i64,
    pub from: i64,
    pub to: i64,
}

impl Store {
    pub fn open(folder: &Path) -> Result<Self> {
        let _ = std::fs::create_dir_all(folder);
        let at = folder.join(FILE);
        match Self::try_open(&at) {
            // Not to be read any more: a new one is worth more than an error for ever.
            Err(rusqlite::Error::SqliteFailure(e, _))
                if matches!(e.code, ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) =>
            {
                tracing::warn!("the browser's history could not be read, and starts again");
                for end in ["", "-wal", "-shm"] {
                    let _ = std::fs::remove_file(folder.join(format!("{FILE}{end}")));
                }
                Self::try_open(&at)
            }
            other => other,
        }
    }

    fn try_open(at: &Path) -> Result<Self> {
        let conn = Connection::open(at)?;
        // With a write-ahead log a visit is written without waiting for the disk. It is emptied
        // whenever something is removed (`shrink`): it would keep that for a while.
        conn.execute_batch(
            "PRAGMA auto_vacuum = INCREMENTAL;
             PRAGMA journal_mode = WAL;
             PRAGMA wal_autocheckpoint = 4000;
             PRAGMA synchronous = NORMAL;
             PRAGMA secure_delete = ON;
             PRAGMA cache_size = -16384;
             CREATE TABLE IF NOT EXISTS pages (
                 id INTEGER PRIMARY KEY,
                 url TEXT NOT NULL UNIQUE,
                 title TEXT NOT NULL DEFAULT '',
                 visits INTEGER NOT NULL DEFAULT 0,
                 typed INTEGER NOT NULL DEFAULT 0,
                 last INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS visits (
                 at INTEGER NOT NULL,
                 page INTEGER NOT NULL,
                 typed INTEGER NOT NULL,
                 PRIMARY KEY (at, page)
             ) WITHOUT ROWID;
             CREATE INDEX IF NOT EXISTS visits_page ON visits (page);",
        )?;
        Ok(Self { conn })
    }

    /// Writes visits down, all or none. The same page at the same moment is one visit, so what is
    /// brought from another browser twice is there once. Says which pages they were.
    pub fn write(&mut self, visits: &[Visit]) -> Result<Vec<i64>> {
        let all = self.conn.transaction()?;
        let mut ids = Vec::with_capacity(visits.len());
        {
            let mut page = all.prepare_cached(
                "INSERT INTO pages (url, title) VALUES (?1, ?2)
                 ON CONFLICT (url) DO UPDATE SET title =
                     CASE WHEN excluded.title <> '' AND ?3 >= last THEN excluded.title ELSE title END
                 RETURNING id",
            )?;
            let mut visit = all.prepare_cached(
                "INSERT OR IGNORE INTO visits (at, page, typed) VALUES (?1, ?2, ?3)",
            )?;
            let mut count = all.prepare_cached(
                "UPDATE pages SET visits = visits + 1, typed = typed + ?2, last = max(last, ?3)
                 WHERE id = ?1",
            )?;
            for v in visits {
                let id: i64 = page.query_row(params![v.url, v.title, v.at_ms], |r| r.get(0))?;
                if visit.execute(params![v.at_ms, id, v.typed])? > 0 {
                    count.execute(params![id, v.typed, v.at_ms])?;
                }
                ids.push(id);
            }
        }
        all.commit()?;
        Ok(ids)
    }

    pub fn retitle(&self, url: &str, title: &str) -> Result<Option<i64>> {
        self.conn
            .query_row(
                "UPDATE pages SET title = ?2 WHERE url = ?1 RETURNING id",
                params![url, title],
                |r| r.get(0),
            )
            .optional()
    }

    /// The pages used last, for the index.
    pub fn pages(&self, most: usize) -> Result<Vec<Page>> {
        let mut all = self.conn.prepare(
            "SELECT id, url, title, visits, typed, last FROM pages ORDER BY last DESC LIMIT ?1",
        )?;
        let rows = all.query_map([most as i64], page)?;
        rows.collect()
    }

    pub fn page(&self, id: i64) -> Result<Option<Page>> {
        self.conn
            .prepare_cached("SELECT id, url, title, visits, typed, last FROM pages WHERE id = ?1")?
            .query_row([id], page)
            .optional()
    }

    /// The visits before a moment, the last one first, of pages with all the words.
    pub fn list(&self, text: &str, before: Option<(i64, i64)>, most: usize) -> Result<Vec<Line>> {
        let words = words(text);
        let only = if words.is_empty() {
            None
        } else {
            let mut all = self.conn.prepare("SELECT id, url, title FROM pages")?;
            let mut rows = all.query([])?;
            let mut found = HashSet::new();
            while let Some(r) = rows.next()? {
                let mut text = fold(r.get_ref(1)?.as_str()?);
                text.push('\n');
                text.push_str(&fold(r.get_ref(2)?.as_str()?));
                if words.iter().all(|w| text.contains(w.as_str())) {
                    found.insert(r.get::<_, i64>(0)?);
                }
            }
            Some(found)
        };
        let mut out = Vec::new();
        if only.as_ref().is_some_and(HashSet::is_empty) {
            return Ok(out);
        }
        let (at, id) = before.unwrap_or((i64::MAX, i64::MAX));
        let mut visits = self.conn.prepare(
            "SELECT at, page FROM visits WHERE (at, page) < (?1, ?2) ORDER BY at DESC, page DESC",
        )?;
        let mut rows = visits.query([at, id])?;
        while let Some(r) = rows.next()? {
            let (at, id): (i64, i64) = (r.get(0)?, r.get(1)?);
            if only.as_ref().is_some_and(|o| !o.contains(&id)) {
                continue;
            }
            if let Some(p) = self.page(id)? {
                out.push(Line {
                    page: id,
                    at,
                    url: p.url,
                    title: p.title,
                });
            }
            if out.len() >= most {
                break;
            }
        }
        Ok(out)
    }

    /// Removes the visits from a moment on, up to another, and the pages that have none left.
    pub fn remove_between(&mut self, from: i64, to: i64) -> Result<usize> {
        let all = self.conn.transaction()?;
        all.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS changed (page INTEGER PRIMARY KEY);
             DELETE FROM changed;",
        )?;
        all.execute(
            "INSERT OR IGNORE INTO changed SELECT page FROM visits WHERE at >= ?1 AND at < ?2",
            [from, to],
        )?;
        let gone = all.execute("DELETE FROM visits WHERE at >= ?1 AND at < ?2", [from, to])?;
        recount(&all)?;
        all.commit()?;
        self.shrink();
        Ok(gone)
    }

    pub fn remove(&mut self, spans: &[Span]) -> Result<()> {
        let all = self.conn.transaction()?;
        all.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS changed (page INTEGER PRIMARY KEY);
             DELETE FROM changed;",
        )?;
        for s in spans {
            all.execute("INSERT OR IGNORE INTO changed VALUES (?1)", [s.page])?;
            all.execute(
                "DELETE FROM visits WHERE page = ?1 AND at >= ?2 AND at < ?3",
                [s.page, s.from, s.to],
            )?;
        }
        recount(&all)?;
        all.commit()?;
        self.shrink();
        Ok(())
    }

    /// Every page that `of` says yes to, whenever it was visited.
    pub fn remove_pages(&mut self, of: impl Fn(&str) -> bool) -> Result<()> {
        let spans: Vec<Span> = {
            let mut all = self.conn.prepare("SELECT id, url FROM pages")?;
            let mut rows = all.query([])?;
            let mut spans = Vec::new();
            while let Some(r) = rows.next()? {
                if of(r.get_ref(1)?.as_str()?) {
                    spans.push(Span {
                        page: r.get(0)?,
                        from: i64::MIN,
                        to: i64::MAX,
                    });
                }
            }
            spans
        };
        self.remove(&spans)
    }

    pub fn addresses(&self, mut each: impl FnMut(&str)) -> Result<()> {
        let mut all = self.conn.prepare("SELECT url FROM pages")?;
        let mut rows = all.query([])?;
        while let Some(r) = rows.next()? {
            each(r.get_ref(0)?.as_str()?);
        }
        Ok(())
    }

    /// Gives the room of what was removed back to the disk, and leaves nothing of it in the log.
    fn shrink(&self) {
        let all = "PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);";
        if let Err(e) = self.conn.execute_batch(all) {
            tracing::warn!("the browser's history could not be made smaller: {e}");
        }
    }
}

/// Counts the changed pages again. One with no visits left is gone.
fn recount(all: &rusqlite::Transaction<'_>) -> Result<()> {
    all.execute_batch(
        "DELETE FROM pages WHERE id IN (SELECT page FROM changed)
             AND NOT EXISTS (SELECT 1 FROM visits WHERE visits.page = pages.id);
         UPDATE pages SET (visits, typed, last) =
             (SELECT count(*), sum(typed), max(at) FROM visits WHERE visits.page = pages.id)
             WHERE id IN (SELECT page FROM changed);
         DELETE FROM changed;",
    )
}

fn page(r: &rusqlite::Row<'_>) -> Result<Page> {
    Ok(Page {
        id: r.get(0)?,
        url: r.get(1)?,
        title: r.get(2)?,
        visits: r.get(3)?,
        typed: r.get(4)?,
        last: r.get(5)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: i64 = 86_400_000;

    fn visit(url: &str, title: &str, at_ms: i64, typed: bool) -> Visit {
        Visit {
            url: url.into(),
            title: title.into(),
            at_ms,
            typed,
        }
    }

    fn store() -> (tempfile::TempDir, Store) {
        let at = tempfile::tempdir().unwrap();
        let store = Store::open(at.path()).unwrap();
        (at, store)
    }

    fn urls(s: &Store, text: &str) -> Vec<String> {
        let all = s.list(text, None, 100).unwrap();
        all.into_iter().map(|l| l.url).collect()
    }

    #[test]
    fn visits_add_up_and_come_twice_only_once() {
        let (_at, mut s) = store();
        let a = "https://example.org/";
        let batch = [visit(a, "Example", 10, true), visit(a, "", 20, false)];
        let ids = s.write(&batch).unwrap();
        s.write(&batch).unwrap();
        let p = s.page(ids[0]).unwrap().unwrap();
        assert_eq!((p.visits, p.typed, p.last), (2, 1, 20));
        assert_eq!(
            p.title, "Example",
            "no title does not take the old one away"
        );
        // An older visit, from another browser, does not bring an older title.
        s.write(&[visit(a, "Long ago", 5, false)]).unwrap();
        assert_eq!(s.page(ids[0]).unwrap().unwrap().title, "Example");
    }

    #[test]
    fn the_list_goes_back_in_time_and_finds_words_anywhere() {
        let (_at, mut s) = store();
        s.write(&[
            visit("https://example.org/a", "Café in Zürich", 1, false),
            visit("https://example.org/b", "Tea", 2, false),
            visit("https://other.example/", "Coffee", 3, false),
            visit("https://example.org/a", "Café in Zürich", 4, false),
        ])
        .unwrap();
        assert_eq!(urls(&s, "").len(), 4);
        assert_eq!(urls(&s, "zurich cafe").len(), 2);
        assert_eq!(urls(&s, "EXAMPLE.ORG tea"), ["https://example.org/b"]);
        assert!(urls(&s, "cocoa").is_empty());
        let first = s.list("", None, 2).unwrap();
        let last = &first[1];
        let rest = s.list("", Some((last.at, last.page)), 9).unwrap();
        assert_eq!(rest.iter().map(|l| l.at).collect::<Vec<_>>(), [2, 1]);
    }

    #[test]
    fn what_is_too_old_goes_and_the_rest_is_counted_again() {
        let (_at, mut s) = store();
        let ids = s
            .write(&[
                visit("https://example.org/old", "", DAY, true),
                visit("https://example.org/both", "", DAY, true),
                visit("https://example.org/both", "", 5 * DAY, false),
            ])
            .unwrap();
        assert_eq!(s.remove_between(i64::MIN, 3 * DAY).unwrap(), 2);
        assert_eq!(s.page(ids[0]).unwrap(), None);
        let p = s.page(ids[1]).unwrap().unwrap();
        assert_eq!((p.visits, p.typed, p.last), (1, 0, 5 * DAY));
    }

    #[test]
    fn one_line_a_site_or_all_of_it_can_go() {
        let (_at, mut s) = store();
        let ids = s
            .write(&[
                visit("https://example.org/", "", DAY, false),
                visit("https://example.org/", "", 2 * DAY, false),
                visit("http://192.168.1.10:7878/", "", DAY, false),
                visit("http://192.168.1.10/", "", DAY, false),
            ])
            .unwrap();
        s.remove(&[Span {
            page: ids[0],
            from: 2 * DAY,
            to: 3 * DAY,
        }])
        .unwrap();
        assert_eq!(s.page(ids[0]).unwrap().unwrap().last, DAY);
        s.remove_pages(|u| u.starts_with("http://192.168.1.10:7878/"))
            .unwrap();
        assert_eq!(urls(&s, "").len(), 2);
        s.remove_between(i64::MIN, i64::MAX).unwrap();
        assert!(urls(&s, "").is_empty());
    }

    #[test]
    fn what_was_removed_is_not_in_the_file_any_more() {
        let (at, mut s) = store();
        let many: Vec<Visit> = (0..500)
            .map(|n| {
                visit(
                    &format!("https://secret.example/{n}"),
                    "Hush-hush",
                    n,
                    false,
                )
            })
            .collect();
        s.write(&many).unwrap();
        s.write(&[visit("https://example.org/", "Stays", 9_000, false)])
            .unwrap();
        s.remove_pages(|u| u.contains("secret")).unwrap();
        for f in std::fs::read_dir(at.path()).unwrap() {
            let f = f.unwrap().path();
            let bytes = String::from_utf8_lossy(&std::fs::read(&f).unwrap()).into_owned();
            assert!(
                !bytes.contains("secret") && !bytes.contains("Hush"),
                "{f:?}"
            );
        }
    }

    #[test]
    fn a_broken_file_is_not_the_end_of_it() {
        let at = tempfile::tempdir().unwrap();
        std::fs::write(at.path().join(FILE), vec![7u8; 9_000]).unwrap();
        let mut s = Store::open(at.path()).unwrap();
        s.write(&[visit("https://example.org/", "", 1, false)])
            .unwrap();
        assert_eq!(urls(&s, "").len(), 1);
    }
}
