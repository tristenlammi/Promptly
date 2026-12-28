//! Keeping something of a page in the person's Promptly, and asking it for exchange rates and
//! translations.
//!
//! The browser side has no sign-in of its own at the server. Promptly's own page has: it lies
//! in the web view of the Promptly side and offers a short, fixed list of such things to the
//! app (`frontend/src/lib/desktopKeep.ts`). It is asked by the way DevTools goes, which no page
//! can: nothing here is open to a tab.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Manager, Webview};
use url::Url;

use super::view::cdp_within;
use super::{agent, label, with, Space};
use crate::checks::clamp_text;

const HOOK: &str = "__promptlyDesktopKeep";
const NO_SERVER: &str =
    "The app isn't connected to a Promptly server. Connect it on the Promptly side first.";
const NOT_READY: &str = "Your Promptly didn't answer. Open the Promptly side and check that you're signed in, and that your server is up to date.";

/// Promptly's page, once somebody is signed in there.
async fn promptly(app: &Space, patient: bool) -> Result<Webview, String> {
    let (home, _) = crate::promptly::at_home(app).ok_or(NO_SERVER)?;
    crate::promptly::open(app).await?;
    let script = format!("typeof window.{HOOK} === \"function\"");
    for _ in 0..if patient { 24 } else { 1 } {
        if let Some(v) = app.get_webview(crate::promptly::PANE) {
            // Not while it is at a sign-in provider's.
            if v.url().is_ok_and(|u| u.origin() == home.origin())
                && value(&v, &script, 6).await == Some(json!(true))
            {
                return Ok(v);
            }
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    Err(NOT_READY.into())
}

async fn value(v: &Webview, script: &str, seconds: u64) -> Option<Value> {
    let r = cdp_within(
        v,
        "Runtime.evaluate",
        json!({ "expression": script, "returnByValue": true, "awaitPromise": true }),
        seconds,
    )
    .await?;
    r.pointer("/result/value").cloned()
}

/// Has Promptly's page do one of the things it offers.
pub async fn ask(app: &Space, kind: &str, body: &Value) -> Result<Value, String> {
    if app.is_private() {
        return Err("Not from a private window.".into());
    }
    // Rates are looked up unasked: nobody waits for them.
    let v = promptly(app, !matches!(kind, "rates" | "whoami" | "find" | "borrow")).await?;
    let seconds = match kind {
        "translate" | "translate-page" => 75,
        "recipe" | "pdf" => 120,
        "find" => 8,
        _ => 35,
    };
    let r = value(
        &v,
        &format!("window.{HOOK}({}, {body})", json!(kind)),
        seconds,
    )
    .await
    .ok_or(NOT_READY)?;
    match r["ok"] == json!(true) {
        true => Ok(r["data"].clone()),
        false => Err(match r["error"].as_str() {
            // What an agent got wrong is told in full, so that it can put it right.
            Some(e) => clamp_text(e, if kind == "apps" { 1500 } else { 300 }),
            None => NOT_READY.to_owned(),
        }),
    }
}

/// The address and title of a tab's page, for the line that says where something is from.
/// Nothing for a page of the person's own Promptly, or one that is not on the web.
pub fn source(app: &Space, tab: Option<u32>) -> Option<(String, String)> {
    let home = crate::promptly::at_home(app).map(|(u, _)| u);
    let (url, title) = with(app, |i| {
        let t = i.book.get(tab.or(i.book.active)?)?;
        Some((t.url.clone(), t.title.clone()))
    })?;
    let at = Url::parse(&url).ok()?;
    let web = matches!(at.scheme(), "http" | "https") && at.username().is_empty();
    let own = home.is_some_and(|h| h.origin() == at.origin());
    (web && !own && url.len() <= 2000).then_some((url, title))
}

/// A note or a document. Answers what it became.
pub async fn clip(
    app: &Space,
    to: &str,
    title: &str,
    text: &str,
    tab: Option<u32>,
) -> Result<Value, String> {
    let from = source(app, tab);
    let body = json!({
        "to": if to == "note" { "note" } else { "document" },
        "title": clamp_text(title, 300), "text": text,
        "url": from.as_ref().map(|f| &f.0), "page_title": from.as_ref().map(|f| &f.1),
    });
    ask(app, "clip", &body).await
}

/// The page as it would be printed, as a file in the person's Files.
pub async fn pdf(app: &Space, tab: u32, title: &str) -> Result<Value, String> {
    let v = (app.get_webview(&label(tab))).ok_or("That tab is not open.")?;
    let printed = cdp_within(
        &v,
        "Page.printToPDF",
        json!({ "printBackground": true, "preferCSSPageSize": true }),
        60,
    )
    .await;
    let data = printed.as_ref().and_then(|p| p["data"].as_str());
    let data = data.ok_or("That page could not be made into a PDF.")?;
    let own = with(app, |i| i.book.get(tab).map(|t| t.title.clone())).unwrap_or_default();
    let title = if title.trim().is_empty() { &own } else { title };
    ask(app, "pdf", &json!({ "title": title, "data": data })).await
}

/// What the browser's own page wants kept or looked up, as the person asked for it.
pub async fn run(app: &Space, tab: Option<u32>, call: &Value) -> Result<Value, String> {
    let words = |k: &str| call[k].as_str().unwrap_or("");
    let kind = words("kind");
    if kind == "rates" {
        return ask(app, "rates", &json!({})).await;
    }
    // Notes and files for the address box. For the person's eyes: no agent asks this.
    if kind == "find" {
        let text = clamp_text(words("text").trim(), 100);
        let found = ask(app, "find", &json!({ "text": text })).await?;
        let list = found["found"].as_array().cloned().unwrap_or_default();
        let told = list.iter().take(6).filter_map(|f| {
            let url = link(app, &f["href"]);
            let s = |k: &str| clamp_text(f[k].as_str().unwrap_or(""), 200);
            (!url.is_empty()).then(|| {
                json!({ "kind": s("kind"), "title": s("title"), "where": s("where"), "url": url })
            })
        });
        return Ok(Value::Array(told.collect()));
    }
    // The person's apps for the agents of their projects. What comes back is for the engine,
    // which puts what would change to the person itself (`plugins/promptly.rs`).
    if kind == "apps" {
        return ask(app, "apps", &for_projects(call)).await;
    }
    // The rooms and the vault stay where they are.
    let home = crate::promptly::at_home(app).map(|(u, _)| u);
    let url = with(app, |i| {
        let t = i.book.get(tab.or(i.book.active)?)?;
        Some((t.id, t.url.clone()))
    });
    let (id, url) = url.ok_or("There is no such tab.")?;
    agent::may_use(&url, home.as_ref()).map_err(|_| "That can't be done with this page.")?;
    match kind {
        "translate" => {
            let body = json!({ "text": words("text"), "to": words("to") });
            ask(app, "translate", &body).await
        }
        "note" | "document" => clip(app, kind, words("title"), words("text"), Some(id)).await,
        "pdf" => pdf(app, id, "").await,
        // Where a clip for a project is from; the page keeps it with the engine.
        "source" => Ok(json!(source(app, Some(id)).map(|s| s.0))),
        _ => Err("The browser does not know how to do that.".into()),
    }
}

/// A yes is a plain `true` and nothing else, and who asks is not the caller's to say.
fn for_projects(call: &Value) -> Value {
    json!({
        "tool": call["tool"].as_str().unwrap_or(""), "args": call["args"],
        "allowed": call["allowed"] == json!(true), "place": "projects",
    })
}

/// An address at the person's Promptly, to open what was kept.
pub fn link(app: &Space, href: &Value) -> String {
    let home = crate::promptly::at_home(app).map(|(u, _)| u);
    href.as_str()
        .and_then(crate::promptly::in_app_path)
        .and_then(|p| home?.join(&p).ok())
        .map(String::from)
        .unwrap_or_default()
}

/// What came of saving a recipe, for the agent.
pub fn recipe_told(r: &Value, link: &str) -> Result<String, String> {
    let s = |v: &Value| clamp_text(v.as_str().unwrap_or(""), 300);
    match r["status"].as_str().unwrap_or("") {
        "saved" => {
            let mut out = format!("Saved \"{}\" in Recipes: {link}", s(&r["title"]));
            if !s(&r["warning"]).is_empty() {
                out.push_str(&format!("\nTell the person: {}", s(&r["warning"])));
            }
            Ok(out)
        }
        "duplicate" => Ok(format!(
            "Not saved: they have \"{}\" in Recipes already{}: {link}\nSay so. If they want it a second time, call this again with anyway.",
            s(&r["duplicate"]["title"]),
            if r["duplicate"]["same"] == "page" { ", from this page" } else { ", one with that name" },
        )),
        "choose" => {
            let mut out = String::from("Not saved yet. There are several recipes:");
            for c in r["candidates"].as_array().into_iter().flatten().take(30) {
                out.push_str(&format!(
                    "\n{}: {} ({} ingredients, {} steps)",
                    c["pick"], s(&c["title"]), c["ingredients"], c["steps"]
                ));
            }
            out.push_str("\nAsk the person which, by name, unless they said so already. Then call this again with pick.");
            Ok(out)
        }
        _ => Err("No recipe was found that can be read as one. If you can see one, write it out in text (title, servings, ingredients one per line, numbered steps) and call this again with it. If there is none, say so.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_asks_as_a_project() {
        let call = json!({ "kind": "apps", "tool": "use_item", "args": { "a": 1 }, "allowed": "yes", "place": "browser" });
        let told = json!({ "tool": "use_item", "args": { "a": 1 }, "allowed": false, "place": "projects" });
        assert_eq!(for_projects(&call), told);
    }

    #[test]
    fn an_agent_is_told_what_came_of_a_recipe() {
        let told = |r: Value| recipe_told(&r, "https://home.example/apps/x");
        let saved = told(json!({ "status": "saved", "title": "Dal", "warning": "Has peanuts." }));
        let saved = saved.unwrap();
        assert!(saved.contains("Saved \"Dal\"") && saved.contains("/apps/x"));
        assert!(saved.contains("Has peanuts."));
        let several = told(json!({ "status": "choose", "candidates": [
            { "pick": 0, "title": "Dal", "ingredients": 9, "steps": 4 },
            { "pick": 1, "title": "Naan", "ingredients": 5, "steps": 3 },
        ] }));
        let several = several.unwrap();
        assert!(several.contains("\n1: Naan (5 ingredients, 3 steps)") && several.contains("pick"));
        let twice =
            told(json!({ "status": "duplicate", "duplicate": { "title": "Dal", "same": "page" } }));
        assert!(twice.unwrap().contains("from this page"));
        assert!(told(json!({ "status": "none" })).is_err());
        assert!(told(Value::Null).is_err());
    }
}
