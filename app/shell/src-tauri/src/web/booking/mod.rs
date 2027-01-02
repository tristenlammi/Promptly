//! The browser in which Promptly books an appointment for the person (`docs/booking-plan.md`).
//!
//! The steps come over the line from the person's own server (`pp-feed`), and are done here in a
//! browser that has nothing of the person's: a folder of its own, no Passwords in it, none of
//! their tabs, and no way to their Promptly or to a machine at home (`gate`, `proxy`). It is no
//! `Space`, so none of what belongs to those (history, keys, profiles, notes) can be reached from
//! here. It works in a window of its own that is out of sight until the person wants to see it
//! (`window`).
//!
//! The app is the lock, whatever the server says: `agent.js` stops at every button that books,
//! pays, signs in or sends, and only the one the person has said yes to is let through, by name.

mod gate;
mod login;
mod mask;
mod proxy;
mod steps;
mod watch;
mod window;

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use pp_feed::hands::{Handed, Hands, Step};
use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::{watch as flag, OnceCell};
use url::Url;

use super::trouble::Trouble;
use crate::state::{lock, Shell};

/// Tabs of one booking. A page that opens one after another is held back.
const MOST_TABS: usize = 8;

#[derive(Default)]
pub struct Booking {
    now: Mutex<Now>,
    /// Is the window in sight?
    seen: flag::Sender<bool>,
    /// Has the person taken it over? What is asked for meanwhile waits.
    held: flag::Sender<bool>,
    /// Where all it loads goes out (`proxy`), once it was needed.
    way: OnceCell<u16>,
    /// The window and the web views are made and closed one at a time.
    making: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone, Default)]
struct Tab {
    id: u32,
    url: String,
    title: String,
    loading: bool,
    /// Another page was asked for, and nothing of it is there yet: what is there is the old one.
    going: bool,
    back: bool,
    trouble: Option<Trouble>,
}

/// What a page asked in a small window of its own (`confirm()`), and which press led to it.
#[derive(Debug, Clone, PartialEq)]
struct Question {
    words: String,
    tab: u32,
    press: Value,
    /// The name that press had been let through with.
    name: Option<String>,
}

/// The booking under way. All of it goes when that is over.
#[derive(Default)]
struct Now {
    tabs: Vec<Tab>,
    front: Option<u32>,
    /// Never given out twice, not even to another booking.
    last: u32,
    why: Option<String>,
    /// The pages may know who the person is: something about them was typed, they were signed in,
    /// or they used the window themselves. From then on no button only goes on.
    about: bool,
    hidden: mask::Hidden,
    /// Names of buttons with something of the person's in them, by what was told of them.
    names: HashMap<String, String>,
    /// The press that is being done.
    press: Option<(u32, Value, Option<String>)>,
    question: Option<Question>,
    /// When the window came up, or to the front: the page has the keyboard then without a click.
    up: Option<Instant>,
    /// It is signing in. Nobody looks on meanwhile.
    veiled: bool,
    /// The last picture that went to who looks on, and when.
    view: Option<(u64, Instant)>,
    /// The words of the one that may be said yes to, just now.
    yes: Option<String>,
    /// What pages said in small windows.
    said: Vec<String>,
    /// The tab that the last press opened.
    opened: Option<u32>,
    /// The site that was signed in to.
    signed: Option<String>,
    /// Logins that were tried, and the one that was chosen, by site.
    tried: HashSet<String>,
    chosen: HashMap<String, String>,
    waits_for_vault: bool,
    /// The engine ended by itself.
    dead: bool,
}

impl Now {
    fn tab(&self, id: u32) -> Option<&Tab> {
        self.tabs.iter().find(|t| t.id == id)
    }
}

fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Now) -> T) -> T {
    f(&mut lock(&app.state::<Shell>().web.booking.now))
}

