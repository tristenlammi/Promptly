//! Where the two web views lie in the window. The app's page has the whole window; the
//! server's page covers it below the strip. The part that differs by system is here.

use tauri::{AppHandle, Webview, Window};

/// The strip with the switch, in the page's pixels (`SideSwitch.tsx` draws it as high).
pub const STRIP: f64 = 40.0;

/// Its height now in each of the app's windows, with the bar about a new version under it: it is
/// as high as the browser side's top row, so that the switch stays where it is when the side is
/// changed.
static HEIGHTS: std::sync::Mutex<Vec<(String, f64)>> = std::sync::Mutex::new(Vec::new());

pub fn set_strip(window: &str, height: f64) {
    let mut all = crate::state::lock(&HEIGHTS);
    all.retain(|(name, _)| name != window);
    all.push((window.to_owned(), height));
}

fn strip(window: &Window) -> f64 {
    let all = crate::state::lock(&HEIGHTS);
    let own = all.iter().find(|(name, _)| name == window.label());
    own.map_or(STRIP, |(_, height)| *height)
}

/// And in the window's own pixels.
pub fn strip_pixels(window: &Window, scale: f64) -> u32 {
    (strip(window) * scale).round() as u32
}

/// Lays the server's page over the app's, or puts it out of sight.
#[cfg(not(target_os = "linux"))]
pub fn place(window: &Window, pane: &Webview, shown: bool) {
    use tauri::{PhysicalPosition, PhysicalSize, Rect};
    if !shown {
        let _ = pane.hide();
        return;
    }
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    let strip = strip_pixels(window, scale);
    let _ = pane.set_bounds(Rect {
        position: PhysicalPosition::new(0, strip as i32).into(),
        size: PhysicalSize::new(size.width.max(1), size.height.saturating_sub(strip).max(1)).into(),
    });
    let _ = pane.show();
}

/// On Linux a window's web views are packed one under the other in a GTK box, which sets
/// their places itself (and is the only thing that can under Wayland). So the app's page is
/// made as high as the strip while the server's has the rest.
#[cfg(target_os = "linux")]
pub fn place(window: &Window, pane: &Webview, shown: bool) {
    use gtk::prelude::*;
    let strip = strip(window) as i32;
    let _ = pane.with_webview(move |view| {
        let view = view.inner();
        let Some(holder) = view.parent().and_then(|p| p.downcast::<gtk::Box>().ok()) else {
            return;
        };
        for other in holder.children() {
            if other == *view.upcast_ref::<gtk::Widget>() || !other.is::<webkit2gtk::WebView>() {
                continue;
            }
            holder.set_child_packing(&other, !shown, true, 0, gtk::PackType::Start);
            other.set_size_request(-1, if shown { strip } else { -1 });
        }
        holder.set_child_packing(&view, true, true, 0, gtk::PackType::Start);
        view.set_visible(shown);
    });
}

/// Calls `ended` when a load of the whole page ends: true when a page is there, false when the
/// server could not be reached or trusted. Tauri passes on "started" and "finished" but not
/// "failed", so the web view itself is asked. A load the app refused is neither.
#[cfg(windows)]
pub fn watch_loads(
    pane: &Webview,
    app: &AppHandle,
    ended: impl Fn(&AppHandle, bool) + Send + 'static,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_ERROR_STATUS;
    use webview2_com::NavigationCompletedEventHandler;

    let app = app.clone();
    let _ = pane.with_webview(move |view| {
        // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
        let Ok(core) = (unsafe { view.controller().CoreWebView2() }) else {
            return;
        };
        let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut ok = windows_core::BOOL::default();
            let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
            unsafe {
                args.IsSuccess(&mut ok)?;
                args.WebErrorStatus(&mut status)?;
            }
            if super::pin::is_unreachable(status.0) && !ok.as_bool() {
                tracing::info!(status = status.0, "Promptly's server could not be reached");
                ended(&app, false);
            } else if ok.as_bool() || status.0 == 0 {
                // A page that came with an error code (a 404) is a page all the same.
                ended(&app, true);
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = unsafe { core.add_NavigationCompleted(&handler, &mut token) } {
            tracing::warn!("loads of Promptly will not be noticed: {e}");
        }
    });
}

#[cfg(target_os = "linux")]
pub fn watch_loads(
    pane: &Webview,
    app: &AppHandle,
    ended: impl Fn(&AppHandle, bool) + Send + 'static,
) {
    use std::cell::Cell;
    use std::rc::Rc;
    use webkit2gtk::{LoadEvent, NetworkError, WebViewExt};
    let app = app.clone();
    let _ = pane.with_webview(move |view| {
        let ended = Rc::new(ended);
        // "Finished" comes after "failed" too.
        let failed = Rc::new(Cell::new(false));
        let (load_app, load_ended, load_failed) = (app.clone(), ended.clone(), failed.clone());
        view.inner()
            .connect_load_changed(move |_, event| match event {
                LoadEvent::Started => load_failed.set(false),
                LoadEvent::Finished if !load_failed.get() => load_ended(&load_app, true),
                _ => {}
            });
        view.inner().connect_load_failed(move |_, _, _, error| {
            failed.set(true);
            // A load the app itself refused or replaced is not a failure of the server's.
            if error.matches(NetworkError::Cancelled)
                || error.kind::<webkit2gtk::PolicyError>().is_some()
            {
                return false;
            }
            tracing::info!("Promptly's server could not be reached");
            ended(&app, false);
            true
        });
    });
}

/// That one is there is heard elsewhere (`as_on_a_mac` in `mod.rs`).
#[cfg(target_os = "macos")]
pub fn watch_loads(
    pane: &Webview,
    app: &AppHandle,
    ended: impl Fn(&AppHandle, bool) + Send + 'static,
) {
    let app = app.clone();
    let _ = pane.with_webview(move |view| {
        let Some(here) = objc2::MainThreadMarker::new() else {
            return;
        };
        // SAFETY: on the main thread, where the web view lives; it is there for this call.
        let view = unsafe { &*view.inner().cast::<objc2_web_kit::WKWebView>() };
        crate::mac::loads::watch(view, here, move || {
            tracing::info!("Promptly's server could not be reached");
            ended(&app, false);
        });
    });
}
