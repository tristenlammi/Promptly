//! The Passwords extension runs once in every profile, and they are one vault (D160). Here one
//! copy's question goes to another, and its news to the rest: that it was opened, locked, or used.
//! What opens the vault passes through this process's memory, as it does for Windows Hello, and is
//! neither kept nor logged. Only the profiles of the app take part, and never a private window.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::Manager;
use tokio::sync::oneshot;

use super::space::{all, front, numbered, FIRST};
use super::{bridge, close_views, profiles, start_bridge, start_vault, with, Space};
use crate::state::{lock, Shell};

/// Questions that wait for an answer, by number.
#[derive(Default)]
pub struct Asked(Mutex<HashMap<u64, oneshot::Sender<Value>>>);

/// Those that can be asked now, without this one.
fn others(app: &Space) -> Vec<Space> {
    let mut list = all(app);
    list.retain(|s| !s.is_private() && s.no() != app.no() && with(s, |i| i.linked));
    list
}

/// The first one has the vault that there always was, and is started for that if it must be.
async fn first(app: &Space) -> Option<Space> {
    let first = numbered(app, FIRST);
    if app.no() == FIRST {
        return None;
    }
    if !with(&first, |i| i.linked) {
        start_vault(&first).await.ok()?;
        start_bridge(&first).await;
        // Only for this: it does not go on running for a profile that nobody has opened.
        let first = first.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(20)).await;
            if !with(&first, |i| i.started) {
                close_views(&first);
            }
        });
    }
    with(&first, |i| i.linked).then_some(first)
}

async fn ask_one(app: &Space) -> Value {
    static LAST: AtomicU64 = AtomicU64::new(1);
    let id = LAST.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    let shell = app.state::<Shell>();
    lock(&shell.web.asked.0).insert(id, tx);
    bridge::say(app, json!({ "t": "kinAsk", "id": id }));
    let said = tokio::time::timeout(Duration::from_secs(6), rx).await;
    lock(&shell.web.asked.0).remove(&id);
    said.ok().and_then(Result::ok).unwrap_or(Value::Null)
}

/// One copy asks for the vault as another has it. `from`: the one that said there is something.
pub async fn ask(app: &Space, from: Option<u64>) -> Value {
    let scope = profiles::scope(app);
    if app.is_private() || scope["many"] != true {
        return json!({ "scope": scope, "kin": null });
    }
    let shown = front(app).no();
    let mut list = others(app);
    list.sort_by_key(|s| (Some(u64::from(s.no())) != from, s.no() != shown, s.no()));
    let mut kin = Value::Null;
    for one in list {
        kin = ask_one(&one).await;
        if !kin.is_null() {
            break;
        }
    }
    if kin.is_null() {
        if let Some(first) = first(app).await {
            kin = ask_one(&first).await;
        }
    }
    json!({ "scope": scope, "kin": kin })
}

pub fn answered(app: &Space, m: &Value) {
    let shell = app.state::<Shell>();
    let waits = m["id"]
        .as_u64()
        .and_then(|id| lock(&shell.web.asked.0).remove(&id));
    if let Some(waits) = waits {
        let _ = waits.send(m["kin"].clone());
    }
}

/// Must the first one hear it even while it does not run? It holds what outlasts the app.
fn for_the_first(news: &Value) -> bool {
    match news["what"].as_str() {
        Some("locked") => news["kept"] == true,
        Some("choice" | "hello" | "forgot") => true,
        _ => false,
    }
}

pub async fn news(app: &Space, news: &Value) {
    if app.is_private() || profiles::scope(app)["many"] != true {
        return;
    }
    if news["what"] == "forgot" {
        profiles::forget_vaults(app);
    }
    let told = json!({ "t": "kinNews", "from": app.no(), "news": news });
    if for_the_first(news) {
        first(app).await;
    }
    for one in others(app) {
        bridge::say(&one, told.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lock_wakes_the_first_one_only_for_what_it_keeps() {
        assert!(for_the_first(&json!({ "what": "locked", "kept": true })));
        for not in [
            json!({ "what": "locked", "kept": false }),
            json!({ "what": "used" }),
            json!({ "what": "open" }),
            json!({}),
        ] {
            assert!(!for_the_first(&not), "{not}");
        }
    }
}
