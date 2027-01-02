//! Tabs between the person's devices: one sent to another, and pins, named groups and settings
//! that are the same on their computers. The contract is `app/docs/browser-sync.md`.
//!
//! Everything here is about one computer: what it was told (`Kept`, on disk), when it has
//! something to say (`touched`), and one round of saying and hearing it (`pass`). What has to come
//! out of it is worked out in `merge`, `step` and `settings`. The extension's bridge page does the
//! encryption and the talking (`passwords/extension/src/bridge.ts`).
//!
//! The server gets nothing it can read, and nothing at all while nothing changes.
//!
//! **Of the browser's profiles only the first one is kept in step** (D165): what is shared does not
//! know of profiles, and the tabs of two would be mixed, or closed. So whatever is asked here is
//! done to the first one's tabs and files, and what happens in another is not heard of. A tab can
//! be sent from any of them, never from a private window (`may_leave`); one that is sent here comes
//! to the first. Whichever has its Passwords running does the talking: they are one vault.

mod merge;
mod settings;
mod step;

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use url::Url;

use super::space::{all, front, numbered, FIRST};
use super::tabs::{Book, Tab};
use super::{
    arrange, drop_view, flush, keep, make, passwords, profiles, read_files, search, sites, tell,
    with, Space,
};
use crate::checks::clamp_text;
use crate::hello::{Protector, RealProtector};
use crate::state::lock;
use merge::Doc;
use settings::{Now, Sets};
use step::{may_leave, web, Cames, Here};

/// So that the key can be opened for nothing else.
const PURPOSE: &str = "promptly-browser/tabs/v1";
const KEY_FILE: &str = "tabs-key.bin";
const FILE: &str = "sync.json";

/// After the last change, and at the latest after the first.
const SETTLE: Duration = Duration::from_secs(4);
const AT_LATEST: Duration = Duration::from_secs(30);
/// Longer than a sent tab waits at the server, so that none can come twice.
const REMEMBER: i64 = 31 * 24 * 3600 * 1000;
const MOST_AT_ONCE: usize = 50;
/// What `look` is told when nothing shared is wanted.
const NOTHING: i64 = (1 << 53) - 1;
/// What every computer's vault was called before it said its own name.
const OLD_NAME: &str = "Promptly browser on Windows";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Key {
    key: String,
    /// The person's own vault.
    scope: String,
    /// This computer, as the server knows it.
    device: String,
}

/// A tab on its way to another device.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Out {
    id: String,
    target: String,
    at: i64,
    what: Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Kept {
    scope: String,
    device: String,
    /// What is kept in step on this computer. Nothing, until the person says so.
    tabs: bool,
    settings: bool,
    /// This copy of the browser's tabs, among all that share. Another one when they were lost.
    me: String,
    /// How far the server had got when it was last asked.
    rev: i64,
    doc: Doc,
    doc_rev: i64,
    /// The server has just this.
    doc_there: bool,
    came: Cames,
    sets: Sets,
    sets_rev: i64,
    sets_there: bool,
    /// Whether the server knows that this computer shares; `None`: it has not been told.
    told: Option<bool>,
    /// The list of what is open here, as it was last sent, and when.
    open: u64,
    open_at: i64,
    /// Its copy is to be taken off the server as soon as that can be reached.
    forget: bool,
    /// Sent tabs that are here already.
    had: Vec<(String, i64)>,
    out: Vec<Out>,
}

impl Kept {
    fn on(&self) -> bool {
        self.tabs || self.settings
    }

    /// Something was done here that the server has not heard of.
    fn owes(&self) -> bool {
        self.forget
            || !self.out.is_empty()
            || self.told != Some(self.on())
            || (self.tabs && !self.doc_there)
            || (self.settings && !self.sets_there)
    }
}

struct Mem {
    /// The folder it is of. Another one is another person's browser.
    at: PathBuf,
    kept: Kept,
    key: Option<Key>,
    devices: Value,
    /// What the server last said there is.
    heard: i64,
    /// Layout, side and bookmarks bar, as the app's page last said.
    look: Now,
    problem: Option<String>,
    /// The first and the last change that have not been seen to.
    due: Option<(Instant, Instant)>,
}

static MEM: Mutex<Option<Mem>> = Mutex::new(None);
/// One round at a time.
static PASS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn now() -> i64 {
    let since = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
    since.map_or(0, |d| d.as_millis() as i64)
}

/// A random name: `f81d4fae-7dec-41d0-a765-00a0c91e6bf6`.
fn new_id() -> String {
    #[cfg(target_os = "macos")]
    return objc2_foundation::NSUUID::new()
        .UUIDString()
        .to_string()
        .to_lowercase();
    #[cfg(windows)]
    windows_core::GUID::new()
        .map(|g| format!("{g:?}").to_lowercase())
        .unwrap_or_default()
}

/// What this computer is called.
pub fn computer() -> String {
    // Apple would have the address asked for elsewhere now. The name is still only here.
    #[cfg(target_os = "macos")]
    #[allow(deprecated)]
    let name = objc2_foundation::NSHost::currentHost().localizedName();
    #[cfg(windows)]
    let name = std::env::var("COMPUTERNAME").ok();
    clamp_text(&name.map(|n| n.to_string()).unwrap_or_default(), 60)
}

/// The profile that is kept in step.
fn first(app: &AppHandle) -> Space {
    numbered(app, FIRST)
}

/// Its folder. The others have nothing in it, and a private window has none.
fn dir(app: &AppHandle) -> PathBuf {
    profiles::dir(app, FIRST)
}

/// Tells the app's page, whichever profile it shows.
fn event(app: &AppHandle, name: &str, detail: &Value) {
    super::event(&front(app), name, detail);
}

