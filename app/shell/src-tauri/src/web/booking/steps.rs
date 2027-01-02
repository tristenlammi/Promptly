//! One step of a booking, done in its browser. The same eyes and hands as the chat beside the
//! browser's pages has (`agent.rs`, `agent.js`), told that nobody is looking on.

use std::time::{Duration, Instant};

use pp_feed::hands::{Handed, Step, IMAGE_MAX};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};
use url::Url;

use super::super::agent::{self, evaluate, picture_at, rest, short, DRIVER};
use super::super::trouble;
use super::{login, may_open, window, with, Question, Shell, MOST_TABS};

/// A page that only checks the browser lets it through by itself within this time, or never.
const PASSES: Duration = Duration::from_secs(9);
/// How long a site may take to answer at all.
const ANSWERS: Duration = Duration::from_secs(25);

pub(super) fn say(text: impl Into<String>) -> Handed {
    Handed {
        text: Some(text.into()),
        ..Handed::default()
    }
}

pub(super) fn ask(app: &AppHandle, id: u32, why: &Value) -> Value {
    let t = with(app, |n| n.tab(id).cloned()).unwrap_or_default();
    let host = Url::parse(&t.url).ok();
    let host = host.as_ref().and_then(Url::host_str).unwrap_or("");
    json!({
        "why": why["why"], "label": why["label"], "step": why["step"] == json!(true),
        "host": host, "url": short(&t.url), "title": t.title, "tab": id,
    })
}

pub(super) fn stop(app: &AppHandle, id: u32, why: &str, label: &str) -> Handed {
    Handed {
        ask: Some(ask(app, id, &json!({ "why": why, "label": label }))),
        ..Handed::default()
    }
}

/// Calls `agent.js` in a page, as for a booking.
pub(super) async fn driver(
    app: &AppHandle,
    v: &Webview,
    what: &str,
    args: &Value,
) -> Result<Value, String> {
    let how = json!({ "typed": with(app, |n| n.about) });
    let script = format!("{DRIVER}\npp.booking({how});\npp.{what}({args})");
    let r = evaluate(v, &script).await?;
    match r["error"].as_str() {
        Some(e) => Err(e.to_owned()),
        None => Ok(r),
    }
}

pub(super) async fn settled(app: &AppHandle, id: u32, v: &Webview) {
    // While a slow site has not answered, the page that is left is still there, and still.
    let until = Instant::now() + ANSWERS;
    while with(app, |n| n.tab(id).is_some_and(|t| t.going)) && Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    rest(v, |_| with(app, |n| n.tab(id).is_some_and(|t| t.loading))).await;
}

/// Once the person has taken the window over, it is theirs until they give it back.
pub(super) async fn alone(app: &AppHandle) {
    let mut held = app.state::<Shell>().web.booking.held.subscribe();
    let _ = held.wait_for(|held| !held).await;
}

fn number(args: &Value, key: &str) -> Option<u32> {
    args[key].as_u64().and_then(|n| u32::try_from(n).ok())
}

fn which(app: &AppHandle, tab: Option<u32>) -> Result<u32, String> {
    with(app, |n| match tab {
        Some(id) if n.tab(id).is_some() => Ok(id),
        Some(id) => Err(format!(
            "You have no tab {id}. Use tabs to see which you have."
        )),
        None => n
            .front
            .ok_or("Nothing is open yet. Use open with an address.".into()),
    })
}

pub(super) fn listed(app: &AppHandle) -> String {
    with(app, |n| {
        if n.tabs.is_empty() {
            return "Nothing is open yet. Use open with an address.".into();
        }
        let mut out = String::from("Your tabs:");
        for t in &n.tabs {
            let title = crate::checks::clamp_text(&t.title, 100);
            out.push_str(&format!("\n{}: {title} — {}", t.id, short(&t.url)));
            if Some(t.id) == n.front {
                out.push_str(" [in front]");
            }
        }
        out
    })
}

