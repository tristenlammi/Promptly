use super::*;
use crate::web::import::find::{find, Roots};

const NOW: i64 = 1_800_000_000_000;

struct Fixture {
    _t: tempfile::TempDir,
    from: Source,
    work: PathBuf,
}

fn fixture(kind: Kind) -> Fixture {
    let t = tempfile::tempdir().unwrap();
    let dir = t.path().join("profile");
    std::fs::create_dir(&dir).unwrap();
    let from = Source {
        id: "x/Default".into(),
        browser: "Chrome",
        profile: None,
        kind,
        dir,
    };
    let work = t.path().join("work");
    Fixture { _t: t, from, work }
}

fn chrome_history(f: &Fixture) -> Connection {
    let db = Connection::open(f.from.dir.join("History")).unwrap();
    db.execute_batch(
        "CREATE TABLE urls(id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, visit_count INTEGER, typed_count INTEGER, last_visit_time INTEGER, hidden INTEGER);
         CREATE TABLE visits(id INTEGER PRIMARY KEY, url INTEGER, visit_time INTEGER, from_visit INTEGER, transition INTEGER);
         INSERT INTO urls VALUES (1,'https://example.org/','Voorbeeld',2,0,0,0),(2,'https://frame.example/','x',1,0,0,1),
           (3,'chrome://settings/','Settings',1,0,0,0),(4,'https://robin:secret@example.com/a','日本',1,0,0,0),(5,'https://t.example/','',1,0,0,0),(6,CAST(X'FFFE' AS TEXT),'broken',1,0,0,0);
         INSERT INTO visits VALUES (1,1,13344473600000000,0,0x30000001),(2,1,13344473601500000,0,0x30000000),(3,2,13344473602000000,0,0x30000000),
           (4,3,13344473603000000,0,0x30000000),(5,4,13344473604000000,0,0x30000000),(6,5,13344473605000000,0,0x10000000),(7,5,13344473606000000,0,0x30000003),
           (8,6,13344473607000000,0,0x30000000),(9,1,0,0,0x30000000),(10,1,99999999999000000,0,0x30000000);",
    )
    .unwrap();
    db
}

#[test]
fn chrome_s_history_with_its_own_clock() {
    let f = fixture(Kind::Chromium);
    drop(chrome_history(&f));
    let (visits, more) = history(&f.from, &f.work, NOW).unwrap();
    assert!(!more);
    let got: Vec<_> = (visits.iter())
        .map(|v| (v.url.as_str(), v.title.as_str(), v.at_ms))
        .collect();
    assert_eq!(
        got,
        [
            ("https://example.com/a", "日本", 1_700_000_004_000),
            ("https://example.org/", "Voorbeeld", 1_700_000_001_500),
            ("https://example.org/", "Voorbeeld", 1_700_000_000_000),
        ]
    );
    assert!(!f.work.exists(), "nothing of it stays behind");
}

#[test]
fn while_the_browser_has_it_open() {
    let f = fixture(Kind::Chromium);
    let db = chrome_history(&f);
    // Written, but only in the file beside it, and kept to itself.
    db.pragma_update(None, "locking_mode", "EXCLUSIVE").unwrap();
    db.pragma_update(None, "journal_mode", "WAL").unwrap();
    db.execute(
        "INSERT INTO visits VALUES (20, 1, 13344473609000000, 0, 0x30000000)",
        [],
    )
    .unwrap();
    let (visits, _) = history(&f.from, &f.work, NOW).unwrap();
    assert_eq!(visits.len(), 4);
    assert_eq!(visits[0].at_ms, 1_700_000_009_000);
}

#[cfg(windows)]
#[test]
fn a_file_that_nobody_else_may_open() {
    use std::os::windows::fs::OpenOptionsExt;
    let f = fixture(Kind::Chromium);
    drop(chrome_history(&f));
    let _held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(f.from.dir.join("History"))
        .unwrap();
    assert_eq!(history(&f.from, &f.work, NOW).unwrap_err(), BUSY);
    assert!(!f.work.exists());
}

#[test]
fn damaged_and_missing_files() {
    for kind in [Kind::Chromium, Kind::Firefox] {
        let f = fixture(kind);
        assert_eq!(bookmarks(&f.from, &f.work).unwrap(), Found::default());
        assert!(history(&f.from, &f.work, NOW).unwrap().0.is_empty());
        for name in ["Bookmarks", "History", "places.sqlite"] {
            std::fs::write(f.from.dir.join(name), "SQLite format 3\0 no it is not{").unwrap();
        }
        assert_eq!(bookmarks(&f.from, &f.work).unwrap_err(), DAMAGED);
        assert_eq!(history(&f.from, &f.work, NOW).unwrap_err(), DAMAGED);
        assert!(!f.work.exists());
    }
}