/// The one whose Passwords does the talking: the first one's when it is there, else that of the
/// profile that is shown.
fn speaker(app: &AppHandle) -> Option<Space> {
    let mut list = all(app);
    list.retain(|s| !s.is_private());
    if !list.iter().any(|s| with(s, |i| i.started)) {
        return None;
    }
    list.retain(|s| with(s, |i| i.bridged && !i.gone && i.extension.is_some()));
    list.sort_by_key(|s| (s.no() != FIRST, !s.in_front()));
    list.into_iter().next()
}

fn mem<T>(app: &AppHandle, f: impl FnOnce(&mut Mem) -> T) -> T {
    let at = dir(app);
    let mut mem = lock(&MEM);
    if mem.as_ref().is_none_or(|m| m.at != at) {
        let kept = std::fs::read(at.join(FILE)).ok();
        let key = std::fs::read(at.join(KEY_FILE)).ok().and_then(|b| {
            let plain = RealProtector(PURPOSE).unprotect(&b).ok()?;
            serde_json::from_slice(&plain).ok()
        });
        *mem = Some(Mem {
            at,
            kept: (kept.and_then(|b| serde_json::from_slice(&b).ok())).unwrap_or_default(),
            key,
            devices: Value::Null,
            heard: 0,
            look: Now::new(),
            problem: None,
            due: None,
        });
    }
    f(mem.as_mut().expect("it was read just now"))
}

/// Whole or not at all, as everything of the browser's.
fn write(app: &AppHandle, name: &str, bytes: &[u8]) {
    let at = dir(app);
    let part = at.join(format!("{name}.part"));
    let done = std::fs::create_dir_all(&at)
        .and_then(|()| std::fs::write(&part, bytes))
        .and_then(|()| std::fs::rename(&part, at.join(name)));
    if done.is_err() {
        tracing::warn!("the browser's {name} could not be saved");
    }
}

fn save(app: &AppHandle) {
    if let Ok(bytes) = mem(app, |m| serde_json::to_vec(&m.kept)) {
        write(app, FILE, &bytes);
    }
}

// ---- the bridge page ------------------------------------------------------------------------------

#[derive(Debug, Default)]
struct Fail {
    offline: bool,
    status: u64,
    why: String,
}

impl From<Fail> for String {
    fn from(f: Fail) -> Self {
        f.why
    }
}

/// Has the bridge page do one thing (`promptlyTabs` there).
async fn link(app: &AppHandle, what: &str, args: Value) -> Result<Value, Fail> {
    let key = mem(app, |m| m.key.clone());
    let ask = json!({
        "do": what, "args": args,
        "key": key.as_ref().map(|k| &k.key), "scope": key.as_ref().map(|k| &k.scope),
    });
    // As text: DevTools hands on a large whole number as one with decimals.
    let run = format!("window.promptlyTabs({ask}).then((r) => JSON.stringify(r))");
    let Some(by) = speaker(app) else {
        return Err(Fail {
            offline: true,
            why: "Open the browser first, then try again.".into(),
            ..Default::default()
        });
    };
    let said = passwords::in_extension(&by, &run)
        .await
        .map(|text| serde_json::from_str(text.as_str().unwrap_or("")).unwrap_or(Value::Null))
        .map_err(|why| Fail {
            offline: true,
            status: 0,
            why,
        })?;
    if said["ok"] == json!(true) {
        return Ok(said["r"].clone());
    }
    Err(Fail {
        offline: said["offline"] == json!(true),
        status: said["status"].as_u64().unwrap_or(0),
        why: clamp_text(said["error"].as_str().unwrap_or("That did not work."), 300),
    })
}

/// What the bridge page says by itself, that of any profile.
pub async fn heard(from: &Space, m: &Value) -> Result<Value, String> {
    if from.is_private() {
        return Err("Not from a private window.".into());
    }
    let app = &first(from);
    read_files(app);
    let text = |k: &str| m[k].as_str().unwrap_or_default().to_owned();
    match m["t"].as_str() {
        Some("app:tabs-key") => {
            let key = m["key"].as_str().map(|key| Key {
                key: key.to_owned(),
                scope: text("scope"),
                device: text("device"),
            });
            take_key(app, key);
            // It may have started before it knew where the server is.
            if from.no() != FIRST {
                start(app);
            }
        }
        // Something is new at the server.
        Some("app:tabs") => {
            if m["refused"] == json!(true) {
                // The next round finds out why.
                mem(app, |m| m.devices = Value::Null);
            }
            let rev = m["rev"].as_i64().unwrap_or(0);
            let news = mem(app, |m| {
                m.heard = m.heard.max(rev);
                m.heard > m.kept.rev || m.devices.is_null() || m.kept.owes()
            });
            if news {
                wake(app);
            }
        }
        // By the older way, from a browser with the extension.
        Some("app:tab-came") => {
            let tab = json!({ "url": text("url"), "title": text("title") });
            let what = json!({ "from": text("from"), "tabs": [tab] });
            if !with(from, |i| i.started) {
                return Err("The browser has not been opened yet.".into());
            }
            // With profiles each one's Passwords hears of it.
            if new_here(app, &text("id")) {
                arrived(app, &what);
            }
            flush(app);
        }
        _ => {}
    }
    Ok(Value::Null)
}

/// Is it one that has not come yet? It has now.
fn new_here(app: &AppHandle, id: &str) -> bool {
    mem(app, |m| {
        let at = now();
        m.kept.had.retain(|h| h.1 > at - REMEMBER);
        let new = !m.kept.had.iter().any(|h| h.0 == id);
        if new {
            m.kept.had.push((id.to_owned(), at));
        }
        new
    })
}