pub async fn hand(app: &AppHandle, step: Step) -> Result<Handed, String> {
    alone(app).await;
    if with(app, |n| std::mem::take(&mut n.dead)) {
        window::drop_all(app).await;
        return Err("The browser stopped working. Open the page again.".into());
    }
    let args = &step.args;
    let tool = step.tool.as_str();
    match tool {
        "tabs" => return Ok(say(listed(app))),
        "open" => return open(app, args).await,
        _ => {}
    }
    let id = which(app, number(args, "tab"))?;
    if tool == "close" {
        window::close_tab(app, id).await;
        return Ok(say(listed(app)));
    }
    let v = window::bring(app, id).ok_or("That tab could not be opened.")?;
    settled(app, id, &v).await;
    if let Some(why) = trouble(app, id) {
        return Err(why);
    }
    fine(app, id)?;
    let done = match tool {
        "read" => {
            let part = number(args, "part").unwrap_or(1);
            let r = driver(
                app,
                &v,
                "read",
                &json!({ "part": part, "find": args["find"] }),
            )
            .await?;
            say(agent::page(id, &r, args["find"].as_str()))
        }
        "look" => return look(app, &v).await,
        "click" | "type" => return press(app, id, &v, tool, args, step.allowed).await,
        "scroll" => {
            let r = driver(app, &v, tool, args).await?;
            after(app, id, &v, r["note"].as_str().unwrap_or("")).await?
        }
        "back" => {
            if !with(app, |n| n.tab(id).is_some_and(|t| t.back)) {
                return Err("There is no page to go back to in that tab.".into());
            }
            driver(app, &v, "news", &Value::Null).await.ok();
            evaluate(&v, "history.back()").await?;
            tokio::time::sleep(Duration::from_millis(400)).await;
            after(app, id, &v, "").await?
        }
        "wait" => {
            let note = wait(app, &v, args).await;
            after(app, id, &v, note).await?
        }
        "again" => after(app, id, &v, "").await?,
        "sign_in" => {
            with(app, |n| n.veiled = true);
            let done = login::sign_in(app, id, &v, args["login"].as_str()).await;
            with(app, |n| n.veiled = false);
            let done = done?;
            if done.ask.is_some() {
                return Ok(done);
            }
            done
        }
        _ => return Err("A booking can't do that on this computer.".into()),
    };
    in_the_way(app, id, &v, done).await
}

/// The page may have led somewhere since: only the public web is worked in.
fn fine(app: &AppHandle, id: u32) -> Result<(), String> {
    let url = with(app, |n| n.tab(id).map(|t| t.url.clone())).unwrap_or_default();
    let url = Url::parse(&url).map_err(|_| "That tab has no page.".to_owned())?;
    may_open(app, &url).map_err(str::to_owned)
}

fn trouble(app: &AppHandle, id: u32) -> Option<String> {
    with(app, |n| n.tab(id)?.trouble.as_ref().map(trouble::told))
}

/// Something that only a person can do may be in front of all else.
pub(super) async fn in_the_way(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    mut done: Handed,
) -> Result<Handed, String> {
    if done.ask.is_some() || with(app, |n| n.tab(id).is_none()) {
        return Ok(done);
    }
    let until = Instant::now() + PASSES;
    let mut waited = false;
    loop {
        let check = driver(app, v, "human", &Value::Null).await;
        let check = check.unwrap_or_default();
        if check.is_null() {
            // What was told is of the page that has gone by now.
            return match waited {
                true => {
                    settled(app, id, v).await;
                    let r = driver(app, v, "read", &json!({ "most": 9000 })).await?;
                    Ok(say(agent::page(id, &r, None)))
                }
                false => Ok(done),
            };
        }
        if check["soon"] != json!(true) || Instant::now() > until {
            done.ask = Some(ask(app, id, &check));
            return Ok(done);
        }
        waited = true;
        tokio::time::sleep(Duration::from_millis(700)).await;
    }
}

async fn wait(app: &AppHandle, v: &Webview, args: &Value) -> &'static str {
    let most = number(args, "seconds").unwrap_or(10).clamp(1, 20);
    let until = Instant::now() + Duration::from_secs(most.into());
    let text = args["text"].as_str().unwrap_or("").trim();
    while Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(400)).await;
        if !text.is_empty() {
            let there = driver(app, v, "has", &json!(text)).await;
            if there.is_ok_and(|r| r == json!(true)) {
                return "The words are on the page.";
            }
        }
    }
    match text.is_empty() {
        true => "",
        false => "The words did not come.",
    }
}

