//! The engine of the browser on a Mac: Apple's own, WebKit. The files beside this one are the
//! halves of those one folder up that speak with it; each is the same to the rest of the app.
//!
//! Everything of WebKit's lives on the main thread. What others ask of it goes there and back.

pub mod ask;
#[cfg(debug_assertions)]
pub mod drive;
pub mod extend;
pub mod extras;
pub mod marks;
pub mod page;
pub mod save;
pub mod tab;
pub mod tools;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{msg_send, MainThreadMarker};
use objc2_foundation::{NSBundle, NSString, NSUUID};
use objc2_web_kit::{WKPreferences, WKWebView, WKWebViewConfiguration, WKWebsiteDataStore};
use tauri::{AppHandle, Webview};

use super::Space;

/// Something of WebKit's on its way to or from the main thread. Nobody uses it on another.
pub struct Held<T>(T);

// SAFETY: it is only carried. What is in it is made, used and given up on the main thread.
unsafe impl<T> Send for Held<T> {}

impl<T> Held<T> {
    pub fn new(what: T) -> Self {
        Self(what)
    }

    pub fn take(self) -> T {
        self.0
    }
}

/// Does something on the main thread, and waits for it.
pub fn on_main<T: Send + 'static>(
    app: &AppHandle,
    f: impl FnOnce(MainThreadMarker) -> T + Send + 'static,
) -> Option<T> {
    if let Some(here) = MainThreadMarker::new() {
        return Some(f(here));
    }
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        if let Some(here) = MainThreadMarker::new() {
            let _ = tx.send(f(here));
        }
    })
    .ok()?;
    rx.recv().ok()
}

/// Does something with a web view itself, on its own thread.
pub fn native(view: &Webview, f: impl FnOnce(&WKWebView, MainThreadMarker) + Send + 'static) {
    let _ = view.with_webview(move |v| {
        // SAFETY: on a Mac this is a `WKWebView`, there for the length of this call.
        let view = unsafe { &*v.inner().cast::<WKWebView>() };
        if let Some(here) = MainThreadMarker::new() {
            f(view, here);
        }
    });
}

/// The same, and what comes of it. `f` is handed where to put its answer, once.
pub async fn asked<T: Send + 'static>(
    view: &Webview,
    seconds: u64,
    f: impl FnOnce(&WKWebView, MainThreadMarker, Answer<T>) + Send + 'static,
) -> Option<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    native(view, move |view, here| {
        f(view, here, Answer(Rc::new(RefCell::new(Some(tx)))))
    });
    tokio::time::timeout(std::time::Duration::from_secs(seconds), rx)
        .await
        .ok()?
        .ok()
}

/// The same without a web view.
pub async fn asked_here<T: Send + 'static>(
    app: &AppHandle,
    seconds: u64,
    f: impl FnOnce(MainThreadMarker, Answer<T>) + Send + 'static,
) -> Option<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        if let Some(here) = MainThreadMarker::new() {
            f(here, Answer(Rc::new(RefCell::new(Some(tx)))));
        }
    })
    .ok()?;
    tokio::time::timeout(std::time::Duration::from_secs(seconds), rx)
        .await
        .ok()?
        .ok()
}

/// Where an answer goes. The first one counts.
pub struct Answer<T>(Rc<RefCell<Option<tokio::sync::oneshot::Sender<T>>>>);

impl<T> Clone for Answer<T> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

impl<T> Answer<T> {
    pub fn is(&self, what: T) {
        if let Some(tx) = self.0.borrow_mut().take() {
            let _ = tx.send(what);
        }
    }
}

pub fn text(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
}

/// Whether an object can do this. For what is not in Apple's documents: should a later system
/// lack it, that one thing stops and nothing else.
pub fn can(what: &AnyObject, name: objc2::runtime::Sel) -> bool {
    what.class().responds_to(name)
}

/// What one space has of the engine: its cookies and the rest that sites keep.
pub struct Place {
    pub store: Retained<WKWebsiteDataStore>,
    pub extensions: Option<extend::Extensions>,
}

thread_local! {
    static PLACES: RefCell<HashMap<u32, Rc<Place>>> = RefCell::default();
}

/// The same, when something of it was made already. For what only tells it something: a space that
/// was closed is not made again by that.
pub fn made(app: &Space, _: MainThreadMarker) -> Option<Rc<Place>> {
    PLACES.with_borrow(|all| all.get(&app.no()).cloned())
}

pub fn place(app: &Space, here: MainThreadMarker) -> Rc<Place> {
    if let Some(had) = made(app, here) {
        return had;
    }
    // SAFETY: on the main thread. One that is not private has the number its folder gives.
    let (store, extensions) = unsafe {
        match app.is_private() {
            true => (WKWebsiteDataStore::nonPersistentDataStore(here), None),
            false => {
                // What the extensions keep is not with what sites keep: that can be cleared.
                let [sites, own] = numbers(&app.engine_dir());
                let of =
                    |n| WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(n), here);
                (
                    of(sites),
                    extend::begin(Some(app), Some(own), &of(own), here),
                )
            }
        }
    };
    let new = Rc::new(Place { store, extensions });
    PLACES.with_borrow_mut(|all| all.insert(app.no(), new.clone()));
    new
}

/// Under what the engine keeps a profile: what sites keep, and what its extensions do.
fn numbers(folder: &std::path::Path) -> [[u8; 16]; 2] {
    use crate::window::store;
    [store(folder), store(&folder.join("extensions"))]
}

/// A closed private window, or a deleted profile.
pub fn forget(app: &AppHandle, no: u32) {
    on_main(app, move |_| {
        PLACES.with_borrow_mut(|all| all.remove(&no));
    });
}