fn take_key(app: &Space, key: Option<Key>) {
    let key = key.filter(|k| !k.key.is_empty() && !k.scope.is_empty() && !k.device.is_empty());
    if mem(app, |m| m.key == key) {
        return;
    }
    let other = mem(app, |m| {
        let other = key.as_ref().is_none_or(|k| k.scope != m.kept.scope);
        if other {
            // Another person's, or nobody's: nothing of the last one's goes on.
            m.kept = Kept::default();
        }
        if let Some(k) = &key {
            if k.device != m.kept.device {
                m.kept.told = None;
            }
            (m.kept.scope, m.kept.device) = (k.scope.clone(), k.device.clone());
        }
        (m.key, m.devices, m.problem) = (key.clone(), Value::Null, None);
        other
    });
    if other {
        with(app, |i| loosen(&mut i.book));
        super::save(app);
    }
    match key.and_then(|k| serde_json::to_vec(&k).ok()) {
        Some(plain) => match RealProtector(PURPOSE).protect(&plain) {
            Ok(b) => write(app, KEY_FILE, &b),
            Err(_) => tracing::warn!("the key for tabs could not be kept"),
        },
        None => forget_key(app),
    }
    save(app);
    start(app);
}

/// Nobody's tabs come here until the vault is opened again. What was the same stays so, should
/// it be the same person; for another `take_key` starts anew.
pub fn signed_out(app: &AppHandle) {
    forget_key(app);
    if mem(app, |m| (m.devices = Value::Null, m.key.take()).1).is_some() {
        start(app);
        event(app, "web-sync", &state(app));
    }
}

fn forget_key(app: &AppHandle) {
    if let Err(e) = std::fs::remove_file(dir(app).join(KEY_FILE)) {
        if e.kind() != std::io::ErrorKind::NotFound {
            tracing::warn!("the key for tabs could not be taken away: {e}");
        }
    }
}

// ---- when ----------------------------------------------------------------------------------------

/// The browser is there, or its key is: from now on it hears of news, over one connection.
pub fn start(app: &AppHandle) {
    if speaker(app).is_none() {
        return;
    }
    let (app, key) = (app.clone(), mem(app, |m| m.key.is_some()));
    tauri::async_runtime::spawn(async move {
        let what = if key { "listen" } else { "quiet" };
        if link(&app, what, json!([])).await.is_ok() && key {
            wake(&app);
        }
    });
}

/// Something of the tabs or settings changed. Asked with every change, so it does next to nothing.
pub fn touched(app: &Space) {
    if app.no() != FIRST {
        return;
    }
    let first = mem(app, |m| {
        if !m.kept.on() || m.key.is_none() {
            return false;
        }
        let at = Instant::now();
        let first = m.due.is_none();
        m.due = Some((m.due.map_or(at, |d| d.0), at));
        first
    });
    if !first {
        return;
    }
    let app = app.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        // Until it has been quiet for a moment.
        while let Some(wait) = mem(&app, |m| {
            let (first, last) = m.due?;
            let until = (last + SETTLE).min(first + AT_LATEST);
            until.checked_duration_since(Instant::now())
        }) {
            tokio::time::sleep(wait.max(Duration::from_millis(20))).await;
        }
        mem(&app, |m| m.due = None);
        pass(&app).await;
    });
}

fn wake(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { pass(&app).await });
}

/// One round. What went wrong is there for the settings to say; the next change, or the next
/// news from the server, tries again.
async fn pass(app: &AppHandle) {
    let _one = PASS.lock().await;
    if speaker(app).is_none() || mem(app, |m| m.key.is_none()) {
        return;
    }
    let app = &first(app);
    read_files(app);
    let at = Instant::now();
    let done = round(app).await;
    tracing::debug!(ms = at.elapsed().as_millis() as u64, "tabs in step");
    let problem = match done {
        Ok(()) => None,
        // Nothing to worry anybody with: it goes on when the server is there again.
        Err(f) if f.offline => mem(app, |m| m.problem.clone()),
        Err(f) if f.status == 401 => {
            tracing::info!("this computer is no longer one of the person's devices");
            forget_key(app);
            mem(app, |m| (m.key, m.devices) = (None, Value::Null));
            start(app);
            Some("This computer was signed out of Passwords. Open Passwords here to connect it again.".into())
        }
        Err(f) if f.status == 403 => Some("Passwords is turned off on your server.".into()),
        Err(f) if f.status == 404 => {
            Some("Your Promptly server doesn't have this yet. It needs an update.".into())
        }
        Err(f) if f.status == 429 => mem(app, |m| m.problem.clone()),
        Err(f) if f.why == "too_big" => {
            Some("There are too many pinned and grouped tabs to keep in step.".into())
        }
        Err(f) => {
            tracing::warn!(status = f.status, "tabs were not kept in step");
            Some(f.why)
        }
    };
    mem(app, |m| m.problem = problem);
    save(app);
    event(app, "web-sync", &state(app));
}

fn state(app: &AppHandle) -> Value {
    mem(app, |m| {
        json!({
            "ready": m.key.is_some(), "tabs": m.kept.tabs, "settings": m.kept.settings,
            "devices": m.devices, "problem": m.problem, "waiting": m.kept.out.len(),
        })
    })
}

// ---- one round ------------------------------------------------------------------------------------

