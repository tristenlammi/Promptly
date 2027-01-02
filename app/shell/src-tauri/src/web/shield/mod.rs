//! Ads and trackers are stopped in the browser side, by uBlock Origin Lite, which the app carries
//! unchanged (`shell/shield`). It is loaded into the browser's own profiles, so the person's
//! Promptly and its apps, which have another, never meet it. Each profile has choices of its own;
//! the files of the ad blocker are the same for all. The engine does the stopping by its
//! rules; the app only says for which sites (`record`), and shows it in its own way.
//!
//! Windows that a page opens without a click are stopped here, by the shell.
//!
//! **Not in a private window** (tried with engine 159): an extension can be put in there and runs,
//! but in the ordinary profile beside the private one, and its rules do not count for the pages.
//! For that it would have to be allowed in private mode, and WebView2 has nothing that does so.
//! Its page says so. Windows without a click are stopped there too.

mod engine;
mod pack;
pub mod record;

use std::collections::HashMap;
use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{Manager, Webview};
use url::Url;

use super::tabs::Life;
use super::{cdp, dir, label, open_tab, profiles, tell, view, with, Space, LOOK};
use crate::state::{lock, Shell};
use record::{Given, Record};

const FILE: &str = "shield.json";
/// Its page stays this long after it was last needed: one switch often follows another.
const PAGE_STAYS: Duration = Duration::from_secs(30);
/// More windows than this are not kept to be opened after all.
const WINDOWS_KEPT: usize = 20;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Stage {
    /// Off, or the browser has not been open.
    #[default]
    Off,
    /// It is unpacked or read in; pages are not looked after yet.
    Starting,
    Ready,
    Failed,
}

/// What there is of it for one space.
#[derive(Default)]
pub struct Own {
    now: Mutex<Profile>,
    /// One at a time: loading it, and talking to it.
    turn: tokio::sync::Mutex<()>,
}

#[derive(Default)]
struct Profile {
    /// What was chosen, once it was read.
    record: Option<Record>,
    stage: Stage,
    /// Its id in the engine, once it is loaded.
    id: Option<String>,
    /// How often its page was needed.
    used: u64,
    /// How often it was waited for.
    #[cfg(target_os = "macos")]
    waits: u64,
    /// Windows asked for without a click, until the shell is asked to open them.
    unasked: Vec<(u32, String)>,
    /// The ones that were stopped: by tab, on which page, and where they led.
    windows: HashMap<u32, (String, Vec<String>)>,
    /// The hosts of what was stopped on the page of a tab, one for each thing. On a Mac the engine
    /// tells of each as it happens.
    #[cfg(target_os = "macos")]
    stopped: HashMap<u32, Vec<String>>,
}

