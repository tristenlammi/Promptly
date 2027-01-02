//! The third side of the window: a browser for the person, with tabs, splits, and Passwords
//! built in.
//!
//! Every tab is a web view of its own. The app's page draws everything around them (tabs,
//! address, bookmarks) and says where each one lies (`lay`); it is on top of them, see-through
//! where they are (`stack.rs`). The tabs of a space (`space.rs`) share one profile, apart from
//! the app's page, from Promptly's and from the agents' browser window.
//!
//! No capability names these web views, so a page in them can call nothing of the shell's.
//! Windows only: the extension needs WebView2.

mod address;
mod agent;
#[cfg_attr(target_os = "macos", path = "mac/alive.rs")]
mod alive;
mod booking;
mod borrow;
mod bridge;
mod clean;
#[cfg_attr(target_os = "macos", path = "mac/find.rs")]
mod find;
mod history;
mod import;
mod keep;
mod kin;
#[cfg(target_os = "macos")]
pub mod mac;
#[cfg_attr(target_os = "macos", path = "mac/menu.rs")]
mod menu;
mod passwords;
mod peek;
mod playing;
mod private;
mod profiles;
mod search;
mod select;
#[cfg_attr(target_os = "macos", path = "mac/session.rs")]
mod session;
mod shield;
mod sites;
mod space;
#[cfg_attr(target_os = "macos", path = "mac/stack.rs")]
mod stack;
mod start;
mod sync;
mod tabs;
mod trouble;
mod turn;
mod view;
mod window;
mod zoom;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::webview::WebviewBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect,
    Webview, WebviewUrl, Window,
};
use url::Url;

use crate::apart::{self, Side};
use crate::state::{lock, Shell};
pub use space::Web;
use space::{asked_by, front, Space};
use stack::Area;
use tabs::{Book, Group, Kept, Life, Split, Tab};
use view::cdp;

/// The web view of the Passwords extension's own pages. In what the page says of where things
/// lie it is number 0.
pub use alive::watch;
pub use booking::{asked as booking, begin as begin_booking};
pub use zoom::{sized, vault_sized};

const PANEL: &str = "web-panel";
/// The app has the vault itself.
pub const HAS_VAULT: bool = true;

/// A tab nobody has looked at for this long does nothing until it is looked at.
const PAUSE_AFTER: u64 = 10 * 60;
/// And after this long it is taken out of memory, and loaded again when it is looked at.
const REST_AFTER: u64 = 3 * 60 * 60;
/// Sooner when the computer is short of memory: from this much of it in use, in percent.
const CROWDED: u32 = 88;
const REST_AFTER_CROWDED: u64 = 15 * 60;

const ICONS_KEPT: usize = 600;

#[derive(Debug, Clone, Serialize)]
pub struct Download {
    pub id: u32,
    pub name: String,
    #[serde(skip)]
    pub path: PathBuf,
    #[serde(skip)]
    pub url: String,
    /// `None` while it is coming in.
    pub done: Option<bool>,
}

/// Where a page lies, in the window's own pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
struct Pane {
    id: u32,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
}

#[derive(Default)]
struct Inner {
    started: bool,
    /// Its tabs were read from disk. They can be wanted before anybody opens it (`sync`).
    read: bool,
    /// The extension is loaded, or was tried; and the page that speaks for it is there.
    panel_made: bool,
    bridged: bool,
    showing: bool,
    /// The extension's page that is open: `site`, `vault` or `passkey`.
    panel: Option<String>,
    /// How high the page of a passkey is, and which question it asks.
    panel_height: Option<f64>,
    asking: Option<String>,
    /// The app is dark. Pages that can be either follow it.
    dark: Option<bool>,
    /// The vault is open, as the extension last said.
    unlocked: bool,
    /// What the key button says for a page, by its address.
    badges: HashMap<String, String>,
    book: Book,
    lay: Vec<Pane>,
    /// Where the app's page takes clicks. `None`: everywhere (a menu is open, a tab is dragged).
    own: Option<Vec<Area>>,
    /// The web views in sight now, to leave the others alone.
    visible: HashSet<u32>,
    /// The order of the web views as it was last set.
    stacked: Option<(bool, Option<Vec<Area>>)>,
    /// The tab whose page has the whole screen (a video).
    full: Option<u32>,
    extension: Option<String>,
    /// Somebody else is signed in to Promptly now, and the vault's page has yet to look again.
    look_again: bool,
    downloads: Vec<Download>,
    next_download: u32,
    /// Each site's icon, by host, and port when it is not the usual one (`site_of`).
    icons: HashMap<String, String>,
    /// It is written to disk shortly.
    saving: bool,
    /// Tabs an agent works in, and when it last did, in seconds since the app started.
    at_work: HashMap<u32, u64>,
    act: Option<agent::Act>,
    /// The chats in which something of the person's own Promptly was read.
    read_own: HashSet<String>,
    /// Where the pages lie, for a tab at work that is not one of them.
    room: Option<Pane>,
    /// The Passwords extension reaches the app.
    linked: bool,
    /// When another profile was shown in its place, in seconds since the app started.
    left: u64,
    /// Tabs that another device sent while another profile was shown.
    came: usize,
    /// It is deleted, or its private window is closed: nothing of it is written any more.
    gone: bool,
    /// What no site may ask for (`sites.rs`), once it was read.
    never: Option<Vec<&'static str>>,
    /// What sites were told when they asked (`sites.rs`). Elsewhere the engine keeps it.
    #[cfg(target_os = "macos")]
    answers: Option<sites::Answers>,
    /// The tab whose page was last pressed, and with which button (`view::pressed`).
    pressed: Option<(u32, u8)>,
    /// Tabs whose page is now an empty one, as the real one did not come (`trouble`).
    failed: HashSet<u32>,
    /// Certificates that do not hold: those let pass, and the last one refused, by site.
    certs: Option<HashMap<String, String>>,
    refused: HashMap<String, String>,
    /// The site the person goes on to, whose certificate was not seen the first time.
    trusting: Option<String>,
    /// Where a tab is on its way to, and what is wrong with the certificate it met there.
    going: HashMap<u32, trouble::Going>,
    /// The address a tab was sent to a second time by itself, as the first load broke off.
    tried: HashMap<u32, String>,
    stopped: HashMap<u32, i32>,
    /// The tabs as they were before they were tidied, and those that were closed in it.
    untidy: Option<(Book, Vec<u32>)>,
    /// Tabs whose searches are heard (`find`).
    searched: HashSet<u32>,
    /// Where the page that is looked at was last put above the others.
    raised: Option<Pane>,
    /// What plays, and whether that is being followed.
    playing: Option<playing::Playing>,
    listens: bool,
}

#[derive(Serialize)]
struct State<'a> {
    showing: bool,
    panel: &'a Option<String>,
    panel_height: Option<f64>,
    unlocked: bool,
    /// What the key button says for the page in front: how many logins there are for it.
    badge: Option<&'a String>,
    tabs: Vec<Shown<'a>>,
    groups: &'a [Group],
    splits: &'a [Split],
    active: Option<u32>,
    /// How many closed tabs can be brought back.
    closed: usize,
    /// The Passwords extension is loaded.
    extension: bool,
    downloads: &'a [Download],
    maximised: bool,
    full: bool,
    /// How large its pages are, all of them, in percent.
    zoom: u16,
    /// The person's Promptly server, such as `https://home.example`.
    server: Option<String>,
    /// Tabs of projects whose group was closed.
    kept: &'a [Kept],
    private: bool,
    /// The page under a new tab's search box.
    start: start::Stage,
    /// The profiles, once the person has turned them on, and every chat with tabs in one of them.
    profile: Option<Value>,
    placed: Option<Vec<String>>,
    /// Ads and trackers on the page in front (`shield`).
    shield: Option<shield::Front>,
    /// The page that is only looked at, over the one in front (`peek`).
    peek: Option<Shown<'a>>,
    playing: Option<&'a playing::Playing>,
}

#[derive(Serialize)]
struct Shown<'a> {
    #[serde(flatten)]
    tab: &'a Tab,
    asleep: bool,
    /// The chat it belongs to, by itself or with its group.
    place: Option<String>,
    /// An agent is using it now.
    at_work: bool,
    /// A part of the person's Promptly that no agent is shown.
    private: bool,
    /// Its certificate does not hold, and the person went on all the same.
    exposed: bool,
    /// Its address to copy, where that leaves something out (`clean`).
    #[serde(skip_serializing_if = "Option::is_none")]
    copy: Option<String>,
}

fn with<T>(app: &Space, f: impl FnOnce(&mut Inner) -> T) -> T {
    f(&mut lock(&app.one().inner))
}

/// Seconds since the app first asked.
fn now() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    START.get_or_init(Instant::now).elapsed().as_secs()
}

