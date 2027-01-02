//! "Clear browsing data": what the web view keeps of the web. It is asked of the browser's own
//! profile, so the person's Promptly and its apps, which are in another, stay as they are. So do
//! the person's other profiles: each has an engine of its own, and only the one asked is cleared.
//!
//! The vault is in this profile too: it is the Passwords extension's, and to the web view an
//! extension is one more site. "All site data" would empty it. So besides cookies, which it has
//! none of, what sites keep is cleared site by site, and only ever for `http` and `https`.

use std::collections::{HashMap, HashSet};
#[cfg(windows)]
use std::path::Path;
#[cfg(windows)]
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
#[cfg(windows)]
use serde_json::Value;
use url::Url;
#[cfg(windows)]
use webview2_com::ClearBrowsingDataCompletedHandler;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;
#[cfg(windows)]
use windows_core::Interface;

#[cfg(windows)]
use super::super::bridge;
use super::super::{passwords, save, site_of, with, Space};
#[cfg(windows)]
use super::super::{sites, view};
#[cfg(windows)]
use crate::state::lock;

#[cfg(windows)]
type What = COREWEBVIEW2_BROWSING_DATA_KINDS;
/// The name of a `WKWebsiteDataType`.
#[cfg(target_os = "macos")]
type What = &'static str;

#[derive(Debug, Clone, Copy)]
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub struct Kinds {
    pub history: bool,
    pub cookies: bool,
    pub cache: bool,
    pub downloads: bool,
}

#[cfg(target_os = "macos")]
impl Kinds {
    /// What WebKit keeps. It has no history and no list of downloads of its own, and the vault is
    /// not among what sites keep, so nothing has to be spared (`mac/mod.rs`).
    fn all(self) -> Vec<What> {
        let cache = [
            "WKWebsiteDataTypeDiskCache",
            "WKWebsiteDataTypeMemoryCache",
            "WKWebsiteDataTypeOfflineWebApplicationCache",
        ];
        let sites = [
            "WKWebsiteDataTypeCookies",
            "WKWebsiteDataTypeSessionStorage",
            "WKWebsiteDataTypeLocalStorage",
            "WKWebsiteDataTypeWebSQLDatabases",
            "WKWebsiteDataTypeIndexedDBDatabases",
            "WKWebsiteDataTypeServiceWorkerRegistrations",
            "WKWebsiteDataTypeFetchCache",
            "WKWebsiteDataTypeFileSystem",
            "WKWebsiteDataTypeMediaKeys",
            "WKWebsiteDataTypeHashSalt",
            "WKWebsiteDataTypeSearchFieldRecentSearches",
        ];
        let mut all = Vec::new();
        if self.cookies {
            all.extend(sites);
        }
        if self.cache {
            all.extend(cache);
        }
        all
    }
}

#[cfg(windows)]
impl Kinds {
    fn all(self) -> Vec<What> {
        let mut all = Vec::new();
        if self.history {
            all.push(COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY);
        }
        if self.cookies {
            all.push(COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES);
        }
        if self.cache {
            all.push(COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE);
        }
        if self.downloads {
            all.push(COREWEBVIEW2_BROWSING_DATA_KINDS_DOWNLOAD_HISTORY);
        }
        all
    }
}

fn seconds_now() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs_f64())
        .unwrap_or(0.0)
}

/// Clears what the web view keeps, from a moment on (milliseconds, 0 for all time).
pub async fn clear(app: &Space, since: i64, kinds: Kinds) -> Result<(), String> {
    // With no end it is all there is, and the Passwords extension is told so.
    let to = if since > 0 {
        seconds_now() + 60.0
    } else {
        f64::INFINITY
    };
    let done = between(app, since as f64 / 1000.0, to, kinds.all()).await;
    #[cfg(windows)]
    if kinds.cookies && done == Some(true) {
        site_data(app, since).await?;
    }
    match done {
        None if kinds.cookies || kinds.cache => {
            Err("Open the browser first, then try again.".into())
        }
        Some(false) => Err("The browser could not clear everything. Try again.".into()),
        _ => Ok(()),
    }
}

