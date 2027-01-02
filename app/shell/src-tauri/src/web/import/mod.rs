//! "Import from another browser": bookmarks and history of Chrome, Edge, Brave and Firefox, and
//! the bookmarks file every browser can write.
//!
//! A profile is read once the person has chosen it and pressed Import. Until then only its name is
//! known (`find`). Passwords are left alone: Chrome locks them to itself, so the person exports
//! them there and the vault's own importer takes the file.
//!
//! Bookmarks go where the browser has them, which the Passwords extension keeps as the vault's.
//! The page only ever names a profile by what `find` called it. Nothing that is read is logged.

mod find;
mod html;
mod plan;
mod read;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{come_forward, event, history, passwords, window, Space};
use crate::state::lock;
use find::{Roots, Source};
use plan::{Make, Mark, Parent, Skipped};
use read::Found;

/// Bookmarks made in one go. Few enough that the bar shows how far it is.
const AT_ONCE: usize = 250;
const VISITS_AT_ONCE: usize = 5_000;
/// Thousands of new bookmarks are each locked away for the vault.
const VAULT_SECONDS: u64 = 280;

#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "kebab-case")]
enum Ask {
    /// The browsers on this computer.
    Find,
    Start(Start),
    /// A bookmarks file the person chooses.
    File {
        place: Place,
    },
    /// The person's own bookmarks, to a file they choose.
    Save,
    Stop,
    Undo,
    /// Opens the vault where it takes in passwords.
    Passwords,
}

