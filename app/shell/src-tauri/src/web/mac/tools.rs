//! What the browser asks of a page, in the words of the debugging interface that WebView2 has
//! (`view::cdp`). WebKit has none for the app itself, so the few that are used are done here with
//! what it does have, and answered in the same form.

use std::cell::RefCell;
use std::collections::HashMap;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSObject, NSObjectProtocol, NSSet, NSString,
};
use objc2_web_kit::{
    WKBackForwardListItem, WKContentWorld, WKFrameInfo, WKScriptMessage, WKScriptMessageHandler,
    WKUserContentController, WKUserScript, WKUserScriptInjectionTime, WKWebView,
    WKWebsiteDataRecord, WKWebsiteDataStore,
};
use serde_json::{json, Value};
use tauri::Webview;

use super::super::Space;
use super::{asked, can, text, Answer};
use crate::mac::picture;

pub async fn run(
    view: &Webview,
    method: &'static str,
    params: Value,
    seconds: u64,
) -> Option<Value> {
    asked(view, seconds, move |view, here, answer| {
        // SAFETY: on the main thread, where web views live.
        unsafe { go(view, here, method, &params, answer) }
    })
    .await?
}

pub(super) type Said = Answer<Option<Value>>;

unsafe fn go(view: &WKWebView, here: MainThreadMarker, what: &str, p: &Value, answer: Said) {
    match what {
        "Runtime.evaluate" => evaluate(view, here, p, answer),
        // There is no number to ask for: a world is known by its name.
        "Page.getFrameTree" => answer.is(Some(json!({ "frameTree": { "frame": { "id": "" } } }))),
        "Page.createIsolatedWorld" => {
            answer.is(Some(json!({ "executionContextId": p["worldName"] })))
        }
        // The app listens from the start (`hear`).
        "Runtime.enable" | "Runtime.addBinding" | "Runtime.removeBinding" => {
            answer.is(Some(json!({})))
        }
        "Page.captureScreenshot" => {
            let n = |k: &str| p["clip"][k].as_f64();
            // What is asked for is always what is in sight, counted from the top of the page.
            let piece = n("width")
                .zip(n("height"))
                .map(|(width, height)| picture::Piece {
                    x: 0.0,
                    y: 0.0,
                    width,
                    height,
                    scale: n("scale").unwrap_or(1.0),
                });
            let quality = p["quality"].as_f64().unwrap_or(80.0);
            picture::snapshot(view, here, piece, quality, move |jpeg| {
                answer.is(jpeg.map(|j| json!({ "data": base64(&j) })));
            });
        }
        "Page.printToPDF" => {
            let done = RcBlock::new(move |data: *mut NSData, _: *mut NSError| {
                // SAFETY: the web view's, for the length of this call, or null.
                let data = unsafe { data.as_ref() };
                answer.is(data.map(|d| json!({ "data": base64(&d.to_vec()) })));
            });
            view.createPDFWithConfiguration_completionHandler(None, &done);
        }
        "Page.getNavigationHistory" => answer.is(Some(history(view))),
        "Storage.clearDataForOrigin" => {
            let host = p["origin"].as_str().and_then(|o| url::Url::parse(o).ok());
            let host = host.and_then(|u| u.host_str().map(str::to_owned));
            let store = view.configuration().websiteDataStore();
            match host {
                Some(host) => clear_site(&store, here, host, answer),
                None => answer.is(None),
            }
        }
        _ => {
            tracing::warn!(what, "nothing here does this on a Mac");
            answer.is(None);
        }
    }
}

fn base64(bytes: &[u8]) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// The world of scripts with this name: it sees the page and the page does not see it.
pub fn world(name: Option<&str>, here: MainThreadMarker) -> Retained<WKContentWorld> {
    thread_local! {
        /// With nobody to hold it a world ends, and with it all that a script left there.
        static ALL: RefCell<HashMap<String, Retained<WKContentWorld>>> = RefCell::default();
    }
    // SAFETY: on the main thread.
    unsafe {
        let Some(name) = name else {
            return WKContentWorld::pageWorld(here);
        };
        ALL.with_borrow_mut(|all| {
            all.entry(name.to_owned())
                .or_insert_with(|| WKContentWorld::worldWithName(&text(name), here))
                .clone()
        })
    }
}

/// A script as the body of a function that gives back what it comes to. Mostly it is one
/// expression; the app's own drivers stand in front of theirs, which is the last line.
fn body(script: &str) -> String {
    let script = script.trim().trim_end_matches(';');
    let (before, last) = match script.rsplit_once('\n') {
        Some((before, last)) if last.starts_with("pp.") || last.starts_with("promptlyTurn.") => {
            (before, last)
        }
        _ => ("", script),
    };
    format!("{before}\n;return JSON.stringify({{ v: await (\n{last}\n) }});")
}