async fn round(app: &Space) -> Result<(), Fail> {
    if mem(app, |m| m.kept.forget) {
        link(app, "forgetMine", json!([])).await?;
        mem(app, |m| {
            m.kept.forget = false;
            m.kept.told = None;
            (m.kept.doc_there, m.kept.sets_there, m.kept.open) = (false, false, 0);
        });
        save(app);
    }
    let on = mem(app, |m| {
        (m.kept.told != Some(m.kept.on())).then(|| m.kept.on())
    });
    if let Some(on) = on {
        link(app, "me", json!([{ "kind": "computer", "shares": on }])).await?;
        mem(app, |m| m.kept.told = Some(on));
    }
    post(app).await?;
    lost(app);
    let mut there = None;
    for _ in 0..6 {
        if mem(app, |m| m.devices.is_null() || m.heard > m.kept.rev) {
            there = Some(look(app).await?);
        }
        let news = |part: &str| {
            let all = there.as_ref()?["shared"].as_array()?;
            all.iter().find(|s| s["part"] == part).cloned()
        };
        let (tabs, sets) = (news("tabs"), news("settings"));
        let mut again = false;
        if mem(app, |m| m.kept.tabs) {
            again |= tabs_round(app, tabs.as_ref()).await?;
        }
        if mem(app, |m| m.kept.settings) {
            again |= settings_round(app, sets.as_ref()).await?;
        }
        if !again {
            break;
        }
        // Somebody else wrote first.
        mem(app, |m| m.heard = m.heard.max(m.kept.rev + 1));
    }
    if mem(app, |m| m.kept.tabs) {
        put_open(app).await?;
    }
    Ok(())
}

/// The tabs here are not those that were shared: their file is gone, or an older one was put
/// back. Then this is a new computer, which has closed nothing.
fn lost(app: &Space) {
    let is = with(app, |i| i.book.synced.clone());
    mem(app, |m| {
        if m.kept.tabs && (is.is_none() || is.as_ref() != Some(&m.kept.me)) {
            anew(&mut m.kept);
            m.devices = Value::Null;
        }
    });
}

fn anew(k: &mut Kept) {
    k.me = new_id().chars().take(8).collect();
    (k.doc, k.doc_rev, k.doc_there) = (Doc::default(), 0, false);
    k.came.clear();
}

/// Asks the server what is new, and takes in the tabs that were sent here.
async fn look(app: &Space) -> Result<Value, Fail> {
    loop {
        let since = mem(app, |m| {
            let k = &m.kept;
            let of = |on: bool, rev: i64| if on { rev } else { NOTHING };
            of(k.tabs, k.doc_rev).min(of(k.settings, k.sets_rev))
        });
        let there = link(app, "look", json!([since])).await?;
        let mut taken = 0;
        for s in there["sent"].as_array().into_iter().flatten() {
            let id = s["id"].as_str().unwrap_or_default().to_owned();
            // It does not open with the key this computer has. After the next unlock it may.
            if s["sent"].is_null() {
                continue;
            }
            if new_here(app, &id) {
                arrived(app, &s["sent"]);
                // It is safe here before the server hears that it is.
                flush(app);
                save(app);
            }
            link(app, "received", json!([id])).await?;
            taken += 1;
        }
        name_it(app, &there["devices"]).await;
        mem(app, |m| {
            let k = &mut m.kept;
            k.rev = there["rev"].as_i64().unwrap_or(0);
            m.heard = k.rev;
            m.devices = there["devices"].clone();
            // The others took the copy away.
            if there["parts"]["tabs"].is_null() {
                (k.doc_rev, k.doc_there) = (0, false);
            }
            if there["parts"]["settings"].is_null() {
                (k.sets_rev, k.sets_there) = (0, false);
            }
        });
        if there["more"] != json!(true) || taken == 0 {
            return Ok(there);
        }
    }
}

/// Every computer used to have the same name. Now it has its own, unless the person chose one.
async fn name_it(app: &AppHandle, devices: &Value) {
    let me = (devices.as_array().into_iter().flatten()).find(|d| d["current"] == json!(true));
    let name = computer();
    if let Some(me) = me.filter(|d| d["name"] == OLD_NAME && !name.is_empty()) {
        let _ = link(app, "rename", json!([me["id"], name])).await;
    }
}

/// Our own write. Whoever knew all there was before it knows all there is after it.
fn wrote(m: &mut Mem, r: &Value) -> i64 {
    let (rev, before) = (
        r["rev"].as_i64().unwrap_or(0),
        r["before"].as_i64().unwrap_or(0),
    );
    if before == m.kept.rev {
        m.kept.rev = rev;
        m.heard = m.heard.max(rev);
    }
    rev
}

const OTHER_KEY: &str =
    "What your other computers share can't be opened here yet. Open Passwords on this computer once.";

/// Answers whether somebody else wrote first, and it has to be done again.
async fn tabs_round(app: &Space, there: Option<&Value>) -> Result<bool, Fail> {
    let Some((home, _)) = crate::promptly::at_home(app) else {
        return Ok(false);
    };
    let news: Option<(i64, Doc)> = match there {
        Some(t) if t["rev"].as_i64() > Some(mem(app, |m| m.kept.doc_rev)) => {
            // Never written over: it may be all right, and this computer's key too old.
            let doc = serde_json::from_value(t["doc"].clone()).map_err(|_| Fail {
                why: OTHER_KEY.into(),
                ..Default::default()
            })?;
            Some((t["rev"].as_i64().unwrap_or(0), doc))
        }
        _ => None,
    };
    if let Some((_, doc)) = &news {
        // The server knows more of this computer than it does itself: an old copy of its files.
        mem(app, |m| {
            let own = |d: &Doc| d.seen.get(&m.kept.me).copied().unwrap_or(0);
            if own(doc) > own(&m.kept.doc) {
                anew(&mut m.kept);
            }
        });
    }
    let doc = news.as_ref().map(|n| &n.1);
    // First without doing it: what would have to be taken out of memory, and can be.
    let mut trial = with(app, |i| i.book.clone());
    for id in stepped(app, &mut trial, doc, &home, true).1.wants {
        super::rest(app, id).await;
    }
    let (new, done) = with(app, |i| stepped(app, &mut i.book, doc, &home, false));
    let changed = done.changed;
    show(app, done);
    let (same, at) = mem(app, |m| {
        if let Some((rev, there)) = &news {
            m.kept.doc_rev = *rev;
            m.kept.doc_there = new == *there;
        } else if new != m.kept.doc {
            m.kept.doc_there = false;
        }
        m.kept.doc = new.clone();
        (m.kept.doc_there, m.kept.doc_rev)
    });
    if same && news.is_none() && !changed {
        return Ok(false);
    }
    // The tabs first: were only what is shared on disk, a tab missing beside it would seem closed.
    flush(app);
    save(app);
    if same || (at == 0 && new.tabs.is_empty()) {
        return Ok(false);
    }
    let r = link(app, "putShared", json!(["tabs", at, new])).await?;
    if r.is_null() {
        return Ok(true);
    }
    mem(app, |m| {
        m.kept.doc_rev = wrote(m, &r);
        m.kept.doc_there = true;
    });
    Ok(false)
}

