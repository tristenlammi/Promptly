//! A whole page in the person's own language, where it stands (`turn.js`), by the model of their
//! Promptly. What is in sight goes first, and only what the person comes to is asked for: the
//! foot of a long page nobody reads costs nothing. The words of the page go to the person's own
//! server, as when something selected is translated (`keep.rs`), and nothing else does.

use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{Manager, Webview};
use url::Url;

use super::agent::{self, evaluate};
use super::{change, keep, label, with, Space};
use crate::checks::clamp_text;

const SCRIPT: &str = include_str!("turn.js");
/// At once, and how much text each of them takes. Small ones are there sooner.
const AT_ONCE: usize = 3;
const PIECE: usize = 1_600;
/// More than this is not translated without asking again: some pages have no end.
const MOST: usize = 120_000;

#[derive(Debug, Clone, Default, Serialize)]
pub struct Turned {
    /// The languages, by their names in English. `from` once the model has said it.
    to: String,
    from: String,
    /// Some of what is in sight is still on its way.
    busy: bool,
    /// The page's own words are shown again.
    back: bool,
    error: Option<String>,
    #[serde(skip)]
    code: String,
    /// Counts up with each beginning: what an earlier one still brings is not for this one.
    #[serde(skip)]
    round: u32,
}

/// Begins, or shows what was translated before and goes on.
pub fn begin(app: &Space, id: u32, to: &str, code: &str) -> Result<(), String> {
    let home = crate::promptly::at_home(app).map(|(u, _)| u);
    let url =
        with(app, |i| i.book.get(id).map(|t| t.url.clone())).ok_or("There is no such tab.")?;
    let fine = Url::parse(&url).is_ok_and(|u| matches!(u.scheme(), "http" | "https"))
        && agent::may_use(&url, home.as_ref()).is_ok();
    if app.is_private() || !fine {
        return Err("This page can't be translated.".into());
    }
    let v = app.get_webview(&label(id)).ok_or("That tab is not open.")?;
    let (to, code) = (clamp_text(to, 60), clamp_text(code, 10));
    let mut round = 0;
    change(app, id, |t| {
        round = t.turned.as_ref().map_or(0, |t| t.round) + 1;
        let from = t.turned.take().filter(|t| t.to == to).map(|t| t.from);
        t.turned = Some(Turned {
            to,
            from: from.unwrap_or_default(),
            busy: true,
            code,
            round,
            ..Default::default()
        });
    });
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = go(&app, id, &v, round).await {
            set(&app, id, round, |t| (t.busy, t.error) = (false, Some(e)));
        }
    });
    Ok(())
}

/// The page's own words again. What was translated stays known, and costs nothing a second time.
pub async fn back(app: &Space, id: u32) {
    change(app, id, |t| {
        if let Some(t) = &mut t.turned {
            (t.back, t.busy, t.error, t.round) = (true, false, None, t.round + 1);
        }
    });
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = evaluate(&v, "globalThis.promptlyTurn?.back()").await;
    }
}

fn is_now(app: &Space, id: u32, round: u32) -> bool {
    with(app, |i| {
        let t = i.book.get(id).and_then(|t| t.turned.as_ref());
        t.is_some_and(|t| t.round == round)
    })
}

fn set(app: &Space, id: u32, round: u32, f: impl FnOnce(&mut Turned)) {
    if is_now(app, id, round) {
        change(app, id, |t| {
            if let Some(t) = &mut t.turned {
                f(t);
            }
        });
    }
}

async fn go(app: &Space, id: u32, v: &Webview, round: u32) -> Result<(), String> {
    let (to, code) = with(app, |i| {
        let t = i.book.get(id).and_then(|t| t.turned.as_ref());
        t.map(|t| (t.to.clone(), t.code.clone()))
            .unwrap_or_default()
    });
    evaluate(
        v,
        &format!("{SCRIPT}\npromptlyTurn.on({}, {})", json!(to), json!(code)),
    )
    .await?;
    let mut said = 0;
    while is_now(app, id, round) {
        // A page out of sight waits: nobody reads it.
        if !with(app, |i| i.showing && i.visible.contains(&id)) {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        let ask = format!("promptlyTurn.next({AT_ONCE}, {PIECE})");
        let pieces = evaluate(v, &ask).await?;
        let pieces: Vec<Value> = pieces.as_array().cloned().unwrap_or_default();
        if pieces.is_empty() {
            set(app, id, round, |t| t.busy = false);
            // Until the page is scrolled, or has something new. Often enough to see that it is over.
            evaluate(v, "promptlyTurn.wait(8000)").await?;
            continue;
        }
        if said > MOST {
            evaluate(v, "promptlyTurn.free()").await?;
            return Err("That was a lot of text, so it stopped here.".into());
        }
        set(app, id, round, |t| t.busy = true);
        said += pieces.iter().map(|p| p.to_string().len()).sum::<usize>();
        let asked: Vec<_> = pieces
            .into_iter()
            .map(|piece| {
                let (app, v, to) = (app.clone(), v.clone(), to.clone());
                tauri::async_runtime::spawn(
                    async move { one(&app, &v, id, round, piece, &to).await },
                )
            })
            .collect();
        let mut failed = None;
        for one in asked {
            if let Err(e) = one.await.map_err(|e| e.to_string()).and_then(|r| r) {
                failed = Some(e);
            }
        }
        if let Some(e) = failed {
            evaluate(v, "promptlyTurn.free()").await?;
            return Err(e);
        }
    }
    Ok(())
}

/// Has one piece translated and puts it in the page.
async fn one(
    app: &Space,
    v: &Webview,
    id: u32,
    round: u32,
    piece: Value,
    to: &str,
) -> Result<(), String> {
    let blocks: Vec<&Value> = piece
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| &b["text"])
        .collect();
    let said = keep::ask(
        app,
        "translate-page",
        &json!({ "blocks": blocks, "to": to }),
    )
    .await?;
    let (from, done) = (said["from"].as_str().unwrap_or(""), &said["blocks"]);
    if !from.is_empty() {
        set(app, id, round, |t| {
            if t.from.is_empty() {
                t.from = clamp_text(from, 40);
            }
        });
    }
    let ids: Vec<&Value> = piece
        .as_array()
        .into_iter()
        .flatten()
        .map(|b| &b["id"])
        .collect();
    // Kept for later also when the person went back meanwhile.
    evaluate(v, &format!("promptlyTurn.put({}, {done})", json!(ids))).await?;
    Ok(())
}