fn state(app: &Space) -> Value {
    let home = crate::promptly::at_home(app)
        .filter(|_| !app.is_private())
        .map(|(u, _)| u);
    let server = (home.as_ref()).map(|u| u.origin().ascii_serialization());
    let maximised = window::main(app).is_some_and(|w| w.is_maximized().unwrap_or(false));
    let profile = (!app.is_private()).then(|| profiles::state(app)).flatten();
    let placed = profile.as_ref().map(|_| profiles::placed(app));
    let shield = shield::front(app);
    let start = start::stage(app);
    with(app, |i| {
        let shown = |tab| Shown {
            tab,
            asleep: tab.life == Life::Resting && !tab.url.is_empty(),
            place: i.book.chat_of(tab.id),
            at_work: i.at_work.contains_key(&tab.id),
            private: !tab.url.is_empty() && agent::may_use(&tab.url, home.as_ref()).is_err(),
            exposed: trouble::exposed(i.certs.as_ref(), &tab.url),
            copy: clean::shorter(&tab.url),
        };
        serde_json::to_value(State {
            showing: i.showing,
            panel: &i.panel,
            panel_height: i.panel_height,
            unlocked: i.unlocked,
            badge: i
                .book
                .active
                .and_then(|a| i.book.get(a))
                .and_then(|t| i.badges.get(&t.url)),
            tabs: i.book.tabs.iter().map(shown).collect(),
            peek: i.book.peek.as_ref().map(shown),
            playing: playing::shown(&i.playing),
            groups: &i.book.groups,
            splits: &i.book.splits,
            active: i.book.active,
            closed: i.book.closed.len(),
            extension: i.extension.is_some(),
            downloads: &i.downloads,
            maximised,
            zoom: crate::sizes::of(app, Side::Browser),
            full: i.full.is_some(),
            server,
            kept: &i.book.kept,
            private: app.is_private(),
            start,
            profile,
            placed,
            shield,
        })
        .unwrap_or_default()
    })
}

fn label(id: u32) -> String {
    format!("web-tab-{id}")
}

/// Where its files are. `None`: nothing may be written down.
fn dir(app: &Space) -> Option<PathBuf> {
    app.dir()
}

// ---- kept on disk --------------------------------------------------------------------------------

/// Writes the tabs down soon. Pages change their titles many times a second.
fn save(app: &Space) {
    sync::touched(app);
    if with(app, |i| std::mem::replace(&mut i.saving, true)) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(700)).await;
        flush(&app);
    });
}

/// The app's window closes: whatever is not yet on disk is written down.
pub fn flush_all(app: &AppHandle) {
    space::all(app).iter().for_each(flush);
}

/// Writes them down now.
fn flush(app: &Space) {
    // One after the other: the app closes while the last change is still being written, and two
    // at once would write into the same file.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = lock(&ONE);
    let (tabs, icons) = with(app, |i| {
        i.saving = false;
        if !i.read || i.gone {
            return (None, None);
        }
        (
            serde_json::to_vec(&i.book).ok(),
            serde_json::to_vec(&i.icons).ok(),
        )
    });
    let Some(at) = dir(app) else { return };
    let _ = std::fs::create_dir_all(&at);
    for (name, bytes) in [("tabs.json", tabs), ("site-icons.json", icons)] {
        // Whole or not at all: a crash must not cost the person their tabs.
        let part = at.join(format!("{name}.part"));
        if let Some(bytes) = bytes {
            if std::fs::write(&part, bytes)
                .and_then(|()| std::fs::rename(&part, at.join(name)))
                .is_err()
            {
                tracing::warn!("the browser's {name} could not be saved");
            }
        }
    }
}

fn load<T: serde::de::DeserializeOwned>(app: &Space, name: &str) -> Option<T> {
    serde_json::from_slice(&std::fs::read(dir(app)?.join(name)).ok()?).ok()
}

// ---- what the page is told -------------------------------------------------------------------------

fn event(app: &Space, name: &str, detail: &Value) {
    // The page shows one at a time. What happened in another is seen when that one is shown.
    if !app.in_front() {
        return;
    }
    let Some(page) = window::page(app) else {
        return;
    };
    send(&page, name, detail);
    // What is for the window with the browser in it, and not for the others.
    const HERE: &[&str] = &["web", "web-key", "web-select", "web-sent", "web-unsent"];
    if !app.is_private() && !HERE.contains(&name) {
        for other in others(app) {
            send(&other, name, detail);
        }
    }
}

fn send(page: &Webview, name: &str, detail: &Value) {
    let _ = page.eval(format!(
        "window.dispatchEvent(new CustomEvent(\"pp-shell:{name}\", {{ detail: {detail} }}));"
    ));
}

/// The app's page in the windows that the browser is not in.
fn others(app: &Space) -> Vec<Webview> {
    let own = app.window_name();
    let mut all = apart::pages(app);
    all.retain(|p| p.label() != own);
    all
}

/// The browser as a page of the app sees it: in the windows it is not in, it does not show.
fn seen_from(app: &Space, page: &Webview, mut state: Value) -> Value {
    if page.label() != app.window_name() && state.get("tabs").is_some() {
        state["showing"] = json!(false);
        state["panel"] = Value::Null;
        state["maximised"] = json!(page.window().is_maximized().unwrap_or(false));
    }
    state
}

/// Tells the app's page where the browser stands.
fn tell(app: &Space) {
    let state = state(app);
    event(app, "web", &state);
    if app.in_front() && !app.is_private() {
        for page in others(app) {
            send(&page, "web", &seen_from(app, &page, state.clone()));
        }
    }
}

/// Every window of the app is told anew.
pub fn tell_aside(app: &AppHandle) {
    tell(&front(app));
}

/// Are the browser and Promptly in the same window?
fn together(app: &AppHandle) -> bool {
    apart::label_of(app, Side::Promptly) == apart::label_of(app, Side::Browser)
}

/// Is it the side that shows in the window it is in?
pub fn showing(app: &AppHandle) -> bool {
    with(&front(app), |i| i.showing)
}

/// The side is wanted, and nobody waits for it.
pub fn come(app: &AppHandle) {
    let app = front(app);
    tauri::async_runtime::spawn(async move {
        if let Err(e) = come_forward(&app).await {
            tracing::warn!("the browser could not come forward: {e}");
        }
    });
}

/// Every web view of the browser goes to another window of the app, as it is.
pub fn move_to(app: &AppHandle, to: &Window) {
    let space = front(app);
    let vault = (!together(app) && crate::promptly::vault_at(app).is_some())
        .then(|| space.name(PANEL))
        .filter(|_| with(&space, |i| i.panel.is_none()));
    for v in app.webviews().into_values() {
        let (name, from) = (v.label().to_owned(), v.window());
        let ours = from.label() == crate::window::MAIN || Side::labelled(from.label()).is_some();
        if !ours || !name.starts_with("web-") || from.label() == to.label() {
            continue;
        }
        // The vault stays where it lies over Promptly's page.
        if vault.as_deref() == Some(&name) {
            continue;
        }
        if let Err(e) = v.reparent(to) {
            tracing::warn!("{name} did not go along to the other window: {e}");
        }
    }
    for one in space::all(app).iter().filter(|s| !s.is_private()) {
        with(one, |i| {
            // The page there says anew where things lie.
            (i.stacked, i.own, i.showing) = (None, None, false);
            i.lay.clear();
        });
    }
    for page in others(&space) {
        stack::set(&page, false, None);
    }
    arrange(&space);
    moved(app);
}

/// The window was made larger, smaller or full.
pub fn resized(app: &AppHandle) {
    let app = &front(app);
    tell(app);
    arrange(app);
}

/// The window went elsewhere on the screen. The framework tells only its first web view; the
/// others would go on opening their lists, and at times drawing, where the window was.
#[cfg(target_os = "macos")]
pub fn moved(_: &AppHandle) {}

/// See above.
#[cfg(windows)]
pub fn moved(app: &AppHandle) {
    for v in app.webviews().into_values() {
        let _ = v.with_webview(|v| {
            // SAFETY: on the web view's own thread.
            let _ = unsafe { v.controller().NotifyParentWindowPositionChanged() };
        });
    }
}

fn key(app: &Space, what: &str) {
    if what == "address" {
        if let Some(page) = window::page(app) {
            let _ = page.set_focus();
        }
    }
    event(app, "web-key", &json!(what));
}

fn change(app: &Space, id: u32, f: impl FnOnce(&mut Tab)) {
    with(app, |i| {
        if let Some(t) = i.book.get_mut(id) {
            f(t);
        }
    });
    save(app);
    tell(app);
}

/// What an icon is kept under. On a home server every port is a site of its own.
fn site_of(url: &Url) -> Option<String> {
    let host = url.host_str()?;
    Some(match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    })
}

/// Icons from when they were kept by host alone. One of a home network's may be of any service on
/// that machine, so those are left out: they come again when the site is next opened.
fn old_icons(mut icons: HashMap<String, String>) -> HashMap<String, String> {
    icons.retain(|host, _| {
        let ip = host.starts_with('[') || host.parse::<std::net::Ipv4Addr>().is_ok();
        let home = [".local", ".lan", ".home", ".internal", ".home.arpa"];
        !ip && host.contains('.') && !home.iter().any(|end| host.ends_with(end))
    });
    icons
}