/// Browsing data was cleared: what is kept here of the tabs is what is open now, and no page
/// from before. The server's copy follows with the next round.
pub fn forget(app: &Space) {
    if app.no() != FIRST {
        return;
    }
    let Some((home, _)) = crate::promptly::at_home(app).filter(|_| mem(app, |m| m.kept.tabs))
    else {
        return;
    };
    let (new, done) = with(app, |i| stepped(app, &mut i.book, None, &home, false));
    show(app, done);
    mem(app, |m| {
        m.kept.doc_there &= new == m.kept.doc;
        m.kept.doc = new;
    });
    flush(app);
    save(app);
    touched(app);
}

/// Puts on the screen what a step did to the tabs.
fn show(app: &Space, done: step::Done) {
    if !done.changed {
        return;
    }
    for id in &done.closed {
        drop_view(app, *id);
    }
    tell(app);
    arrange(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for id in done.pins {
            // One that is not shown gets its pinned tabs when it is (`profiles::wake_pinned`).
            if app.in_front() && with(&app, |i| i.started) {
                let _ = make(&app, id).await;
            }
        }
    });
}

fn stepped(
    app: &Space,
    book: &mut Book,
    there: Option<&Doc>,
    home: &Url,
    trial: bool,
) -> (Doc, step::Done) {
    mem(app, |m| {
        let k = &mut m.kept;
        let here = Here {
            home,
            me: &k.me,
            now: now(),
        };
        if trial {
            return step::step(book, &k.doc, there, &mut k.came.clone(), &here, new_id);
        }
        book.synced = Some(k.me.clone());
        step::step(book, &k.doc, there, &mut k.came, &here, new_id)
    })
}

async fn settings_round(app: &Space, there: Option<&Value>) -> Result<bool, Fail> {
    let is = sites::state(app).await;
    let mut own = mem(app, |m| m.look.clone());
    // Not before all of it is known: what is missing would seem to have been changed later.
    if own.is_empty() || !is["sites"].is_array() {
        return Ok(false);
    }
    // In one order: it is a set, and each computer has it as it was clicked together.
    let mut never: Vec<&str> = (is["never"].as_array().into_iter().flatten())
        .filter_map(Value::as_str)
        .collect();
    never.sort_unstable();
    own.insert("never".into(), json!(never));
    // Only when it was chosen: how it is at first is no answer to what was chosen elsewhere.
    if let Some(engine) = search::shared(app) {
        own.insert("search".into(), json!(engine));
    }
    for s in is["sites"].as_array().into_iter().flatten() {
        let site = s["site"].as_str().and_then(sites::plain);
        if let (Some(site), Some(kind)) = (site, s["kind"].as_str()) {
            own.insert(format!("site|{site}|{kind}"), s["allow"].clone());
        }
    }
    let news: Option<(i64, Sets)> = match there {
        Some(t) if t["rev"].as_i64() > Some(mem(app, |m| m.kept.sets_rev)) => {
            let sets = serde_json::from_value(t["doc"].clone()).map_err(|_| Fail {
                why: OTHER_KEY.into(),
                ..Default::default()
            })?;
            Some((t["rev"].as_i64().unwrap_or(0), sets))
        }
        _ => None,
    };
    let (sets, there, at) = mem(app, |m| {
        let k = &mut m.kept;
        let new = k.sets.set.is_empty();
        let had = k.sets.clone();
        let mut sets = match &news {
            Some((_, there)) if new => there.clone(),
            _ => had.clone(),
        };
        sets.record(&own, &k.me, now(), new);
        if let Some((rev, there)) = &news {
            sets = sets.merge(there);
            sets.tidy(now());
            (k.sets_rev, k.sets_there) = (*rev, sets == *there);
        } else if sets != had {
            k.sets_there = false;
        }
        k.sets = sets.clone();
        (sets, k.sets_there, k.sets_rev)
    });
    let mut look = serde_json::Map::new();
    for (name, is) in sets.missing(&own) {
        match (settings::of_site(&name), name.as_str()) {
            (Some((site, kind)), _) => {
                let _ = sites::answer(app, site, kind, is.as_bool()).await;
            }
            (None, "never") => sites::set_never(app, &is),
            (None, "search") => {
                let _ = is.as_str().map(|what| search::choose(app, what));
            }
            (None, _) => {
                look.insert(name, is);
            }
        }
    }
    if !look.is_empty() {
        mem(app, |m| m.look.extend(look.clone()));
        event(app, "web-look", &Value::Object(look));
    }
    if there {
        return Ok(false);
    }
    save(app);
    let r = link(app, "putShared", json!(["settings", at, sets])).await?;
    if r.is_null() {
        return Ok(true);
    }
    mem(app, |m| {
        m.kept.sets_rev = wrote(m, &r);
        m.kept.sets_there = true;
    });
    Ok(false)
}