/// What sites keep besides cookies, of those that kept something since then.
#[cfg(windows)]
async fn site_data(app: &Space, since: i64) -> Result<(), String> {
    const FAILED: &str = "The browser could not clear everything. Try again.";
    const KINDS: &str =
        "file_systems,indexeddb,websql,service_workers,cache_storage,storage_buckets";
    let v = sites::anyone(app).ok_or(FAILED)?;
    let folder = (app.engine_dir()).join("EBWebView/Default/WebStorage");
    let mut keys = tauri::async_runtime::spawn_blocking(move || keepers(&folder, since))
        .await
        .map_err(|_| FAILED)?
        .map_err(|e| {
            tracing::warn!("what sites keep could not be read: {e}");
            FAILED
        })?;
    // Of an open page the list may not say it yet.
    keys.extend(with(app, |i| {
        let open = i.book.tabs.iter().filter_map(|t| Url::parse(&t.url).ok());
        open.filter(|u| matches!(u.scheme(), "http" | "https") && !view::is_promptly(app, u))
            .map(|u| format!("{}/", u.origin().ascii_serialization()))
            .collect::<Vec<_>>()
    }));
    for key in keys {
        let what = json!({ "storageKey": key, "storageTypes": KINDS });
        let done = view::cdp_within(&v, "Storage.clearDataForStorageKey", what, 20).await;
        done.ok_or(FAILED)?;
    }
    // This kind has no list of whose it is, so it goes as a whole, and the extension gets its own
    // back: how its menu was folded, and light or dark.
    let own = bridge::run(app, "JSON.stringify(localStorage)".into()).await;
    let own = own.as_ref().and_then(Value::as_str).map(str::to_owned);
    if own.is_none() && app.bridge().is_some() {
        return Err(FAILED.into());
    }
    let kinds = vec![COREWEBVIEW2_BROWSING_DATA_KINDS_LOCAL_STORAGE];
    let done = between(app, since as f64 / 1000.0, seconds_now() + 60.0, kinds).await;
    if let Some(own) = own.filter(|o| o != "{}") {
        let back = format!("Object.assign(localStorage, {own}), true");
        if bridge::run(app, back).await.is_none() {
            tracing::warn!("the Passwords extension did not get its look back");
        }
    }
    match done {
        Some(true) => Ok(()),
        _ => Err(FAILED.into()),
    }
}

/// The sites that keep something, out of the web view's own list of them. It holds that file
/// locked, so it is read as it lies on the disk.
#[cfg(windows)]
fn keepers(folder: &Path, since: i64) -> rusqlite::Result<HashSet<String>> {
    use rusqlite::{Connection, OpenFlags};
    /// From 1601 to 1970, in microseconds: where the web view counts from.
    const BEGIN: i64 = 11_644_473_600_000_000;
    let at = folder.join("QuotaManager");
    if !at.exists() {
        return Ok(HashSet::new());
    }
    let mut url = Url::from_file_path(&at).map_err(|()| rusqlite::Error::InvalidPath(at))?;
    url.set_query(Some("immutable=1"));
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI;
    let list = Connection::open_with_flags(url.as_str(), flags)?;
    let mut all = list.prepare("SELECT storage_key FROM buckets WHERE last_modified >= ?1")?;
    let from = if since > 0 { since * 1000 + BEGIN } else { 0 };
    let keys = all.query_map([from], |r| r.get::<_, String>(0))?;
    keys.filter(|k| k.as_ref().map_or(true, |k| is_web(k)))
        .collect()
}

/// A site of the web, and not an extension.
#[cfg(windows)]
fn is_web(key: &str) -> bool {
    key.starts_with("https://") || key.starts_with("http://")
}

/// What was taken out of the history: the sites it was of, with the addresses that stay, and
/// visits of pages that were visited at other times too.
#[derive(Debug, Default)]
pub struct Gone {
    pub sites: HashMap<String, HashSet<String>>,
    pub visits: Vec<(String, i64, i64)>,
}

/// Takes the same out of the notes the web view makes for itself, and no more than that: the
/// Passwords extension may sync them (`passwords/SYNC.md`), and forgets there what goes here. Of a
/// site also goes what the history never had, such as an address passed through.
pub async fn notes_of(app: &Space, gone: Gone) {
    // On a Mac the extension is shown the app's own history, and is told what it lacks now.
    #[cfg(target_os = "macos")]
    return gone_is(app, json!({ "allHistory": false, "sites": gone.sites }));
    #[cfg(windows)]
    {
        if app.bridge().is_none() {
            // Without the extension nobody else reads them.
            return own_notes(app, 0).await;
        }
        let script = format!(
            "({})({}, {})",
            include_str!("notes.js").trim_end(),
            json!(gone.sites),
            json!(gone.visits)
        );
        if bridge::run(app, script).await != Some(json!(true)) {
            tracing::warn!("the web view's own notes of what was removed could not be cleared");
        }
    }
}

#[cfg(target_os = "macos")]
fn gone_is(app: &Space, how: serde_json::Value) {
    super::super::mac::extras::history_is(app, "onVisitRemoved", how);
}

/// The notes the web view makes of every page for itself. Nothing in the app reads them.
pub async fn own_notes(app: &Space, since: i64) {
    #[cfg(target_os = "macos")]
    gone_is(app, json!({ "allHistory": since <= 0, "since": since }));
    #[cfg(windows)]
    {
        let kinds = vec![COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY];
        let to = seconds_now() + 60.0;
        if between(app, since as f64 / 1000.0, to, kinds).await == Some(false) {
            tracing::warn!("the web view's own notes could not be cleared");
        }
    }
}