#[derive(Debug, Deserialize)]
struct Start {
    from: String,
    bookmarks: bool,
    history: bool,
    place: Place,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Place {
    /// In one folder, named after the browser.
    Folder,
    /// Each where it was: on the bar, or in the other bookmarks.
    Bar,
}

#[derive(Debug, Default, Serialize)]
struct Done {
    from: String,
    bookmarks: Option<Brought>,
    history: Option<Past>,
    /// Sentences about what could not be read.
    problems: Vec<String>,
    stopped: bool,
}

#[derive(Debug, Default, Serialize)]
struct Brought {
    added: usize,
    skipped: Skipped,
    /// The browser would not have these.
    failed: usize,
    /// They are in the vault, and the server has them.
    in_vault: bool,
}

#[derive(Debug, Default, Serialize)]
struct Past {
    pages: usize,
    visits: usize,
    /// There was more, from longer ago.
    older: bool,
}

static BUSY: AtomicBool = AtomicBool::new(false);
static STOP: AtomicBool = AtomicBool::new(false);
/// What the last import made, by the browser's own numbers, until the app closes, and in which
/// profile: another has bookmarks with the same numbers.
static MADE: Mutex<(u32, Vec<String>)> = Mutex::new((0, Vec::new()));

/// One at a time.
struct Turn;

impl Turn {
    fn take() -> Result<Self, String> {
        if BUSY.swap(true, Ordering::SeqCst) {
            return Err("An import is already going on.".into());
        }
        STOP.store(false, Ordering::SeqCst);
        Ok(Self)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

fn stopped() -> bool {
    STOP.load(Ordering::SeqCst)
}

pub async fn run(app: &Space, call: &Value) -> Result<Value, String> {
    let ask = Ask::deserialize(call).map_err(|_| "The browser does not know how to do that.")?;
    match ask {
        Ask::Find => Ok(json!(sources().await)),
        Ask::Start(what) => {
            let _turn = Turn::take()?;
            let found = sources().await.into_iter().find(|s| s.id == what.from);
            let from = found.ok_or("That browser is not there any more.")?;
            Ok(json!(bring(app, from, &what).await))
        }
        Ask::File { place } => {
            let _turn = Turn::take()?;
            let Some(path) = pick(app, None).await? else {
                return Ok(Value::Null);
            };
            say(app, "reading", 0, 0);
            let found = blocking(move || read::file(&path)).await?;
            let mut done = Done::default();
            let folder = (place == Place::Folder).then_some("Imported bookmarks");
            match put(app, found, folder).await {
                Ok(b) => done.bookmarks = Some(b),
                Err(e) => done.problems.push(e),
            }
            done.stopped = stopped();
            Ok(json!(done))
        }
        Ask::Save => {
            let m = json!({ "t": "bookmarkExport" });
            let all = passwords::ask_worker_within(app, &m, 60).await?;
            let text = all.as_str().ok_or("Your bookmarks could not be read.")?;
            let text = text.to_owned();
            let Some(path) = pick(app, Some("Promptly bookmarks.html")).await? else {
                return Ok(json!(false));
            };
            blocking(move || {
                std::fs::write(path, text).map_err(|_| "The file could not be saved there.".into())
            })
            .await?;
            Ok(json!(true))
        }
        Ask::Stop => {
            STOP.store(true, Ordering::SeqCst);
            Ok(Value::Null)
        }
        Ask::Undo => {
            let _turn = Turn::take()?;
            undo(app).await
        }
        Ask::Passwords => {
            come_forward(app).await?;
            passwords::show(app, "vault", Some("#/transfer"));
            Ok(Value::Null)
        }
    }
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let done = tauri::async_runtime::spawn_blocking(f).await;
    done.map_err(|_| "That could not be read.".to_owned())?
}

async fn sources() -> Vec<Source> {
    let find = || Ok(Roots::of_this_computer().map_or_else(Vec::new, |r| find::find(&r)));
    blocking(find).await.unwrap_or_default()
}

/// Says how far it is.
fn say(app: &Space, step: &str, done: usize, of: usize) {
    let detail = json!({ "step": step, "done": done, "of": of });
    event(app, "web-import", &detail);
}

/// One that fails does not keep the other from coming.
async fn bring(app: &Space, from: Source, what: &Start) -> Done {
    let mut done = Done {
        from: from.name(),
        ..Done::default()
    };
    let Some(work) = super::dir(app).map(|at| at.join("import")) else {
        return done;
    };
    let browser = from.browser;
    let folder = (what.place == Place::Folder).then(|| from.name());
    if what.bookmarks {
        say(app, "reading", 0, 0);
        let (from, work) = (from.clone(), work.clone());
        let brought = match blocking(move || read::bookmarks(&from, &work)).await {
            Ok(found) => put(app, found, folder.as_deref()).await,
            Err(e) => Err(format!("{browser}'s bookmarks did not come along. {e}")),
        };
        match brought {
            Ok(b) => done.bookmarks = Some(b),
            Err(e) => done.problems.push(e),
        }
    }
    if what.history && !stopped() {
        say(app, "history", 0, 0);
        let now = SystemTime::now().duration_since(UNIX_EPOCH);
        let now = now.map_or(0, |d| d.as_millis() as i64);
        match blocking(move || read::history(&from, &work, now)).await {
            Ok((visits, older)) => done.history = Some(remember(app, visits, older).await),
            Err(e) => {
                let e = format!("{browser}'s history did not come along. {e}");
                done.problems.push(e);
            }
        }
    }
    done.stopped = stopped();
    done
}

async fn remember(app: &Space, visits: Vec<history::Visit>, mut older: bool) -> Past {
    let of = visits.len();
    let mut pages = std::collections::HashSet::new();
    let (mut n, mut tried, mut rest) = (0, 0, visits.into_iter());
    loop {
        let some: Vec<_> = rest.by_ref().take(VISITS_AT_ONCE).collect();
        if some.is_empty() || stopped() {
            break;
        }
        let urls: Vec<String> = some.iter().map(|v| v.url.clone()).collect();
        let taken = history::add_many(app, some);
        // The newest come first, so what the history has no room for is at the end.
        older |= taken < urls.len();
        pages.extend(urls.into_iter().take(taken));
        n += taken;
        tried += VISITS_AT_ONCE;
        say(app, "history", tried.min(of), of);
        tokio::task::yield_now().await;
    }
    Past {
        pages: pages.len(),
        visits: n,
        older,
    }
}

// ---- bookmarks -------------------------------------------------------------------------------------

/// Makes a run of bookmarks and answers with their numbers, `null` for one that was refused. `in`
/// is a folder further up in the same run, `id` one that was there before.
#[cfg(windows)]
const MAKE: &str = r#"(async (list) => {
  const ids = [];
  for (const m of list) {
    try {
      const parentId = m.id ?? ids[m.in];
      ids.push(parentId ? (await chrome.bookmarks.create({ parentId, title: m.title, url: m.url })).id : null);
    } catch { ids.push(null); }
  }
  return ids;
})"#;

/// The last made goes first, so that a folder is empty by its turn. One the person has put
/// something in since stays.
#[cfg(windows)]
const UNMAKE: &str = r#"(async (ids) => {
  let gone = 0;
  for (const id of ids) try { await chrome.bookmarks.remove(id); gone++; } catch {}
  return gone;
})"#;