/// As a profile's own record, or as at first.
fn read(at: &Path) -> Record {
    std::fs::read(at.join(FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

fn now<T>(app: &Space, f: impl FnOnce(&mut Profile) -> T) -> T {
    f(&mut lock(&app.one().shield.now))
}

fn record<T>(app: &Space, f: impl FnOnce(&mut Record) -> T) -> T {
    now(app, |p| {
        f((p.record).get_or_insert_with(|| dir(app).map(|at| read(&at)).unwrap_or_default()))
    })
}

/// A private window starts with the choices of the window it is opened from: they say which sites
/// may open windows. What is changed in it is written nowhere, and goes with it.
pub fn as_in(app: &Space, from: &Space) {
    let mut mine = record(from, |r| r.clone());
    mine.given = None;
    now(app, |p| p.record = Some(mine));
}

/// Changes what the person chose, and writes it down.
async fn choose(app: &Space, f: impl FnOnce(&mut Record)) -> Result<(), String> {
    let bytes = record(app, |r| {
        f(r);
        serde_json::to_vec(r)
    })
    .map_err(|e| e.to_string())?;
    // A private window's go with it.
    let Some(at) = dir(app) else { return Ok(()) };
    tauri::async_runtime::spawn_blocking(move || {
        let part = at.join("shield.part");
        std::fs::create_dir_all(&at)
            .and_then(|()| std::fs::write(&part, bytes))
            .and_then(|()| std::fs::rename(&part, at.join(FILE)))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|_| "That could not be saved.".to_owned())
}

// ---- for the rest of the browser ------------------------------------------------------------------

/// What the address bar shows for the page in front.
#[derive(Debug, Serialize)]
pub struct Front {
    host: String,
    /// It is on at all.
    on: bool,
    stage: Stage,
    /// For this site: 0 off, 1 light, 2 normal, 3 strong.
    level: u8,
    /// A machine on the home network, where it is off unless the person says so.
    home: bool,
    /// Where windows led that this page opened by itself, and that were stopped.
    windows: Vec<String>,
    /// Cookie notices are hidden as well.
    cookies: bool,
    /// It is a private window, where nothing but windows can be stopped.
    private: bool,
}

const COOKIES: &str = "annoyances-cookies";

/// `None` where there is nothing to stop: a new tab, or a page of the person's own Promptly.
pub fn front(app: &Space) -> Option<Front> {
    let (id, url) = with(app, |i| {
        let t = i.book.active.and_then(|a| i.book.get(a))?;
        Some((t.id, t.url.clone()))
    })?;
    let at = Url::parse(&url).ok()?;
    if !matches!(at.scheme(), "http" | "https") || view::is_promptly(app, &at) {
        return None;
    }
    let host = record::site_of(&url)?;
    let (stage, windows) = now(app, |p| {
        let on = p.windows.get(&id).filter(|(page, _)| *page == url);
        (p.stage, on.map(|(_, to)| to.clone()).unwrap_or_default())
    });
    Some(record(app, |r| Front {
        level: r.level(&host),
        home: record::is_home(&host),
        on: !r.off && !app.is_private(),
        private: app.is_private(),
        stage,
        cookies: r.lists.get(COOKIES) == Some(&true),
        host,
        windows,
    }))
}

/// The browser is open, with its first pages on their way. Those are not kept waiting: the engine
/// has the ad blocker from last time and goes by its rules at once. Only the first time, and with
/// a new version, it comes after them, and they are loaded again.
pub fn start(app: &Space) {
    if app.is_private() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        settle(&app).await;
    });
}

/// The same, and waits for it a little.
#[cfg(target_os = "macos")]
pub async fn start_soon(app: &Space) {
    start(app);
    for _ in 0..30 {
        if matches!(now(app, |p| p.stage), Stage::Ready | Stage::Failed) || app.is_private() {
            return;
        }
        if record(app, |r| r.off) {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The address a page is about, when it is the ad blocker's own page in its place.
pub fn plain(url: String) -> String {
    let own = (url.strip_prefix(view::EXTENSION)).is_some_and(|rest| rest.starts_with("://"));
    if !own {
        return url;
    }
    match url.split_once("/strictblock.html#") {
        Some((_, at)) if at.starts_with("http://") || at.starts_with("https://") => at.to_owned(),
        _ => url,
    }
}

/// A page asks for a window; `clicked`: the person did something for it just now. Heard before the
/// shell is asked to open it (`stops`).
pub fn window_asked(app: &Space, id: u32, url: String, clicked: bool) {
    if !clicked {
        now(app, |p| {
            if p.unasked.len() < 200 {
                p.unasked.push((id, url));
            }
        });
    }
}

/// A page is coming in. What the one before it wanted to open goes with that.
pub fn new_page(app: &Space, id: u32) {
    now(app, |p| {
        #[cfg(target_os = "macos")]
        p.stopped.remove(&id);
        p.windows.remove(&id);
    });
}

/// Whether nothing is to be stopped on a page: it is off for the site, or a machine at home.
#[cfg(target_os = "macos")]
pub fn left_alone(app: &Space, url: &Url) -> bool {
    let host = record::site_of(url.as_str());
    host.is_some_and(|h| record(app, |r| r.off || r.level(&h) == record::OFF))
}

/// Something was stopped on the page of a tab.
#[cfg(target_os = "macos")]
pub fn heard_stopped(app: &Space, id: u32, url: &str) {
    const MOST: usize = 2_000;
    let host = Url::parse(url).ok();
    let Some(host) = host.as_ref().and_then(Url::host_str) else {
        return;
    };
    now(app, |p| {
        let all = p.stopped.entry(id).or_default();
        if all.len() < MOST {
            all.push(host.to_owned());
        }
    });
}

/// Whether a window is not to be opened: nobody clicked for it, and the site may not do that.
pub fn stops(app: &Space, id: u32, url: &Url) -> bool {
    let unasked = now(app, |p| {
        let at = p.unasked.iter().position(|(tab, to)| {
            *tab == id && Url::parse(to).map_or(to == url.as_str(), |to| to == *url)
        });
        at.map(|at| p.unasked.remove(at)).is_some()
    });
    if !unasked {
        return false;
    }
    let page = with(app, |i| i.book.get(id).map(|t| t.url.clone())).unwrap_or_default();
    let own = Url::parse(&page).is_ok_and(|p| view::is_promptly(app, &p));
    let Some(host) = record::site_of(&page).filter(|_| !own) else {
        return false;
    };
    if record(app, |r| r.opens_windows(&host)) {
        return false;
    }
    // Only of tabs there are, and of the page a tab shows.
    let open: Vec<u32> = with(app, |i| i.book.tabs.iter().map(|t| t.id).collect());
    now(app, |p| {
        p.windows.retain(|tab, _| open.contains(tab));
        let had = p.windows.entry(id).or_default();
        if had.0 != page {
            *had = (page, Vec::new());
        }
        if had.1.len() < WINDOWS_KEPT {
            had.1.push(url.to_string());
        }
    });
    tell(app);
    true
}

/// For a web view outside of the person's tabs (`booking`): the same ad blocker, as it is at first.
pub async fn load_beside(view: &Webview) -> Result<(), String> {
    let root = view.state::<Shell>().shell_dir.join("shield");
    let folder = tauri::async_runtime::spawn_blocking(move || pack::folder(&root))
        .await
        .map_err(|e| e.to_string())??;
    engine::load_at(view, &folder, true).await.map(|_| ())
}

// ---- loading it, and giving it what was chosen -----------------------------------------------------

/// Has the engine as the person chose, and loads the pages again that were there before it.
async fn settle(app: &Space) {
    let _one = app.one().shield.turn.lock().await;
    let on = record(app, |r| !r.off);
    now(app, |p| {
        p.stage = match on {
            false => Stage::Off,
            // Its engine had ended, and has it from before.
            true if p.stage == Stage::Ready => Stage::Ready,
            true => Stage::Starting,
        };
    });
    tell(app);
    match load(app, on).await {
        #[cfg(target_os = "macos")]
        Ok(_) if on && now(app, |p| p.stage) == Stage::Starting => soon(app),
        Ok(new) => {
            now(app, |p| {
                p.stage = if on { Stage::Ready } else { Stage::Off }
            });
            tell(app);
            if new {
                again(app).await;
            }
        }
        Err(e) => {
            tracing::warn!("ads and trackers are not blocked: {e}");
            now(app, |p| p.stage = Stage::Failed);
            tell(app);
        }
    }
}

/// On a Mac it is ready when the engine has made its own of the rules, which takes a while the first
/// time (`extend::rules`). The pages that were loaded meanwhile are loaded again.
#[cfg(target_os = "macos")]
fn soon(app: &Space) {
    const MOST: Duration = Duration::from_secs(300);
    let mine = now(app, |p| {
        p.waits += 1;
        p.waits
    });
    let (app, id) = (app.clone(), loaded(app).unwrap_or_default());
    tauri::async_runtime::spawn(async move {
        let began = std::time::Instant::now();
        let (mut late, mut stage) = (false, Stage::Ready);
        while !super::mac::extend::rules(&app, &id).await {
            if began.elapsed() > MOST {
                stage = Stage::Failed;
                break;
            }
            late = true;
            tokio::time::sleep(Duration::from_millis(400)).await;
        }
        tracing::info!(
            late,
            ms = began.elapsed().as_millis() as u64,
            "adverts are stopped"
        );
        // Turned off meanwhile, or begun again.
        let still = now(&app, |p| {
            let still = p.waits == mine && p.stage == Stage::Starting;
            if still {
                p.stage = stage;
            }
            still
        });
        if still {
            tell(&app);
            if late {
                again(&app).await;
            }
        }
    });
}

/// Says whether it is new to the pages that are open.
async fn load(app: &Space, on: bool) -> Result<bool, String> {
    let root = app.state::<Shell>().shell_dir.join("shield");
    let began = std::time::Instant::now();
    let folder = if on {
        let root = root.clone();
        tauri::async_runtime::spawn_blocking(move || pack::folder(&root))
            .await
            .map_err(|e| e.to_string())??
    } else {
        root.join(pack::VERSION)
    };
    let unpacked = began.elapsed();
    let loaded = engine::load(app, &folder, on).await?;
    let new = loaded.as_ref().is_some_and(|l| l.new);
    let bare = loaded.as_ref().is_some_and(|l| l.bare);
    now(app, |p| p.id = loaded.map(|l| l.id));
    // What an earlier version was given is no longer so, and that one is not loaded any more.
    let id = pack::id_in(&folder);
    if record(app, |r| {
        r.given.as_ref().is_some_and(|g| bare || g.id != id)
    }) {
        choose(app, |r| r.given = None).await?;
    }
    if on {
        give(app).await?;
    }
    tracing::info!(
        on,
        new,
        unpacked_ms = unpacked.as_millis() as u64,
        ms = began.elapsed().as_millis() as u64,
        "ad blocker"
    );
    let places = profiles::places(app);
    tauri::async_runtime::spawn_blocking(move || {
        // A profile that has not been open since the update has the old one until it is.
        pack::tidy(&root, |id| {
            let mut given = places.iter().filter_map(|at| read(at).given);
            given.any(|g| g.id == id)
        });
    });
    Ok(new)
}

/// Its id, while it is loaded.
fn loaded(app: &Space) -> Option<String> {
    now(app, |p| p.id.clone())
}

/// Gives the ad blocker what the person chose, unless it has that already. In its `turn`.
async fn give(app: &Space) -> Result<(), String> {
    let Some(id) = loaded(app) else { return Ok(()) };
    let (want, given) = record(app, |r| (r.want(), r.given.clone()));
    if given.is_some_and(|g| g.id == id && g.want == want) {
        return Ok(());
    }
    let script = format!("({})({want})", include_str!("give.js"));
    let had = engine::run(app, &id, &script).await;
    leave_page(app);
    let lists = serde_json::from_value(had?).map_err(|e| e.to_string())?;
    // New tabs have the ones from before until then.
    #[cfg(target_os = "macos")]
    super::mac::extend::rules(app, &id).await;
    choose(app, |r| r.given = Some(Given { id, want, lists })).await
}

/// Closes its page, if nothing more comes soon.
fn leave_page(app: &Space) {
    let mine = now(app, |p| {
        p.used += 1;
        p.used
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PAGE_STAYS).await;
        let _one = app.one().shield.turn.lock().await;
        if now(&app, |p| p.used == mine) {
            engine::close(&app);
        }
    });
}

/// Loads the open pages again, except where something of the person's would be lost.
async fn again(app: &Space) {
    let open: Vec<(u32, String)> = with(app, |i| {
        let live = i.book.tabs.iter().filter(|t| t.life == Life::Live);
        live.filter(|t| !i.at_work.contains_key(&t.id) && !t.calling)
            .map(|t| (t.id, t.url.clone()))
            .collect()
    });
    for (id, url) in open {
        let theirs = Url::parse(&url)
            .is_ok_and(|u| u.scheme().starts_with("http") && !view::is_promptly(app, &u));
        let host = record::site_of(&url).filter(|_| theirs);
        let (Some(host), Some(v)) = (host, app.get_webview(&label(id))) else {
            continue;
        };
        if record(app, |r| r.level(&host)) == record::OFF {
            continue;
        }
        let look = cdp(
            &v,
            "Runtime.evaluate",
            json!({ "expression": LOOK, "returnByValue": true }),
        )
        .await;
        let busy = look.and_then(|l| l.pointer("/result/value/busy").cloned());
        if busy == Some(json!(false)) {
            let _ = v.reload();
        }
    }
}

// ---- what the page asks ------------------------------------------------------------------------------

/// What can be asked in a private window: that has no ad blocker, but stops windows.
fn in_private(what: &str) -> bool {
    matches!(what, "window" | "windows")
}

/// `what["do"]` says which. Each gives back the settings, but for `page`.
pub async fn run(app: &Space, id: Option<u32>, what: &Value) -> Result<Value, String> {
    if app.is_private() && !in_private(what["do"].as_str().unwrap_or_default()) {
        return Err("Ads and trackers can't be blocked in a private window.".into());
    }
    let on = what["on"].as_bool();
    let site = || {
        let text = what["site"].as_str().unwrap_or_default();
        record::site_of(text).ok_or("That is not a site's address, such as example.com.")
    };
    let id = id.or_else(|| with(app, |i| i.book.active));
    let tab = id.and_then(|id| app.get_webview(&label(id)));
    match what["do"].as_str().unwrap_or_default() {
        "settings" => {}
        // What was stopped on the page, for the panel that opens; and its page, for what may follow.
        "page" => return Ok(page(app, tab).await),
        "all" => {
            choose(app, |r| r.off = on == Some(false)).await?;
            if app.panel().is_some() {
                settle(app).await;
                if now(app, |p| p.stage == Stage::Failed) {
                    return Err("The ad blocker did not start. Try again in a moment.".into());
                }
            }
        }
        "site" => {
            let (site, level) = (site()?, what["level"].as_u64().unwrap_or(2).min(3) as u8);
            choose(app, |r| r.set(&site, level)).await?;
            #[cfg(windows)]
            changed(app).await?;
            #[cfg(target_os = "macos")]
            changed_soon(app).await?;
            // The page the panel was opened on.
            if let Some(v) = tab.filter(|_| what["reload"] == json!(true)) {
                let _ = v.reload();
            }
        }
        "list" => {
            let ids = what["ids"].as_array().cloned().unwrap_or_default();
            let on = on == Some(true);
            choose(app, |r| {
                for id in ids.iter().filter_map(Value::as_str).take(10) {
                    if id.len() <= 40 {
                        r.lists.insert(id.to_owned(), on);
                    }
                }
            })
            .await?;
            changed(app).await?;
            if let Some(v) = tab.filter(|_| what["reload"] == json!(true)) {
                let _ = v.reload();
            }
        }
        // Whether a site may open windows by itself; or one it wanted to open, after all.
        "windows" => {
            let site = site()?;
            choose(app, |r| {
                r.popups.remove(&site);
                if on == Some(true) && r.popups.len() < 2_000 {
                    r.popups.insert(site);
                }
            })
            .await?;
            tell(app);
        }
        "window" => {
            let at = what["at"].as_u64().unwrap_or(u64::MAX) as usize;
            let url = front(app).and_then(|f| f.windows.get(at).cloned());
            if let Some(url) = url.and_then(|u| Url::parse(&u).ok()) {
                if view::may_visit(app, &url) {
                    open_tab(app, Some(url), true).await?;
                }
            }
        }
        _ => return Err("The browser does not know how to do that.".into()),
    }
    Ok(settings(app))
}

/// After a choice: the ad blocker has it before this comes back.
async fn changed(app: &Space) -> Result<(), String> {
    let _one = app.one().shield.turn.lock().await;
    let done = if record(app, |r| r.off) {
        Ok(())
    } else {
        give(app).await
    };
    tell(app);
    done.map_err(|e| {
        tracing::warn!("the ad blocker did not take a setting: {e}");
        "That did not reach the ad blocker. Close Promptly and open it again.".to_owned()
    })
}

/// The same, but it is not waited for long. On a Mac the ad blocker may be busy with its lists for
/// a good while, and what matters most of a site's setting does not wait for it (`left_alone`).
#[cfg(target_os = "macos")]
async fn changed_soon(app: &Space) -> Result<(), String> {
    let at = app.clone();
    let done = tauri::async_runtime::spawn(async move { changed(&at).await });
    match tokio::time::timeout(Duration::from_secs(2), done).await {
        Ok(Ok(done)) => done,
        _ => Ok(()),
    }
}

async fn page(app: &Space, tab: Option<Webview>) -> Value {
    let from = match tab {
        #[cfg(windows)]
        Some(v) => engine::stopped(&v).await,
        #[cfg(target_os = "macos")]
        Some(v) => now(app, |p| {
            let its = p.stopped.iter().find(|(id, _)| label(**id) == v.label());
            its.map(|(_, all)| all.clone()).unwrap_or_default()
        }),
        None => Vec::new(),
    };
    let at = app.clone();
    tauri::async_runtime::spawn(async move {
        let _one = at.one().shield.turn.lock().await;
        if let Some(id) = loaded(&at).filter(|_| record(&at, |r| !r.off)) {
            let _ = engine::run(&at, &id, "1").await;
            leave_page(&at);
        }
    });
    let mut hosts: Vec<&str> = Vec::new();
    for host in &from {
        if !hosts.contains(&host.as_str()) {
            hosts.push(host);
        }
    }
    json!({ "count": from.len(), "from": hosts })
}

fn settings(app: &Space) -> Value {
    let stage = now(app, |p| p.stage);
    record(app, |r| {
        // Until it was first loaded, which ones there are at first is not known.
        let mut lists: Vec<&str> = (r.given.iter().flat_map(|g| &g.lists))
            .map(String::as_str)
            .filter(|l| r.lists.get(*l) != Some(&false))
            .collect();
        for (id, _) in r.lists.iter().filter(|(_, on)| **on) {
            if !lists.contains(&id.as_str()) {
                lists.push(id);
            }
        }
        json!({
            "on": !r.off, "stage": stage, "version": pack::VERSION,
            "sites": r.sites, "home": r.home, "windows": r.popups, "lists": lists,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stopped_page_keeps_its_own_address() {
        let own = |rest: &str| format!("{}://abcd/{rest}", view::EXTENSION);
        let stopped = own("strictblock.html#https://example.org/a#b");
        assert_eq!(plain(stopped), "https://example.org/a#b");
        for other in [
            "https://example.org/strictblock.html#http://example.net/".to_owned(),
            own("vault.html#/settings"),
            own("strictblock.html#javascript:1"),
        ] {
            assert_eq!(plain(other.clone()), other);
        }
    }

    #[test]
    fn a_private_window_only_speaks_of_windows() {
        assert!(in_private("window") && in_private("windows"));
        for not in ["settings", "page", "all", "site", "list", ""] {
            assert!(!in_private(not), "{not}");
        }
    }

    #[test]
    fn choices_outlive_a_file_from_elsewhere() {
        let r: Record = serde_json::from_str(r#"{"sites":{"example.org":0},"new":1}"#).unwrap();
        assert_eq!(r.level("example.org"), record::OFF);
        assert!(!r.off);
    }
}