/// A site's icon came in.
fn icon(app: &Space, id: u32, icon: String) {
    let host = with(app, |i| {
        let host = site_of(&Url::parse(&i.book.get(id)?.url).ok()?)?;
        if icon.len() > 64 * 1024 {
            return None;
        }
        // The page is told all the same: it may not have the one that was kept.
        if i.icons.get(&host) == Some(&icon) {
            return Some((host, false));
        }
        if i.icons.len() >= ICONS_KEPT {
            if let Some(one) = i.icons.keys().next().cloned() {
                i.icons.remove(&one);
            }
        }
        i.icons.insert(host.clone(), icon.clone());
        Some((host, true))
    });
    if let Some((host, new)) = host {
        event(app, "web-icon", &json!({ "host": host, "icon": icon }));
        if new {
            save(app);
        }
    }
}

// ---- where things lie --------------------------------------------------------------------------------

/// The other sides of the window have changed.
pub fn rearrange(app: &AppHandle) {
    arrange(&front(app));
}

/// Puts every web view of the browser where it belongs, or out of sight.
fn arrange(app: &Space) {
    let Some(main) = window::main(app) else {
        return;
    };
    // WebKit has the page in a window of its own now, and gives it back as it was.
    if cfg!(target_os = "macos") && with(app, |i| i.full.is_some()) {
        return;
    }
    let Ok(size) = main.inner_size() else { return };
    let whole = |id| Pane {
        id,
        x: 0,
        y: 0,
        w: size.width as i32,
        h: size.height as i32,
    };
    // Promptly's side is in the app's own window, with the profile that is shown there.
    let over = (!app.is_private() && app.in_front())
        .then(|| crate::promptly::vault_at(app))
        .flatten();
    // Then the vault can be there while a page is shown here.
    let elsewhere = over.filter(|_| !together(app));
    let start = start::may_show(app);
    let (panes, hide, own, on_top, panel_here) = with(app, |i| {
        let mut panes = match (i.showing, i.full) {
            // The other sides have only the vault, over Promptly's page.
            (false, _) => over
                .map(|[x, y, w, h]| Pane { id: 0, x, y, w, h })
                .into_iter()
                .collect(),
            (true, Some(id)) => vec![whole(id)],
            (true, None) => i.lay.clone(),
        };
        let panel_here = i.showing && i.panel.is_some();
        if let Some([x, y, w, h]) = elsewhere.filter(|_| i.showing && !panel_here) {
            panes.retain(|p| p.id != 0);
            panes.push(Pane { id: 0, x, y, w, h });
        }
        // Only what there is now: the page may be a moment behind.
        panes.retain(|p| match p.id {
            0 => i.panel.is_some() || !i.showing || elsewhere.is_some(),
            start::ID => start,
            id => i.book.get(id).is_some_and(|t| t.life != Life::Resting),
        });
        let seen: HashSet<u32> = panes.iter().map(|p| p.id).collect();
        let hide: Vec<u32> = i.visible.difference(&seen).copied().collect();
        let at = now();
        for t in &mut i.book.tabs {
            if seen.contains(&t.id) {
                t.life = Life::Live;
            }
            if seen.contains(&t.id) || i.visible.contains(&t.id) {
                t.seen = at;
            }
        }
        i.visible = seen;
        i.room = agent::room(&panes).or(i.room);
        let on_top = i.showing && i.full.is_none();
        (panes, hide, i.own.clone(), on_top, panel_here)
    });
    let view = |id: u32| match id {
        0 => app.panel(),
        start::ID => start::view(app),
        id => app.get_webview(&label(id)),
    };
    for p in &panes {
        if let Some(v) = view(p.id) {
            // The panel lies in the window that has the page under it.
            let under = match p.id == 0 && !panel_here && !app.is_private() {
                true => apart::window_of(app, Side::Promptly),
                false => Some(main.clone()),
            };
            if let Some(under) = under.filter(|w| p.id == 0 && w.label() != v.window().label()) {
                let _ = v.reparent(&under);
            }
            let _ = v.set_bounds(Rect {
                position: PhysicalPosition::new(p.x, p.y).into(),
                size: PhysicalSize::new(p.w.max(1) as u32, p.h.max(1) as u32).into(),
            });
            if p.id != 0 && p.id != start::ID {
                zoom::shown(app, &v);
            }
            let _ = v.show();
            if p.id == 0 {
                // Beside a page it is a small window with round corners; as the vault it fills
                // the page's place.
                let small = with(app, |i| {
                    let asks = cfg!(target_os = "macos") && i.panel.as_deref() == Some("passkey");
                    i.showing && (asks || i.panel.as_deref() == Some("site"))
                });
                let r = (12.0 * main.scale_factor().unwrap_or(1.0)).round() as i32;
                stack::raise(&v, small.then_some([p.w, p.h, r]));
            } else if with(app, |i| i.lies_new(p)) {
                // Over the whole screen it has no corners.
                let round = with(app, |i| i.full.is_none());
                let r = (10.0 * main.scale_factor().unwrap_or(1.0)).round() as i32;
                stack::raise(&v, round.then_some([p.w, p.h, r]));
                with(app, |i| (i.raised, i.stacked) = (Some(*p), None));
            }
        }
    }
    zoom::vault_sized(app);
    // Only now, so that nothing is empty in between.
    for id in hide {
        // An agent goes on with it out of sight.
        if with(app, |i| i.at_work.contains_key(&id)) {
            continue;
        }
        if let Some(v) = view(id) {
            let _ = v.hide();
        }
    }
    let new = (on_top, own);
    // The page over them is the shown one's to order.
    if app.in_front()
        && with(app, |i| {
            i.stacked.as_ref() != Some(&new)
                || (i.visible.contains(&0) && (panel_here || elsewhere.is_none()))
        })
    {
        if let Some(page) = window::page(app) {
            stack::set(&page, new.0, new.1.clone());
            #[cfg(target_os = "macos")]
            {
                let card = with(app, |i| {
                    let looks = (i.book.peek.as_ref()).is_some_and(|p| i.visible.contains(&p.id));
                    let small = matches!(i.panel.as_deref(), Some("site" | "passkey"));
                    looks || (small && i.visible.contains(&0))
                });
                stack::cut(&page, new.1.clone().filter(|_| new.0 && card));
            }
        }
        with(app, |i| i.stacked = Some(new));
    }
    agent::lie_below(app);
    #[cfg(target_os = "macos")]
    mac::extend::shown(app);
}

// ---- what the page asks -----------------------------------------------------------------------------

/// What comes with a question of the page's. Which of it depends on the question.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Args {
    id: Option<u32>,
    text: Option<String>,
    on: Option<bool>,
    before: Option<u32>,
    group: Option<u32>,
    at: Option<usize>,
    colour: Option<u8>,
    sizes: Vec<f64>,
    panes: Vec<Pane>,
    /// Left, top, right and bottom of each part the app's page keeps for itself.
    own: Option<Vec<Area>>,
    height: Option<f64>,
    back: bool,
    /// What to do with the bookmarks (`passwords::edit_marks`).
    mark: Value,
    /// The chat of a tab or its group.
    chat: Option<String>,
    project: Option<String>,
    /// What a site asks for (`sites.rs`).
    kind: Option<String>,
    /// A menu's number, and what of the engine's was chosen in it (`menu`).
    no: u32,
    command: Option<i32>,
    /// What an agent wants done (`agent::run`), or about ads and trackers (`shield::run`).
    call: Value,
}

impl Inner {
    /// Is it the page that is looked at, somewhere else than it was last put above the others?
    fn lies_new(&self, p: &Pane) -> bool {
        let its = self.book.peek.as_ref().is_some_and(|t| t.id == p.id);
        its && (self.raised != Some(*p) || self.stacked.is_none())
    }
}

impl Args {
    /// Where it says to go. `kind` "search": those words are looked for, whatever they look like.
    fn asked(&self, app: &Space) -> Option<Url> {
        let text = self.text.as_deref()?;
        match self.kind.as_deref() {
            Some("search") => search::search(app, text),
            _ => search::address(app, text).map(|u| clean::clean(&u)),
        }
    }
}

/// The Promptly apps with an address of their own; the rest are Item Store apps.
const OWN_PLACE: &[&str] = &[
    "rooms", "mail", "calendar", "notes", "files", "photos", "porch", "maps", "study",
];

/// What one of the app's pages asks. Some of it is about the window that page is in, whichever
/// side that has.
pub async fn asked(page: &Webview, op: &str, a: Args) -> Result<Value, String> {
    let app = &asked_by(page)?;
    match op {
        "win" => {
            let w = page.window();
            let _ = match a.text.as_deref() {
                Some("drag") => w.start_dragging(),
                Some("min") => w.minimize(),
                Some("max") if w.is_maximized().unwrap_or(false) => w.unmaximize(),
                Some("max") => w.maximize(),
                Some("close") => w.close(),
                _ => Ok(()),
            };
            return Ok(Value::Null);
        }
        "strip" if !app.is_private() => {
            if let Some(h) = a.height.filter(|h| (20.0..=140.0).contains(h)) {
                crate::promptly::set_strip(app, page.label(), h);
            }
            return Ok(Value::Null);
        }
        _ => {}
    }
    if page.label() != app.window_name() {
        match op {
            "lay" | "theme" | "start" => return Ok(Value::Null),
            "hide" => return Ok(seen_from(app, page, state(app))),
            "show" => apart::front(app, Side::Browser),
            _ => {}
        }
    }
    Ok(seen_from(app, page, run(app, op, a).await?))
}

