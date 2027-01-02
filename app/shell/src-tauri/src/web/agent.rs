//! An agent at work in the person's own tabs: the chat beside them, or the project that a group
//! is tied to.
//!
//! It is let into the tabs of its own place and no others, and of those not into the vault, not
//! into the pages where people talk with each other (Rooms, Porch), and into the rest of the
//! person's Promptly only where that is listed below. In a page it works by `agent.js`, which
//! refuses what is the person's to do. Then nothing happens here but the question (`ask`): the
//! app's page puts it to the person, and asks again with what they allowed.

use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{Manager, PhysicalPosition, PhysicalSize, Rect, Webview};
use url::Url;

use super::tabs::{Book, Life, Tab};
use super::{
    arrange, close_tab, drop_view, keep, label, make, now, passwords, save, search, select, stack,
    tell, view, with, Pane, Space,
};
use view::cdp;

pub(super) const DRIVER: &str = include_str!("agent.js");

/// The parts of the person's Promptly an agent may be shown, by the first word of the address.
const OF_PROMPTLY: &[&str] = &[
    "notes", "files", "photos", "mail", "calendar", "maps", "study",
];
/// And of the apps that are opened by name (`/app/open/<name>`), the ones it may not.
const NOT_OF_PROMPTLY: &[&str] = &["passwords", "rooms", "porch", "talk"];

/// How long a page is kept at work out of sight after an agent last used it.
const AT_WORK: u64 = 25;
/// A page has this long to come to rest after something was done on it.
const SETTLES: Duration = Duration::from_secs(9);

/// What an agent did last in a tab: whatever that opens belongs to its place.
#[derive(Debug, Clone)]
pub struct Act {
    pub tab: u32,
    pub chat: String,
    pub at: Instant,
    pub opened: Option<u32>,
}

/// May an agent see and use this page? Otherwise why not, for the agent.
pub fn may_use(url: &str, home: Option<&Url>) -> Result<(), String> {
    if url.is_empty() {
        return Err("That tab is empty. Use open with an address.".into());
    }
    let Ok(url) = Url::parse(url) else {
        return Err("That tab has no address.".into());
    };
    if !matches!(url.scheme(), "http" | "https") {
        return Err("That page belongs to the browser itself and is not yours to use.".into());
    }
    if home.is_none_or(|h| h.origin() != url.origin()) {
        return Ok(());
    }
    let mut parts = url.path_segments().into_iter().flatten();
    let first = parts.next().unwrap_or("");
    let fine = match first {
        "app" => {
            let named = match parts.next().unwrap_or("") {
                "open" => parts.next().unwrap_or(""),
                other => other,
            };
            !named.is_empty()
                && named.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
                && !NOT_OF_PROMPTLY.contains(&named)
        }
        other => OF_PROMPTLY.contains(&other),
    };
    match fine {
        true => Ok(()),
        false => Err("That part of the person's Promptly is private: conversations with other people, passwords and settings are not shared with you. Do without it.".into()),
    }
}

/// Is this address one that could carry away what was read elsewhere? Asked only once something
/// of the person's own was read in this chat.
fn carries(url: &Url) -> bool {
    let said = url.query().map_or(0, str::len) + url.fragment().map_or(0, str::len);
    let longest = url.path_segments().into_iter().flatten().map(str::len);
    said > 80 || longest.max().unwrap_or(0) > 90 || url.host_str().is_some_and(|h| h.len() > 70)
}

fn home(app: &Space) -> Option<Url> {
    crate::promptly::at_home(app).map(|(u, _)| u)
}

pub(super) fn short(url: &str) -> String {
    crate::checks::clamp_text(url, 300)
}

fn listed(b: &Book, chat: &str, home: Option<&Url>) -> String {
    let ids = b.of_chat(chat);
    if ids.is_empty() {
        return "You have no tabs. Open one with open.".into();
    }
    let front = b.front_of(chat);
    let seen = b.shown();
    let mut out = String::from("Your tabs:");
    for t in ids.iter().filter_map(|id| b.get(*id)) {
        out.push_str(&format!("\n{}: ", t.id));
        match may_use(&t.url, home) {
            _ if t.url.is_empty() => out.push_str("(an empty tab)"),
            Ok(()) => out.push_str(&format!(
                "{} — {}",
                crate::checks::clamp_text(&t.title, 100),
                short(&t.url)
            )),
            Err(_) => out.push_str("(a page that is not shared with you)"),
        }
        if Some(t.id) == front {
            out.push_str(match seen.contains(&t.id) {
                true => " [in front, the person sees it]",
                false => " [in front of yours; the person is looking at something else]",
            });
        }
        if t.by_agent {
            out.push_str(" [opened by you]");
        }
    }
    for s in (b.splits.iter()).filter(|s| s.tabs.iter().all(|t| ids.contains(t))) {
        let side: Vec<String> = s.tabs.iter().map(u32::to_string).collect();
        out.push_str(&format!("\nSide by side: {}", side.join(", ")));
    }
    out
}