/// What is open here, for the person's other devices. Only when that changed.
async fn put_open(app: &Space) -> Result<(), Fail> {
    let running = super::now();
    let (list, print) = with(app, |i| open_list(&i.book, now(), running));
    let (device, same) = mem(app, |m| {
        // Again after a day, so that it is not taken for that of a computer nobody uses.
        let fresh = m.kept.open_at > now() - 24 * 3600 * 1000;
        (m.kept.device.clone(), m.kept.open == print && fresh)
    });
    if same {
        return Ok(());
    }
    let r = link(app, "putOpen", json!([device, list])).await?;
    mem(app, |m| {
        wrote(m, &r);
        (m.kept.open, m.kept.open_at) = (print, now());
    });
    Ok(())
}

/// The list, and a number that is another when it has to be sent again. A title that changes and
/// a tab that is looked at are no reason.
fn open_list(book: &Book, at: i64, running: u64) -> (Value, u64) {
    use std::hash::{DefaultHasher, Hash, Hasher};
    let mut print = DefaultHasher::new();
    let groups: Vec<Value> = (book.groups.iter())
        .map(|g| json!({ "name": g.name, "colour": g.colour.to_string() }))
        .collect();
    let mut tabs = Vec::new();
    for t in book.tabs.iter().filter(|t| may_leave(t)) {
        let group = book.groups.iter().position(|g| Some(g.id) == t.group);
        (&t.url, t.pinned, group).hash(&mut print);
        let mut one = json!({ "url": t.url, "title": clamp_text(&t.title, 300) });
        if t.seen > 0 {
            one["used"] = json!(at - (running.saturating_sub(t.seen) * 1000) as i64);
        }
        if t.pinned {
            one["pinned"] = json!(true);
        }
        if let Some(g) = group {
            one["group"] = json!(g);
        }
        tabs.push(one);
    }
    groups.iter().for_each(|g| g.to_string().hash(&mut print));
    let list = json!({ "v": 1, "name": computer(), "at": at, "groups": groups, "tabs": tabs });
    (list, print.finish())
}

// ---- sent tabs --------------------------------------------------------------------------------------

/// Sends what waits. One that the server will never take is dropped, and the person told.
async fn post(app: &AppHandle) -> Result<(), Fail> {
    for one in mem(app, |m| m.kept.out.clone()) {
        let sent = link(app, "send", json!([one.id, one.target, one.what])).await;
        let failed = match sent {
            Ok(r) => {
                mem(app, |m| wrote(m, &r));
                None
            }
            Err(f) if matches!(f.status, 404 | 409 | 422) => Some(f.why),
            Err(f) => return Err(f),
        };
        mem(app, |m| m.kept.out.retain(|o| o.id != one.id));
        save(app);
        if let Some(why) = failed {
            event(app, "web-unsent", &json!({ "why": why }));
        }
    }
    Ok(())
}

/// Puts what was sent here at the end of the list, and says that it came: from whom, not what.
fn arrived(app: &Space, what: &Value) {
    let from = clamp_text(what["from"].as_str().unwrap_or(""), 60);
    let ids = with(app, |i| take_in(&mut i.book, what));
    let Some(first) = ids.first().copied() else {
        return;
    };
    super::save(app);
    // Another profile is shown: the button that changes it says so too.
    let place = profiles::elsewhere(app, FIRST);
    if place.is_some() {
        with(app, |i| i.came += ids.len());
    }
    tell(&front(app));
    event(
        app,
        "web-sent",
        &json!({ "from": from, "tabs": ids.len(), "id": first, "place": place }),
    );
    let seen = super::window::main(&front(app))
        .is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false));
    // A copy that is being tried out does not speak to whoever sits at the computer.
    let seen = seen || (cfg!(debug_assertions) && std::env::var_os("PP_TEST_HELLO").is_some());
    if !seen {
        let app = app.clone();
        let title = match (ids.len(), from.is_empty()) {
            (_, true) => "A tab from another device".to_owned(),
            (1, _) => format!("A tab from {from}"),
            (n, _) => format!("{n} tabs from {from}"),
        };
        tauri::async_runtime::spawn_blocking(move || {
            let _ = crate::notify::show(&app, &title, "", crate::notify::Leads::Tab(first));
        });
    }
}

fn take_in(book: &mut Book, what: &Value) -> Vec<u32> {
    let mut ids = Vec::new();
    let sent = what["tabs"].as_array().into_iter().flatten();
    let group = what["group"]["name"].as_str().map(|n| clamp_text(n, 40));
    // One of that name is there already: it is the same one, seen from here.
    let mut into = (group.as_ref().filter(|n| !n.is_empty()))
        .and_then(|n| book.groups.iter().find(|g| g.name == *n))
        .map(|g| g.id);
    for t in sent.take(MOST_AT_ONCE) {
        let Some(url) = t["url"].as_str().filter(|u| web(u)) else {
            continue;
        };
        let had = |x: &&Tab| into.is_some() && x.group == into && x.url == url;
        if let Some(t) = book.tabs.iter().find(had) {
            ids.push(t.id);
            continue;
        }
        let id = book.open(None, false);
        if let Some(tab) = book.get_mut(id) {
            tab.url = url.to_owned();
            tab.unopened = true;
            tab.title = match t["title"].as_str().map(|t| clamp_text(t, 300)) {
                Some(title) if !title.is_empty() => title,
                _ => (Url::parse(url).ok())
                    .and_then(|u| u.host_str().map(str::to_owned))
                    .unwrap_or_default(),
            };
        }
        if let Some(name) = &group {
            let new = into.is_none();
            into = book.group(id, into);
            if let Some(g) = book.groups.iter_mut().find(|g| new && Some(g.id) == into) {
                g.name = name.clone();
                let colour = what["group"]["colour"]
                    .as_str()
                    .and_then(|c| c.parse().ok());
                g.colour = colour.filter(|c| (1..=6).contains(c)).unwrap_or(g.colour);
            }
        }
        ids.push(id);
    }
    ids
}

