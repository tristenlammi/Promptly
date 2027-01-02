//! The history of the browser: the pages the person was on, kept on this computer only.
//!
//! The web views say what happens in the tabs (`follow`), and one thread of its own does all the
//! rest: it decides what was a visit (`history/follow.rs`), writes visits down a few at a time
//! (`history/store.rs`), and answers the address box from memory (`history/index.rs`), which is
//! filled when the box is first used and given back when it has not been for a while. That thread
//! sleeps until there is something to do.
//!
//! No agent is given any of it: `agent.rs` has no tool for it, and must not get one.

mod clear;
mod follow;
mod index;
mod store;

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::oneshot;
use url::Url;

use super::{address, dir, site_of, view, with, Space};
use follow::{keepable, Follow, Note, Visit as Seen};
pub use follow::{Kind, Step};
use index::Index;
use store::{Span, Store};

/// A page that was visited, such as one brought along from another browser.
#[derive(Debug, Clone)]
pub struct Visit {
    pub url: String,
    pub title: String,
    pub at_ms: i64,
}

const FILE: &str = "history.json";
/// What was seen is written down together, this long after the first of it.
const WRITE_AFTER: Duration = Duration::from_secs(10);
/// The address box has not been used for this long: its memory is given back.
const FORGET_AFTER: Duration = Duration::from_secs(5 * 60);
/// So many at a time of what another browser had, so that the address box never waits long.
const AT_ONCE: usize = 1_000;
const DAY: i64 = 86_400_000;
/// With no history kept, the web view's own notes are cleared this long after the last page.
const SWEEP_AFTER: Duration = Duration::from_secs(60);

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// How long history is kept.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Keep {
    Never,
    Days(i64),
    Forever,
}

impl Keep {
    const ALL: [(&'static str, Keep); 5] = [
        ("never", Keep::Never),
        ("7", Keep::Days(7)),
        ("90", Keep::Days(90)),
        ("365", Keep::Days(365)),
        ("forever", Keep::Forever),
    ];

    fn named(name: &str) -> Option<Self> {
        Self::ALL.iter().find(|(n, _)| *n == name).map(|(_, k)| *k)
    }

    fn name(self) -> &'static str {
        let mut all = Self::ALL.iter();
        all.find(|(_, k)| *k == self).map_or("90", |(n, _)| *n)
    }

    /// As it is in the file, or 90 days.
    fn read(text: Option<&str>) -> Self {
        text.and_then(|t| serde_json::from_str::<Value>(t).ok())
            .and_then(|v| Self::named(v["keep"].as_str()?))
            .unwrap_or(Keep::Days(90))
    }

    /// What is older than this goes.
    fn from(self, now: i64) -> i64 {
        match self {
            Keep::Never => i64::MAX,
            Keep::Days(n) => now - n * DAY,
            Keep::Forever => i64::MIN,
        }
    }
}

// ---- what the app says -------------------------------------------------------------------------------

enum Told {
    Step(u32, Step),
    Add(Vec<Seen>),
    Ask(Ask, oneshot::Sender<Result<Value, String>>),
    /// The extension asks for what is new.
    #[cfg(target_os = "macos")]
    Since(i64, oneshot::Sender<Vec<store::Line>>),
    /// The app closes.
    End(oneshot::Sender<bool>),
    /// The profile is being deleted: its files are let go of, and nothing more is written.
    Leave(oneshot::Sender<()>),
}

/// Tells it about one profile. Of a private window nothing is ever told, nor of a deleted profile.
fn tell(app: &Space, what: Told) {
    if with(app, |i| i.gone) {
        return;
    }
    if let Some(folder) = dir(app) {
        send(app, folder, what);
    }
}