/// What `MAKE` is told of one run. `ids`: what was made of all before it.
fn told(run: &[Make], start: usize, ids: &[Option<String>]) -> Value {
    let one = |m: &Make| {
        let mut v = json!({ "title": m.title });
        if let Some(url) = &m.url {
            v["url"] = json!(url);
        }
        match &m.parent {
            Parent::Had(id) => v["id"] = json!(id),
            Parent::Made(n) if *n >= start => v["in"] = json!(n - start),
            // Its folder was refused: so is this.
            Parent::Made(n) => match &ids[*n] {
                Some(id) => v["id"] = json!(id),
                None => v["in"] = json!(-1),
            },
        }
        v
    };
    run.iter().map(one).collect()
}

async fn put(app: &Space, found: Found, folder: Option<&str>) -> Result<Brought, String> {
    let had: Vec<Mark> = serde_json::from_value(passwords::bookmarks(app).await?)
        .map_err(|_| "Your bookmarks could not be read.")?;
    let folder = folder.map(str::to_owned);
    let (make, skipped) = blocking(move || plan::plan(&had, found, folder.as_deref())).await?;
    let mut done = Brought {
        skipped,
        ..Brought::default()
    };
    if make.is_empty() {
        lock(&MADE).1.clear();
        done.in_vault = true;
        return Ok(done);
    }
    let mut ids: Vec<Option<String>> = Vec::with_capacity(make.len());
    let mut wrong = None;
    say(app, "bookmarks", 0, make.len());
    for run in make.chunks(AT_ONCE) {
        if stopped() {
            break;
        }
        let list = told(run, ids.len(), &ids);
        #[cfg(target_os = "macos")]
        let made = super::mac::marks::run(app, "make", &[list]);
        #[cfg(windows)]
        let made = passwords::in_extension_within(app, &format!("{MAKE}({list})"), 60).await;
        let made = made.and_then(|v| {
            serde_json::from_value::<Vec<Option<String>>>(v)
                .ok()
                .filter(|v| v.len() == run.len())
                .ok_or_else(|| "The bookmarks could not all be saved.".to_owned())
        });
        match made {
            Ok(made) => ids.extend(made),
            Err(e) => {
                wrong = Some(e);
                break;
            }
        }
        say(app, "bookmarks", ids.len(), make.len());
    }
    let pages = |wanted: bool| {
        let all = make.iter().zip(&ids);
        all.filter(|(m, id)| m.url.is_some() && id.is_some() == wanted)
            .count()
    };
    (done.added, done.failed) = (pages(true), pages(false));
    let made: Vec<String> = ids.iter().flatten().cloned().collect();
    let any = !made.is_empty();
    *lock(&MADE) = (app.no(), made);
    match wrong {
        Some(e) if !any => return Err(e),
        // They are counted as what would not go.
        Some(_) => done.failed += make[ids.len()..].iter().filter(|m| m.url.is_some()).count(),
        None => {}
    }
    say(app, "vault", 0, 0);
    done.in_vault = any
        && to_vault(app).await.is_some_and(|s| {
            s["on"] == json!(true) && s["error"].is_null() && s["away"] != json!(true)
        });
    Ok(done)
}

/// Has the extension bring the vault up to date, which it would also do by itself in a moment.
/// Says how that stands, or nothing when the vault is locked.
async fn to_vault(app: &Space) -> Option<Value> {
    if !super::with(app, |i| i.unlocked) {
        return None;
    }
    let m = json!({ "t": "bookmarkSyncNow" });
    passwords::ask_worker_within(app, &m, VAULT_SECONDS)
        .await
        .ok()
}