// ---- what the page asks --------------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case")]
enum Ask {
    /// How it stands. `fresh`: ask the server for the devices again.
    State {
        #[serde(default)]
        fresh: bool,
    },
    /// What is kept in step from now on. `forget`: this computer's copy comes off the server.
    Set {
        tabs: bool,
        settings: bool,
        #[serde(default)]
        forget: bool,
    },
    /// The app's page says how it is set, at the start and whenever that changes.
    Look {
        look: Now,
    },
    Send {
        target: String,
        #[serde(default)]
        tabs: Vec<u32>,
        group: Option<u32>,
    },
    /// What is open on the other computers.
    Others,
    Rename {
        id: String,
        name: String,
    },
    Remove {
        id: String,
    },
}

const NO_KEY: &str = "Open Passwords on this computer first. What you send is locked with your vault, so that only your own devices can read it.";

const FIRST_ONLY: &str = "Only your first profile is kept in step.";

pub async fn run(app: &Space, call: &Value) -> Result<Value, String> {
    if app.is_private() {
        return Err("Not from a private window.".into());
    }
    let ask = Ask::deserialize(call).map_err(|_| "The browser does not know how to do that.")?;
    match ask {
        Ask::State { fresh } => {
            if fresh {
                mem(app, |m| m.devices = Value::Null);
                pass(app).await;
            }
        }
        Ask::Set {
            tabs,
            settings,
            forget,
        } => {
            if app.no() != FIRST {
                return Err(FIRST_ONLY.into());
            }
            set(app, tabs, settings, forget).await?;
        }
        Ask::Look { look } => {
            let known = ["layout", "side", "marks", "colours", "mode"];
            let look: Now = (look.into_iter())
                .filter(|(k, _)| known.contains(&k.as_str()))
                .collect();
            if mem(app, |m| {
                std::mem::replace(&mut m.look, look.clone()) != look
            }) {
                touched(&first(app));
            }
        }
        Ask::Send {
            target,
            tabs,
            group,
        } => return send(app, target, tabs, group).await,
        Ask::Others => {
            if app.no() != FIRST {
                return Err(FIRST_ONLY.into());
            }
            let all = link(app, "others", json!([])).await?;
            return Ok(others(&all, &mem(app, |m| m.devices.clone())));
        }
        Ask::Rename { id, name } => {
            let name = clamp_text(&name, 60);
            if name.is_empty() {
                return Err("Give it a name.".into());
            }
            link(app, "rename", json!([id, name])).await?;
            again(app).await;
        }
        // The server lets a device remove itself only. The person is signed in on Promptly's page.
        Ask::Remove { id } => {
            keep::ask(app, "device-remove", &json!({ "id": id })).await?;
            again(app).await;
        }
    }
    Ok(state(app))
}

/// The lists that could be opened, each under the name its device has now.
fn others(all: &Value, devices: &Value) -> Value {
    let name = |id: &Value| {
        let of = (devices.as_array().into_iter().flatten()).find(|d| d["id"] == *id);
        of.map(|d| d["name"].clone())
    };
    let one = |l: &Value| {
        let open = &l["open"];
        open["tabs"].is_array().then(|| {
            json!({
                "device": l["device"], "name": name(&l["device"]).unwrap_or(open["name"].clone()),
                "at": open["at"], "groups": open["groups"], "tabs": open["tabs"],
            })
        })
    };
    (all.as_array().into_iter().flatten())
        .filter_map(one)
        .collect()
}

async fn again(app: &AppHandle) {
    mem(app, |m| m.devices = Value::Null);
    pass(app).await;
}

async fn set(app: &Space, tabs: bool, settings: bool, forget: bool) -> Result<(), String> {
    if (tabs || settings) && mem(app, |m| m.key.is_none()) {
        return Err(NO_KEY.into());
    }
    {
        let _one = PASS.lock().await;
        let was = mem(app, |m| {
            let was = m.kept.tabs;
            let k = &mut m.kept;
            if was != tabs {
                anew(k);
            }
            if k.settings != settings {
                (k.sets, k.sets_rev, k.sets_there) = (Sets::default(), 0, false);
            }
            (k.tabs, k.settings) = (tabs, settings);
            k.forget |= forget;
            // What there is has to be looked at from the start.
            m.devices = Value::Null;
            was
        });
        if was != tabs {
            with(app, |i| loosen(&mut i.book));
            flush(app);
        }
        save(app);
    }
    pass(app).await;
    Ok(())
}

/// These tabs are only this computer's now.
fn loosen(book: &mut Book) {
    book.synced = None;
    book.tabs.iter_mut().for_each(|t| t.sid = None);
    book.groups.iter_mut().for_each(|g| g.sid = None);
}