async fn run(app: &Space, op: &str, a: Args) -> Result<Value, String> {
    const NONE: &str = "There is no such tab.";
    if app.is_private() && !private::may_ask(op) {
        return Err("That is not there in a private window.".into());
    }
    if op.starts_with("profile") {
        return profiles::run(app, op, &a).await;
    }
    let app = &profiles::at_home(app, op, &a).await?;
    let which = a.id.or_else(|| with(app, |i| i.book.active));
    let view = which.and_then(|id| app.get_webview(&label(id)));
    // What changes the tabs and nothing else.
    let edit = |f: &mut dyn FnMut(&mut Book)| {
        with(app, |i| f(&mut i.book));
        save(app);
        tell(app);
    };
    match op {
        "state" => {}
        "show" => come_forward(app).await?,
        "private" => {
            let made = private::open(app, a.back).await?;
            // A link that was opened there.
            if let (Some(url), Some(id)) = (a.asked(app), with(&made, |i| i.book.active)) {
                load_in(&made, id, url).await?;
            }
            return Ok(Value::Null);
        }
        "hide" => put_away(app),
        "theme" => {
            with(app, |i| i.dark = a.on);
            view::theme(app);
            return Ok(Value::Null);
        }
        "start" => {
            start::wanted(
                app,
                a.on == Some(true),
                a.text.as_deref().unwrap_or(""),
                &a.call,
            )
            .await;
            return Ok(Value::Null);
        }
        "lay" => {
            with(app, |i| (i.lay, i.own) = (a.panes, a.own));
            arrange(app);
            return Ok(Value::Null);
        }
        "new" => {
            let url = a.asked(app);
            if let Some(url) = &url {
                history::meant(app, url, a.on == Some(true));
            }
            // A link from a chat opens beside that chat's tabs.
            if let (Some(chat), Some(url)) = (a.chat.as_deref(), &url) {
                let id = with(app, |i| i.book.open_for(chat, url));
                save(app);
                select(app, id, true).await?;
                return Ok(Value::Null);
            }
            open_tab(app, url, !a.back).await?;
        }
        // A link, beside the page it is on.
        "beside" => {
            let url = a.asked(app).ok_or(NONE)?;
            if with(app, |i| i.book.shown().len()) >= tabs::MOST_IN_A_SPLIT {
                return Err("Three pages side by side is the most.".into());
            }
            let id = open_tab(app, Some(url), false).await?;
            edit(&mut |b| {
                b.split(id, usize::MAX);
            });
            select(app, id, true).await?;
        }
        // A link, looked at over the page it is on; then a tab after all, or gone again.
        "peek" => peek::begin(app, a.asked(app).ok_or(NONE)?).await?,
        "peek-keep" => peek::keep(app),
        "peek-end" => peek::end(app, true),
        // What plays out of sight: `turn` it on or off, the `next` one, or put it `away`.
        "playing" => return playing::run(app, a.text.as_deref().unwrap_or("")).await,
        // The page in another language, by its name and its short one; `on` false: as it was.
        "turn" => match a.on {
            Some(false) => turn::back(app, which.ok_or(NONE)?).await,
            _ => {
                let to = a.text.as_deref().ok_or("Which language?")?;
                turn::begin(app, which.ok_or(NONE)?, to, a.kind.as_deref().unwrap_or(""))?;
            }
        },
        // One of the Promptly apps: the tab that has it, or a new one.
        "app" => {
            let name = a.text.filter(|n| n.chars().all(|c| c.is_ascii_lowercase()));
            let (Some((home, _)), Some(name)) = (crate::promptly::at_home(app), name) else {
                return Err("Choose your Promptly server first, on the Promptly side.".into());
            };
            // Some have a place of their own on the server, the others are opened by name.
            let path = match OWN_PLACE.contains(&name.as_str()) {
                true => format!("/{name}/"),
                false => format!("/app/open/{name}"),
            };
            let url = home.join(&path).map_err(|_| NONE)?;
            let (had, here) = with(app, |i| {
                let same = |t: &&Tab| t.app.as_deref() == Some(&name);
                let shown = i.book.shown();
                let had = i.book.tabs.iter().filter(same).map(|t| t.id);
                // In a split it comes where the person is, unless it is one of the pages there.
                let split = shown.len() > 1;
                let had = had.clone().find(|id| shown.contains(id) || !split);
                let here = i.book.active.and_then(|a| i.book.get(a));
                (
                    had,
                    here.filter(|t| split || t.url.is_empty()).map(|t| t.id),
                )
            });
            match (had.filter(|_| !a.back), here.filter(|_| !a.back)) {
                (Some(id), _) => select(app, id, true).await?,
                (None, Some(id)) => {
                    let id = load_in(app, id, url).await?;
                    change(app, id, |t| t.app = Some(name));
                }
                (None, None) => {
                    let id = open_tab(app, Some(url), !a.back).await?;
                    change(app, id, |t| t.app = Some(name));
                }
            }
        }
        "select" => select(app, which.ok_or(NONE)?, true).await?,
        "close" => {
            let id = which.ok_or(NONE)?;
            // A pinned one only leaves the split it is in: it stays pinned, and loaded.
            // `on`: really, and no longer pinned.
            let stays = with(app, |i| {
                i.book.get(id).is_some_and(|t| t.pinned) && i.book.split_of(id).is_some()
            });
            if stays && a.on != Some(true) {
                with(app, |i| i.book.step_out(id));
                if let Some(front) = with(app, |i| i.book.active) {
                    select(app, front, true).await?;
                }
            } else {
                close_tab(app, id).await?;
            }
        }
        "close-others" => {
            let keep = which.ok_or(NONE)?;
            let others: Vec<u32> = with(app, |i| {
                i.book
                    .tabs
                    .iter()
                    .filter(|t| t.id != keep && !t.pinned)
                    .map(|t| t.id)
                    .collect()
            });
            select(app, keep, true).await?;
            for id in others {
                close_tab(app, id).await?;
            }
        }
        // Closes what is there twice and puts a site's loose tabs in a group. Says how many of each.
        "tidy" => {
            let (before, spare) = with(app, |i| {
                let at_work = &i.at_work;
                let keep =
                    |t: &Tab| t.sound || t.calling || t.by_agent || at_work.contains_key(&t.id);
                (i.book.clone(), i.book.spare(keep))
            });
            for id in &spare {
                close_tab(app, *id).await?;
            }
            let (closed, mut groups) = (spare.len(), 0);
            edit(&mut |b| groups = b.by_site());
            with(app, |i| i.untidy = Some((before.clone(), spare.clone())));
            return Ok(json!({ "closed": closed, "groups": groups }));
        }
        "untidy" => {
            if let Some((before, closed)) = with(app, |i| i.untidy.take()) {
                edit(&mut |b| b.put_back(before.clone(), &closed));
                arrange(app);
            }
        }
        "reopen" => {
            if let Some(id) = with(app, |i| i.book.reopen()) {
                select(app, id, true).await?;
            }
        }
        "go" => {
            let (Some(id), Some(url)) = (which, a.asked(app)) else {
                return Ok(Value::Null);
            };
            history::meant(app, &url, a.on == Some(true));
            peek::end(app, false);
            load_in(app, id, url).await?;
        }
        // A pinned tab goes back to where it was pinned.
        "home" => {
            let home = which.and_then(|id| with(app, |i| i.book.get(id)?.home.clone()));
            if let (Some(v), Some(url)) = (view, home.and_then(|h| Url::parse(&h).ok())) {
                let _ = v.navigate(url);
            }
        }
        // With the middle button: that page in a tab of its own, and this one stays.
        "back" | "forward" | "reload" if a.back => {
            let step = match op {
                "back" => -1,
                "forward" => 1,
                _ => 0,
            };
            let held =
                which.and_then(|id| with(app, |i| Some(i.book.get(id)?.trouble.as_ref()?.held)));
            let url = match view {
                _ if step == 0 => {
                    which.and_then(|id| with(app, |i| Url::parse(&i.book.get(id)?.url).ok()))
                }
                // The page before the one that did not come is the one still there.
                Some(v) if step < 0 && held == Some(true) => v.url().ok(),
                Some(v) => view::cdp(&v, "Page.getNavigationHistory", json!({}))
                    .await
                    .and_then(|h| stepped(&h, step)),
                None => None,
            };
            if let Some(url) = url {
                open_tab(app, Some(url), false).await?;
            }
        }
        "back" | "forward" => {
            // The page before the one that did not come is still there.
            if op == "back" && which.is_some_and(|id| trouble::left(app, id)) {
            } else if let Some(v) = view {
                let _ = v.eval(format!("history.{op}()"));
            }
        }
        "reload" => {
            once_more(app, which).await?;
        }
        "stop" => {
            if let Some(v) = view {
                let _ = v.eval("window.stop()");
            }
        }
        // Which menu was open on a page, and what was chosen in it.
        "menu" => {
            if a.command.is_some() {
                focus(app, which.ok_or(NONE)?);
            }
            menu::chosen(app, a.no, a.command);
            return Ok(Value::Null);
        }
        // `on`: larger, or smaller; without it, 100%.
        "zoom" => crate::sizes::change(app, Side::Browser, a.on),
        "find" => {
            let step = match (a.text, a.on) {
                (Some(words), _) => find::Step::Look(crate::checks::clamp_text(&words, 500)),
                (None, Some(true)) => find::Step::Next,
                (None, Some(false)) => find::Step::Previous,
                (None, None) => find::Step::End,
            };
            find::run(app, which.ok_or(NONE)?, step)?;
            return Ok(Value::Null);
        }
        // A site whose certificate does not hold: go on, or no longer.
        "trust" => trouble::trust(app, which.ok_or(NONE)?, a.on == Some(true))?,
        // What the site in a tab keeps on this computer.
        "site-clear" => {
            let id = which.ok_or(NONE)?;
            let url = with(app, |i| i.book.get(id).map(|t| t.url.clone())).ok_or(NONE)?;
            let url = Url::parse(&url).map_err(|_| NONE)?;
            if view::is_promptly(app, &url) {
                return Err("That would sign you out of your Promptly.".into());
            }
            let v = view.ok_or(NONE)?;
            let origin = url.origin().ascii_serialization();
            cdp(
                &v,
                "Storage.clearDataForOrigin",
                json!({ "origin": origin, "storageTypes": "all" }),
            )
            .await
            .ok_or("The browser could not clear that.")?;
            let _ = v.reload();
        }
        "print" => {
            if let Some(v) = view {
                #[cfg(target_os = "macos")]
                mac::native(&v, |view, _| mac::tab::print(view));
                #[cfg(windows)]
                let _ = v.eval("window.print()");
            }
        }
        "focus" => {
            if let Some(id) = which {
                focus(app, id);
            }
        }
        "mute" => {
            let on = a.on.unwrap_or(true);
            if let Some(v) = view {
                view::mute(&v, on);
            }
            change(app, which.ok_or(NONE)?, |t| t.muted = on);
        }
        "sleep" => rest(app, which.ok_or(NONE)?).await,
        "pin" => {
            let (id, on) = (which.ok_or(NONE)?, a.on.unwrap_or(true));
            edit(&mut |b| b.pin(id, on));
            // A pinned tab is always there.
            if on {
                make(app, id).await?;
            }
        }
        "place" => {
            let id = which.ok_or(NONE)?;
            // `on`: with the pages it is split with.
            edit(&mut |b| match a.on {
                Some(true) => b.place_split(id, a.before, a.group),
                _ => b.place(id, a.before, a.group),
            });
        }
        "group" => {
            let id = which.ok_or(NONE)?;
            let mut made = None;
            edit(&mut |b| made = b.group(id, a.group));
            return Ok(json!(made));
        }
        "group-set" => {
            edit(&mut |b| {
                if let Some(g) = b.groups.iter_mut().find(|g| Some(g.id) == a.group) {
                    if let Some(name) = &a.text {
                        g.name = crate::checks::clamp_text(name.trim(), 40);
                    }
                    g.colour = a.colour.filter(|c| (1..=6).contains(c)).unwrap_or(g.colour);
                    g.open = a.on.unwrap_or(g.open);
                }
            });
        }
        "ungroup" => {
            if let Some(g) = a.group {
                edit(&mut |b| b.ungroup(g));
            }
        }
        "group-place" => {
            if let Some(g) = a.group {
                edit(&mut |b| b.place_group(g, a.before));
            }
        }
        "group-close" => {
            let ids: Vec<u32> = with(app, |i| {
                let of = |t: &&Tab| a.group.is_some() && t.group == a.group;
                i.book.tabs.iter().filter(of).map(|t| t.id).collect()
            });
            if let Some(g) = a.group {
                with(app, |i| i.book.keep(g));
            }
            for id in ids {
                close_tab(app, id).await?;
            }
        }
        // The chat beside a tab: `chat` empty takes it away.
        "chat" => {
            let id = which.ok_or(NONE)?;
            let chat = a.chat.filter(|c| !c.is_empty());
            if let Some(chat) = &chat {
                profiles::chat_is_of(app, chat);
            }
            edit(&mut |b| b.set_chat(id, chat.clone()));
        }
        "tie" => {
            let group = a.group.ok_or("There is no such group.")?;
            let to = a.project.clone().zip(a.chat.clone());
            edit(&mut |b| b.tie(group, to.clone(), a.text.clone()));
        }
        "project" => {
            let (Some(project), Some(chat)) = (&a.project, &a.chat) else {
                return Err("There is no such project.".into());
            };
            let name = a.text.as_deref().unwrap_or("");
            if let Some(id) = with(app, |i| i.book.open_project(project, chat, name)) {
                select(app, id, true).await?;
            }
        }
        "sync" => return sync::run(app, &a.call).await,
        // Kept in the person's Promptly, or looked up there.
        "keep" => return keep::run(app, a.id, &a.call).await,
        "import" => return import::run(app, &a.call).await,
        "agent" => {
            let chat = a.chat.as_deref().ok_or("Which chat?")?;
            return agent::run(app, chat, &a.call).await;
        }
        "split" => {
            let id = which.ok_or(NONE)?;
            if !with(app, |i| i.book.fits(id)) {
                return Err("Only tabs of the same group go side by side.".into());
            }
            let done = with(app, |i| i.book.split(id, a.at.unwrap_or(usize::MAX)));
            if !done {
                return Err("Three pages side by side is the most.".into());
            }
            select(app, id, true).await?;
        }
        "unsplit" => {
            let id = which.ok_or(NONE)?;
            edit(&mut |b| match a.on {
                Some(true) => b.take_apart(id),
                _ => b.unsplit(id),
            });
        }
        "sizes" => edit(&mut |b| b.resize(&a.sizes)),
        "picture" => {
            // What the page looks like now, to move about while the real one waits.
            let Some(v) = view else {
                return Ok(Value::Null);
            };
            let shot = cdp(
                &v,
                "Page.captureScreenshot",
                json!({ "format": "jpeg", "quality": 80, "optimizeForSpeed": true }),
            )
            .await;
            return Ok(shot
                .and_then(|s| {
                    Some(json!(format!(
                        "data:image/jpeg;base64,{}",
                        s["data"].as_str()?
                    )))
                })
                .unwrap_or_default());
        }
        "icons" => {
            // The page asks as soon as the side shows, which can be before they were read.
            read_files(app);
            return Ok(with(app, |i| json!(i.icons)));
        }
        "download-show" | "download-open" => {
            let path = with(app, |i| {
                let d = i.downloads.iter().find(|d| Some(d.id) == a.id)?;
                (d.done == Some(true)).then(|| d.path.clone())
            });
            let Some(path) = path.filter(|p| p.exists()) else {
                return Err("That file is not there any more.".into());
            };
            let done = if op == "download-show" {
                let how = match cfg!(windows) {
                    true => ("explorer.exe", "/select,"),
                    false => ("open", "-R"),
                };
                std::process::Command::new(how.0)
                    .arg(how.1)
                    .arg(&path)
                    .spawn()
                    .map(|_| ())
            } else {
                open::that_detached(&path)
            };
            done.map_err(|_| "Your computer could not open it.")?;
        }
        "downloads-clear" => {
            with(app, |i| i.downloads.retain(|d| d.done.is_none()));
            tell(app);
        }
        "panel" => passwords::toggle(app, a.text.as_deref()),
        // When the vault locks itself: asked, or chosen when `text` says so.
        "vault-lock" => return passwords::lock_choice(app, a.text.as_deref(), a.on).await,
        "vault-lock-now" => return passwords::lock_now(app).await,
        "shield" => return shield::run(app, a.id, &a.call).await,
        "sites" => return Ok(sites::state(app).await),
        // Whether sites can ask for something, or what one of them hears.
        "sites-ask" => {
            sites::may_ask(app, a.kind.as_deref().unwrap_or(""), a.on == Some(true))?;
            sync::touched(app);
            return Ok(sites::state(app).await);
        }
        "sites-answer" => {
            let (site, kind) = (a.text.unwrap_or_default(), a.kind.unwrap_or_default());
            sites::answer(app, &site, &kind, a.on).await?;
            sync::touched(app);
            return Ok(sites::state(app).await);
        }
        // Is it the computer's browser? `on`: opens Windows' settings, where that is chosen; a Mac asks.
        "default" => {
            if a.on == Some(true) {
                crate::links::choose().await?;
            }
            return Ok(json!(crate::links::is_default()));
        }
        // Where words are looked for, and with `text` somewhere else from now on.
        "search" => {
            if let Some(what) = &a.text {
                search::choose(app, what)?;
                sync::touched(app);
            }
            return Ok(search::state(app));
        }
        "history" => return history::run(app, &a.call).await,
        "bookmarks" => return passwords::bookmarks(app).await,
        "bookmark" => return passwords::bookmark(app).await,
        "mark" => return passwords::edit_marks(app, &a.mark).await,
        _ => return Err("The browser does not know how to do that.".into()),
    }
    Ok(state(app))
}