pub async fn run(app: &Space, chat: &str, call: &Value) -> Result<Value, String> {
    let args = &call["args"];
    let number = |k: &str| args[k].as_u64().and_then(|n| u32::try_from(n).ok());
    let words = |k: &str| args[k].as_str().unwrap_or("");
    let allowed = call["allowed"].as_str();
    let home = home(app);
    let tool = call["tool"].as_str().unwrap_or("");

    match tool {
        "tabs" => return Ok(say(with(app, |i| listed(&i.book, chat, home.as_ref())))),
        "open" => return open(app, chat, args, allowed.is_some(), home.as_ref()).await,
        "beside" => {
            let ids: Vec<u32> = (args["tabs"].as_array().into_iter().flatten())
                .filter_map(|n| n.as_u64().and_then(|n| u32::try_from(n).ok()))
                .collect();
            return beside(app, chat, &ids).await.map(say);
        }
        // What has its words with it needs no page, but is from the one it is said to be.
        "save" if words("what") != "pdf" => {
            let tab = which(app, chat, number("tab"));
            let tab = if args["tab"].is_null() {
                tab.ok()
            } else {
                Some(tab?)
            };
            return save_words(app, words("what"), words("title"), words("text"), tab).await;
        }
        "apps" => return apps(app, chat, args, allowed.is_some()).await,
        "save_recipe" if !words("text").trim().is_empty() => {
            return recipe(app, args, json!({ "text": words("text").trim() })).await;
        }
        _ => {}
    }

    let id = which(app, chat, number("tab"))?;
    if tool == "close" {
        let (own, others) = with(app, |i| {
            let own = i.book.get(id).is_some_and(|t| t.by_agent && !t.pinned);
            (own, i.book.of_chat(chat).len() > 1)
        });
        if !own {
            return Err("Only tabs you opened yourself are yours to close.".into());
        }
        if !others {
            return Err("That is your last tab. Leave it open.".into());
        }
        close_tab(app, id).await?;
        return Ok(say(with(app, |i| listed(&i.book, chat, home.as_ref()))));
    }

    let v = ready(app, id, home.as_ref()).await?;
    let result = match tool {
        "read" => {
            let part = number("part").unwrap_or(1);
            let r = driver(&v, "read", &json!({ "part": part, "find": args["find"] })).await?;
            remember(app, chat, id, home.as_ref());
            Ok(say(page(id, &r, args["find"].as_str())))
        }
        // The app's own: the page that goes with a message.
        "share" => {
            let r = driver(&v, "read", &json!({ "most": 8000 })).await?;
            remember(app, chat, id, home.as_ref());
            Ok(r)
        }
        "look" => {
            let shot = picture(&v).await?;
            remember(app, chat, id, home.as_ref());
            Ok(say(shot))
        }
        "click" | "type" => {
            begin(app, chat, id);
            let mut a = args.clone();
            a["allowed"] = json!(allowed);
            let r = driver(&v, tool, &a).await?;
            if r["ask"].is_object() {
                return Ok(ask(app, id, &r["ask"]));
            }
            let note = r["note"].as_str().unwrap_or("");
            let note = match r["did"].as_str().filter(|d| !d.is_empty()) {
                Some(d) if tool == "click" => format!("Clicked \"{d}\". {note}"),
                Some(d) => format!("Filled in \"{d}\". {note}"),
                None => note.to_owned(),
            };
            after(app, chat, id, &v, Some(note.trim()), home.as_ref()).await
        }
        "scroll" => {
            let r = driver(&v, tool, args).await?;
            after(app, chat, id, &v, r["note"].as_str(), home.as_ref()).await
        }
        "back" => {
            if !with(app, |i| i.book.get(id).is_some_and(|t| t.back)) {
                return Err("There is no page to go back to in that tab.".into());
            }
            driver(&v, "news", &Value::Null).await.ok();
            evaluate(&v, "history.back()").await?;
            tokio::time::sleep(Duration::from_millis(400)).await;
            after(app, chat, id, &v, None, home.as_ref()).await
        }
        "wait" => {
            let most = number("seconds").unwrap_or(10).clamp(1, 20);
            let until = Instant::now() + Duration::from_secs(most.into());
            let text = words("text");
            let mut found = false;
            while Instant::now() < until && !found {
                tokio::time::sleep(Duration::from_millis(400)).await;
                found = !text.is_empty()
                    && driver(&v, "has", &json!(text))
                        .await
                        .is_ok_and(|r| r == json!(true));
            }
            let note = match (text.is_empty(), found) {
                (true, _) => None,
                (false, true) => Some("The words are on the page."),
                (false, false) => Some("The words did not come."),
            };
            after(app, chat, id, &v, note, home.as_ref()).await
        }
        // The person did something on the page themselves: what is there now.
        "again" => after(app, chat, id, &v, None, home.as_ref()).await,
        "ask_person" => {
            let what = match words("what") {
                w @ ("sign_in" | "pay") => w,
                _ => "other",
            };
            Ok(ask(
                app,
                id,
                &json!({ "why": what, "label": words("text"), "asked": true }),
            ))
        }
        "save_recipe" => {
            let page = driver(&v, "source", &Value::Null).await?;
            recipe(app, args, page).await
        }
        "save" => {
            let r = keep::pdf(app, id, words("title")).await?;
            Ok(saved(app, &r, "Files"))
        }
        "fill_details" => details(app, chat, id, &v, allowed, home.as_ref()).await,
        _ => Err("The browser does not know how to do that.".into()),
    };
    with(app, |i| i.at_work.insert(id, now()));
    result
}