pub(super) unsafe fn evaluate(view: &WKWebView, here: MainThreadMarker, p: &Value, answer: Said) {
    let Some(script) = p["expression"].as_str() else {
        return answer.is(None);
    };
    let world = world(p["contextId"].as_str(), here);
    let clicked = p["userGesture"] == json!(true);
    if p["returnByValue"] != json!(true) {
        let done = RcBlock::new(move |_: *mut AnyObject, _: *mut NSError| {
            answer.is(Some(json!({ "result": {} })));
        });
        return tell(view, script, false, clicked, &world, Some(&done));
    }
    let done = RcBlock::new(move |value: *mut AnyObject, error: *mut NSError| {
        // SAFETY: the web view's, for the length of this call, or null.
        let (value, error) = unsafe { (value.as_ref(), error.as_ref()) };
        if let Some(error) = error {
            return answer.is(thrown(error).map(
                |why| json!({ "exceptionDetails": { "exception": { "description": why } } }),
            ));
        }
        let said = value
            .and_then(|v| v.downcast_ref::<NSString>())
            .and_then(|s| serde_json::from_str::<Value>(&s.to_string()).ok());
        answer.is(Some(json!({ "result": match said {
            Some(mut said) => json!({ "value": said["v"].take() }),
            None => json!({}),
        }})));
    });
    tell(view, &body(script), true, clicked, &world, Some(&done));
}

type Done = block2::DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>;

/// Runs a script. `body`: it is that of a function, which may wait. `clicked`: as if the person
/// had just clicked on the page.
///
/// WebKit's documented ways always say that they had, and take that back when the script is done,
/// with a click of their own that came in between: then the whole screen, a copy or a new window
/// they clicked for does not come. So it is told not to, in ways of its own.
unsafe fn tell(
    view: &WKWebView,
    script: &str,
    body: bool,
    clicked: bool,
    world: &WKContentWorld,
    done: Option<&Done>,
) {
    let script = text(script);
    let (no_text, no_args, no_frame) = (
        None::<&NSString>,
        None::<&NSDictionary>,
        None::<&WKFrameInfo>,
    );
    let own = sel!(_evaluateJavaScript:asAsyncFunction:withSourceURL:withArguments:forceUserGesture:inFrame:inWorld:completionHandler:);
    if can(view, own) {
        let _: () = msg_send![view, _evaluateJavaScript: &*script, asAsyncFunction: body, withSourceURL: no_text, withArguments: no_args, forceUserGesture: clicked, inFrame: no_frame, inWorld: world, completionHandler: done];
        return;
    }
    let _: () = match body {
        true => {
            msg_send![view, callAsyncJavaScript: &*script, arguments: no_args, inFrame: no_frame, inContentWorld: world, completionHandler: done]
        }
        false => {
            msg_send![view, evaluateJavaScript: &*script, inFrame: no_frame, inContentWorld: world, completionHandler: done]
        }
    };
}

/// The same for the scripts that Tauri runs in it.
pub fn keeps_clicks(view: &WKWebView) {
    if can(
        view,
        sel!(_setDontResetTransientActivationAfterRunJavaScript:),
    ) {
        // SAFETY: on the main thread, where web views live.
        let _: () =
            unsafe { msg_send![view, _setDontResetTransientActivationAfterRunJavaScript: true] };
    }
}

/// What a script threw. `None`: it did not run at all, as the page is gone.
fn thrown(error: &NSError) -> Option<String> {
    let said = error
        .userInfo()
        .objectForKey(&text("WKJavaScriptExceptionMessage"))
        .and_then(|m| m.downcast::<NSString>().ok())
        .map(|m| m.to_string());
    tracing::debug!(code = error.code(), ?said, "a script did not run through");
    said
}

/// The pages before and after this one, as `mod.rs` reads them.
unsafe fn history(view: &WKWebView) -> Value {
    let list = view.backForwardList();
    let of = |i: &WKBackForwardListItem| {
        let url = i.URL().absoluteString().map(|s| s.to_string());
        let title = i.title().map(|s| s.to_string());
        json!({ "url": url, "title": title })
    };
    let back: Vec<Value> = list.backList().iter().map(|i| of(&i)).collect();
    let (at, now) = (back.len(), list.currentItem().map(|i| of(&i)));
    let after = list.forwardList();
    let entries: Vec<Value> = back
        .into_iter()
        .chain(now)
        .chain(after.iter().map(|i| of(&i)))
        .collect();
    json!({ "currentIndex": at, "entries": entries })
}

/// Everything one site keeps. The engine has it by the name a site is registered under.
fn clear_site(store: &WKWebsiteDataStore, here: MainThreadMarker, host: String, answer: Said) {
    // SAFETY: on the main thread; the store is kept by the blocks as long as they wait.
    unsafe {
        let all = WKWebsiteDataStore::allWebsiteDataTypes(here);
        let (at, kinds) = (store.retain(), all.clone());
        let found = RcBlock::new(
            move |records: std::ptr::NonNull<NSArray<WKWebsiteDataRecord>>| {
                let its: Vec<_> = (records.as_ref().iter())
                    .filter(|r| of_site(&host, &r.displayName().to_string()))
                    .collect();
                let its = NSArray::from_retained_slice(&its);
                let answer = answer.clone();
                let done = RcBlock::new(move || answer.is(Some(json!({}))));
                at.removeDataOfTypes_forDataRecords_completionHandler(&kinds, &its, &done);
            },
        );
        store.fetchDataRecordsOfTypes_completionHandler(&all, &found);
    }
}