/// A picture of the page for the person's card. Passwords in it are covered (`agent.js`).
async fn look(app: &AppHandle, v: &Webview) -> Result<Handed, String> {
    driver(app, v, "quiet", &Value::Null).await?;
    let mut image = String::new();
    for (quality, most) in [(70, 1200.0), (50, 1000.0), (35, 800.0)] {
        image = picture_at(v, quality, most).await?;
        if image.len() <= IMAGE_MAX {
            break;
        }
    }
    Ok(Handed {
        image: Some(image),
        ..Handed::default()
    })
}

async fn press(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    tool: &str,
    args: &Value,
    allowed: Option<String>,
) -> Result<Handed, String> {
    let mut a = args.clone();
    if tool == "type" {
        let text = args["text"].as_str().unwrap_or("").to_owned();
        a["text"] = text.as_str().into();
        if args["private"] == json!(true) {
            // Before it is typed: whatever comes of it says nothing of it.
            with(app, |n| {
                n.hidden.add(&text);
                n.about = true;
            });
        }
    }
    // A name with something of the person's in it was told without that.
    let allowed = allowed.map(|name| with(app, |n| n.names.get(&name).cloned()).unwrap_or(name));
    // Or it is a yes to what the page itself asked after this very press.
    let (name, yes) = with(app, |n| {
        let q = n
            .question
            .take_if(|q| q.tab == id && q.press == *args && Some(&q.words) == allowed.as_ref());
        match q {
            Some(q) => (q.name, Some(q.words)),
            None => (allowed, None),
        }
    });
    a["allowed"] = json!(name);
    with(app, |n| {
        n.question = None;
        n.yes = yes;
        n.said.clear();
        n.opened = None;
        n.press = Some((id, args.clone(), name));
    });
    let r = driver(app, v, tool, &a).await;
    if r.as_ref().is_ok_and(|r| r["about"] == json!(true)) {
        with(app, |n| n.about = true);
    }
    let done = match r {
        Ok(r) if r["ask"].is_object() => {
            let ask = Some(ask(app, id, &r["ask"]));
            Ok(Handed {
                ask,
                ..Handed::default()
            })
        }
        Ok(r) => {
            let note = r["note"].as_str().unwrap_or("");
            let did = r["did"].as_str().filter(|d| !d.is_empty());
            let note = match (did, tool) {
                (Some(d), "click") => format!("Clicked \"{d}\". {note}"),
                (Some(d), _) => format!("Filled in \"{d}\". {note}"),
                (None, _) => note.to_owned(),
            };
            after(app, id, v, note.trim()).await
        }
        Err(e) => Err(e),
    };
    // Its pages may ask for something a little later as well. That is then only a no.
    let question = with(app, |n| {
        (n.press, n.yes) = (None, None);
        n.question.clone()
    });
    let done = done?;
    match question {
        Some(q) if done.ask.is_none() => Ok(Handed {
            ask: Some(ask(app, id, &json!({ "why": "confirm", "label": q.words }))),
            ..done
        }),
        _ => in_the_way(app, id, v, done).await,
    }
}

/// What there is on the page after something was done on it.
pub(super) async fn after(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    note: &str,
) -> Result<Handed, String> {
    tokio::time::sleep(Duration::from_millis(150)).await;
    settled(app, id, v).await;
    let (opened, said, tab) = with(app, |n| {
        let said = std::mem::take(&mut n.said);
        (n.opened.take(), said, n.tab(id).cloned())
    });
    let mut out = format!("Done. {note}").trim_end().to_owned();
    for words in said {
        out.push_str(&format!(" The page said: \"{words}\"."));
    }
    if let Some(new) = opened {
        out.push_str(&format!(" It opened tab {new}: read that one."));
    }
    let Some(tab) = tab else {
        return Ok(say(format!("{out} The tab closed itself.")));
    };
    if let Some(why) = trouble(app, id) {
        return Ok(say(format!("{out} It led to {}. {why}", short(&tab.url))));
    }
    if let Err(why) = fine(app, id) {
        return Ok(say(format!("{out} {why}")));
    }
    let news = driver(app, v, "news", &Value::Null).await?;
    let read = match news.is_null() {
        true => driver(app, v, "read", &json!({ "most": 7000 })).await?,
        false => Value::Null,
    };
    Ok(say(agent::what_is_new(id, &tab.url, &out, &news, &read)))
}