/// The browser side is shown.
async fn come_forward(app: &Space) -> Result<(), String> {
    let had = together(app) && crate::promptly::vault_at(app).is_some();
    if !apart::is_out(app, Side::Browser) {
        crate::promptly::show(app, false);
    }
    with(app, |i| {
        i.showing = true;
        // The vault stays with Promptly, where it was opened.
        if had {
            i.panel = None;
        }
    });
    if had {
        vault_look(app).await;
    }
    crate::sizes::pages(app);
    tell(app);
    start(app).await
}

/// Is a private window open?
pub fn any_private(app: &AppHandle) -> bool {
    private::any(app)
}

pub fn close_private(app: &AppHandle) {
    private::close_all(app);
}

/// The app has started: what the last run left to be deleted goes. Nothing waits for it.
pub fn sweep(app: &AppHandle) {
    borrow::follow(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        private::sweep(&app).await;
        profiles::sweep(&app).await;
    });
}

// ---- the vault over Promptly's page ------------------------------------------------------------------

/// Somebody signed out of Promptly: the vault does not stay open for whoever is next.
pub async fn signed_out(app: &AppHandle) {
    sync::signed_out(app);
    crate::promptly::there::forget(app);
    for app in &space::all(app) {
        if with(app, |i| i.extension.is_some()) {
            if let Err(e) = passwords::lock_now(app).await {
                tracing::warn!("the vault could not be locked at sign-out: {e}");
            }
        }
    }
}

