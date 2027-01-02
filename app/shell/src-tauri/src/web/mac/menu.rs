//! The right mouse button on a page, on a Mac. WebKit tells the app nothing of it, so the script
//! in the page does (`page.js`), and what the engine would do itself is done here. Where
//! something is written, or in a frame of another site, the system's own menu comes.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, Ordering};

use objc2::rc::Weak;
use objc2::runtime::AnyObject;
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSImage, NSPasteboard};
use objc2_foundation::NSArray;
use objc2_web_kit::WKWebView;
use serde_json::{json, Value};
use tauri::Manager;

use super::mac::{asked, can, save, tools};
use super::{event, label, with, Space};
use crate::checks::clamp_text;

struct Open {
    no: u32,
    id: u32,
    view: Weak<WKWebView>,
    what: Value,
}

thread_local! {
    /// The one that is open. Every web view lives on the main thread, and so does this.
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
}

/// The page was pressed with the right button. `what` is as `page.js` says it.
pub fn pressed(app: &Space, view: &WKWebView, id: u32, what: &Value) {
    if with(app, |i| !i.showing || i.full.is_some()) || !app.in_front() {
        return;
    }
    static NEXT: AtomicU32 = AtomicU32::new(1);
    let no = NEXT.fetch_add(1, Ordering::Relaxed);
    let by = view.window().map_or(1.0, |w| w.backingScaleFactor());
    // SAFETY: on the main thread, as every message of a page.
    let by = by * unsafe { view.pageZoom() };
    let text = |k: &str, most: usize| what[k].as_str().map(|s| clamp_text(s, most));
    let link = text("link", 8000);
    let all = json!({
        "id": id,
        "no": no,
        "x": (what["x"].as_f64().unwrap_or(0.0) * by).round(),
        "y": (what["y"].as_f64().unwrap_or(0.0) * by).round(),
        "kind": match what["kind"].as_str() {
            Some(k @ ("image" | "audio" | "video")) => k,
            _ => "page",
        },
        "editable": false,
        "copy": link.clone().and_then(cleaned),
        "link": link,
        "link_text": text("link_text", 300),
        "source": text("source", 8000),
        "selection": text("selection", 5000),
        "items": what["items"],
    });
    event(app, "web-menu", &all);
    let (view, what) = (Weak::from_retained(&view.into()), all);
    OPEN.with_borrow_mut(|o| *o = Some(Open { no, id, view, what }));
}

/// The menu is gone from the screen. `command`: what of the engine's was chosen in it.
pub fn chosen(app: &Space, no: u32, command: Option<i32>) {
    let at = app.clone();
    let _ = app.run_on_main_thread(move || {
        let had = OPEN.with_borrow_mut(|o| o.take_if(|o| o.no == no));
        let (Some(had), Some(command), Some(here)) = (had, command, MainThreadMarker::new()) else {
            return;
        };
        let items = had.what["items"].as_array();
        let name = items
            .and_then(|all| all.iter().find(|i| i["command"] == json!(command)))
            .and_then(|i| i["name"].as_str());
        if let (Some(name), Some(view)) = (name, had.view.load()) {
            act(&at, &view, here, had.id, name, &had.what);
        }
    });
}

/// A link to copy: without what only says who shared it.
fn cleaned(link: String) -> Option<String> {
    url::Url::parse(&link)
        .ok()
        .map(|u| super::clean::clean(&u).into())
}

fn act(app: &Space, view: &WKWebView, here: MainThreadMarker, id: u32, name: &str, what: &Value) {
    let save = |url: &Value| {
        if let Some(url) = url.as_str() {
            save::ask(app, view, here, url);
        }
    };
    match name {
        "saveLinkAs" => save(&what["link"]),
        "saveImageAs" | "saveMediaAs" => save(&what["source"]),
        "copyImage" => copy_image(app, id, what["source"].as_str().unwrap_or_default()),
        "copy" => {
            if let Some(w) = view.window() {
                w.makeFirstResponder(Some(view));
            }
            // SAFETY: the usual message, which the page under the keyboard answers.
            unsafe {
                NSApplication::sharedApplication(here).sendAction_to_from(sel!(copy:), None, None)
            };
        }
        "inspectElement" => inspect(view),
        name => {
            let script = format!("globalThis.promptlyDo?.({})", json!(name));
            let world = tools::world(Some(super::mac::page::WORLD), here);
            // SAFETY: on the main thread.
            unsafe {
                view.evaluateJavaScript_inFrame_inContentWorld_completionHandler(
                    &super::mac::text(&script),
                    None,
                    &world,
                    None,
                )
            };
        }
    }
}

/// The engine's own tools for those who build pages.
fn inspect(view: &WKWebView) {
    if !can(view, sel!(_inspector)) {
        return;
    }
    // SAFETY: on the main thread; an object that can show itself, or nothing.
    unsafe {
        let it: Option<objc2::rc::Retained<AnyObject>> = msg_send![view, _inspector];
        if let Some(it) = it.filter(|i| can(i, sel!(show))) {
            let _: () = msg_send![&it, show];
        }
    }
}

/// The picture, drawn by the page itself when it may look at it, and else fetched once more.
fn copy_image(app: &Space, id: u32, source: &str) {
    let (app, source) = (app.clone(), source.to_owned());
    tauri::async_runtime::spawn(async move {
        let Some(v) = app.get_webview(&label(id)) else {
            return;
        };
        let bytes = save::bytes(&v, &source).await;
        let done = match bytes {
            Some(bytes) => asked(&v, 5, move |_, _, answer| {
                answer.is(save::image(&bytes).is_some_and(|i| put(&i)));
            })
            .await
            .unwrap_or(false),
            None => false,
        };
        if !done {
            tracing::info!("a picture could not be copied");
        }
    });
}

fn put(image: &NSImage) -> bool {
    let board = NSPasteboard::generalPasteboard();
    board.clearContents();
    let image = objc2::runtime::ProtocolObject::from_ref(image);
    board.writeObjects(&NSArray::from_slice(&[image]))
}