/// The thread's ear. It is started by the first who has something to say. Each profile has a
/// folder of its own, so what is said with one can only end up there, whichever is shown by then.
fn send(app: &Space, folder: PathBuf, what: Told) {
    static EAR: OnceLock<Sender<(Space, PathBuf, Told)>> = OnceLock::new();
    let ear = EAR.get_or_init(|| {
        let (tx, rx) = channel::<(Space, PathBuf, Told)>();
        let made = std::thread::Builder::new()
            .name("history".into())
            .spawn(move || {
                // One for each profile's folder.
                let mut shelves: HashMap<PathBuf, Shelf> = HashMap::new();
                loop {
                    let heard = match shelves.values().filter_map(Shelf::due).min() {
                        Some(wait) => match rx.recv_timeout(wait) {
                            Ok(m) => Some(m),
                            Err(RecvTimeoutError::Timeout) => None,
                            Err(RecvTimeoutError::Disconnected) => return,
                        },
                        None => match rx.recv() {
                            Ok(m) => Some(m),
                            Err(_) => return,
                        },
                    };
                    if let Some((_, folder, Told::Leave(tx))) = heard {
                        shelves.remove(&folder);
                        let _ = tx.send(());
                    } else if let Some((app, folder, what)) = heard {
                        let shelf = (shelves.entry(folder))
                            .or_insert_with_key(|at| Shelf::new(app, at.clone()));
                        shelf.hear(what);
                    }
                    shelves.values_mut().for_each(Shelf::work);
                }
            });
        if let Err(e) = made {
            tracing::warn!("the browser's history cannot be kept: {e}");
        }
        tx
    });
    let _ = ear.send((app.clone(), folder, what));
}

pub fn step(app: &Space, id: u32, step: Step) {
    tell(app, Told::Step(id, step));
}

/// The person goes to this address by the app itself. `typed`: in the address box.
pub fn meant(app: &Space, url: &Url, typed: bool) {
    let url = url.to_string();
    step(app, 0, Step::Meant { url, typed });
}

/// An agent takes a tab somewhere: that is not where the person was.
pub fn agents(app: &Space, id: u32) {
    step(app, id, Step::Agents);
}

/// The tab's web view is gone.
pub fn gone(app: &Space, id: u32) {
    step(app, id, Step::Gone);
}

/// A tab has begun to show a page.
pub fn there(app: &Space, id: u32, url: &Url) {
    // The person's own Promptly is not the web.
    if !view::is_promptly(app, url) {
        let url = url.to_string();
        step(app, id, Step::There { url });
    }
}

/// Brings visits along from elsewhere. Those that are older than what is kept are left out, and
/// what is there already is not there twice. Says how many are taken in.
pub fn add_many(app: &Space, visits: Vec<Visit>) -> usize {
    let Some(folder) = dir(app) else { return 0 };
    let now = now();
    let from = read_keep(&folder).from(now);
    let visits: Vec<Seen> = (visits.into_iter())
        .filter(|v| v.at_ms >= from && v.at_ms > 0)
        .filter_map(|v| {
            Some(Seen {
                url: keepable(&v.url)?,
                title: crate::checks::clamp_text(&v.title, 200),
                at_ms: v.at_ms.min(now),
                typed: false,
            })
        })
        .collect();
    let taken = visits.len();
    if taken > 0 {
        tell(app, Told::Add(visits));
    }
    taken
}

/// The app closes: what was not written down yet is, and with no history kept the web view's own
/// notes go. Waits for it, but not for long.
pub async fn end(all: Vec<Space>) {
    let mut told = Vec::new();
    for app in all {
        let (tx, rx) = oneshot::channel();
        tell(&app, Told::End(tx));
        told.push((app, rx));
    }
    let each = told.into_iter().map(|(app, rx)| async move {
        let wait = Duration::from_secs(2);
        if let Ok(Ok(true)) = tokio::time::timeout(wait, rx).await {
            let _ = tokio::time::timeout(wait, clear::own_notes(&app, 0)).await;
        }
    });
    // Side by side: closing takes no longer with more profiles.
    let each: Vec<_> = each.map(tauri::async_runtime::spawn).collect();
    for one in each {
        let _ = one.await;
    }
}

/// Lets go of a deleted profile's files, so that they can be deleted.
pub async fn leave(app: &Space) {
    let Some(folder) = dir(app) else { return };
    let (tx, rx) = oneshot::channel();
    send(app, folder, Told::Leave(tx));
    let _ = tokio::time::timeout(Duration::from_secs(5), rx).await;
}

fn read_keep(folder: &std::path::Path) -> Keep {
    Keep::read(std::fs::read_to_string(folder.join(FILE)).ok().as_deref())
}

