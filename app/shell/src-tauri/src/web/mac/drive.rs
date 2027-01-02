//! For trying the browser side out on a Mac, in debug builds only: nothing like this is in a
//! released app. With `PP_DRIVE=<port>` the app takes questions on this computer, a line of JSON
//! each, and answers them in a line. `app/scripts/mac-browse.mjs` is who asks.

use objc2::runtime::AnyObject;
use objc2::{msg_send, sel};
use objc2_web_kit::WKWebView;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

use super::{asked, asked_here, made, text, tools};

pub fn listen(app: &AppHandle) {
    let port = std::env::var("PP_DRIVE").ok().and_then(|p| p.parse().ok());
    let Some(port): Option<u16> = port else {
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(door) = tokio::net::TcpListener::bind(("127.0.0.1", port)).await else {
            return tracing::warn!(port, "nobody can drive the app");
        };
        while let Ok((way, _)) = door.accept().await {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let (from, mut to) = way.into_split();
                let mut lines = BufReader::new(from).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let said = serde_json::from_str(&line).unwrap_or_default();
                    let answer = format!("{}\n", does(&app, &said).await);
                    if to.write_all(answer.as_bytes()).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
}

async fn does(app: &AppHandle, said: &Value) -> Value {
    let word = |k: &str| said[k].as_str().unwrap_or_default();
    let p = json!({
        "expression": word("js"), "returnByValue": true, "awaitPromise": true,
        "contextId": said["world"],
    });
    let evaluated = match word("do") {
        "views" => {
            let all = app.webviews();
            return (all.iter())
                .map(|(name, v)| {
                    json!({
                        "name": name, "window": v.window().label(),
                        "url": v.url().map(|u| u.to_string()).unwrap_or_default(),
                        "at": v.position().ok().map(|p| [p.x, p.y]),
                        "size": v.size().ok().map(|s| [s.width, s.height]),
                        "corner": v.window().inner_position().ok().map(|p| [p.x, p.y]),
                        "scale": v.window().scale_factor().ok(),
                    })
                })
                .collect();
        }
        "eval" => match app.get_webview(word("on")) {
            Some(v) => tools::run(&v, "Runtime.evaluate", p, 25).await,
            None => return json!({ "error": "There is no such view." }),
        },
        "picture" => match app.get_webview(word("on")) {
            Some(v) => {
                let p = json!({ "format": "jpeg", "quality": 70 });
                return json!({ "r": tools::run(&v, "Page.captureScreenshot", p, 15).await });
            }
            None => return json!({ "error": "There is no such view." }),
        },
        "engine" => {
            let space = super::super::space::front(app);
            let Some(v) = app.get_webview(word("on")) else {
                return json!({ "error": "There is no such view." });
            };
            let about = asked(&v, 10, |view, _, answer| {
                // SAFETY: on the main thread.
                answer.is(unsafe {
                    json!({ "loading": view.isLoading(), "progress": view.estimatedProgress(),
                        "zoom": view.pageZoom(), "hidden": view.isHidden() })
                })
            });
            return json!({ "r": about.await, "space": space.no() });
        }
        // The page an extension works in when none of its own is open.
        "background" => {
            let name = word("on").to_owned();
            let space = super::super::space::front(app);
            let said = asked_here(app, 25, move |here, answer| {
                let place = made(&space, here);
                let Some(x) = place.as_ref().and_then(|p| p.extensions.as_ref()) else {
                    return answer.is(None);
                };
                // SAFETY: on the main thread. The engine is asked first whether it has it.
                unsafe {
                    for c in x.controller.extensionContexts().iter() {
                        if c.uniqueIdentifier().to_string() != name {
                            continue;
                        }
                        let can: bool =
                            msg_send![&*c, respondsToSelector: sel!(_backgroundWebView)];
                        let view: Option<&WKWebView> = match can {
                            true => msg_send![&*c, _backgroundWebView],
                            false => None,
                        };
                        let errors: Vec<String> = (c.errors().iter())
                            .map(|e| e.localizedDescription().to_string())
                            .collect();
                        let Some(view) = view else {
                            let none = json!({ "asleep": true, "errors": errors });
                            return answer.is(Some(none));
                        };
                        return tools::evaluate(view, here, &p, answer);
                    }
                }
                answer.is(None);
            });
            said.await.flatten()
        }
        "book" => {
            return match super::super::booking::tried(app, said).await {
                Ok(r) => json!({ "r": r }),
                Err(e) => json!({ "error": e }),
            };
        }
        // A key as a person presses it, in the window that is in front.
        "window" => {
            let what = word("what").to_owned();
            let done = asked_here(app, 10, move |here, answer| {
                let all = objc2_app_kit::NSApplication::sharedApplication(here);
                let Some(w) = all.keyWindow() else {
                    return answer.is(json!("no window"));
                };
                let who = w.firstResponder().map(|r| {
                    let r: &AnyObject = &r;
                    r.class().name().to_string_lossy().into_owned()
                });
                if what == "close" {
                    w.performClose(None);
                }
                answer.is(json!({ "title": w.title().to_string(), "focus": who,
                    "full": w.styleMask().contains(objc2_app_kit::NSWindowStyleMask::FullScreen) }));
            });
            return json!({ "r": done.await });
        }
        "clipboard" => {
            let what = word("text").to_owned();
            let done = asked_here(app, 5, move |_, answer| {
                let board = objc2_app_kit::NSPasteboard::generalPasteboard();
                // SAFETY: the system's own name.
                let kind = unsafe { objc2_app_kit::NSPasteboardTypeString };
                if !what.is_empty() {
                    board.clearContents();
                    board.setString_forType(&text(&what), kind);
                }
                answer.is(board.stringForType(kind).map(|s| s.to_string()))
            });
            return json!({ "r": done.await.flatten() });
        }
        _ => return json!({ "error": "The app cannot be asked that." }),
    };
    match evaluated {
        None => json!({ "error": "It did not answer." }),
        Some(v) if v["exceptionDetails"].is_object() => {
            json!({ "error": v.pointer("/exceptionDetails/exception/description") })
        }
        Some(v) if v["asleep"].is_boolean() => v,
        Some(v) => json!({ "r": v.pointer("/result/value") }),
    }
}