/// Asks Promptly's page who is signed in. Somebody else than last time: the vault locks, and its
/// page starts again, where it sees that it is another account's.
pub async fn whose_vault(app: &AppHandle) {
    let (nothing, space) = (json!({}), front(app));
    let ask = keep::ask(&space, "whoami", &nothing);
    let Ok(Ok(who)) = tokio::time::timeout(Duration::from_secs(4), ask).await else {
        return;
    };
    let Some(id) = who["id"].as_str().map(str::to_owned) else {
        return;
    };
    let before = lock(&app.state::<Shell>().web.person).replace(id.clone());
    if before.is_some_and(|b| b != id) {
        for space in &space::all(app) {
            with(space, |i| i.look_again = true);
        }
        signed_out(app).await;
    }
}

/// Promptly's page has said where the vault lies over it, or that it does not. `opened`: it was
/// not there before; `at`: on which of its screens it opens.
pub async fn vault_moved(app: &AppHandle, opened: bool, at: Option<&str>) -> Result<(), String> {
    let app = &front(app);
    if crate::promptly::vault_at(app).is_none() {
        arrange(app);
        return Ok(());
    }
    start_vault(app).await?;
    vault_look(app).await;
    if opened {
        passwords::over_promptly(app, at);
        if with(app, |i| std::mem::replace(&mut i.look_again, false)) {
            if let Some(v) = app.panel() {
                let _ = v.eval("location.reload()");
            }
        }
    }
    arrange(app);
    start_bridge(app).await;
    Ok(())
}

/// Over Promptly's page it is as light or dark as that; elsewhere, as the app.
#[cfg(target_os = "macos")]
async fn vault_look(app: &Space) {
    let dark = crate::promptly::vault_dark(app).or_else(|| with(app, |i| i.dark));
    if let (Some(v), Some(dark)) = (app.panel(), dark) {
        view::look(&v, dark);
    }
}

/// See above.
#[cfg(windows)]
async fn vault_look(app: &Space) {
    let features = match crate::promptly::vault_dark(app) {
        Some(dark) => json!([
            { "name": "prefers-color-scheme", "value": if dark { "dark" } else { "light" } }
        ]),
        None => json!([]),
    };
    if let Some(v) = app.panel() {
        cdp(
            &v,
            "Emulation.setEmulatedMedia",
            json!({ "features": features }),
        )
        .await;
    }
}

/// Promptly is shown again, with the vault still open there.
pub fn vault_back(app: &AppHandle) -> Option<Webview> {
    let app = &front(app);
    let at = app.clone();
    tauri::async_runtime::spawn(async move { vault_look(&at).await });
    passwords::over_promptly(app, None);
    app.panel()
}

/// The app closes.
pub async fn end(app: &AppHandle) {
    history::end(space::all(app)).await;
    private::ended(app).await;
}

/// Another side is shown.
pub fn hide(app: &AppHandle) {
    put_away(&front(app));
}

fn put_away(app: &Space) {
    if with(app, |i| std::mem::replace(&mut i.showing, false)) {
        arrange(app);
        tell(app);
    }
}

fn focus(app: &Space, id: u32) {
    // One out of sight does not take the keyboard.
    if !app.in_front() {
        return;
    }
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = v.set_focus();
    }
}

/// Its tabs and icons, as they are on disk. Once.
fn read_files(app: &Space) {
    if with(app, |i| i.read) {
        return;
    }
    let book = load::<Book>(app, "tabs.json");
    trouble::ready(app);
    // Until 0.12 each site had a size of its own. Nobody reads that any more, and it names sites.
    if let Some(at) = dir(app) {
        let _ = std::fs::remove_file(at.join("zoom.json"));
    }
    let icons = load(app, "site-icons.json").or_else(|| load(app, "icons.json").map(old_icons));
    with(app, |i| {
        if std::mem::replace(&mut i.read, true) {
            return;
        }
        i.book = book.unwrap_or_default().mend();
        i.book.next = i.book.next.max(app.before_first_tab());
        i.icons = icons.unwrap_or_default();
    });
}

/// The first time the side is shown: the extension, then the tabs from last time.
async fn start(app: &Space) -> Result<(), String> {
    let one = app.one().making.lock().await;
    if with(app, |i| std::mem::replace(&mut i.started, true)) {
        drop(one);
        arrange(app);
        return wake(app).await;
    }
    // Before anything slow, so that the person sees their tabs at once.
    read_files(app);
    with(app, |i| {
        if i.book.tabs.is_empty() {
            i.book.open(None, true);
        }
    });
    tell(app);
    start_vault(app).await?;
    let (first, pinned) = with(app, |i| {
        let pinned: Vec<u32> = i
            .book
            .tabs
            .iter()
            .filter(|t| t.pinned)
            .map(|t| t.id)
            .collect();
        (i.book.shown(), pinned)
    });
    // WebKit forgets its extensions with every start. That takes half a second, and the first
    // pages would else be loaded twice.
    #[cfg(target_os = "macos")]
    shield::start_soon(app).await;
    for id in first {
        make_locked(app, id).await?;
    }
    drop(one);
    arrange(app);
    tell(app);
    #[cfg(windows)]
    shield::start(app);
    start_bridge(app).await;
    sync::start(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for id in pinned {
            let _ = make(&app, id).await;
        }
        tell(&app);
        while !with(&app, |i| i.gone) {
            tokio::time::sleep(Duration::from_secs(30)).await;
            alive::check(&app).await;
            agent::tidy(&app);
            save_memory(&app).await;
        }
    });
    Ok(())
}

/// Shown again: what was taken out of memory meanwhile, and is to be seen now.
async fn wake(app: &Space) -> Result<(), String> {
    let gone = with(app, |i| {
        let shown = i.book.shown();
        let rests = |id: &u32| {
            (i.book.get(*id)).is_some_and(|t| t.life == Life::Resting && !t.url.is_empty())
        };
        (shown.iter().any(rests)).then_some(shown)
    });
    if let Some(shown) = gone {
        for id in shown {
            make(app, id).await?;
        }
        arrange(app);
        tell(app);
    }
    if !with(app, |i| i.panel_made && i.bridged) {
        start_vault(app).await?;
        start_bridge(app).await;
        sync::start(app);
        shield::start(app);
        tell(app);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move { profiles::wake_pinned(&app).await });
    Ok(())
}

/// Ends everything of it that is in memory. Its tabs stay in the list, and on disk.
fn close_views(app: &Space) {
    peek::end(app, false);
    let ids: Vec<u32> = with(app, |i| {
        for t in &mut i.book.tabs {
            t.life = Life::Resting;
            (t.back, t.forward, t.sound, t.loading, t.calling) =
                (false, false, false, false, false);
        }
        (i.panel_made, i.bridged, i.unlocked) = (false, false, false);
        i.linked = false;
        (i.extension, i.stacked, i.panel, i.asking) = (None, None, None, None);
        i.badges.clear();
        i.book.tabs.iter().map(|t| t.id).collect()
    });
    for id in ids {
        drop_view(app, id);
    }
    for v in [app.panel(), app.bridge()].into_iter().flatten() {
        let _ = v.close();
    }
    with(app, |i| i.visible.clear());
    // It may have been the one that hears from the server.
    sync::start(app);
}