async fn save_words(
    app: &Space,
    to: &str,
    title: &str,
    text: &str,
    tab: Option<u32>,
) -> Result<Value, String> {
    match to {
        "note" | "document" => {
            let r = keep::clip(app, to, title, text, tab).await?;
            Ok(saved(app, &r, if to == "note" { "Notes" } else { "Files" }))
        }
        // The app's page has the engine keep it: it knows which project these tabs are tied to.
        "project" => Ok(json!({ "clip": {
            "title": title, "text": text, "url": keep::source(app, tab).map(|s| s.0),
        } })),
        _ => Err("Say where: note, document, pdf or project.".into()),
    }
}

fn saved(app: &Space, r: &Value, place: &str) -> Value {
    let title = crate::checks::clamp_text(r["title"].as_str().unwrap_or(""), 200);
    let link = keep::link(app, &r["href"]);
    say(format!("Saved \"{title}\" in the person's {place}: {link}"))
}

async fn recipe(app: &Space, args: &Value, mut body: Value) -> Result<Value, String> {
    for k in ["pick", "anyway", "servings"] {
        if !args[k].is_null() {
            body[k] = args[k].clone();
        }
    }
    let r = keep::ask(app, "recipe", &body).await?;
    let href = match r["status"] == "duplicate" {
        true => &r["duplicate"]["href"],
        false => &r["href"],
    };
    let link = keep::link(app, href);
    keep::recipe_told(&r, &link).map(say)
}

/// How the app's page tells that something was saved (`chat/steps.ts`).
const SAVED: &str = "Saved in the person's Promptly.";

/// The person's Promptly apps, by the tools their server has for this chat. What would change
/// something comes back as a question; only the card's button leads here with `allowed`.
async fn apps(app: &Space, chat: &str, args: &Value, allowed: bool) -> Result<Value, String> {
    let with_ = match args["with"].is_object() {
        true => args["with"].clone(),
        false => json!({}),
    };
    let tool = args["tool"].as_str().unwrap_or("");
    let body = json!({ "tool": tool, "args": with_, "allowed": allowed });
    let r = keep::ask(app, "apps", &body).await?;
    if r["ask"].is_object() {
        let host = home(app).and_then(|u| u.host_str().map(str::to_owned));
        return Ok(json!({ "ask": {
            "why": "apps", "label": r["ask"]["title"], "text": r["ask"]["text"], "tab": null,
            "url": "", "title": "", "host": host.unwrap_or_default(),
        } }));
    }
    // From here on the chat knows something of the person's own: see `carries`.
    with(app, |i| i.read_own.insert(chat.to_owned()));
    let text = r["text"].as_str().unwrap_or("Done.");
    let text = match allowed {
        true => format!("{SAVED} {text}"),
        false => text.to_owned(),
    };
    Ok(say(match keep::link(app, &r["href"]) {
        link if link.is_empty() => text,
        link => format!("{text}\n\nIts page: {link}"),
    }))
}

fn say(text: impl Into<String>) -> Value {
    json!({ "text": text.into() })
}

/// What has to be put to the person, and about which page.
fn ask(app: &Space, id: u32, r: &Value) -> Value {
    let (url, title) = with(app, |i| {
        let t = i.book.get(id);
        t.map(|t| (t.url.clone(), t.title.clone()))
            .unwrap_or_default()
    });
    let host = Url::parse(&url).ok();
    json!({ "ask": {
        "why": r["why"], "label": r["label"], "asked": r["asked"], "people": r["people"],
        "tab": id, "url": url, "title": title,
        "host": host.as_ref().and_then(|u| u.host_str()).unwrap_or(""),
    } })
}

/// The tab a call is about: one of the chat's own, the one in front when none is named.
fn which(app: &Space, chat: &str, tab: Option<u32>) -> Result<u32, String> {
    with(app, |i| match tab {
        Some(id) if i.book.of_chat(chat).contains(&id) => Ok(id),
        Some(id) => Err(format!(
            "You have no tab {id}. Use tabs to see which you have."
        )),
        None => (i.book.front_of(chat)).ok_or("You have no tabs. Open one with open.".into()),
    })
}