/// `app`: the profile the tabs are in.
async fn send(
    app: &Space,
    target: String,
    tabs: Vec<u32>,
    group: Option<u32>,
) -> Result<Value, String> {
    if mem(app, |m| m.key.is_none()) {
        return Err(NO_KEY.into());
    }
    let (list, group) = with(app, |i| {
        let list: Vec<(String, String)> = (i.book.tabs.iter())
            .filter(|t| tabs.contains(&t.id) || (group.is_some() && t.group == group))
            .filter(|t| may_leave(t))
            .map(|t| (t.url.clone(), clamp_text(&t.title, 300)))
            .collect();
        let named = |g: &&super::Group| Some(g.id) == group;
        let group = (i.book.groups.iter().find(named))
            .map(|g| json!({ "name": g.name, "colour": g.colour.to_string() }));
        (list, group)
    });
    if list.is_empty() {
        return Err("Only web pages can be sent.".into());
    }
    if list.len() > MOST_AT_ONCE {
        return Err(format!("{MOST_AT_ONCE} tabs at once is the most."));
    }
    if mem(app, |m| m.devices.is_null()) {
        pass(app).await;
    }
    let devices = mem(app, |m| m.devices.clone());
    let of =
        |f: &dyn Fn(&&Value) -> bool| devices.as_array().into_iter().flatten().find(f).cloned();
    let to = of(&|d| d["id"] == target.as_str());
    if to.is_some_and(|d| d["ready"] != json!(true)) {
        // A browser with the extension, or an older app: one by one, with the open vault's key.
        for (url, title) in &list {
            let m = json!({ "t": "bs:send", "target": target, "url": url, "title": title });
            passwords::ask_worker(app, &m).await.map_err(|e| match e.as_str() {
                "Unlock to see this." => "Unlock Passwords first. That device can only be sent tabs while your vault is open here.".to_owned(),
                _ => e,
            })?;
        }
        return Ok(json!({ "sent": list.len() }));
    }
    let me = of(&|d| d["current"] == json!(true));
    let from = me.and_then(|d| d["name"].as_str().map(str::to_owned));
    let tabs: Vec<Value> = (list.iter())
        .map(|(url, title)| json!({ "url": url, "title": title }))
        .collect();
    let mut what =
        json!({ "v": 1, "from": from.unwrap_or_else(computer), "at": now(), "tabs": tabs });
    if let Some(group) = group {
        what["group"] = group;
    }
    let one = Out {
        id: new_id(),
        target,
        at: now(),
        what,
    };
    let id = one.id.clone();
    mem(app, |m| {
        let old = now() - REMEMBER;
        m.kept.out.retain(|o| o.at > old);
        m.kept.out.push(one);
    });
    save(app);
    let _one = PASS.lock().await;
    let sent = post(app).await;
    let waits = mem(app, |m| m.kept.out.iter().any(|o| o.id == id));
    match sent {
        Err(f) if !f.offline && waits => {
            mem(app, |m| m.kept.out.retain(|o| o.id != id));
            save(app);
            Err(f.why)
        }
        _ => Ok(json!({ "sent": list.len(), "later": waits })),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_is_a_uuid() {
        let id = new_id();
        assert_eq!(id.len(), 36);
        assert!(id
            .bytes()
            .all(|b| b == b'-' || b.is_ascii_hexdigit() && !b.is_ascii_uppercase()));
        assert_ne!(id, new_id());
    }

    #[test]
    fn what_was_sent_comes_in_at_the_end_and_unseen() {
        let mut b = Book::default();
        let a = b.open(Some(&"https://here.example/".parse().unwrap()), true);
        b.group(a, None);
        let ids = take_in(
            &mut b,
            &json!({ "tabs": [
                { "url": "https://one.example/x", "title": "" },
                { "url": "javascript:alert(1)", "title": "no" },
                { "url": "https://two.example/", "title": "Two\u{7}" },
            ]}),
        );
        assert_eq!(ids.len(), 2);
        assert_eq!(b.active, Some(a));
        let t = b.get(ids[0]).unwrap();
        assert_eq!((t.title.as_str(), t.group), ("one.example", None));
        assert_eq!(b.tabs.last().unwrap().title, "Two");
        // A group is one here too, and sent again it is not there twice.
        let trip = json!({ "group": { "name": "Trip", "colour": "4" }, "tabs": [
            { "url": "https://three.example/", "title": "Three" },
        ]});
        let first = take_in(&mut b, &trip);
        assert_eq!(take_in(&mut b, &trip), first);
        let g = b.groups.iter().find(|g| g.name == "Trip").unwrap();
        assert_eq!((g.colour, b.get(first[0]).unwrap().group), (4, Some(g.id)));
    }

    #[test]
    fn a_list_from_elsewhere_has_the_name_its_device_has_now() {
        let all = json!([
            { "device": "b", "open": { "name": "OLD", "at": 5, "groups": [], "tabs": [] } },
            // One that did not open with the key here.
            { "device": "c", "open": null },
        ]);
        let said = others(&all, &json!([{ "id": "b", "name": "Kitchen" }]));
        assert_eq!(said.as_array().unwrap().len(), 1);
        assert_eq!(
            (&said[0]["name"], &said[0]["at"]),
            (&json!("Kitchen"), &json!(5))
        );
        assert_eq!(others(&all, &Value::Null)[0]["name"], "OLD");
    }

    #[test]
    fn the_list_of_what_is_open_leaves_out_what_may_not_leave() {
        let mut b = Book::default();
        b.open(
            Some(&"https://me:pw@secret.example/".parse().unwrap()),
            true,
        );
        b.open(None, false);
        let a = b.open(Some(&"https://here.example/".parse().unwrap()), true);
        let (list, print) = open_list(&b, 5_000_000, 100);
        assert_eq!(list["tabs"].as_array().unwrap().len(), 1);
        assert!(!list.to_string().contains("secret"));
        let t = b.get_mut(a).unwrap();
        (t.title, t.seen) = ("(1) Here".into(), 40);
        let (list, same) = open_list(&b, 5_000_000, 100);
        assert_eq!(same, print);
        assert_eq!(list["tabs"][0]["used"], 4_940_000);
        b.get_mut(a).unwrap().url = "https://here.example/2".into();
        assert_ne!(open_list(&b, 5_000_000, 100).1, print);
        // Of a private window there is nothing to list.
        for t in &mut b.tabs {
            t.id += crate::web::space::PRIVATE_FROM << 22;
        }
        let (list, _) = open_list(&b, 5_000_000, 100);
        assert_eq!(list["tabs"], json!([]));
    }
}