/// Deletes what the engine keeps of a profile that is gone. Nothing may be open of it any more,
/// and the engine lets go of it a moment later. Whether it is gone.
pub async fn delete(app: &AppHandle, folder: &std::path::Path) -> bool {
    for number in numbers(folder) {
        let mut gone = false;
        for _ in 0..20 {
            let said = asked_here(app, 10, move |here, answer| {
                let done = block2::RcBlock::new(move |e: *mut objc2_foundation::NSError| {
                    // SAFETY: an error, or nothing, for the length of this call.
                    let why = unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string());
                    answer.is(why);
                });
                // SAFETY: on the main thread.
                unsafe {
                    WKWebsiteDataStore::removeDataStoreForIdentifier_completionHandler(
                        &NSUUID::from_bytes(number),
                        &done,
                        here,
                    )
                };
            });
            match said.await {
                Some(None) => gone = true,
                Some(Some(why)) => tracing::debug!("not deleted yet: {why}"),
                None => {}
            }
            if gone {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        if !gone {
            return false;
        }
    }
    true
}

/// What the browser calls itself to sites, after what the engine says: the Safari of this Mac. It
/// is that engine, and a name sites don't know gets their warnings.
fn safari() -> String {
    let own = NSBundle::bundleWithPath(&text("/Applications/Safari.app"))
        .and_then(|b| b.objectForInfoDictionaryKey(&text("CFBundleShortVersionString")))
        .and_then(|v| v.downcast::<NSString>().ok())
        .map(|v| v.to_string());
    format!(
        "Version/{} Safari/605.1.15",
        own.as_deref().unwrap_or("26.0")
    )
}

/// How every page of a space is made.
pub fn setting(app: &Space, here: MainThreadMarker) -> Retained<WKWebViewConfiguration> {
    let place = place(app, here);
    // SAFETY: on the main thread, with values of the kinds these take.
    unsafe {
        let how = WKWebViewConfiguration::new(here);
        how.setWebsiteDataStore(&place.store);
        if let Some(x) = &place.extensions {
            how.setWebExtensionController(Some(&x.controller));
        }
        as_a_browser(&how);
        how
    }
}

thread_local! {
    static BOOKING: RefCell<Option<Rc<Place>>> = const { RefCell::new(None) };
}

/// How the pages are made in which something is booked: everything goes by way of the proxy at
/// `port`, and by nothing else. What they keep is in a place of its own.
pub fn booking(
    folder: &std::path::Path,
    port: u16,
    here: MainThreadMarker,
) -> Retained<WKWebViewConfiguration> {
    let [sites, own] = numbers(folder);
    // SAFETY: on the main thread, with values of the kinds these take.
    unsafe {
        let place = BOOKING.with_borrow_mut(|had| {
            had.get_or_insert_with(|| {
                let of =
                    |n| WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(n), here);
                let extensions = extend::begin(None, Some(own), &of(own), here);
                Rc::new(Place {
                    store: of(sites),
                    extensions,
                })
            })
            .clone()
        });
        way_out(&place.store, port);
        let how = WKWebViewConfiguration::new(here);
        how.setWebsiteDataStore(&place.store);
        if let Some(x) = &place.extensions {
            how.setWebExtensionController(Some(&x.controller));
        }
        as_a_browser(&how);
        // A call from page to page finds its own way, past any proxy.
        let may: Retained<WKPreferences> = how.preferences();
        if can(&may, objc2::sel!(_setPeerConnectionEnabled:)) {
            let _: () = msg_send![&may, _setPeerConnectionEnabled: false];
        }
        how
    }
}

/// Nothing is open of it any more.
pub fn booked(app: &AppHandle) {
    on_main(app, |_| {
        BOOKING.with_borrow_mut(|had| had.take());
    });
}

#[link(name = "Network", kind = "framework")]
extern "C" {
    fn nw_endpoint_create_host(
        host: *const std::ffi::c_char,
        port: *const std::ffi::c_char,
    ) -> *mut AnyObject;
    fn nw_proxy_config_create_socksv5(proxy: *mut AnyObject) -> *mut AnyObject;
}

/// # Safety
/// On the main thread.
unsafe fn way_out(store: &WKWebsiteDataStore, port: u16) {
    let Ok(port) = std::ffi::CString::new(port.to_string()) else {
        return;
    };
    // Both are given to us to keep, and the second keeps the first.
    let at = Retained::from_raw(nw_endpoint_create_host(
        c"127.0.0.1".as_ptr(),
        port.as_ptr(),
    ));
    let Some(at) = at else { return };
    let way = nw_proxy_config_create_socksv5(Retained::as_ptr(&at).cast_mut());
    let Some(way) = Retained::from_raw(way) else {
        return;
    };
    let all = objc2_foundation::NSArray::from_retained_slice(&[way]);
    let _: () = msg_send![store, setProxyConfigurations: &*all];
}

/// # Safety
/// On the main thread.
pub unsafe fn as_a_browser(how: &WKWebViewConfiguration) {
    how.setApplicationNameForUserAgent(Some(&text(&safari())));
    let may: Retained<WKPreferences> = how.preferences();
    may.setElementFullscreenEnabled(true);
    // Whether a window nobody clicked for may open is the app's to say (`shield::stops`).
    may.setJavaScriptCanOpenWindowsAutomatically(true);
    may.setFraudulentWebsiteWarningEnabled(true);
    // A page out of sight goes on slowly, as in every browser, and is not stopped at once.
    let _: () = msg_send![&may, setInactiveSchedulingPolicy: 1isize];
}
