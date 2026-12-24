//! The order of the web views in the window.
//!
//! A web view is a window of the system's, so whatever the app's page draws lies under the
//! pages of the tabs, and a menu could never open over one. While the browser is showing, the
//! order is turned round: the app's page is on top, see-through where the tabs are, and cut
//! (a window region) to what it draws itself, so that a click anywhere else reaches the tab.

use tauri::Webview;
use windows::core::w;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Gdi::{
    CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
};
use windows::Win32::UI::WindowsAndMessaging::{
    FindWindowExW, SetWindowPos, HWND_BOTTOM, HWND_TOP, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
};

/// In the window's own pixels: left, top, right, bottom.
pub type Area = [i32; 4];

/// Puts a web view above the others, with its corners cut off when `round` has its width, its
/// height and how round they are.
pub fn raise(view: &Webview, round: Option<[i32; 3]>) {
    let _ = view.with_webview(move |v| {
        let mut holder = HWND::default();
        // SAFETY: as in `set`.
        unsafe {
            if v.controller().ParentWindow(&mut holder).is_ok() {
                // The right and bottom edges are not part of a region, hence one more.
                let cut =
                    round.map(|[w, h, r]| CreateRoundRectRgn(0, 0, w + 1, h + 1, r * 2, r * 2));
                SetWindowRgn(holder, cut, true);
                let still = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                let _ = SetWindowPos(holder, Some(HWND_TOP), 0, 0, 0, 0, still);
            }
        }
    });
}

/// Lets no click or key into a web view for a moment.
pub fn rest(view: &Webview, moment: std::time::Duration) {
    use windows::Win32::UI::Input::KeyboardAndMouse::EnableWindow;
    let set = |view: &Webview, on: bool| {
        let _ = view.with_webview(move |v| {
            let mut holder = HWND::default();
            // SAFETY: as in `set`.
            unsafe {
                if v.controller().ParentWindow(&mut holder).is_ok() {
                    let _ = EnableWindow(holder, on);
                }
            }
        });
    };
    set(view, false);
    let view = view.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(moment).await;
        set(&view, true);
    });
}

/// Puts a web view under all the others, the app's page too.
pub fn lower(view: &Webview) {
    let _ = view.with_webview(move |v| {
        let mut holder = HWND::default();
        // SAFETY: as in `set`.
        unsafe {
            if v.controller().ParentWindow(&mut holder).is_ok() {
                let still = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
                let _ = SetWindowPos(holder, Some(HWND_BOTTOM), 0, 0, 0, 0, still);
            }
        }
    });
}

/// Puts the app's page on top, taking clicks only in `own` (`None`: everywhere), or at the
/// bottom again.
pub fn set(page: &Webview, on_top: bool, own: Option<Vec<Area>>) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::Interface;
    let _ = page.with_webview(move |v| {
        // SAFETY: windows of this app, on the thread that made them. The system owns a region
        // once `SetWindowRgn` has taken it.
        unsafe {
            let controller = v.controller();
            let mut holder = HWND::default();
            if controller.ParentWindow(&mut holder).is_err() {
                return;
            }
            if let Ok(c) = controller.cast::<ICoreWebView2Controller2>() {
                let _ = c.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                    A: if on_top { 0 } else { 255 },
                    R: 0,
                    G: 0,
                    B: 0,
                });
            }
            let region = own.filter(|_| on_top).map(|areas| {
                let all = CreateRectRgn(0, 0, 0, 0);
                for [l, t, r, b] in areas {
                    let one = CreateRectRgn(l, t, r, b);
                    let _ = CombineRgn(Some(all), Some(all), Some(one), RGN_OR);
                    let _ = DeleteObject(one.into());
                }
                all
            });
            SetWindowRgn(holder, region, true);
            let still = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
            let to = if on_top { HWND_TOP } else { HWND_BOTTOM };
            let _ = SetWindowPos(holder, Some(to), 0, 0, 0, 0, still);
            // The window's resizing edges (it has no frame of the system's) stay above all.
            let window = windows::Win32::UI::WindowsAndMessaging::GetParent(holder);
            if let Ok(window) = window {
                if let Ok(edges) =
                    FindWindowExW(Some(window), None, w!("TAURI_DRAG_RESIZE_BORDERS"), None)
                {
                    let _ = SetWindowPos(edges, Some(HWND_TOP), 0, 0, 0, 0, still);
                }
            }
        }
    });
}