fn of_site(host: &str, name: &str) -> bool {
    host == name
        || host
            .strip_suffix(name)
            .is_some_and(|rest| rest.ends_with('.') && !name.is_empty())
}

/// Clears kinds of what a space's sites keep, since a moment, in seconds since 1970. `false`: the
/// store did not say that it did.
pub async fn clear_since(app: &Space, kinds: Vec<&'static str>, since: f64) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let at = app.clone();
    let asked = app.run_on_main_thread(move || {
        let Some(here) = MainThreadMarker::new() else {
            return;
        };
        let kinds: Vec<_> = kinds.iter().map(|k| text(k)).collect();
        let kinds = NSSet::from_retained_slice(&kinds);
        let tx = std::cell::Cell::new(Some(tx));
        let done = RcBlock::new(move || {
            if let Some(tx) = tx.take() {
                let _ = tx.send(());
            }
        });
        // SAFETY: on the main thread.
        unsafe {
            let since = objc2_foundation::NSDate::dateWithTimeIntervalSince1970(since);
            super::place(&at, here)
                .store
                .removeDataOfTypes_modifiedSince_completionHandler(&kinds, &since, &done);
        }
    });
    let wait = std::time::Duration::from_secs(60);
    asked.is_ok() && matches!(tokio::time::timeout(wait, rx).await, Ok(Ok(())))
}

// ---- what a page says to the app -----------------------------------------------------------------

/// What a page said: the text, its frame's address, and whether that is the page itself.
pub struct Heard {
    pub said: String,
    pub top: bool,
}

struct EarIvars {
    view: *const WKWebView,
    heard: Box<dyn Fn(Heard)>,
}

define_class!(
    // SAFETY: nothing of `NSObject` is done differently here.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = EarIvars]
    struct Ear;

    unsafe impl NSObjectProtocol for Ear {}

    unsafe impl WKScriptMessageHandler for Ear {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        unsafe fn heard(&self, _: &WKUserContentController, message: &WKScriptMessage) {
            // A window the page opened shares what the page has, and is somebody else's.
            let from = unsafe { message.webView() };
            if from.is_none_or(|v| !std::ptr::eq(&*v, self.ivars().view)) {
                return;
            }
            let said = unsafe { message.body() };
            if let Some(said) = said.downcast_ref::<NSString>() {
                let top = unsafe { message.frameInfo().isMainFrame() };
                (self.ivars().heard)(Heard {
                    said: said.to_string(),
                    top,
                });
            }
        }
    }
);

/// Gives the scripts of one world a function of this name, with which they tell the app something.
/// `all`: in the frames of the page too.
pub fn hear(
    view: &WKWebView,
    here: MainThreadMarker,
    world_name: Option<&str>,
    name: &str,
    all: bool,
    heard: impl Fn(Heard) + 'static,
) {
    let ear = Ear::alloc(here).set_ivars(EarIvars {
        view,
        heard: Box::new(heard),
    });
    let world = world(world_name, here);
    // SAFETY: on the main thread. One with the same name is taken away first: two are an error.
    unsafe {
        let ear: Retained<Ear> = msg_send![super(ear), init];
        let keeps = view.configuration().userContentController();
        keeps.removeScriptMessageHandlerForName_contentWorld(&text(name), &world);
        keeps.addScriptMessageHandler_contentWorld_name(
            ProtocolObject::from_ref(&*ear),
            &world,
            &text(name),
        );
    }
    let script = format!(
        "{{ const ear = window.webkit?.messageHandlers?.{name}; if (ear) Object.defineProperty(globalThis, '{name}', {{ value: (t) => ear.postMessage(String(t)), configurable: true }}); }}"
    );
    add_script(view, here, world_name, &script, all);
    // For a page that is there already.
    unsafe { tell(view, &script, false, false, &world, None) };
}

/// Runs a script in every page from now on, before anything of the page's own.
pub fn add_script(
    view: &WKWebView,
    here: MainThreadMarker,
    world_name: Option<&str>,
    script: &str,
    all: bool,
) {
    // SAFETY: on the main thread.
    unsafe {
        let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
            WKUserScript::alloc(here),
            &text(script),
            WKUserScriptInjectionTime::AtDocumentStart,
            !all,
            &world(world_name, here),
        );
        view.configuration()
            .userContentController()
            .addUserScript(&script);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_driver_stands_in_front_of_what_is_asked() {
        assert!(body("1 + 1;").contains("await (\n1 + 1\n)"));
        let two = body("globalThis.pp ??= {};\npp.read({})");
        assert!(two.starts_with("globalThis.pp ??= {};\n;return"));
        assert!(two.contains("await (\npp.read({})\n)"));
        // A function over several lines is one thing.
        assert!(body("(() => {\n  return 1;\n})()").starts_with("\n;return"));
    }

    #[test]
    fn a_site_is_known_by_the_name_it_is_registered_under() {
        assert!(of_site("www.example.org", "example.org") && of_site("nas", "nas"));
        assert!(!of_site("badexample.org", "example.org") && !of_site("example.org", ""));
    }
}
