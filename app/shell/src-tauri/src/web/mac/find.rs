//! Looking for words on a page, on a Mac. The app's page has the bar for it (`FindBar.tsx`).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{NSObject, NSObjectProtocol, NSString};
use objc2_web_kit::WKWebView;
use serde_json::json;
use tauri::Manager;

use super::mac::{can, text};
use super::{event, label, Space};

pub enum Step {
    /// These words, from where the page is.
    Look(String),
    Next,
    Previous,
    /// The marks go.
    End,
}

/// More than these are not counted.
const MOST: usize = 1000;
/// As `_WKFindOptions`: capitals do not matter, round and round, all marked, the one looked at too.
const HOW: usize = 1 | 1 << 4 | 1 << 5 | 1 << 6;
const BACK: usize = 1 << 3;
/// And how many there are.
const COUNT: usize = 1 << 8;

struct Ivars {
    app: Space,
    id: u32,
    words: RefCell<String>,
    at: Cell<usize>,
    of: Cell<usize>,
}

define_class!(
    // SAFETY: nothing of `NSObject` is done differently here.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct Finds;

    unsafe impl NSObjectProtocol for Finds {}

    // `_WKFindDelegate`, which Apple has in no document.
    impl Finds {
        #[unsafe(method(_webView:didCountMatches:forString:))]
        unsafe fn counted(&self, _: &WKWebView, n: usize, _: &NSString) {
            self.found(n, None);
        }

        #[unsafe(method(_webView:didFindMatches:forString:withMatchIndex:))]
        unsafe fn found_at(&self, _: &WKWebView, n: usize, _: &NSString, at: isize) {
            self.found(n, usize::try_from(at).ok());
        }

        #[unsafe(method(_webView:didFailToFindString:))]
        unsafe fn none(&self, _: &WKWebView, _: &NSString) {
            self.found(0, None);
        }
    }
);

impl Finds {
    fn found(&self, of: usize, at: Option<usize>) {
        let own = self.ivars();
        // More than are counted: the engine then says the largest number there is.
        own.of.set(of.min(MOST));
        if let Some(at) = at {
            own.at.set(at + 1);
        }
        let of = own.of.get();
        let at = own.at.get().min(of);
        event(
            &own.app,
            "web-find",
            &json!({ "id": own.id, "at": at, "of": of }),
        );
    }
}

thread_local! {
    static ALL: RefCell<HashMap<u32, Retained<Finds>>> = RefCell::default();
}

pub fn run(app: &Space, id: u32, step: Step) -> Result<(), String> {
    let v = (app.get_webview(&label(id))).ok_or("There is no page to look on.")?;
    let at = app.clone();
    super::mac::native(&v, move |view, here| {
        if !can(view, sel!(_findString:options:maxCount:)) {
            tracing::warn!("a page could not be searched");
            return;
        }
        let own = ALL.with_borrow_mut(|all| {
            all.retain(|id, _| at.get_webview(&label(*id)).is_some());
            all.entry(id).or_insert_with(|| new(&at, here, id)).clone()
        });
        go(view, &own, step);
    });
    Ok(())
}

fn new(app: &Space, here: MainThreadMarker, id: u32) -> Retained<Finds> {
    let new = Finds::alloc(here).set_ivars(Ivars {
        app: app.clone(),
        id,
        words: RefCell::default(),
        at: Cell::default(),
        of: Cell::default(),
    });
    // SAFETY: a plain object of our own.
    unsafe { msg_send![super(new), init] }
}

fn go(view: &WKWebView, own: &Retained<Finds>, step: Step) {
    let at = own.ivars();
    let (back, count) = match step {
        Step::Look(words) => {
            at.words.replace(words);
            at.at.set(0);
            at.of.set(0);
            (false, true)
        }
        Step::Next => (false, false),
        Step::Previous => (true, false),
        Step::End => {
            at.words.take();
            (false, false)
        }
    };
    let words = at.words.borrow().clone();
    // SAFETY: on the main thread; messages that were asked for before, with values of their kinds.
    unsafe {
        let _: () = msg_send![view, _setFindDelegate: Some(&**own as &AnyObject)];
        if words.is_empty() {
            let _: () = msg_send![view, _hideFindUI];
            return own.found(0, None);
        }
        let how = HOW | if back { BACK } else { 0 } | if count { COUNT } else { 0 };
        let _: () = msg_send![view, _findString: &*text(&words), options: how, maxCount: MOST];
    }
}