/// The web view of the extension's pages, and the extension in it. Before any tab: a page opened
/// earlier would not have it.
async fn start_vault(app: &Space) -> Result<(), String> {
    // The engine keeps what an extension keeps on disk, private or not, and shows none of its
    // pages there: a private window goes without (D166).
    if app.is_private() {
        view::theme(app);
        with(app, |i| (i.panel_made, i.bridged) = (true, true));
        return Ok(());
    }
    let _one = app.one().vault.lock().await;
    if with(app, |i| i.panel_made || i.gone) {
        return Ok(());
    }
    // On a Mac its pages are let in only once it is there.
    #[cfg(target_os = "macos")]
    let ext = passwords::load_extension(app).await;
    let at = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let blank = WebviewUrl::External("about:blank".parse().map_err(|_| "blank")?);
        let (own, closes) = (at.clone(), at.clone());
        let v = window::main(&at)
            .ok_or("no window")?
            .add_child(
                view::extension(&at, WebviewBuilder::new(at.name(PANEL), blank))
                    .zoom_hotkeys_enabled(cfg!(windows))
                    .on_new_window(move |url, f| view::new_window(&own, None, url, f))
                    .on_document_title_changed(move |_, title| {
                        // The extension's popup closed itself, as one in a toolbar does.
                        if title == "promptly:close" {
                            passwords::close(&closes);
                        }
                    }),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1.0, 1.0),
            )
            .map_err(|e| e.to_string())?;
        let _ = v.hide();
        alive::watch(&v);
        crate::sizes::vault(&at, &v);
        Ok::<_, String>(())
    })
    .await
    .map_err(|e| e.to_string())??;
    view::theme(app);
    #[cfg(windows)]
    let ext = passwords::load_extension(app).await;
    tracing::info!(loaded = ext.is_ok(), "the Passwords extension");
    if let Err(e) = &ext {
        tracing::warn!("the Passwords extension: {e}");
    }
    with(app, |i| {
        i.extension = ext.ok();
        i.panel_made = true;
        // It lies on top of the others now.
        i.stacked = None;
    });
    Ok(())
}

/// The extension's way to the app.
async fn start_bridge(app: &Space) {
    let _one = app.one().vault.lock().await;
    if with(app, |i| i.gone || std::mem::replace(&mut i.bridged, true)) {
        return;
    }
    if let Err(e) = bridge::start(app).await {
        tracing::warn!("the Passwords extension cannot reach the app: {e}");
    }
}

/// A notification about a tab was clicked. Its profile may not be the one that is shown.
pub fn show_tab(app: &AppHandle, id: u32) {
    let app = front(app);
    tauri::async_runtime::spawn(async move {
        if come_forward(&app).await.is_ok() {
            if let Ok(home) = profiles::of_tab(&app, id).await {
                let _ = select(&home, id, true).await;
            }
        }
    });
}

/// The page in front is loaded again, or printed, from the Mac's menus. False when it is not the
/// browser that is in front.
#[cfg(target_os = "macos")]
pub fn from_menu(app: &AppHandle, print: bool) -> bool {
    let front_most = |s: &Space| {
        app.get_window(&s.window_name())
            .is_some_and(|w| w.is_focused().unwrap_or(false))
    };
    let private = space::all(app)
        .into_iter()
        .find(|s| s.is_private() && front_most(s));
    let Some(app) = private
        .or_else(|| (crate::sizes::in_front(app) == Some(Side::Browser)).then(|| front(app)))
    else {
        return false;
    };
    let which = with(&app, |i| i.book.active);
    if !print {
        tauri::async_runtime::spawn(async move {
            let _ = once_more(&app, which).await;
        });
    } else if let Some(v) = which.and_then(|id| app.get_webview(&label(id))) {
        mac::native(&v, |view, _| mac::tab::print(view));
    }
    true
}

/// A link from another program, or the page the app was started with. An empty tab takes it.
pub fn open_link(app: &AppHandle, url: Url) {
    let url = clean::clean(&url);
    let app = front(app);
    tauri::async_runtime::spawn(async move {
        if let Err(e) = come_forward(&app).await {
            tracing::warn!("the browser could not come forward for a link: {e}");
        }
        let empty = with(&app, |i| {
            let t = i.book.active.and_then(|a| i.book.get(a));
            t.filter(|t| t.url.is_empty()).map(|t| t.id)
        });
        let done = match empty {
            Some(id) => load_in(&app, id, url).await,
            None => open_tab(&app, Some(url), true).await,
        };
        if let Err(e) = done {
            tracing::warn!("a link could not be opened: {e}");
        }
    });
}

/// The page that many steps from this one, in what `Page.getNavigationHistory` says.
fn stepped(history: &Value, step: i64) -> Option<Url> {
    let at = usize::try_from(history["currentIndex"].as_i64()? + step).ok()?;
    let url = Url::parse(history["entries"][at]["url"].as_str()?).ok()?;
    matches!(url.scheme(), "http" | "https").then_some(url)
}

async fn open_tab(app: &Space, url: Option<Url>, front: bool) -> Result<u32, String> {
    if let Some(url) = &url {
        history::meant(app, url, false);
    }
    // A site's address in the vault was clicked, over there.
    if front && !app.is_private() && crate::promptly::vault_at(app).is_some() {
        if together(app) {
            Box::pin(come_forward(app)).await?;
        } else if !window::main(app).is_some_and(|w| w.is_focused().unwrap_or(false)) {
            apart::front(app, Side::Browser);
        }
    }
    let id = with(app, |i| i.book.open(url.as_ref(), front));
    save(app);
    if front {
        peek::end(app, false);
        passwords::close(app);
    }
    tell(app);
    make(app, id).await?;
    arrange(app);
    if front && url.is_some() {
        focus(app, id);
    } else if front {
        // A new tab is drawn by the app's page, which has the box to type in.
        if let Some(page) = window::page(app) {
            let _ = page.set_focus();
        }
    }
    Ok(id)
}

/// Goes to an address in a tab, and says which tab that is: a pinned one stays on its own site,
/// so there another tab opens, in its place when it is one of the pages side by side.
async fn load_in(app: &Space, id: u32, url: Url) -> Result<u32, String> {
    let away = with(app, |i| {
        i.book.get(id).is_some_and(|t| {
            let home = t.home.as_deref().unwrap_or("");
            t.pinned && tabs::leaves_pin(home, home, &url, true, false)
        })
    });
    if away {
        let new = open_tab(app, Some(url), true).await?;
        if with(app, |i| i.book.split_of(id).is_some()) {
            with(app, |i| i.book.stand_in(id, new));
            select(app, new, true).await?;
        }
        return Ok(new);
    }
    // The Promptly apps and the rest of the web are in profiles of their own, and a web view
    // cannot change its profile.
    let was = with(app, |i| Url::parse(&i.book.get(id)?.url).ok());
    let moves = was.is_some_and(|w| view::is_promptly(app, &w) != view::is_promptly(app, &url));
    let view = app.get_webview(&label(id)).filter(|_| !moves);
    if moves {
        drop_view(app, id);
    }
    change(app, id, |t| {
        t.url = url.to_string();
        t.app = None;
        if moves {
            t.life = Life::Resting;
            (t.back, t.forward, t.scroll) = (false, false, 0.0);
        }
    });
    match view {
        Some(v) => {
            let _ = v.navigate(url);
        }
        None => make(app, id).await?,
    }
    arrange(app);
    focus(app, id);
    Ok(id)
}

/// Brings a tab to the front. `take`: the keyboard goes to its page too.
async fn select(app: &Space, id: u32, take: bool) -> Result<(), String> {
    if !with(app, |i| i.book.select(id)) {
        return Ok(());
    }
    peek::end(app, false);
    save(app);
    passwords::close(app);
    tell(app);
    for id in with(app, |i| i.book.shown()) {
        make(app, id).await?;
    }
    tell(app);
    arrange(app);
    if take {
        focus(app, id);
    }
    Ok(())
}

async fn close_tab(app: &Space, id: u32) -> Result<(), String> {
    if with(app, |i| i.book.peek.as_ref().is_some_and(|p| p.id == id)) {
        peek::end(app, true);
        return Ok(());
    }
    let (was, next) = with(app, |i| {
        let was = i.book.active;
        i.book.close(id);
        if i.full == Some(id) {
            i.full = None;
        }
        (was, i.book.active)
    });
    save(app);
    match next {
        Some(next) if was != Some(next) => select(app, next, true).await?,
        Some(_) => tell(app),
        None => {
            open_tab(app, None, true).await?;
        }
    }
    // Last, so that the next page is there before this one goes.
    drop_view(app, id);
    Ok(())
}

