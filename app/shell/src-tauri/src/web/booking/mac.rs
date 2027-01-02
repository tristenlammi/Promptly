//! The halves of `window.rs` that speak with the system, on a Mac.
//!
//! Out of sight the window lies outside of the screens, can be seen through and takes no click.
//! WebKit would stop a page there, as nobody sees it: each is told not to look at that.

use std::cell::Cell;
use std::ptr::NonNull;

use block2::RcBlock;
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{
    NSEvent, NSEventMask, NSEventType, NSView, NSWindow, NSWindowCollectionBehavior,
};
use objc2_web_kit::WKWebView;
use tauri::{AppHandle, LogicalPosition, Manager, PhysicalPosition, PhysicalSize, Webview, Window};

use super::super::super::mac::tab::{self, Failed, Follows, Way};
use super::super::super::mac::{can, native};
use super::super::super::shield;
use super::super::super::trouble::{self, Trouble};
use super::super::{change, steps, with};
use super::*;

/// The window itself. Nobody may keep it longer than the call it is for.
fn of(window: &Window) -> Option<&NSWindow> {
    MainThreadMarker::new()?;
    let at = window.ns_window().ok()?;
    // SAFETY: a window of this process, looked at on the main thread.
    unsafe { at.cast::<NSWindow>().as_ref() }
}

fn restyle(window: &NSWindow, away: bool) {
    use NSWindowCollectionBehavior as On;
    window.setAlphaValue(if away { 0.0 } else { 1.0 });
    window.setIgnoresMouseEvents(away);
    window.setHasShadow(!away);
    window.setExcludedFromWindowsMenu(away);
    window.setCollectionBehavior(match away {
        true => On::Stationary | On::IgnoresCycle | On::CanJoinAllSpaces,
        false => On::FullScreenPrimary,
    });
}

/// Out of sight, and at work all the same.
pub fn put_away(window: &Window) {
    let at = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(own) = of(&at) else { return };
        restyle(own, true);
        let _ = at.set_size(SIZE);
        let _ = at.set_position(LogicalPosition::new(AWAY, AWAY));
        // Shown without the keyboard, which `show` would take.
        own.orderBack(None);
        arrange(at.app_handle());
    });
}

pub fn come_to(at: &Window, x: i32, y: i32, w: i32, h: i32) {
    let Some(own) = of(at) else { return };
    let _ = at.set_size(PhysicalSize::new(w as u32, h as u32));
    let _ = at.set_position(PhysicalPosition::new(x, y));
    restyle(own, false);
    let _ = at.show();
}

/// Once for the whole app: a click or a key in one of its pages takes it over.
fn listen(app: &AppHandle) {
    thread_local! {
        static ON: Cell<bool> = const { Cell::new(false) };
    }
    if ON.replace(true) {
        return;
    }
    let app = app.clone();
    let sees = RcBlock::new(move |event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: the system hands over an event that lives for the length of this call.
        if is_on_page(&app, unsafe { event.as_ref() }) {
            let at = app.clone();
            tauri::async_runtime::spawn(async move { touched(&at) });
        }
        event.as_ptr()
    });
    let what = NSEventMask::LeftMouseDown | NSEventMask::KeyDown;
    // SAFETY: the block lives as long as the app, as nobody takes it away again.
    match unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(what, &sees) } {
        Some(kept) => std::mem::forget(kept),
        None => tracing::warn!("nobody hears a click in the booking window"),
    }
}

fn is_on_page(app: &AppHandle, e: &NSEvent) -> bool {
    let Some(here) = MainThreadMarker::new() else {
        return false;
    };
    let Some(window) = super::window(app) else {
        return false;
    };
    let (Some(own), Some(its)) = (of(&window), e.window(here)) else {
        return false;
    };
    if !std::ptr::eq(own, &*its) || !is_seen(app) {
        return false;
    }
    if e.r#type() == NSEventType::KeyDown {
        // The strip has nothing to type into, and takes no key from the page.
        let at = its.firstResponder();
        let at = at.and_then(|r| r.downcast::<NSView>().ok());
        return at.is_some_and(|v| v.frame().size.height > BAR_HIGH + 1.0);
    }
    let high = its
        .contentView()
        .map_or(0.0, |v: objc2::rc::Retained<NSView>| v.frame().size.height);
    // Counted from below.
    e.locationInWindow().y < high - BAR_HIGH
}

struct Books {
    app: AppHandle,
    id: u32,
}

impl Follows for Books {
    fn starts(&self, _: u64, _: &Way) {
        change(&self.app, self.id, |t| t.going = true);
    }

    fn ends(&self, _: u64, _: i32, _: bool) {
        change(&self.app, self.id, |t| t.going = false);
    }

    fn fails(&self, _: u64, how: Failed) {
        change(&self.app, self.id, |t| {
            t.going = false;
            t.loading = false;
            if how.broke {
                t.trouble = trouble::of(how.status, 0, &t.url);
            }
        });
    }

    fn changed(&self, view: &WKWebView, under_way: bool) {
        let url = shield::plain(tab::address(view));
        // SAFETY: on the main thread, where web views live.
        let back = unsafe { view.canGoBack() };
        let other = with(&self.app, |n| {
            (n.tab(self.id)).is_some_and(|t| t.back != back || t.url != url)
        });
        if other {
            change(&self.app, self.id, |t| {
                t.back = back;
                if !under_way && !url.is_empty() && url != "about:blank" {
                    t.url = url;
                }
            });
        }
    }

    fn crashed(&self) {
        change(&self.app, self.id, |t| {
            t.loading = false;
            t.trouble = Some(Trouble::crashed(&t.url));
        });
    }

    fn closes(&self) {
        let (app, id) = (self.app.clone(), self.id);
        tauri::async_runtime::spawn(async move { close_tab(&app, id).await });
    }

    fn may_speak(&self) -> bool {
        is_held(&self.app)
    }

    /// While nobody is there the app takes them, and for the person they are as they always are.
    fn answers(&self, asks: bool, said: &str) -> Option<bool> {
        (!is_held(&self.app)).then(|| steps::page_asks(&self.app, self.id, asks, said))
    }
}

/// What Tauri does not pass on, and what a page is not to do here.
pub fn follow(app: &AppHandle, v: &Webview, id: u32) {
    let app = app.clone();
    native(v, move |v, here| {
        listen(&app);
        never_stops(v);
        tab::follow(v, here, Books { app, id });
    });
}

/// A page goes on as if it was looked at, wherever its window is.
fn never_stops(v: &WKWebView) {
    if can(v, sel!(_setWindowOcclusionDetectionEnabled:)) {
        // SAFETY: on the main thread, and it is there.
        let _: () = unsafe { msg_send![v, _setWindowOcclusionDetectionEnabled: false] };
    }
}

struct Popup {
    app: AppHandle,
    window: String,
}

impl Follows for Popup {
    fn closes(&self) {
        if let Some(w) = self.app.get_webview_window(&self.window) {
            let _ = w.destroy();
        }
    }
}

pub fn follow_popup(app: &AppHandle, window: &tauri::WebviewWindow) {
    let (app, name) = (app.clone(), window.label().to_owned());
    native(window.as_ref(), move |v, here| {
        tab::follow(v, here, Popup { app, window: name });
    });
}
