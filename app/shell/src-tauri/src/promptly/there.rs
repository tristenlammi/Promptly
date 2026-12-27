//! The projects of the person's other computers, opened from this one. The work is `pp-feed`'s
//! ([`pp_feed::There`]); this ties it to the app's own pages: which of them holds which
//! connection, and the frame the other computer's page is shown in.
//!
//! That page is another computer's, and comes over the server: it is given nothing. It has an
//! address of its own ([`SCHEME`]), no origin (`sandbox`), and may reach nothing but the app's
//! page around it, which passes its words on.

use std::collections::HashMap;
use std::sync::Mutex;

use pp_feed::{Said, There};
use serde_json::{json, Value};
use tauri::http::{header, Request, Response};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, Webview};

use crate::apart::{self, Side};
use crate::init_script;
use crate::state::{lock, Shell};

/// Where the other computers' pages are to be had: `<scheme>://localhost/<computer>/away.html`.
pub const SCHEME: &str = "ppthere";

/// The connections of each of the app's pages, by its label: they end when it starts over.
#[derive(Default)]
pub struct Held(Mutex<HashMap<String, Vec<u64>>>);

fn there(app: &AppHandle) -> There {
    app.state::<Shell>().promptly.there.clone()
}

pub fn open(page: &Webview, computer: &str, ask: bool, to: Channel<Said>) -> u64 {
    let app = page.app_handle();
    let id = there(app).open(computer, ask, move |said| {
        let _ = to.send(said);
    });
    let held = &app.state::<Shell>().promptly.held;
    let mut held = lock(&held.0);
    held.entry(page.label().to_owned()).or_default().push(id);
    id
}

/// One of the calls of `__PP_SHELL__.promptly.there`.
pub fn asked(page: &Webview, op: &str, args: &Value) -> Result<Value, String> {
    let app = page.app_handle();
    let there = there(app);
    // Letting a computer in starts something of its own.
    let _in_it = tauri::async_runtime::handle().inner().enter();
    let word = |k: &str| args[k].as_str().unwrap_or_default();
    let on = |k: &str| args[k] == true;
    let id = args["id"].as_u64().unwrap_or_default();
    let mine = || {
        let held = &app.state::<Shell>().promptly.held;
        let held = lock(&held.0);
        held.get(page.label()).is_some_and(|ids| ids.contains(&id))
    };
    match op {
        // The page has started, and with it whatever it had open is over.
        "begin" => {
            let held = &app.state::<Shell>().promptly.held;
            let before = lock(&held.0).remove(page.label()).unwrap_or_default();
            before.into_iter().for_each(|id| there.close(id));
            Ok(told(&there))
        }
        "say" | "look" | "close" | "answer" if !mine() => Ok(Value::Null),
        "say" => {
            there.say(id, word("text").to_owned());
            Ok(Value::Null)
        }
        "look" => {
            there.look(id, on("on"));
            Ok(Value::Null)
        }
        "close" => {
            there.close(id);
            let held = &app.state::<Shell>().promptly.held;
            if let Some(ids) = lock(&held.0).get_mut(page.label()) {
                ids.retain(|i| *i != id);
            }
            Ok(Value::Null)
        }
        "answer" => {
            there.answer(id, word("question"), word("device"), on("yes"));
            Ok(Value::Null)
        }
        "may_let_back" => Ok(json!(there.may_let_back(word("computer")))),
        "let_back" => {
            there.let_back(word("computer"));
            super::tell(app);
            Ok(Value::Null)
        }
        _ => Err("There is no such call.".into()),
    }
}

/// The computers, and what this one is called among them.
fn told(there: &There) -> Value {
    let mut places = json!(there.places());
    places["here"] = there.name().into();
    places
}

/// Tells the app's pages when a computer comes or goes, for as long as the app runs.
pub fn follow(app: &AppHandle) {
    let (app, there) = (app.clone(), there(app));
    tauri::async_runtime::spawn(async move {
        let mut changes = there.changes();
        while changes.changed().await.is_ok() {
            changes.borrow_and_update();
            let places = told(&there).to_string();
            for page in apart::pages(&app) {
                let _ = page.eval(init_script::there(&places));
            }
        }
    });
}

/// Nobody is signed in any more, or somebody else is.
pub fn forget(app: &AppHandle) {
    there(app).forget();
    for page in apart::pages(app) {
        let _ = page.eval(init_script::there("null"));
    }
}

/// Answers for [`SCHEME`]. Only the pages Projects is shown in have a use for it.
pub async fn file(app: AppHandle, page: String, ask: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let path = ask.uri().path().trim_start_matches('/').to_owned();
    let own = page == crate::window::MAIN || page == Side::Projects.label();
    let found = match path.split_once('/') {
        Some((computer, path)) if own => there(&app)
            .file(computer, path)
            .await
            .map(|bytes| (kind(path), bytes)),
        _ => None,
    };
    let around = app.state::<Shell>().own_origins.join(" ");
    answer(found.map(|(k, b)| (k, b.to_vec())), &around)
}

fn answer(found: Option<(&str, Vec<u8>)>, around: &str) -> Response<Vec<u8>> {
    let status = if found.is_some() { 200 } else { 404 };
    let (kind, body) = found.unwrap_or(("text/plain", Vec::new()));
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, kind)
        .header(header::CONTENT_SECURITY_POLICY, policy(around))
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::REFERRER_POLICY, "no-referrer")
        .header(header::CACHE_CONTROL, "no-store")
        // The page has no origin, so its own scripts and fonts are another's to it.
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap_or_default()
}

/// The same as the server's for a phone (`backend/app/computer_models/projects.py`).
fn policy(around: &str) -> String {
    let here = match cfg!(windows) {
        true => format!("'self' http://{SCHEME}.localhost"),
        false => format!("'self' {SCHEME}:"),
    };
    format!(
        "sandbox allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox; \
         default-src 'none'; script-src {here}; style-src {here} 'unsafe-inline'; img-src {here} data: blob:; \
         font-src {here} data:; media-src data: blob:; worker-src {here} blob:; connect-src 'none'; \
         form-action 'none'; base-uri 'none'; frame-ancestors {around}"
    )
}

fn kind(path: &str) -> &'static str {
    match path.rsplit_once('.').map_or("", |(_, e)| e) {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "json" | "map" => "application/json",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_other_computers_page_gets_nothing_but_its_own_files() {
        let got = answer(
            Some((kind("away.html"), b"hi".to_vec())),
            "http://tauri.localhost",
        );
        assert_eq!((got.status().as_u16(), &got.body()[..]), (200, &b"hi"[..]));
        let policy = got.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap();
        assert!(policy.starts_with("sandbox allow-scripts "));
        assert!(!policy.contains("allow-same-origin") && policy.contains("connect-src 'none'"));
        assert!(policy.ends_with("frame-ancestors http://tauri.localhost"));
        assert_eq!(answer(None, "x").status().as_u16(), 404);
        assert!(kind("assets/a-b.js").starts_with("text/javascript"));
    }

    #[test]
    fn the_apps_page_may_show_that_frame() {
        let config = include_str!("../../tauri.conf.json");
        let frames = config
            .split("frame-src ")
            .nth(1)
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        assert!(frames.contains(&format!("http://{SCHEME}.localhost")));
        assert!(frames.contains(&format!("{SCHEME}:")));
    }
}