async fn undo(app: &Space) -> Result<Value, String> {
    let mut ids = {
        let mut made = lock(&MADE);
        if !made.1.is_empty() && made.0 != app.no() {
            return Err("That import was in another profile. Go back to it to undo it.".into());
        }
        std::mem::take(&mut made.1)
    };
    let all = ids.len() as u64;
    // The vault may be waiting for an answer about something else: that stays the person's.
    let m = json!({ "t": "bookmarkState" });
    let waits = passwords::ask_worker_within(app, &m, 30).await;
    let waits = waits.map_or(true, |s| !s["held"].is_null());
    ids.reverse();
    let mut gone = 0;
    for (n, some) in ids.chunks(AT_ONCE).enumerate() {
        #[cfg(target_os = "macos")]
        let done = super::mac::marks::run(app, "unmake", &[json!(some)]);
        #[cfg(windows)]
        let done = {
            let script = format!("{UNMAKE}({})", json!(some));
            passwords::in_extension_within(app, &script, 60).await
        };
        let n = match done {
            Ok(n) => n,
            Err(e) => {
                // What is left can be tried again.
                let mut rest = ids.split_off(n * AT_ONCE);
                rest.reverse();
                lock(&MADE).1 = rest;
                return Err(e);
            }
        };
        gone += n.as_u64().unwrap_or(0);
        say(app, "undo", gone as usize, all as usize);
    }
    // So many at once, and the vault asks whether that is right. The person has just said so, for
    // these and no more.
    say(app, "vault", 0, 0);
    if let Some(state) = to_vault(app).await.filter(|_| !waits) {
        let held = &state["held"];
        let ours = held["fromVault"] == json!(0)
            && held["fromBrowser"].as_u64().is_some_and(|n| n <= gone);
        if ours {
            let m = json!({ "t": "bookmarkAnswer", "go": true });
            let _ = passwords::ask_worker_within(app, &m, VAULT_SECONDS).await;
        }
    }
    Ok(json!({ "gone": gone, "left": all - gone }))
}

// ---- files -----------------------------------------------------------------------------------------

/// Asks for a bookmarks file, or with `save` for where to put one.
async fn pick(app: &Space, save: Option<&'static str>) -> Result<Option<PathBuf>, String> {
    // A debug build can be told the answer, for a test with nobody there.
    #[cfg(debug_assertions)]
    if let Some(path) = std::env::var_os("PP_IMPORT_PICK") {
        let path = PathBuf::from(path);
        return Ok(Some(match save {
            Some(name) => path.with_file_name(name),
            None => path,
        }));
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let main = window::main(app).ok_or("The window is not there.")?;
    app.run_on_main_thread(move || {
        let ask = rfd::FileDialog::new()
            .set_parent(&main)
            .add_filter("Bookmarks file", &["html", "htm"]);
        let _ = tx.send(match save {
            Some(name) => ask
                .set_title("Save your bookmarks")
                .set_file_name(name)
                .save_file(),
            None => ask.set_title("Choose a bookmarks file").pick_file(),
        });
    })
    .map_err(|_| "The file window could not be opened.")?;
    Ok(rx.await.unwrap_or(None))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_says_where_each_goes() {
        let make = |parent, url: Option<&str>| Make {
            parent,
            title: "t".into(),
            url: url.map(str::to_owned),
        };
        let run = [
            make(Parent::Had("1".into()), None),
            make(Parent::Made(2), Some("https://a.example/")),
            make(Parent::Made(0), None),
            make(Parent::Made(1), None),
        ];
        let ids = [Some("40".to_owned()), None];
        assert_eq!(
            told(&run, 2, &ids),
            json!([
                { "title": "t", "id": "1" },
                { "title": "t", "url": "https://a.example/", "in": 0 },
                { "title": "t", "id": "40" },
                { "title": "t", "in": -1 },
            ])
        );
    }

    #[test]
    fn the_page_cannot_name_a_folder_to_read() {
        let ask = |v: Value| Ask::deserialize(&v).is_ok();
        assert!(ask(json!({ "do": "find" })));
        assert!(ask(
            json!({ "do": "start", "from": "chrome/Default", "bookmarks": true, "history": false, "place": "folder" })
        ));
        assert!(!ask(json!({ "do": "start", "path": "C:/" })));
        assert!(!ask(json!({ "do": "file", "place": "elsewhere" })));
    }
}