/// Loads the tab if it sleeps, and gives it room to work in when it is not in sight.
async fn ready(app: &Space, id: u32, home: Option<&Url>) -> Result<Webview, String> {
    let url = with(app, |i| i.book.get(id).map(|t| t.url.clone())).unwrap_or_default();
    may_use(&url, home)?;
    let rested = with(app, |i| {
        i.at_work.insert(id, now());
        i.book.get(id).is_some_and(|t| t.life == Life::Resting)
    });
    make(app, id).await?;
    arrange(app);
    let v = (app.get_webview(&label(id))).ok_or("That tab could not be opened.")?;
    if rested {
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    settled(app, id, &v).await;
    if let Some(why) = trouble(app, id) {
        return Err(why);
    }
    // It may have gone elsewhere meanwhile.
    let url = with(app, |i| i.book.get(id).map(|t| t.url.clone())).unwrap_or_default();
    may_use(&url, home)?;
    Ok(v)
}

/// Puts the tabs an agent works in under everything else, as large as the pages are: a page that
/// is hidden loads and draws only half. Called at the end of `arrange`.
pub fn lie_below(app: &Space) {
    let Some(main) = super::window::main(app) else {
        return;
    };
    let at = now();
    let (below, done, room) = with(app, |i| {
        let old: Vec<u32> = (i.at_work.iter())
            .filter(|(id, last)| {
                at.saturating_sub(**last) > AT_WORK
                    && !(i.book.get(**id)).is_some_and(|t| t.loading)
            })
            .map(|(id, _)| *id)
            .collect();
        for id in &old {
            i.at_work.remove(id);
        }
        let hidden = |id: &u32| !i.visible.contains(id);
        let below: Vec<u32> = i.at_work.keys().copied().filter(hidden).collect();
        for id in &below {
            if let Some(t) = i.book.get_mut(*id) {
                if t.life == Life::Paused {
                    t.life = Life::Live;
                }
                t.seen = at;
            }
        }
        let done: Vec<u32> = old
            .into_iter()
            .filter(|id| !i.visible.contains(id))
            .collect();
        (below, done, i.room)
    });
    let room = room.unwrap_or_else(|| {
        let size = main.inner_size().unwrap_or(PhysicalSize::new(1200, 800));
        Pane {
            id: 0,
            x: 0,
            y: 0,
            w: size.width.max(400) as i32,
            h: size.height.max(300) as i32,
        }
    });
    for id in below {
        if let Some(v) = app.get_webview(&label(id)) {
            let _ = v.set_bounds(Rect {
                position: PhysicalPosition::new(room.x, room.y).into(),
                size: PhysicalSize::new(room.w as u32, room.h as u32).into(),
            });
            let _ = v.show();
            stack::lower(&v);
        }
    }
    for id in done {
        if let Some(v) = app.get_webview(&label(id)) {
            let _ = v.hide();
        }
    }
}

/// Now and then: tabs no agent has used for a while are put out of sight again.
pub fn tidy(app: &Space) {
    if with(app, |i| !i.at_work.is_empty()) {
        arrange(app);
    }
}

// ---- in the page -----------------------------------------------------------------------------------

pub(super) async fn evaluate(v: &Webview, script: &str) -> Result<Value, String> {
    match evaluate_quietly(v, script).await? {
        Ok(value) => Ok(value),
        Err(why) => {
            tracing::warn!("in a page: {}", crate::checks::clamp_text(&why, 300));
            Err(FAILED.into())
        }
    }
}

const FAILED: &str = "That did not work on this page.";

/// The same, and what goes wrong in the script is only given back: nothing of it is in a log.
pub(super) async fn evaluate_quietly(
    v: &Webview,
    script: &str,
) -> Result<Result<Value, String>, String> {
    let frames = cdp(v, "Page.getFrameTree", json!({})).await;
    let frame = frames
        .as_ref()
        .and_then(|f| f.pointer("/frameTree/frame/id"));
    // The same world each time, until the page goes to another address.
    let world = cdp(
        v,
        "Page.createIsolatedWorld",
        json!({ "frameId": frame, "worldName": "promptly" }),
    )
    .await;
    let world = world.map(|w| w["executionContextId"].clone());
    let r = cdp(
        v,
        "Runtime.evaluate",
        json!({
            "expression": script, "contextId": world.ok_or(SLOW)?, "returnByValue": true,
            "awaitPromise": true, "userGesture": true,
        }),
    )
    .await
    .ok_or(SLOW)?;
    if let Some(why) = r.pointer("/exceptionDetails/exception/description") {
        return Ok(Err(why.to_string()));
    }
    Ok(Ok(r.pointer("/result/value").cloned().unwrap_or_default()))
}

pub(super) const SLOW: &str =
    "The page does not answer. It may be busy, or it shows a message that waits for the person.";

async fn driver(v: &Webview, what: &str, args: &Value) -> Result<Value, String> {
    let r = evaluate(v, &format!("{DRIVER}\npp.{what}({args})")).await?;
    match r["error"].as_str() {
        Some(e) => Err(e.to_owned()),
        None => Ok(r),
    }
}

/// Why there is no page in the tab.
fn trouble(app: &Space, id: u32) -> Option<String> {
    with(app, |i| {
        let t = i.book.get(id)?;
        t.trouble.as_ref().map(super::trouble::told)
    })
}

/// Waits until the page is there and nothing on it has changed for a moment.
async fn settled(app: &Space, id: u32, v: &Webview) {
    rest(v, |blank| {
        with(app, |i| {
            i.book.get(id).is_some_and(|t| {
                // The page before the first one, which is on its way even if nothing says so yet.
                let first = blank && t.url.starts_with("http") && t.trouble.is_none();
                t.loading || first
            })
        })
    })
    .await;
}

/// The same for any web view. `loading`: whether the engine says that it is. It is told whether the
/// web view has only the empty page yet that it began with.
pub(super) async fn rest(v: &Webview, loading: impl Fn(bool) -> bool) {
    let until = Instant::now() + SETTLES;
    let mut early = 0;
    while Instant::now() < until {
        let q = driver(v, "quiet", &Value::Null).await.unwrap_or_default();
        let blank = q["blank"] == json!(true);
        let loading = loading(blank);
        if blank && loading {
            tokio::time::sleep(Duration::from_millis(180)).await;
            continue;
        }
        let still = q["still"].as_f64().unwrap_or(0.0);
        // Some pages never stop loading, and some never stop moving.
        early += u32::from(q["ready"] == json!(true));
        if q["ready"] == json!(true) && still > 450.0 && (!loading || still > 1500.0) {
            return;
        }
        if early > 22 {
            return;
        }
        tokio::time::sleep(Duration::from_millis(180)).await;
    }
}

pub(super) fn page(id: u32, r: &Value, find: Option<&str>) -> String {
    let s = |k: &str| r[k].as_str().unwrap_or("");
    let mut out = format!("Tab {id}: {}\n{}\n", s("title"), short(s("url")));
    if !s("place").is_empty() {
        out.push_str(&format!("{}\n", s("place")));
    }
    if !s("selection").is_empty() {
        out.push_str(&format!(
            "The person has selected: \"{}\"\n",
            s("selection")
        ));
    }
    if let Some(words) = find.filter(|f| !f.trim().is_empty()) {
        out.push_str(&format!("\"{words}\" is on {} lines.\n", r["found"]));
    } else if r["parts"].as_u64().unwrap_or(1) > 1 {
        out.push_str(&format!("Part {} of {}.\n", r["part"], r["parts"]));
    }
    out.push('\n');
    out.push_str(match s("text") {
        "" => "(nothing that can be read)",
        t => t,
    });
    out
}

/// What is told after something was done: what is new on the page, or the page it led to.
async fn after(
    app: &Space,
    chat: &str,
    id: u32,
    v: &Webview,
    note: Option<&str>,
    home: Option<&Url>,
) -> Result<Value, String> {
    tokio::time::sleep(Duration::from_millis(150)).await;
    settled(app, id, v).await;
    let (opened, url) = with(app, |i| {
        let opened = i
            .act
            .as_ref()
            .filter(|a| a.tab == id)
            .and_then(|a| a.opened);
        (opened, i.book.get(id).map(|t| t.url.clone()))
    });
    let mut out = String::from("Done.");
    if let Some(n) = note.filter(|n| !n.is_empty()) {
        out.push_str(&format!(" {n}"));
    }
    if let Some(new) = opened {
        out.push_str(&format!(" It opened tab {new}: read that one."));
        with(app, |i| i.act = None);
    }
    let Some(url) = url else {
        return Ok(say(format!("{out} The tab closed itself.")));
    };
    if let Err(e) = may_use(&url, home) {
        return Ok(say(format!(
            "{out} The tab is now at a page you may not see. {e}"
        )));
    }
    if let Some(why) = trouble(app, id) {
        return Ok(say(format!("{out} It led to {}. {why}", short(&url))));
    }
    let news = driver(v, "news", &Value::Null).await?;
    let read = match news.is_null() {
        true => driver(v, "read", &json!({ "most": 7000 })).await?,
        false => Value::Null,
    };
    let text = what_is_new(id, &url, &out, &news, &read);
    remember(app, chat, id, home);
    Ok(say(text))
}

/// The words for that. `read`: the page as it is, when `news` says that it is another.
pub(super) fn what_is_new(id: u32, url: &str, done: &str, news: &Value, read: &Value) -> String {
    if news.is_null() {
        let more = match read["more"] == json!(true) {
            true => "\n… (there is more: use read)",
            false => "",
        };
        return format!("{done}\n{}{more}", page(id, read, None));
    }
    let fresh = news["fresh"].as_str().unwrap_or("");
    let place = news["place"].as_str().unwrap_or("");
    let changed = match (fresh, news["gone"].as_u64().unwrap_or(0)) {
        ("", 0) => "Nothing on the page changed.".to_owned(),
        ("", n) => format!("{n} lines are gone from the page, and nothing is new."),
        (f, _) => format!("New or changed on the page:\n{f}"),
    };
    format!("{done} Still {}. {place}\n{changed}", short(url))
}

/// Something of the person's own was read in this chat: see `carries`.
fn remember(app: &Space, chat: &str, id: u32, home: Option<&Url>) {
    with(app, |i| {
        let own = |t: &Tab| {
            Url::parse(&t.url).is_ok_and(|u| home.is_some_and(|h| h.origin() == u.origin()))
        };
        if i.book.get(id).is_some_and(own) {
            i.read_own.insert(chat.to_owned());
        }
    });
}

async fn picture(v: &Webview) -> Result<String, String> {
    picture_at(v, 70, 1200.0).await
}

/// The page as it stands there, for somebody who looks on. It is not made smaller here: the engine
/// lays the page out anew for that, which is seen, and which the page itself hears of.
pub(super) async fn glimpse(v: &Webview, quality: u32) -> Option<String> {
    let page = driver(v, "cover", &json!("stay")).await.ok()?;
    // Before the first of a page is drawn there is only black.
    if page["there"] != json!(true) {
        return None;
    }
    // From the surface the engine waits for the next frame, a second or more on a page that rests.
    let how = json!({ "format": "jpeg", "quality": quality, "fromSurface": false });
    // One that is asked for while the page changes may never come.
    let shot = super::view::cdp_within(v, "Page.captureScreenshot", how, 2).await?;
    let data = shot["data"].as_str()?;
    Some(format!("data:image/jpeg;base64,{data}"))
}

/// `most`: how wide it may be.
pub(super) async fn picture_at(v: &Webview, quality: u32, most: f64) -> Result<String, String> {
    let size = driver(v, "cover", &json!(true)).await;
    let wide = evaluate(
        v,
        "[innerWidth, innerHeight, devicePixelRatio, scrollX, scrollY]",
    )
    .await;
    let n = |k: usize| {
        wide.as_ref()
            .ok()
            .and_then(|w| w[k].as_f64())
            .unwrap_or(0.0)
    };
    let (w, h, dpr) = (n(0), n(1), n(2).max(0.5));
    let shot = match size.is_ok() && w > 1.0 && h > 1.0 {
        true => {
            cdp(
                v,
                "Page.captureScreenshot",
                json!({
                    "format": "jpeg", "quality": quality, "optimizeForSpeed": true,
                    "clip": { "x": n(3), "y": n(4), "width": w, "height": h,
                              "scale": (most / (w * dpr)).min(1.0) },
                }),
            )
            .await
        }
        false => None,
    };
    let _ = driver(v, "cover", &json!(false)).await;
    let data = shot.as_ref().and_then(|s| s["data"].as_str());
    data.map(|d| format!("data:image/jpeg;base64,{d}"))
        .ok_or("No picture could be taken of that page. Use read.".into())
}

// ---- opening ----------------------------------------------------------------------------------------

fn begin(app: &Space, chat: &str, tab: u32) {
    with(app, |i| {
        i.act = Some(Act {
            tab,
            chat: chat.to_owned(),
            at: Instant::now(),
            opened: None,
        });
    });
}

/// Did an agent do something in this tab just now?
pub fn acts_in(app: &Space, id: u32) -> bool {
    with(app, |i| {
        let a = i.act.as_ref();
        a.is_some_and(|a| a.tab == id && a.at.elapsed() < Duration::from_secs(12))
    })
}

/// A page wants another tab. If an agent just did something on that page, it is the agent's:
/// it goes to its place and does not come before what the person is looking at.
pub fn takes(app: &Space, from: u32, url: &Url) -> bool {
    let chat = with(app, |i| {
        let a = i.act.as_ref()?;
        (a.tab == from && a.at.elapsed() < Duration::from_secs(12)).then(|| a.chat.clone())
    });
    let Some(chat) = chat else { return false };
    let (app, url) = (app.clone(), url.clone());
    let id = with(&app, |i| {
        let id = i.book.open_for(&chat, &url);
        i.at_work.insert(id, now());
        if let Some(a) = i.act.as_mut() {
            a.opened = Some(id);
        }
        id
    });
    tauri::async_runtime::spawn(async move {
        save(&app);
        tell(&app);
        if make(&app, id).await.is_ok() {
            arrange(&app);
        }
    });
    true
}

async fn open(
    app: &Space,
    chat: &str,
    args: &Value,
    allowed: bool,
    home: Option<&Url>,
) -> Result<Value, String> {
    let typed = args["url"].as_str().unwrap_or("");
    let url = search::address(app, typed).ok_or("That is no address.")?;
    if !view::may_visit(app, &url) {
        return Err("That address cannot be opened.".into());
    }
    may_use(url.as_str(), home)?;
    let own = home.is_some_and(|h| h.origin() == url.origin());
    let named = match args["tab"].as_u64().and_then(|n| u32::try_from(n).ok()) {
        Some(id) => Some(which(app, chat, Some(id))?),
        None => None,
    };
    if !own && !allowed && carries(&url) && with(app, |i| i.read_own.contains(chat)) {
        let host = url.host_str().unwrap_or("");
        return Ok(json!({ "ask": {
            "why": "address", "label": short(url.as_str()), "tab": named, "url": url.as_str(),
            "title": "", "host": host,
        } }));
    }
    let beside = args["beside"] == json!(true);
    // Is the person in this place now? Then they see it happen; otherwise nothing is put before
    // what they are looking at.
    let (id, front, was) = with(app, |i| {
        let front = (i.book.active).is_some_and(|a| i.book.chat_of(a).as_deref() == Some(chat));
        let was = i.book.front_of(chat);
        let side = was.map_or(vec![], |w| {
            i.book.split_of(w).map_or(vec![w], |s| s.tabs.clone())
        });
        let empty = |id: &u32| i.book.get(*id).is_some_and(|t| t.url.is_empty());
        let empty = i.book.of_chat(chat).into_iter().find(empty);
        // A pinned tab stays where it is.
        let named = named.filter(|id| {
            i.book.get(*id).is_some_and(|t| {
                let home = t.home.as_deref().unwrap_or("");
                !(t.pinned && super::tabs::leaves_pin(home, home, &url, true, false))
            })
        });
        let id = match named.or(empty) {
            Some(id) => id,
            None => i.book.open_for(chat, &url),
        };
        (id, front, side)
    });
    let new = with(app, |i| {
        i.book.get(id).is_some_and(|t| t.life == Life::Resting)
    });
    go(app, id, url).await?;
    if beside && !was.contains(&id) && !was.is_empty() {
        let mut ids = was;
        ids.truncate(super::tabs::MOST_IN_A_SPLIT - 1);
        ids.push(id);
        with(app, |i| i.book.line_up(&ids));
        save(app);
    }
    if front {
        select(app, id, false).await?;
    }
    if new {
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let v = ready(app, id, home).await?;
    let r = driver(&v, "read", &json!({ "most": 9000 })).await?;
    remember(app, chat, id, home);
    let more = match r["more"] == json!(true) {
        true => "\n… (there is more: use read)",
        false => "",
    };
    Ok(say(format!("{}{more}", page(id, &r, None))))
}

/// Takes a tab to an address without bringing it to the front.
async fn go(app: &Space, id: u32, url: Url) -> Result<(), String> {
    super::history::agents(app, id);
    let was = with(app, |i| Url::parse(&i.book.get(id)?.url).ok());
    let there = with(app, |i| {
        i.book.get(id).is_some_and(|t| t.life != Life::Resting)
    });
    // The Promptly apps are in a profile of their own.
    let moves =
        there && was.is_none_or(|w| view::is_promptly(app, &w) != view::is_promptly(app, &url));
    if moves {
        drop_view(app, id);
    }
    super::change(app, id, |t| {
        t.url = url.to_string();
        t.app = None;
        t.loading = there && !moves;
        if moves {
            t.life = Life::Resting;
            (t.back, t.forward, t.scroll) = (false, false, 0.0);
        }
    });
    match app.get_webview(&label(id)).filter(|_| there && !moves) {
        Some(v) => {
            let _ = v.navigate(url);
            tokio::time::sleep(Duration::from_millis(400)).await;
            Ok(())
        }
        None => make(app, id).await,
    }
}

async fn beside(app: &Space, chat: &str, ids: &[u32]) -> Result<String, String> {
    let done = with(app, |i| {
        let own = i.book.of_chat(chat);
        ids.iter().all(|id| own.contains(id)) && i.book.line_up(ids)
    });
    if !done {
        return Err("Two or three of your own tabs can be side by side, all of the same group. A pinned tab only goes beside tabs that are in no group.".into());
    }
    save(app);
    let here = with(app, |i| {
        i.book
            .active
            .is_some_and(|a| i.book.chat_of(a).as_deref() == Some(chat))
    });
    if here {
        select(app, ids[0], false).await?;
        return Ok("They are side by side now.".into());
    }
    tell(app);
    Ok("They will be side by side when the person comes back to these tabs.".into())
}

// ---- the person's details -------------------------------------------------------------------------------

/// `item`: which of the saved identities the person chose, once they said yes.
async fn details(
    app: &Space,
    chat: &str,
    id: u32,
    v: &Webview,
    item: Option<&str>,
    home: Option<&Url>,
) -> Result<Value, String> {
    let url = with(app, |i| i.book.get(id).map(|t| t.url.clone())).unwrap_or_default();
    let Some(item) = item else {
        let people = passwords::details(app, &url, None).await?;
        let locked = people["locked"] == json!(true);
        let why = if locked { "unlock" } else { "details" };
        if !locked && people["people"].as_array().is_none_or(Vec::is_empty) {
            return Err(
                "The person has no details saved in Passwords. Ask them for what the form needs."
                    .into(),
            );
        }
        let r = json!({ "why": why, "label": "", "people": people["people"] });
        return Ok(ask(app, id, &r));
    };
    driver(v, "filling", &json!(true)).await?;
    let done = passwords::details(app, &url, Some(item)).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    let names = driver(v, "filling", &json!(false)).await?;
    let done = done?;
    if done["ok"] != json!(true) {
        return Err(match done["reason"].as_str() {
            Some("locked") => "Passwords is locked.",
            Some("confirm-card" | "reprompt") => "Passwords wants the person to do this one themselves, with the key button above the page. Tell them.",
            _ => "There is no form for a name or an address on the page that Passwords can fill. Ask the person for what is needed and type it.",
        }
        .into());
    }
    let names: Vec<&str> = names
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .collect();
    let note = format!(
        "Filled in from Passwords: {}. What they hold is not shown to you.",
        names.join(", ")
    );
    after(app, chat, id, v, Some(&note), home).await
}

/// Room for a tab at work: where the pages lie together.
pub fn room(panes: &[Pane]) -> Option<Pane> {
    let pages = || {
        panes
            .iter()
            .filter(|p| p.id != 0 && p.id != super::start::ID)
    };
    let x = pages().map(|p| p.x).min()?;
    let y = pages().map(|p| p.y).min()?;
    Some(Pane {
        id: 0,
        x,
        y,
        w: (pages().map(|p| p.x + p.w).max()? - x).max(400),
        h: (pages().map(|p| p.y + p.h).max()? - y).max(300),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> Url {
        Url::parse("https://home.example/").unwrap()
    }

    #[test]
    fn what_is_private_is_not_shown_to_an_agent() {
        let h = home();
        let may = |u: &str| may_use(u, Some(&h)).is_ok();
        for u in [
            "https://news.example/rooms/1",
            "https://home.example/notes/",
            "https://home.example/files/a?b=c",
            "https://home.example/app/open/recipes",
            "https://home.example/app/tasks/3",
            "http://home.example/",
            "http://localhost:5173/",
        ] {
            assert!(may(u), "{u}");
        }
        for u in [
            "",
            "https://home.example/",
            "https://home.example/rooms/",
            "https://home.example/rooms",
            "https://home.example//rooms",
            "https://home.example/porch/x",
            "https://home.example/passwords",
            "https://home.example/admin",
            "https://home.example/app/open/passwords",
            "https://home.example/app/open/rooms",
            "https://home.example/app/open/",
            "https://home.example/app/open/%72ooms",
            "https://home.example/app/passwords",
            "https://home.example/app",
            "https://home.example/%6eotes",
            "chrome-extension://abc/vault.html",
            "file:///c:/x.txt",
            "about:blank",
        ] {
            assert!(!may(u), "{u}");
        }
        // Without a server of the person's own there is nothing of that to keep.
        assert!(may_use("https://home.example/rooms/", None).is_ok());
    }

    #[test]
    fn an_address_that_could_carry_something_away_is_noticed() {
        let long = "x".repeat(100);
        let c = |u: &str| carries(&Url::parse(u).unwrap());
        assert!(!c("https://shop.example/kettles?colour=red"));
        assert!(!c(
            "https://news.example/2026/12/24/a-story-with-a-fairly-long-name-in-its-address"
        ));
        assert!(c(&format!("https://x.example/?q={long}")));
        assert!(c(&format!("https://x.example/{long}")));
        assert!(c(&format!("https://x.example/#{long}")));
    }

    #[test]
    fn a_list_of_tabs_tells_nothing_of_a_page_that_is_not_shared() {
        let mut b = Book::default();
        let a = b.open(Some(&Url::parse("https://shop.example/").unwrap()), true);
        let secret = b.open(
            Some(&Url::parse("https://home.example/rooms/9").unwrap()),
            false,
        );
        let g = b.group(a, None);
        b.group(secret, g);
        b.set_chat(a, Some("t".into()));
        if let Some(t) = b.get_mut(secret) {
            t.title = "Family".into();
        }
        let said = listed(&b, "t", Some(&home()));
        assert!(
            said.contains("https://shop.example/") && said.contains("in front"),
            "{said}"
        );
        assert!(
            !said.contains("Family") && !said.contains("rooms"),
            "{said}"
        );
        assert!(listed(&b, "other", None).contains("no tabs"));
    }

    #[test]
    fn a_tab_at_work_is_as_large_as_the_pages_together() {
        let p = |id, x, w| Pane {
            id,
            x,
            y: 40,
            w,
            h: 700,
        };
        let r = room(&[p(3, 10, 500), p(4, 520, 480), p(0, 0, 9000)]).unwrap();
        assert_eq!((r.x, r.y, r.w, r.h), (10, 40, 990, 700));
        assert!(room(&[p(0, 0, 100)]).is_none());
    }
}