/// The tab's page, loaded again.
async fn once_more(app: &Space, which: Option<u32>) -> Result<(), String> {
    let view = which.and_then(|id| app.get_webview(&label(id)));
    let again = which.and_then(|id| trouble::again(app, id));
    // Its engine ended, and it was not made again by itself.
    if let (None, Some(id)) = (&view, which) {
        make(app, id).await?;
        arrange(app);
        change(app, id, |t| t.trouble = None);
    }
    if let Some(v) = view {
        let _ = match again {
            Some(url) => v.navigate(url),
            None => v.reload(),
        };
    }
    Ok(())
}

fn drop_view(app: &Space, id: u32) {
    history::gone(app, id);
    #[cfg(target_os = "macos")]
    mac::extend::closed(app, id);
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = v.hide();
        let _ = v.close();
    }
    crate::sizes::begins(&label(id));
    with(app, |i| {
        i.visible.remove(&id);
        i.at_work.remove(&id);
        i.failed.remove(&id);
        i.going.remove(&id);
        i.tried.remove(&id);
        i.stopped.remove(&id);
        i.searched.remove(&id);
    });
    playing::over(app, id);
}

async fn make(app: &Space, id: u32) -> Result<(), String> {
    // A profile that was put to rest, and an agent goes on in it.
    if with(app, |i| i.started && !i.panel_made) {
        start_vault(app).await?;
        let app = app.clone();
        tauri::async_runtime::spawn(async move { start_bridge(&app).await });
    }
    let _one = app.one().making.lock().await;
    make_locked(app, id).await
}

async fn make_locked(app: &Space, id: u32) -> Result<(), String> {
    let what = with(app, |i| {
        if i.gone {
            return None;
        }
        let t = i.book.get_mut(id)?;
        // A new tab is drawn by the app's page until it goes somewhere.
        let url = Url::parse(&t.url).ok()?;
        let first = std::mem::take(&mut t.unopened);
        (t.life == Life::Resting).then_some((url, t.scroll, t.muted, first))
    });
    let Some((url, scroll, muted, first)) = what else {
        return Ok(());
    };
    // What another device sent is a visit now, and not when it came.
    if first {
        history::meant(app, &url, false);
    }
    let at = app.clone();
    tauri::async_runtime::spawn_blocking(move || view::add(&at, id, url, scroll))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            tracing::warn!("a tab could not be opened: {e}");
            "The tab could not be opened.".to_owned()
        })?;
    if let Some(v) = app.get_webview(&label(id)).filter(|_| muted) {
        view::mute(&v, true);
    }
    with(app, |i| {
        // A new web view is put on top of the others.
        i.stacked = None;
        let at = now();
        if let Some(t) = i.book.get_mut(id) {
            (t.life, t.scroll, t.seen) = (Life::Live, 0.0, at);
        }
    });
    Ok(())
}

// ---- memory ---------------------------------------------------------------------------------------------

/// Is something half done on the page, and how far down is it read?
const LOOK: &str = "(() => { const typed = [...document.querySelectorAll('input,textarea')].some((e) => e.type === 'checkbox' || e.type === 'radio' ? e.checked !== e.defaultChecked : e.type !== 'hidden' && e.value !== e.defaultValue && e.value !== ''); const writes = [...document.querySelectorAll('[contenteditable=\"true\"],[contenteditable=\"\"]')].some((e) => e.textContent.trim()); const plays = [...document.querySelectorAll('video,audio')].some((e) => !e.paused && !e.ended); return { busy: typed || writes || plays, y: scrollY }; })()";

/// For trying it out in a debug build: a second counts as this many.
fn hurry() -> u64 {
    let set = cfg!(debug_assertions).then(|| std::env::var("PP_WEB_HURRY").ok());
    set.flatten().and_then(|n| n.parse().ok()).unwrap_or(1)
}

/// Pauses the tabs nobody has looked at for a while, and later takes them out of memory.
async fn save_memory(app: &Space) {
    start::save_memory(app);
    let at = now();
    let rest_after = if memory_used() >= CROWDED {
        REST_AFTER_CROWDED
    } else {
        REST_AFTER
    };
    // A pinned tab is always there, in the profile that is shown.
    let shown = app.in_front();
    let old: Vec<(u32, Life, u64)> = with(app, |i| {
        // Going on without being looked at is what these are for.
        let busy = i.downloads.iter().any(|d| d.done.is_none());
        i.book
            .tabs
            .iter()
            .filter(|t| t.life != Life::Resting && !i.visible.contains(&t.id))
            .filter(|t| !i.at_work.contains_key(&t.id))
            .filter(|t| i.playing.as_ref().is_none_or(|p| p.id != t.id))
            .filter(|t| !(t.pinned && shown) && !t.sound && !t.calling && !t.loading && !busy)
            .map(|t| (t.id, t.life, at.saturating_sub(t.seen) * hurry()))
            .collect()
    });
    for (id, life, idle) in old {
        if idle >= rest_after {
            rest(app, id).await;
        } else if idle >= PAUSE_AFTER && life == Life::Live {
            if let Some(v) = app.get_webview(&label(id)) {
                view::pause(app, &v, id);
            }
        }
    }
    profiles::wind_down(app, rest_after);
}

/// Takes a tab out of memory, unless something on it would be lost. Its line stays.
async fn rest(app: &Space, id: u32) {
    let Some(v) = app.get_webview(&label(id)) else {
        return;
    };
    if with(app, |i| i.visible.contains(&id)) {
        return;
    }
    let look = cdp(
        &v,
        "Runtime.evaluate",
        json!({ "expression": LOOK, "returnByValue": true }),
    )
    .await;
    let Some(look) = look.and_then(|l| l.pointer("/result/value").cloned()) else {
        return;
    };
    if look["busy"] != json!(false) {
        // Asked again when it has been left alone as long once more.
        with(app, |i| {
            let at = now();
            if let Some(t) = i.book.get_mut(id) {
                t.seen = at;
            }
        });
        return;
    }
    // It may have been looked at while it was asked.
    if with(app, |i| i.visible.contains(&id)) {
        return;
    }
    change(app, id, |t| {
        t.life = Life::Resting;
        t.scroll = look["y"].as_f64().unwrap_or(0.0);
        (t.back, t.forward, t.sound, t.loading) = (false, false, false, false);
    });
    drop_view(app, id);
}

/// How much of the computer's memory is in use, in percent.
#[cfg(target_os = "macos")]
fn memory_used() -> u32 {
    extern "C" {
        fn sysctlbyname(
            name: *const std::ffi::c_char,
            old: *mut std::ffi::c_void,
            size: *mut usize,
            new: *mut std::ffi::c_void,
            more: usize,
        ) -> i32;
    }
    // How much is left as the system itself counts it: what it could take back at once is free.
    let (mut free, mut size) = (0u32, std::mem::size_of::<u32>());
    // SAFETY: fills in a number of the size it is told.
    let done = unsafe {
        sysctlbyname(
            c"kern.memorystatus_level".as_ptr(),
            (&raw mut free).cast(),
            &raw mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    match done {
        0 => 100u32.saturating_sub(free),
        _ => 0,
    }
}

/// See above.
#[cfg(windows)]
fn memory_used() -> u32 {
    use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut m = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: fills in a struct of the size it is told.
    match unsafe { GlobalMemoryStatusEx(&mut m) } {
        Ok(()) => m.dwMemoryLoad,
        Err(_) => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_before_and_the_one_after() {
        let of = |at: i64, step| {
            let pages = [
                "about:blank",
                "https://a.org/",
                "https://a.org/b#c",
                "https://b.org/",
            ];
            let entries: Vec<_> = pages.iter().map(|u| json!({ "url": u })).collect();
            stepped(&json!({ "currentIndex": at, "entries": entries }), step).map(String::from)
        };
        assert_eq!(of(3, -1).as_deref(), Some("https://a.org/b#c"));
        assert_eq!(of(2, 1).as_deref(), Some("https://b.org/"));
        // Nothing before the first or after the last, and an empty page is none.
        assert_eq!((of(0, -1), of(3, 1), of(1, -1)), (None, None, None));
        assert_eq!(stepped(&json!({}), -1), None);
    }

    #[test]
    fn a_port_is_a_site_of_its_own() {
        let of = |u: &str| site_of(&Url::parse(u).unwrap());
        assert_eq!(
            of("http://192.168.1.5/Main").as_deref(),
            Some("192.168.1.5")
        );
        assert_eq!(
            of("http://192.168.1.5:7878/").as_deref(),
            Some("192.168.1.5:7878")
        );
        assert_eq!(
            of("https://example.org:443/").as_deref(),
            Some("example.org")
        );
        assert_eq!(of("about:blank"), None);
    }

    #[test]
    fn old_icons_of_a_home_network_are_left_out() {
        let had = [
            "example.org",
            "192.168.1.5",
            "nas",
            "tower.local",
            "[::1]",
            "localhost",
        ];
        let had = had
            .map(|h| (h.to_owned(), "x".to_owned()))
            .into_iter()
            .collect();
        let left: Vec<String> = old_icons(had).into_keys().collect();
        assert_eq!(left, ["example.org"]);
    }
}