#[test]
fn chrome_s_bookmarks() {
    let f = fixture(Kind::Chromium);
    std::fs::write(
        f.from.dir.join("Bookmarks"),
        r#"{"checksum":"x","roots":{"bookmark_bar":{"children":[
            {"type":"folder","name":"Работа","children":[{"type":"url","name":"","url":"https://a.example/"}]},
            {"type":"url","name":"JS","url":"javascript:void 0"}],"name":"Bladwijzerbalk","type":"folder"},
          "other":{"children":[]},"synced":{"children":[{"type":"url","name":"Phone","url":"https://m.example/"}]},"later":{"x":1}},"version":1}"#,
    )
    .unwrap();
    std::fs::write(
        f.from.dir.join("AccountBookmarks"),
        r#"{"roots":{"bookmark_bar":{"children":[{"type":"url","name":"Acc","url":"https://acc.example/"}]}}}"#,
    )
    .unwrap();
    let got = bookmarks(&f.from, &f.work).unwrap();
    let names: Vec<_> = got.bar.iter().map(|n| n.title.as_str()).collect();
    assert_eq!(names, ["Работа", "JS", "Acc"]);
    assert_eq!(
        got.bar[0].kids[0].url.as_deref(),
        Some("https://a.example/")
    );
    assert_eq!(got.mobile[0].title, "Phone");
    // The second is damaged: the first still comes.
    std::fs::write(f.from.dir.join("AccountBookmarks"), "{").unwrap();
    assert_eq!(bookmarks(&f.from, &f.work).unwrap().bar.len(), 2);
}

#[test]
fn firefox_s_bookmarks_and_history() {
    let f = fixture(Kind::Firefox);
    let db = Connection::open(f.from.dir.join("places.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE moz_places(id INTEGER PRIMARY KEY, url LONGVARCHAR, title LONGVARCHAR, hidden INTEGER);
         CREATE TABLE moz_bookmarks(id INTEGER PRIMARY KEY, type INTEGER, fk INTEGER, parent INTEGER, position INTEGER, title LONGVARCHAR, guid TEXT);
         CREATE TABLE moz_historyvisits(id INTEGER PRIMARY KEY, place_id INTEGER, visit_date INTEGER, visit_type INTEGER);
         INSERT INTO moz_places VALUES (1,'https://a.example/','A',0),(2,'https://b.example/',NULL,0),(3,'place:sort=8','Most visited',0),(4,'https://h.example/','H',1);
         INSERT INTO moz_bookmarks VALUES (1,2,NULL,0,0,'','root________'),(2,2,NULL,1,0,'menu','menu________'),(3,2,NULL,1,1,'toolbar','toolbar_____'),
           (4,2,NULL,1,2,'tags','tags________'),(5,2,NULL,1,3,'unfiled','unfiled_____'),(6,2,NULL,1,4,'mobile','mobile______'),
           (10,1,2,3,1,NULL,'aaaaaaaaaaaa'),(11,2,NULL,3,0,'Folder','bbbbbbbbbbbb'),(12,1,1,11,0,'A','cccccccccccc'),(13,3,NULL,3,2,NULL,'dddddddddddd'),
           (14,1,3,2,0,'Most visited','eeeeeeeeeeee'),(15,2,NULL,4,0,'tag','ffffffffffff'),(16,1,1,15,0,NULL,'gggggggggggg'),(17,2,NULL,17,0,'In itself','hhhhhhhhhhhh'),(18,1,99,5,0,'Lost','iiiiiiiiiiii');
         INSERT INTO moz_historyvisits VALUES (1,1,1700000000123456,1),(2,2,1700000001000000,2),(3,4,1700000002000000,1),(4,1,1700000003000000,8),(5,1,1700000004000000,7);",
    )
    .unwrap();
    drop(db);
    let got = bookmarks(&f.from, &f.work).unwrap();
    assert_eq!(got.bar.len(), 2);
    assert_eq!(
        (got.bar[0].title.as_str(), got.bar[0].kids[0].title.as_str()),
        ("Folder", "A")
    );
    assert_eq!(got.bar[1].url.as_deref(), Some("https://b.example/"));
    assert_eq!(got.menu[0].url.as_deref(), Some("place:sort=8"));
    // Its page is gone: a bookmark without an address, not a folder.
    assert_eq!(got.other[0].url.as_deref(), Some(""));
    let (visits, _) = history(&f.from, &f.work, NOW).unwrap();
    let got: Vec<_> = visits.iter().map(|v| (v.url.as_str(), v.at_ms)).collect();
    assert_eq!(
        got,
        [
            ("https://b.example/", 1_700_000_001_000),
            ("https://a.example/", 1_700_000_000_123)
        ]
    );
}

#[test]
fn a_debug_build_has_no_way_to_the_real_ones() {
    if std::env::var_os("PP_IMPORT_ROOT").is_none() {
        assert!(Roots::of_this_computer().is_none());
    }
    let t = tempfile::tempdir().unwrap();
    assert!(find(&Roots::under(t.path())).is_empty());
}