pub async fn own_notes_before(app: &Space, before: i64) {
    #[cfg(target_os = "macos")]
    gone_is(app, json!({ "allHistory": false, "before": before }));
    #[cfg(windows)]
    {
        let kinds = vec![COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY];
        let to = (before as f64 / 1000.0).min(seconds_now() + 60.0);
        if between(app, 0.0, to, kinds).await == Some(false) {
            tracing::warn!("the web view's own notes could not be cleared");
        }
    }
}

/// `None`: nothing of the browser is open, so there is nobody to ask.
#[cfg(target_os = "macos")]
async fn between(app: &Space, from: f64, _: f64, kinds: Vec<What>) -> Option<bool> {
    if kinds.is_empty() {
        return Some(true);
    }
    Some(super::super::mac::tools::clear_since(app, kinds, from).await)
}

/// See above.
#[cfg(windows)]
async fn between(app: &Space, from: f64, to: f64, kinds: Vec<What>) -> Option<bool> {
    if kinds.is_empty() {
        return Some(true);
    }
    let v = sites::anyone(app)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    let asked = v.with_webview(move |v| {
        let tx = Mutex::new(Some(tx));
        let handler = ClearBrowsingDataCompletedHandler::create(Box::new(move |done| {
            if let Some(tx) = lock(&tx).take() {
                let _ = tx.send(done.is_ok());
            }
            Ok(())
        }));
        let kinds = kinds.into_iter().reduce(|a, b| a | b).unwrap_or_default();
        // SAFETY: as in `view::watch`: the web view's own calls, on its own thread.
        let _ = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile2>())
                .and_then(|p| match to.is_finite() {
                    true => p.ClearBrowsingDataInTimeRange(kinds, from.max(0.0), to, &handler),
                    false => p.ClearBrowsingData(kinds, &handler),
                })
        };
    });
    if asked.is_err() {
        return Some(false);
    }
    let done = tokio::time::timeout(Duration::from_secs(60), rx).await;
    Some(matches!(done, Ok(Ok(true))))
}

/// Forgets the icons of sites that are not in the history (`sites`), in a tab or a bookmark: by
/// themselves they would still tell where somebody was.
pub async fn icons(app: &Space, mut sites: HashSet<String>) {
    fn marks(all: &serde_json::Value, sites: &mut HashSet<String>) {
        for m in all.as_array().into_iter().flatten() {
            let url = m["url"].as_str().and_then(|u| Url::parse(u).ok());
            sites.extend(url.and_then(|u| site_of(&u)));
            marks(&m["children"], sites);
        }
    }
    // Just after the start the extension is not there yet, and every bookmark would lose its icon.
    for _ in 0..20 {
        if let Ok(all) = passwords::bookmarks(app).await {
            marks(&all, &mut sites);
            break;
        }
        tokio::time::sleep(Duration::from_secs(3)).await;
    }
    let fewer = with(app, |i| {
        sites.extend(
            i.book
                .addresses()
                .filter_map(|u| site_of(&Url::parse(u).ok()?)),
        );
        let had = i.icons.len();
        i.icons.retain(|site, _| sites.contains(site));
        i.icons.len() < had
    });
    if fewer {
        save(app);
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn only_the_web_is_cleared_and_never_an_extension() {
        assert!(is_web("https://example.org/"));
        assert!(is_web("http://192.168.1.10:7878/^0https://example.org"));
        for no in ["chrome-extension://abc/", "file:///", "devtools://x/", ""] {
            assert!(!is_web(no), "{no}");
        }
        let folder = std::env::temp_dir().join(format!("pp-keepers-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        assert!(keepers(&folder, 0).unwrap().is_empty());
        let db = rusqlite::Connection::open(folder.join("QuotaManager")).unwrap();
        db.execute_batch(
            "CREATE TABLE buckets (storage_key TEXT, last_modified INTEGER);
             INSERT INTO buckets VALUES ('chrome-extension://abc/', 13442662904457581),
                 ('https://new.example/', 13442662904457581), ('https://old.example/', 5);",
        )
        .unwrap();
        drop(db);
        assert_eq!(keepers(&folder, 0).unwrap().len(), 2);
        let since = 13442662904457581 / 1000 - 11_644_473_600_000 - 5;
        let new = keepers(&folder, since).unwrap();
        assert_eq!(new, HashSet::from(["https://new.example/".to_owned()]));
        std::fs::remove_file(folder.join("QuotaManager")).unwrap();
        std::fs::remove_dir(&folder).unwrap();
    }
}