/// Something of a tab has changed.
fn change(app: &AppHandle, id: u32, f: impl FnOnce(&mut Tab)) {
    with(app, |n| n.tabs.iter_mut().find(|t| t.id == id).map(f));
    window::tell(app);
}

fn feed(app: &AppHandle) -> pp_feed::Feed {
    app.state::<Shell>().promptly.feed.clone()
}

fn own_promptly(app: &AppHandle) -> Option<Url> {
    crate::promptly::at_home(app).map(|(url, _)| url)
}

fn may_open(app: &AppHandle, url: &Url) -> Result<(), &'static str> {
    gate::may_open(url, own_promptly(app).as_ref(), gate::local_too())
}

struct Outside(AppHandle);

impl proxy::Rules for Outside {
    fn own(&self) -> Option<Url> {
        own_promptly(&self.0)
    }
    fn local(&self) -> bool {
        gate::local_too()
    }
}

/// The port of the way out.
async fn way(app: &AppHandle) -> Result<u16, String> {
    let begin = || proxy::start(Outside(app.clone()));
    let web = &app.state::<Shell>().web;
    let port = web.booking.way.get_or_try_init(begin).await;
    port.copied().map_err(|e| {
        tracing::warn!("the booking browser has no way out: {e}");
        "The booking browser could not be started.".into()
    })
}

// ---- for the line ----------------------------------------------------------------------------------

struct Booker(AppHandle);

#[async_trait::async_trait]
impl Hands for Booker {
    async fn hand(&self, step: Step) -> Result<Handed, String> {
        let done = steps::hand(&self.0, step).await;
        with(&self.0, |n| masked(n, done))
    }

    fn show(&self, why: Option<String>, watch: bool) {
        let app = self.0.clone();
        tauri::async_runtime::spawn(async move { window::show(&app, why, !watch).await });
    }

    fn hide(&self) {
        let app = self.0.clone();
        tauri::async_runtime::spawn(async move { window::hide(&app) });
    }

    async fn view(&self, fresh: bool) -> Option<String> {
        watch::view(&self.0, fresh).await
    }

    async fn end(&self) {
        end(&self.0).await;
    }
}

/// The last look at what goes to the server: nothing of the person's is in it.
fn masked(n: &mut Now, done: Result<Handed, String>) -> Result<Handed, String> {
    let mut done = done.map_err(|e| n.hidden.mask(&e))?;
    done.text = done.text.map(|t| n.hidden.mask(&t));
    if let Some(ask) = &mut done.ask {
        for key in ["label", "title", "url", "host"] {
            let Some(raw) = ask[key].as_str() else {
                continue;
            };
            let told = n.hidden.mask(raw);
            if key == "label" && told != raw {
                n.names.insert(told.clone(), raw.to_owned());
            }
            ask[key] = told.into();
        }
    }
    Ok(done)
}

/// Whether something is being booked.
fn working(app: &AppHandle) -> bool {
    #[cfg(all(target_os = "macos", debug_assertions))]
    if TRIES.load(std::sync::atomic::Ordering::SeqCst) {
        return true;
    }
    feed(app).status().booking.working
}

/// There is no server to book for while it is tried.
#[cfg(all(target_os = "macos", debug_assertions))]
static TRIES: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// For trying it on a Mac (`mac/drive.rs`): one step, as the server would have it done.
#[cfg(all(target_os = "macos", debug_assertions))]
pub async fn tried(app: &AppHandle, said: &Value) -> Result<Value, String> {
    let word = |k: &str| said[k].as_str().map(str::to_owned);
    let on = said["end"] != true;
    TRIES.store(on, std::sync::atomic::Ordering::SeqCst);
    if !on {
        end(app).await;
        return Ok(Value::Null);
    }
    if said["show"] == true {
        window::show(app, None, true).await;
        return Ok(Value::Null);
    }
    let (tool, args) = (word("tool").unwrap_or_default(), said["args"].clone());
    let allowed = word("allowed");
    let step = Step {
        tool,
        args,
        allowed,
    };
    let done = Booker(app.clone()).hand(step).await?;
    Ok(
        serde_json::json!({ "text": done.text, "image": done.image.map(|i| i.len()), "ask": done.ask }),
    )
}