/// An address as it is given: with or without what comes before the name of the site.
fn address(text: &str) -> Result<Url, String> {
    let text = text.trim();
    let full = match text.contains("://") {
        true => text.to_owned(),
        false => format!("https://{text}"),
    };
    let url = Url::parse(&full).ok().filter(|_| text.len() <= 2000);
    let named = |u: &Url| {
        u.host_str()
            .is_some_and(|h| h.contains('.') || h == "localhost")
    };
    url.filter(|u| !text.contains(' ') && (named(u) || u.scheme().len() > 5 || !u.has_host()))
        .ok_or("That is no address.".into())
}

async fn open(app: &AppHandle, args: &Value) -> Result<Handed, String> {
    let url = address(args["url"].as_str().unwrap_or(""))?;
    may_open(app, &url)?;
    if let Some(site) = with(app, |n| n.signed.clone()) {
        if !login::same_site(&site, url.host_str().unwrap_or("")) {
            return Err(format!(
                "You are signed in at {site} now, and stay on that site for this booking."
            ));
        }
    }
    let named = match number(args, "tab") {
        Some(id) => Some(which(app, Some(id))?),
        None => None,
    };
    let id = match named {
        Some(id) => {
            let v = window::bring(app, id).ok_or("That tab could not be opened.")?;
            with(app, |n| {
                if let Some(t) = n.tabs.iter_mut().find(|t| t.id == id) {
                    (t.loading, t.trouble) = (true, None);
                }
            });
            v.navigate(url)
                .map_err(|_| "That page could not be opened.".to_owned())?;
            tokio::time::sleep(Duration::from_millis(400)).await;
            id
        }
        None => {
            if with(app, |n| n.tabs.len()) >= MOST_TABS {
                return Err("There are too many tabs. Close one first.".into());
            }
            window::open_tab(app, url, true).await?
        }
    };
    let v = window::bring(app, id).ok_or("That tab could not be opened.")?;
    settled(app, id, &v).await;
    if let Some(why) = trouble(app, id) {
        return Err(why);
    }
    fine(app, id)?;
    let r = driver(app, &v, "read", &json!({ "most": 9000 })).await?;
    let more = match r["more"] == json!(true) {
        true => "\n… (there is more: use read)",
        false => "",
    };
    let done = say(format!("{}{more}", agent::page(id, &r, None)));
    in_the_way(app, id, &v, done).await
}

/// A page asked something in a small window of its own, and nobody is there. Says whether it is a
/// yes. Called on the thread of the web view.
pub(super) fn page_asks(app: &AppHandle, id: u32, asks: bool, words: &str) -> bool {
    let words = crate::checks::clamp_text(words, 300);
    with(app, |n| {
        if !asks {
            if n.said.len() < 4 {
                n.said.push(words);
            }
            return true;
        }
        if n.yes.take_if(|yes| *yes == words).is_some() {
            return true;
        }
        if let Some((tab, press, name)) = n.press.clone().filter(|p| p.0 == id) {
            n.question = Some(Question {
                words,
                tab,
                press,
                name,
            });
        }
        false
    })
}

#[cfg(test)]
mod tests {
    use super::address;

    #[test]
    fn an_address_and_no_words() {
        for (text, url) in [
            ("https://clinic.example/book", "https://clinic.example/book"),
            (" clinic.example/book ", "https://clinic.example/book"),
            ("localhost:8199", "https://localhost:8199/"),
            // Refused a moment later (`gate`).
            ("file:///c:/x", "file:///c:/x"),
            ("http://nas.local/", "http://nas.local/"),
        ] {
            assert_eq!(
                address(text).map(String::from),
                Ok(url.to_owned()),
                "{text}"
            );
        }
        for no in ["", "hairdresser", "a hairdresser near me", "https://"] {
            assert!(address(no).is_err(), "{no}");
        }
    }
}
