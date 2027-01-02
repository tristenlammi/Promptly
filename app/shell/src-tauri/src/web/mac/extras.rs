//! What the Passwords extension asks for and WebKit has no part for (`mac.ts` in the extension):
//! bookmarks, the history and the clipboard. It comes as text and goes back as text.

use std::collections::HashSet;

use objc2_app_kit::{NSPasteboard, NSPasteboardTypeString};
use serde_json::{json, Value};

use super::super::{bridge, history, Space};
use super::{marks, text};

/// How much of a history it is shown at once, as it asks for itself.
const MOST: usize = 10_000;

pub async fn ask(app: &Space, said: &str) -> String {
    let done = match serde_json::from_str::<Value>(said) {
        Ok(said) => does(app, &said).await,
        Err(_) => Err("That is no question.".into()),
    };
    match done {
        Ok(r) => json!({ "ok": true, "r": r }),
        Err(e) => json!({ "ok": false, "error": e }),
    }
    .to_string()
}

async fn does(app: &Space, said: &Value) -> Result<Value, String> {
    let none = vec![];
    let args = said["args"].as_array().unwrap_or(&none);
    let what = said["do"].as_str().unwrap_or_default();
    if let Some(what) = what.strip_prefix("bookmarks.") {
        return marks::run(app, what, args);
    }
    let first = args.first().unwrap_or(&Value::Null);
    match what {
        "history.search" => {
            let from = first["startTime"].as_f64().unwrap_or(0.0) as i64;
            let most = first["maxResults"].as_u64().unwrap_or(100) as usize;
            // Each page once, with the last time it was visited.
            let mut had = HashSet::new();
            let all: Vec<Value> = history::since(app, from)
                .await
                .into_iter()
                .filter(|l| had.insert(l.page))
                .take(most.min(MOST))
                .map(|l| json!({
                    "id": l.page.to_string(), "url": l.url, "title": l.title, "lastVisitTime": l.at,
                }))
                .collect();
            Ok(all.into())
        }
        "clipboard.write" => {
            let what = first.as_str().ok_or("Only text.")?.to_owned();
            let done = super::on_main(app, move |_| {
                let board = NSPasteboard::generalPasteboard();
                board.clearContents();
                // What is copied from a vault is not for programs that keep all that is copied.
                board.setString_forType(&text(""), &text("org.nspasteboard.ConcealedType"));
                // SAFETY: the system's own name for text.
                board.setString_forType(&text(&what), unsafe { NSPasteboardTypeString })
            });
            Ok(json!(done == Some(true)))
        }
        "clipboard.read" => {
            let had = super::on_main(app, |_| {
                // SAFETY: as above.
                let had = NSPasteboard::generalPasteboard()
                    .stringForType(unsafe { NSPasteboardTypeString });
                had.map(|s| s.to_string())
            });
            Ok(json!(had.flatten()))
        }
        _ => Err("The app does not know that.".into()),
    }
}

/// Something of the history is new, or gone. `how`: all of it, what came after or before a
/// moment, or of some sites all but what stays.
pub fn history_is(app: &Space, what: &str, how: Value) {
    let news = json!({ "t": "macNews", "of": "history", "what": what, "args": [how] });
    bridge::say(app, news);
}
