//! What the person selects on a page, for the little bar the app shows by it (`select.js`).
//!
//! The script and its way to speak are in a world of their own, so a page can neither see them
//! nor call them. DevTools' `Runtime` domain is not switched on for it, as sites can tell; that
//! is also why both are put into each page as it loads: without it nothing does that by itself.

use serde_json::{json, Value};
use tauri::{AppHandle, Webview};

use super::view::cdp;
use super::{event, with};

const SCRIPT: &str = include_str!("select.js");
const WORLD: &str = "promptly-select";
const BINDING: &str = "promptlySelected";

/// Hears what the script in a tab's pages says.
pub fn follow(app: &AppHandle, view: &Webview, id: u32) {
    use webview2_com::{take_pwstr, DevToolsProtocolEventReceivedEventHandler};
    let app = app.clone();
    let _ = view.with_webview(move |v| {
        let mut token = 0i64;
        // SAFETY: called on the web view's own thread, with handlers it keeps.
        let done = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|core| {
                    core.GetDevToolsProtocolEventReceiver(windows_core::w!("Runtime.bindingCalled"))
                })
                .and_then(|calls| {
                    calls.add_DevToolsProtocolEventReceived(
                        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                            move |_, args| {
                                let Some(args) = args else { return Ok(()) };
                                let mut text = windows_core::PWSTR::null();
                                args.ParameterObjectAsJson(&mut text)?;
                                if let Some(what) = said(&take_pwstr(text)) {
                                    tell(&app, id, what);
                                }
                                Ok(())
                            },
                        )),
                        &mut token,
                    )
                })
        };
        if let Err(e) = done {
            tracing::warn!("what is selected in a tab is not heard: {e}");
        }
    });
}

/// A page has begun to load, or is there: puts the script in it, unless it is in already.
pub fn enter(view: &Webview) {
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        let frames = cdp(&view, "Page.getFrameTree", json!({})).await;
        let frame = frames
            .as_ref()
            .and_then(|f| f.pointer("/frameTree/frame/id"));
        let world = cdp(
            &view,
            "Page.createIsolatedWorld",
            json!({ "frameId": frame, "worldName": WORLD }),
        )
        .await;
        let Some(world) = world.map(|w| w["executionContextId"].clone()) else {
            return;
        };
        // One that is there already is not given to a new page.
        let name = json!({ "name": BINDING });
        cdp(&view, "Runtime.removeBinding", name).await;
        let binding = json!({ "name": BINDING, "executionContextName": WORLD });
        cdp(&view, "Runtime.addBinding", binding).await;
        let script = json!({ "expression": SCRIPT, "contextId": world });
        cdp(&view, "Runtime.evaluate", script).await;
    });
}

fn tell(app: &AppHandle, id: u32, what: Value) {
    // A page out of sight has nothing to show.
    if what.is_null() || with(app, |i| i.showing && i.visible.contains(&id)) {
        event(app, "web-select", &json!({ "id": id, "what": what }));
    }
}

/// What the script said, read again: it lies in the page's process.
fn said(event: &str) -> Option<Value> {
    let event: Value = serde_json::from_str(event).ok()?;
    if event["name"] != BINDING {
        return None;
    }
    let what: Value = serde_json::from_str(event["payload"].as_str()?).ok()?;
    if what.is_null() {
        return Some(Value::Null);
    }
    let at: Vec<f64> = (what["at"].as_array()?.iter())
        .filter_map(Value::as_f64)
        .filter(|n| n.is_finite())
        .collect();
    let (wide, high) = (what["wide"].as_f64()?, what["high"].as_f64()?);
    let text = what["text"].as_str().filter(|t| t.len() < 40_000)?;
    let lang = what["lang"].as_str().unwrap_or("");
    (at.len() == 4 && wide >= 1.0 && high >= 1.0).then(|| {
        json!({
            "text": text, "more": what["more"] == json!(true), "at": at, "wide": wide,
            "high": high, "lang": crate::checks::clamp_text(lang, 20),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_makes_sense_is_passed_on() {
        let call = |payload: &str| {
            json!({ "name": BINDING, "payload": payload, "executionContextId": 3 }).to_string()
        };
        assert_eq!(said(&call("null")), Some(Value::Null));
        let good = r#"{"text":"$40","at":[1,2,3,4],"wide":800,"high":600,"lang":"en-AU","x":1}"#;
        let good = said(&call(good)).unwrap();
        assert_eq!(
            (&good["text"], &good["lang"]),
            (&json!("$40"), &json!("en-AU"))
        );
        assert!(good["x"].is_null());
        for bad in [
            "",
            "7",
            "{}",
            r#"{"text":"a","at":[1,2],"wide":800,"high":600}"#,
            r#"{"text":"a","at":[1,2,3,4],"wide":0,"high":600}"#,
            r#"{"text":5,"at":[1,2,3,4],"wide":800,"high":600}"#,
        ] {
            assert_eq!(said(&call(bad)), None, "{bad}");
        }
        assert_eq!(
            said(&json!({ "name": "other", "payload": "null" }).to_string()),
            None
        );
    }
}