/// Follows a tab: how each load began and whether it came to anything, and what changes without
/// one.
#[cfg(windows)]
pub fn follow(
    app: &Space,
    core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2,
    id: u32,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::*;
    use windows_core::{Interface, BOOL, PWSTR};

    let mut token = 0i64;
    // SAFETY: as in `view::watch`: plain COM calls on the web view's own thread.
    unsafe {
        let at = app.clone();
        core.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut nav, mut kind) = (0, COREWEBVIEW2_NAVIGATION_KIND::default());
                let (mut by_hand, mut on) = (BOOL::default(), BOOL::default());
                let mut url = PWSTR::null();
                args.Uri(&mut url)?;
                args.NavigationId(&mut nav)?;
                args.IsUserInitiated(&mut by_hand)?;
                args.IsRedirected(&mut on)?;
                if let Ok(args) = args.cast::<ICoreWebView2NavigationStartingEventArgs3>() {
                    args.NavigationKind(&mut kind)?;
                } else {
                    kind = COREWEBVIEW2_NAVIGATION_KIND_NEW_DOCUMENT;
                }
                let kind = match kind {
                    COREWEBVIEW2_NAVIGATION_KIND_RELOAD => Kind::Reload,
                    COREWEBVIEW2_NAVIGATION_KIND_BACK_OR_FORWARD => Kind::BackOrForward,
                    _ => Kind::New,
                };
                let starts = Step::Starts {
                    nav,
                    url: take_pwstr(url),
                    kind,
                    by_hand: by_hand.as_bool(),
                    redirected: on.as_bool(),
                    agent: super::agent::acts_in(&at, id),
                };
                step(&at, id, starts);
                Ok(())
            })),
            &mut token,
        )?;
        let at = app.clone();
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let (mut nav, mut fine, mut says) = (0, BOOL::default(), 0);
                let mut why = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.NavigationId(&mut nav)?;
                args.IsSuccess(&mut fine)?;
                args.WebErrorStatus(&mut why)?;
                if let Ok(args) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>() {
                    args.HttpStatusCode(&mut says)?;
                }
                // A page that was left, or stopped, before all of it was there was still read.
                let left = [
                    COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED,
                    COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
                ];
                if says >= 400 || (!fine.as_bool() && !left.contains(&why)) {
                    step(&at, id, Step::Failed { nav });
                }
                Ok(())
            })),
            &mut token,
        )?;
        let at = app.clone();
        core.add_SourceChanged(
            &SourceChangedEventHandler::create(Box::new(move |core, args| {
                let (Some(core), Some(args)) = (core, args) else {
                    return Ok(());
                };
                let mut new = BOOL::default();
                args.IsNewDocument(&mut new)?;
                if new.as_bool() {
                    return Ok(());
                }
                let mut url = PWSTR::null();
                core.Source(&mut url)?;
                let moved = Step::Moved {
                    url: take_pwstr(url),
                    title: title_of(&core),
                    agent: super::agent::acts_in(&at, id),
                };
                step(&at, id, moved);
                Ok(())
            })),
            &mut token,
        )?;
        let at = app.clone();
        core.add_DocumentTitleChanged(
            &DocumentTitleChangedEventHandler::create(Box::new(move |core, _| {
                if let Some(core) = core {
                    step(&at, id, Step::Title(title_of(&core)));
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

#[cfg(windows)]
fn title_of(core: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2) -> String {
    let mut title = windows_core::PWSTR::null();
    // SAFETY: as in `follow`; the text is the web view's to give and ours to free.
    let title = unsafe {
        match core.DocumentTitle(&mut title) {
            Ok(()) => webview2_com::take_pwstr(title),
            Err(_) => String::new(),
        }
    };
    crate::checks::clamp_text(&title, 200)
}

// ---- what the page asks ------------------------------------------------------------------------------

/// What the app's page asks of it (`features/browser/history/api.ts`).
#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case")]
enum Ask {
    /// The address box is about to be used.
    Warm,
    Suggest {
        text: String,
    },
    List {
        text: String,
        before: Option<(i64, i64)>,
    },
    /// Lines of the list.
    Remove {
        spans: Vec<Span>,
    },
    /// A page, whenever it was visited.
    RemovePage {
        page: i64,
    },
    /// Everything of a site, such as `192.168.1.10:7878`.
    RemoveSite {
        site: String,
    },
    /// `since`: in milliseconds, 0 for all time.
    Clear {
        since: i64,
        #[serde(default)]
        history: bool,
        #[serde(default)]
        cookies: bool,
        #[serde(default)]
        cache: bool,
        #[serde(default)]
        downloads: bool,
    },
    /// How long it is kept: asked, or chosen.
    Keep {
        #[serde(default)]
        keep: Option<String>,
    },
}

async fn ask(app: &Space, what: Ask) -> Result<Value, String> {
    let (tx, rx) = oneshot::channel();
    tell(app, Told::Ask(what, tx));
    rx.await
        .map_err(|_| "The history could not be read.".to_owned())?
}

/// The last visits, back to a moment, the newest first.
#[cfg(target_os = "macos")]
pub async fn since(app: &Space, from: i64) -> Vec<store::Line> {
    let (tx, rx) = oneshot::channel();
    tell(app, Told::Since(from, tx));
    rx.await.unwrap_or_default()
}

pub async fn run(app: &Space, call: &Value) -> Result<Value, String> {
    let what: Ask =
        serde_json::from_value(call.clone()).map_err(|_| "There is no such thing to do.")?;
    // Nothing is kept of a private window, and nothing of the person's own is shown there: the
    // address box only learns whether what is typed is an address.
    if app.is_private() {
        return match what {
            Ask::Warm => Ok(Value::Null),
            Ask::Suggest { text } => Ok(only_typed(&text)),
            _ => Err("A private window has no history.".into()),
        };
    }
    if let Ask::Clear {
        since,
        history,
        cookies,
        cache,
        downloads,
    } = what
    {
        // The history first: it is ours to clear, whatever becomes of the rest.
        if history {
            ask(app, what).await?;
        }
        let kinds = clear::Kinds {
            history,
            cookies,
            cache,
            downloads,
        };
        clear::clear(app, since, kinds).await?;
        if downloads {
            let all = super::Args::default();
            Box::pin(super::run(app, "downloads-clear", all)).await?;
        }
        return Ok(Value::Null);
    }
    ask(app, what).await
}

/// An answer for the address box out of nothing but what is typed.
fn only_typed(text: &str) -> Value {
    let typed = address::known(text).map(|u| u.to_string());
    json!({ "typed": typed, "pages": [], "starts": [] })
}

// ---- the thread ----------------------------------------------------------------------------------------

/// The history of one folder.
struct Shelf {
    app: Space,
    folder: PathBuf,
    keep: Keep,
    store: Option<Store>,
    index: Option<Index>,
    /// When the store or the index was last used.
    used: Instant,
    follow: Follow,
    /// Seen, and to be written down when it is time.
    notes: Vec<Note>,
    write_at: Option<Instant>,
    /// What another browser had.
    more: Vec<Seen>,
    sweep_at: Option<Instant>,
    /// When what is too old was last taken out.
    tidied: Option<Instant>,
}

#[cfg(target_os = "macos")]
const LOOKED_AT: usize = 30_000;
const CANNOT: &str = "The history could not be read.";

fn cannot(e: rusqlite::Error) -> String {
    tracing::warn!("the browser's history: {e}");
    CANNOT.to_owned()
}

impl Shelf {
    fn new(app: Space, folder: PathBuf) -> Self {
        Self {
            keep: read_keep(&folder),
            app,
            folder,
            store: None,
            index: None,
            used: Instant::now(),
            follow: Follow::default(),
            notes: Vec::new(),
            write_at: None,
            more: Vec::new(),
            sweep_at: None,
            tidied: None,
        }
    }

    /// In how long there is something to do.
    fn due(&self) -> Option<Duration> {
        if !self.more.is_empty() {
            return Some(Duration::ZERO);
        }
        let until = |at: Instant| at.saturating_duration_since(Instant::now());
        // At most a minute: the computer's clock may have been set meanwhile.
        let page = (self.follow.due(now()))
            .map(|ms| Duration::from_millis((ms as u64).min(60_000) + 20))
            .filter(|_| self.keep != Keep::Never);
        [
            page,
            self.write_at.map(until),
            self.sweep_at.map(until),
            self.store.as_ref().map(|_| until(self.used + FORGET_AFTER)),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn work(&mut self) {
        let mut ripe = Vec::new();
        self.follow.ripe(now(), false, &mut ripe);
        self.note(ripe);
        let past = |at: Option<Instant>| at.is_some_and(|at| at <= Instant::now());
        if past(self.write_at) {
            self.write();
            self.tidy();
        }
        if !self.more.is_empty() {
            let some = self.more.split_off(self.more.len().saturating_sub(AT_ONCE));
            // The index is made anew when it is next wanted.
            self.index = None;
            if let Err(e) = self.store().and_then(|s| s.write(&some).map_err(cannot)) {
                tracing::warn!("what another browser had could not be kept: {e}");
                self.more.clear();
            }
        }
        if past(self.sweep_at) {
            self.sweep_at = None;
            let app = self.app.clone();
            tauri::async_runtime::spawn(async move { clear::own_notes(&app, 0).await });
            self.forget_icons(&HashSet::new());
        }
        if self.store.is_some() && self.used.elapsed() >= FORGET_AFTER {
            (self.store, self.index) = (None, None);
        }
    }

    fn hear(&mut self, what: Told) {
        match what {
            Told::Step(id, step) => {
                let shows = matches!(step, Step::There { .. } | Step::Moved { .. });
                if self.keep == Keep::Never && shows {
                    self.sweep_at = Some(Instant::now() + SWEEP_AFTER);
                }
                // Followed also when nothing is kept, for when it is turned on; `note` drops it.
                let mut out = Vec::new();
                self.follow.step(id, step, now(), &mut out);
                self.note(out);
            }
            Told::Add(visits) => self.more.extend(visits),
            Told::Ask(what, tx) => {
                let answer = self.answer(what);
                let _ = tx.send(answer);
            }
            #[cfg(target_os = "macos")]
            Told::Since(from, tx) => {
                self.up_to_now();
                let all = self
                    .store()
                    .and_then(|s| s.list("", None, LOOKED_AT).map_err(cannot));
                let new = |l: &store::Line| l.at >= from;
                let all = all.unwrap_or_default().into_iter().take_while(new);
                let _ = tx.send(all.collect());
            }
            Told::End(tx) => {
                let mut out = Vec::new();
                self.follow.end(now(), &mut out);
                self.note(out);
                self.write();
                while !self.more.is_empty() {
                    self.work();
                }
                let _ = tx.send(self.keep == Keep::Never);
            }
            // It is taken off the shelves before it hears of it.
            Told::Leave(_) => {}
        }
    }

    fn note(&mut self, notes: Vec<Note>) {
        if notes.is_empty() || self.keep == Keep::Never {
            return;
        }
        self.notes.extend(notes);
        self.write_at
            .get_or_insert_with(|| Instant::now() + WRITE_AFTER);
    }

    fn store(&mut self) -> Result<&mut Store, String> {
        self.used = Instant::now();
        if self.store.is_none() {
            self.store = Some(Store::open(&self.folder).map_err(cannot)?);
        }
        self.store.as_mut().ok_or_else(|| CANNOT.to_owned())
    }

    fn index(&mut self) -> Result<&Index, String> {
        if self.index.is_none() {
            let pages = self.store()?.pages(index::MOST).map_err(cannot)?;
            self.index = Some(Index::new(&pages));
        }
        self.used = Instant::now();
        self.index.as_ref().ok_or_else(|| CANNOT.to_owned())
    }

    /// Writes down what was seen.
    fn write(&mut self) {
        self.write_at = None;
        let notes = std::mem::take(&mut self.notes);
        if notes.is_empty() {
            return;
        }
        if let Err(e) = self.write_these(notes) {
            tracing::warn!("some history could not be kept: {e}");
        }
        #[cfg(target_os = "macos")]
        super::mac::extras::history_is(&self.app, "onVisited", json!({}));
    }

    fn write_these(&mut self, notes: Vec<Note>) -> Result<(), String> {
        let mut visits = Vec::new();
        let mut titles = Vec::new();
        for n in notes {
            match n {
                // A page with no title is told to have its address for one.
                Note::Visit(mut v) => {
                    if v.url.contains(v.title.as_str()) {
                        v.title.clear();
                    }
                    visits.push(v);
                }
                Note::Title { url, title } => titles.push((url, title)),
            }
        }
        let store = self.store()?;
        let mut ids: HashSet<i64> = store.write(&visits).map_err(cannot)?.into_iter().collect();
        for (url, title) in titles {
            ids.extend(store.retitle(&url, &title).map_err(cannot)?);
        }
        let mut pages = Vec::new();
        for id in ids {
            pages.extend(store.page(id).map_err(cannot)?);
        }
        if let Some(index) = &mut self.index {
            pages.iter().for_each(|p| index.touch(p));
        }
        Ok(())
    }

    /// Everything that is known by now, for somebody who looks.
    fn up_to_now(&mut self) {
        let mut out = Vec::new();
        self.follow.ripe(now(), true, &mut out);
        self.note(out);
        self.write();
    }

    /// Takes out what is too old: once a day, after something was written anyway.
    fn tidy(&mut self) {
        let day = Duration::from_secs(24 * 3600);
        if self.tidied.is_some_and(|at| at.elapsed() < day) {
            return;
        }
        self.tidied = Some(Instant::now());
        if let Err(e) = self.remove_old() {
            tracing::warn!("old history could not be removed: {e}");
        }
    }

    fn remove_old(&mut self) -> Result<(), String> {
        let from = self.keep.from(now());
        if self
            .store()?
            .remove_between(i64::MIN, from)
            .map_err(cannot)?
            > 0
        {
            self.removed()?;
        }
        if self.keep != Keep::Forever {
            let app = self.app.clone();
            tauri::async_runtime::spawn(async move { clear::own_notes_before(&app, from).await });
        }
        Ok(())
    }

    /// After something was taken out: the index is made anew when it is wanted, and the icons of
    /// sites that are nowhere any more go too.
    fn removed(&mut self) -> Result<(), String> {
        self.index = None;
        let mut sites = HashSet::new();
        self.store()?
            .addresses(|url| {
                sites.extend(Url::parse(url).ok().and_then(|u| site_of(&u)));
            })
            .map_err(cannot)?;
        self.forget_icons(&sites);
        Ok(())
    }

    /// The same, and the web view's own notes of it. Of the sites it says what stays.
    fn gone(&mut self, mut gone: clear::Gone) -> Result<(), String> {
        self.store()?
            .addresses(|url| {
                if let Some(stay) = plain_site(url).and_then(|s| gone.sites.get_mut(&s)) {
                    stay.insert(url.to_owned());
                }
            })
            .map_err(cannot)?;
        let app = self.app.clone();
        tauri::async_runtime::spawn(async move { clear::notes_of(&app, gone).await });
        self.removed()
    }

    fn forget_icons(&self, sites: &HashSet<String>) {
        let app = self.app.clone();
        let sites = sites.clone();
        // Bookmarks are asked of the extension, which takes a moment.
        tauri::async_runtime::spawn(async move { clear::icons(&app, sites).await });
    }

    fn answer(&mut self, what: Ask) -> Result<Value, String> {
        match what {
            Ask::Warm => {
                if self.keep != Keep::Never {
                    self.up_to_now();
                    self.index()?;
                }
                Ok(Value::Null)
            }
            Ask::Suggest { text } => self.suggest(&text),
            Ask::List { text, before } => {
                if before.is_none() {
                    self.up_to_now();
                }
                const MOST: usize = 200;
                let lines = (self.store()?).list(&text, before, MOST).map_err(cannot)?;
                Ok(json!({ "more": lines.len() == MOST, "lines": lines }))
            }
            Ask::Remove { spans } => {
                self.write();
                let mut were = Vec::new();
                for s in &spans {
                    if let Some(p) = self.store()?.page(s.page).map_err(cannot)? {
                        let of = |v: &Seen| v.url == p.url && (s.from..s.to).contains(&v.at_ms);
                        self.follow.forget(of);
                        forget_closed(&self.app, |url| url == p.url);
                        were.push((p.url, *s));
                    }
                }
                self.store()?.remove(&spans).map_err(cannot)?;
                let mut gone = clear::Gone::default();
                for (url, s) in were {
                    if self.store()?.page(s.page).map_err(cannot)?.is_some() {
                        gone.visits.push((url, s.from, s.to));
                    } else if let Some(site) = plain_site(&url) {
                        gone.sites.entry(site).or_default();
                    }
                }
                self.gone(gone)?;
                Ok(Value::Null)
            }
            Ask::RemovePage { page } => {
                let span = Span {
                    page,
                    from: i64::MIN,
                    to: i64::MAX,
                };
                self.answer(Ask::Remove { spans: vec![span] })
            }
            Ask::RemoveSite { site } => {
                let site = site.strip_prefix("www.").unwrap_or(&site).to_owned();
                let of = |url: &str| plain_site(url).as_ref() == Some(&site);
                self.follow.forget(|v| of(&v.url));
                self.notes
                    .retain(|n| !matches!(n, Note::Visit(v) if of(&v.url)));
                forget_closed(&self.app, of);
                self.store()?.remove_pages(of).map_err(cannot)?;
                self.gone(clear::Gone {
                    sites: HashMap::from([(site, HashSet::new())]),
                    visits: Vec::new(),
                })?;
                Ok(Value::Null)
            }
            Ask::Clear { since, .. } => {
                self.follow.forget(|v| v.at_ms >= since);
                self.up_to_now();
                self.more.retain(|v| v.at_ms < since);
                // Which of them were closed since then is not known.
                forget_closed(&self.app, |_| true);
                let from = if since > 0 { since } else { i64::MIN };
                (self.store()?)
                    .remove_between(from, i64::MAX)
                    .map_err(cannot)?;
                self.removed()?;
                Ok(Value::Null)
            }
            Ask::Keep { keep } => {
                if let Some(keep) = keep {
                    let keep = Keep::named(&keep).ok_or("That is not a time.")?;
                    self.choose(keep)?;
                }
                Ok(json!({ "keep": self.keep.name() }))
            }
        }
    }

    fn choose(&mut self, keep: Keep) -> Result<(), String> {
        let part = self.folder.join("history.part");
        std::fs::create_dir_all(&self.folder)
            .and_then(|()| std::fs::write(&part, json!({ "keep": keep.name() }).to_string()))
            .and_then(|()| std::fs::rename(&part, self.folder.join(FILE)))
            .map_err(|_| "That could not be saved.")?;
        if keep == Keep::Never || self.keep == Keep::Never {
            self.follow.forget(|_| true);
            self.notes.clear();
            self.more.clear();
            (self.write_at, self.sweep_at) = (None, None);
        } else {
            self.up_to_now();
        }
        self.keep = keep;
        self.remove_old()
    }

    fn suggest(&mut self, text: &str) -> Result<Value, String> {
        if self.keep == Keep::Never {
            return Ok(only_typed(text));
        }
        let typed = address::known(text);
        let now = now();
        let index = self.index()?;
        // With its beginning typed it is meant so; otherwise it goes as it went before.
        let typed = typed.map(|u| match text.contains("://") {
            true => u,
            false => index.as_before(u),
        });
        let found = index.find(text, now, 20);
        let starts = index.starts(text, now, 5);
        let store = self.store()?;
        let mut pages = Vec::with_capacity(found.len());
        for f in found {
            if let Some(p) = store.page(f.id).map_err(cannot)? {
                pages.push(json!({
                    "page": p.id, "url": p.url, "title": p.title, "score": f.score,
                }));
            }
        }
        let mut begin = Vec::with_capacity(starts.len());
        for mut s in starts {
            if let Some(id) = s.page {
                match store.page(id).map_err(cannot)? {
                    Some(p) => s.url = p.url,
                    None => continue,
                }
            }
            begin.push(s);
        }
        Ok(json!({ "typed": typed.map(|u| u.to_string()), "pages": pages, "starts": begin }))
    }
}

/// Whose an address is, `www.` or not.
fn plain_site(url: &str) -> Option<String> {
    let site = site_of(&Url::parse(url).ok()?)?;
    Some(site.strip_prefix("www.").unwrap_or(&site).to_owned())
}

/// The tabs that can be brought back are a history too, and so is what is shared of them.
fn forget_closed(app: &Space, of: impl Fn(&str) -> bool) {
    super::sync::forget(app);
    let fewer = with(app, |i| i.book.forget_closed(of));
    if fewer {
        super::save(app);
        super::tell(app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ninety_days_unless_something_else_was_chosen() {
        assert_eq!(Keep::read(None), Keep::Days(90));
        assert_eq!(Keep::read(Some("nonsense")), Keep::Days(90));
        assert_eq!(Keep::read(Some(r#"{"keep":"8"}"#)), Keep::Days(90));
        for (name, keep) in Keep::ALL {
            let text = format!(r#"{{"keep":"{name}"}}"#);
            assert_eq!(Keep::read(Some(&text)), keep);
            assert_eq!(keep.name(), name);
        }
        assert_eq!(Keep::Days(7).from(10 * DAY), 3 * DAY);
    }

    #[test]
    fn what_the_page_asks_is_understood() {
        let is = |v: Value| serde_json::from_value::<Ask>(v).is_ok();
        assert!(is(json!({ "do": "warm" })));
        assert!(is(json!({ "do": "suggest", "text": "a" })));
        assert!(is(json!({ "do": "list", "text": "", "before": [5, 2] })));
        assert!(is(json!({ "do": "remove-site", "site": "example.org" })));
        assert!(is(json!({ "do": "clear", "since": 0, "history": true })));
        assert!(is(json!({ "do": "keep" })));
        assert!(!is(json!({ "do": "read-everything" })));
    }
}