/// The app has started: this computer can book, if the person turns it on.
pub fn begin(app: &AppHandle) {
    feed(app).hands_are(Arc::new(Booker(app.clone())));
}

/// The booking is over: its pages close, and what was typed for the person is forgotten.
async fn end(app: &AppHandle) {
    let web = &app.state::<Shell>().web;
    web.booking.seen.send_replace(false);
    web.booking.held.send_replace(false);
    let _one = web.booking.making.lock().await;
    window::close(app).await;
    with(app, |n| {
        let last = n.last;
        *n = Now {
            last,
            ..Now::default()
        };
    });
}

/// Passwords was unlocked. A booking that waited for it goes on by itself, out of sight again.
pub fn unlocked(app: &AppHandle) {
    if with(app, |n| std::mem::take(&mut n.waits_for_vault)) {
        window::hide(app);
        feed(app).hand_done();
    }
}

// ---- for the app's own pages ------------------------------------------------------------------------

/// From the settings, or from the strip over a page that is booked at.
pub async fn asked(page: &Webview, op: &str, args: &Value) -> Result<Value, String> {
    let app = page.app_handle();
    if page.label() == window::BAR {
        return window::asked(app, op, args).await;
    }
    let on = args["on"].as_bool().unwrap_or(false);
    let feed = feed(app);
    match op {
        "on" => feed.book_here(on).await,
        "logins" => feed.use_logins(on),
        "show" => window::show(app, None, false).await,
        "forget" => forget(app).await?,
        _ => return Err("The app does not know that.".into()),
    }
    crate::promptly::tell(app);
    Ok(Value::Null)
}

/// Deletes the cookies and sign-ins of the places that were booked at.
async fn forget(app: &AppHandle) -> Result<(), String> {
    if working(app) {
        return Err("Something is being booked right now. Try again when that's done.".into());
    }
    end(app).await;
    let at = window::folder(app);
    // The engine lets go of its folder a moment after its last page has closed.
    for _ in 0..60 {
        #[cfg(target_os = "macos")]
        if !super::mac::delete(app, &at).await {
            tokio::time::sleep(Duration::from_millis(250)).await;
            continue;
        }
        let at = at.clone();
        let gone = tauri::async_runtime::spawn_blocking(move || super::private::clear(&at)).await;
        if gone.unwrap_or(false) {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    Err("That could not be cleared just now. Try again in a moment.".into())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn nothing_of_the_persons_goes_to_the_server() {
        let mut n = Now::default();
        n.hidden.add("Robin Example");
        let ask = json!({
            "why": "confirm", "label": "Book for Robin Example", "title": "Robin Example",
            "url": "https://x.example/?n=Robin%20Example", "host": "x.example", "tab": 1,
            "logins": [{ "id": "1", "name": "robin example" }],
        });
        let done = Handed {
            text: Some("Hello ROBIN EXAMPLE".into()),
            image: None,
            ask: Some(ask),
        };
        let done = masked(&mut n, Ok(done)).unwrap();
        assert_eq!(done.text.unwrap(), "Hello (your details)");
        let ask = done.ask.unwrap();
        assert_eq!(ask["label"], "Book for (your details)");
        assert_eq!(ask["title"], "(your details)");
        assert_eq!(ask["url"], "https://x.example/?n=(your details)");
        // The person chooses by it, on their own card.
        assert_eq!(ask["logins"][0]["name"], "robin example");
        // And the button can still be found by what was said of it.
        assert_eq!(n.names["Book for (your details)"], "Book for Robin Example");
        let why = masked(&mut n, Err("No Robin Example here".into())).unwrap_err();
        assert_eq!(why, "No (your details) here");
    }
}
