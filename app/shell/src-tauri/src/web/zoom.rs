//! How large the browser's pages are shown: one size for all of them (`sizes`), in every tab,
//! profile and private window. Small windows (a sign-in, a payment) are as they are.

use tauri::{AppHandle, Manager};
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller;

use super::tabs::Life;
use super::{label, space, start, with, Space};
use crate::apart::Side;
use crate::sizes;

/// A tab's web view begins as large as the others are. Two fingers on a trackpad make a page
/// larger by itself, as in Safari, and not for good.
#[cfg(target_os = "macos")]
pub fn follow(app: &Space, view: &objc2_web_kit::WKWebView, id: u32) {
    sizes::begins(&label(id));
    // SAFETY: on the main thread, as whoever has a web view itself.
    unsafe {
        view.setAllowsMagnification(true);
        view.setPageZoom(sizes::factor(sizes::of(app, Side::Browser)));
    }
}

/// Follows a tab's web view, which begins as large as the others are. Called on its thread.
///
/// # Safety
/// `controller` must be that of tab `id`, on the thread it was made on.
#[cfg(windows)]
pub unsafe fn follow(
    app: &Space,
    controller: &ICoreWebView2Controller,
    id: u32,
) -> windows_core::Result<()> {
    sizes::begins(&label(id));
    controller.SetZoomFactor(sizes::factor(sizes::of(app, Side::Browser)))?;
    // Its keys are the browser's own (`view::keys`).
    sizes::follow_view(app, controller, label(id), false, |_| Some(Side::Browser))
}

/// The size is another one: every page there is follows, but for the one it was changed in (`by`).
/// A paused one does once it is looked at (`shown`): it would only be woken by it.
pub fn sized(app: &AppHandle, by: Option<&str>) {
    for space in space::all(app) {
        let tabs: Vec<u32> = with(&space, |i| {
            let peek = i.book.peek.iter();
            let awake = i.book.tabs.iter().filter(|t| t.life != Life::Paused);
            awake.chain(peek).map(|t| t.id).collect()
        });
        let names = tabs
            .into_iter()
            .map(label)
            .filter(|l| Some(l.as_str()) != by);
        for view in names.filter_map(|l| app.get_webview(&l)) {
            shown(app, &view);
        }
        if space.is_private() {
            super::tell(&space);
        }
    }
    if let Some(view) = start::view(app).filter(|v| Some(v.label()) != by) {
        sizes::put(&view, app, |app| sizes::of(app, Side::Browser));
    }
    super::tell(&super::front(app));
}

/// This tab's page is looked at, or was while the size changed.
pub fn shown(app: &AppHandle, view: &tauri::Webview) {
    sizes::keep(view, app, |app| sizes::of(app, Side::Browser));
}

/// The vault is as large as the page it lies in: Promptly's. Beside a page of the browser's it is
/// a small window of the app's, and as it is by itself.
pub fn vault_sized(app: &AppHandle) {
    for space in space::all(app) {
        if let Some(view) = space.panel() {
            sizes::keep(&view, app, |app| {
                match crate::promptly::vault_at(app).is_some() {
                    true => sizes::of(app, Side::Promptly),
                    false => 100,
                }
            });
        }
    }
}
