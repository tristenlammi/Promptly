//! Loads of a page that fail. Tauri's web view library (wry) passes on that a load began and that
//! it ended, but not that it failed, and has no place to ask for it: its delegate, which the web
//! view tells everything, lacks that one method. It is added to it here.

use std::cell::RefCell;
use std::sync::Once;

use objc2::runtime::{AnyObject, Imp, Sel};
use objc2::{ffi, sel, MainThreadMarker};
use objc2_foundation::{NSError, NSURLErrorDomain};
use objc2_web_kit::{WKNavigation, WKWebView};

type Failed = Box<dyn Fn()>;

thread_local! {
    /// By the address of the web view. Only the main thread has any.
    static WATCHED: RefCell<Vec<(*const WKWebView, std::rc::Rc<Failed>)>> = const { RefCell::new(Vec::new()) };
}

/// Calls `failed` when a load of the whole page ends without one: the server could not be reached
/// or trusted. A load that was given up for another, or that the app refused, is none.
pub fn watch(view: &WKWebView, _here: MainThreadMarker, failed: impl Fn() + 'static) {
    // SAFETY: on the main thread. The method has the shape that `types` says and that the system's
    // headers give it, and the delegate's class lives as long as the program.
    unsafe {
        let Some(delegate) = view.navigationDelegate() else {
            tracing::warn!("loads that fail will not be noticed");
            return;
        };
        static ADDED: Once = Once::new();
        ADDED.call_once(|| {
            let object: &AnyObject = (*delegate).as_ref();
            let method: extern "C-unwind" fn(
                &AnyObject,
                Sel,
                *const WKWebView,
                *const WKNavigation,
                *const NSError,
            ) = did_fail;
            let added = ffi::class_addMethod(
                std::ptr::from_ref(object.class()).cast_mut(),
                sel!(webView:didFailProvisionalNavigation:withError:),
                std::mem::transmute::<*const (), Imp>(method as *const ()),
                c"v@:@@@".as_ptr(),
            );
            if !added.as_bool() {
                tracing::warn!("loads that fail are the web view library's own to tell now");
            }
        });
        // The web view looks at what its delegate can do only when it is given one.
        view.setNavigationDelegate(None);
        view.setNavigationDelegate(Some(&delegate));
    }
    let view = std::ptr::from_ref(view);
    WATCHED.with_borrow_mut(|all| {
        all.retain(|(v, _)| *v != view);
        all.push((view, std::rc::Rc::new(Box::new(failed))));
    });
}

extern "C-unwind" fn did_fail(
    _this: &AnyObject,
    _: Sel,
    view: *const WKWebView,
    _: *const WKNavigation,
    error: *const NSError,
) {
    // SAFETY: the web view hands over an error that lives for the length of this call, or null.
    let Some(error) = (unsafe { error.as_ref() }) else {
        return;
    };
    // Refused by the app, or a download: the web view's own errors. Given up for another: -999.
    // SAFETY: the name is the system's own.
    let network = unsafe { &*error.domain() == NSURLErrorDomain };
    if !network || error.code() == -999 {
        return;
    }
    tracing::info!(code = error.code(), "a page could not be loaded");
    let found = WATCHED.with_borrow(|all| {
        all.iter()
            .find(|(v, _)| *v == view)
            .map(|(_, failed)| failed.clone())
    });
    if let Some(failed) = found {
        failed();
    }
}
