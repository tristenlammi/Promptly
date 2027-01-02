//! What the script in every page says (`page.js`).

use objc2::MainThreadMarker;
use objc2_web_kit::WKWebView;
use serde_json::Value;
use tauri::Manager;

use super::super::{label, menu, with, Space};
use super::{asked, save, tools};

pub const WORLD: &str = "promptly-page";
const NAME: &str = "promptlyPage";
const SCRIPT: &str = include_str!("page.js");
/// The one script that is in the page's own world.
const KEYS: &str = include_str!("keys.js");

/// Called before a tab goes anywhere.
pub fn follow(app: &Space, view: &WKWebView, here: MainThreadMarker, id: u32) {
    let (at, page) = (app.clone(), objc2::rc::Weak::from_retained(&view.into()));
    tools::hear(view, here, Some(WORLD), NAME, true, move |heard| {
        let Ok(what) = serde_json::from_str::<Value>(&heard.said) else {
            return;
        };
        let Some(view) = page.load() else { return };
        if what["menu"].is_object() {
            menu::pressed(&at, &view, id, &what["menu"]);
        } else if what["icon"].is_object() && heard.top {
            icon(&at, id, &what["icon"]);
        } else if what["sound"] == Value::Bool(true) {
            super::super::view::sounds(&at, &view, id);
        }
    });
    tools::add_script(view, here, Some(WORLD), SCRIPT, true);
    tools::add_script(view, here, None, KEYS, false);
}

/// A site's icon, as the page got it, or else only where it lies.
fn icon(app: &Space, id: u32, what: &Value) {
    use base64::Engine as _;
    let had = (what["data"].as_str())
        .and_then(|d| d.split_once(";base64,"))
        .and_then(|(_, d)| base64::engine::general_purpose::STANDARD.decode(d).ok());
    let url = what["url"].as_str().unwrap_or_default().to_owned();
    let now = with(app, |i| i.book.get(id).map(|t| t.url.clone()));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let Some(v) = app.get_webview(&label(id)) else {
            return;
        };
        let bytes = match had {
            Some(had) => had,
            // Not from a private window: this would be a request of its own beside the page's.
            None if app.is_private() => return,
            None => match save::fetch(&url, 400_000).await {
                Some(b) => b,
                None => return,
            },
        };
        let png = asked(&v, 5, move |_, _, answer| {
            answer.is(save::small(&bytes, 32.0))
        })
        .await;
        // The tab may be on another site by now.
        if with(&app, |i| i.book.get(id).map(|t| t.url.clone())) != now {
            let same = |a: &str, b: &str| {
                let of = |u: &str| url::Url::parse(u).ok().map(|u| u.origin());
                of(a).is_some() && of(a) == of(b)
            };
            let new = with(&app, |i| i.book.get(id).map(|t| t.url.clone())).unwrap_or_default();
            if !same(&now.unwrap_or_default(), &new) {
                return;
            }
        }
        if let Some(png) = png.flatten() {
            let data = base64::engine::general_purpose::STANDARD.encode(png);
            super::super::icon(&app, id, format!("data:image/png;base64,{data}"));
        }
    });
}
