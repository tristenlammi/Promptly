//! The window: the app's own page, the script that runs before it, the navigation rule, and
//! the window's remembered place.

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Webview, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, Window, WindowEvent,
};

use crate::init_script;
use crate::nav::{self, Nav};
use crate::state::{lock, Shell};
use crate::window_state::{self, Rect, WindowState};

pub const MAIN: &str = "main";

/// The window. (Not `get_webview_window`: with the Promptly side in it, it has two.)
pub fn main(app: &AppHandle) -> Option<Window> {
    app.get_window(MAIN)
}

/// The app's own page in the window.
pub fn page(app: &AppHandle) -> Option<Webview> {
    app.get_webview(MAIN)
}

/// Opens the main window on the app's page, with the engine's address handed to it. Not `shown`:
/// the app was started for a side in a window of its own, and this one only has the work that
/// one page does for all of them.
pub fn open(app: &AppHandle, engine_url: &str, shown: bool) -> tauri::Result<WebviewWindow> {
    let shell = app.state::<Shell>();
    let own_nav = shell.own_origins.clone();
    let own_new = shell.own_origins.clone();
    let (nav_app, new_app) = (app.clone(), app.clone());

    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title("Promptly")
        .inner_size(
            window_state::DEFAULT_WIDTH as f64,
            window_state::DEFAULT_HEIGHT as f64,
        )
        .min_inner_size(
            window_state::MIN_WIDTH as f64,
            window_state::MIN_HEIGHT as f64,
        )
        // The buttons of the window come with the browser side (`SideSwitch.tsx`).
        .decorations(cfg!(not(all(windows, has_browser))))
        .shadow(true)
        .visible(false)
        .data_directory(shell.webview_dir())
        .zoom_hotkeys_enabled(cfg!(windows))
        .initialization_script(init_script::script(engine_url, &shell.own_origins))
        // The whole window going somewhere: only the app's own page.
        .on_navigation(move |url| match nav::decide(url, &own_nav) {
            Nav::Stay => true,
            Nav::Browser(link) => {
                let _ = nav_app.state::<Shell>().open_outside(&link);
                false
            }
            Nav::Refuse => {
                tracing::warn!(scheme = url.scheme(), "refused a navigation of the window");
                false
            }
        })
        // A link that wants a new window never gets one; a web link goes to the browser.
        .on_new_window(move |url, _features| {
            if let Nav::Browser(link) = nav::decide_new_window(&url, &own_new) {
                let _ = new_app.state::<Shell>().open_outside(&link);
            }
            NewWindowResponse::Deny
        })
        .on_page_load(|_window, payload| {
            if matches!(payload.event(), PageLoadEvent::Finished) {
                tracing::info!(origin = %payload.url().origin().ascii_serialization(), "page loaded");
            }
        });
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&browser_args());
    }
    #[cfg(target_os = "macos")]
    {
        builder = as_on_a_mac(builder, &shell.webview_dir());
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    settle(app, MAIN);
    if let Some(page) = app.get_webview(MAIN) {
        crate::web::watch(&page);
        crate::sizes::page(app, &page);
    }

    // Without the system's frame the top edge is a strip the framework lays over the page. It
    // does so by itself only in a window with one web view, and otherwise when asked again.
    #[cfg(windows)]
    let _ = window.set_resizable(true);
    restore(&window, *lock(&shell.window));
    if shown {
        let _ = window.show();
        let _ = window.set_focus();
    }

    let events_app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => {
            settle(&events_app, MAIN);
            remember(&events_app);
            crate::web::moved(&events_app);
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            settle(&events_app, MAIN);
            remember(&events_app);
            crate::promptly::arrange(&events_app);
            crate::web::resized(&events_app);
        }
        // Closing the window quits the app, unless there is a Promptly server whose messages
        // or a repeat job it stays for (see `promptly::close_to_tray`).
        WindowEvent::CloseRequested { api, .. } => {
            remember(&events_app);
            save(&events_app);
            crate::web::flush_all(&events_app);
            // Some of it is in windows of their own, and goes on there.
            if crate::apart::any(&events_app) {
                api.prevent_close();
                if let Some(w) = main(&events_app) {
                    let _ = w.hide();
                }
                return;
            }
            if crate::promptly::close_to_tray(&events_app) {
                api.prevent_close();
                return;
            }
            // The browser window goes with the app: left open, it would keep the app running.
            crate::browser::close(&events_app);
            // A private window is another matter: it is not closed behind the person's back.
            if crate::web::any_private(&events_app) {
                api.prevent_close();
                if let Some(w) = main(&events_app) {
                    let _ = w.hide();
                }
            }
        }
        WindowEvent::Focused(true) => {
            settle(&events_app, MAIN);
            crate::apart::was_in_front(&events_app, None);
        }
        _ => {}
    });
    // Something may have moved it between being shown and being listened to.
    settle(app, MAIN);
    Ok(window)
}

/// Whether a maximised window's frame leaves part of the screen's free area uncovered. What is in
/// the window is laid over that whole area whatever the frame says, so the rest is cut off.
/// Both are left, top, right, bottom.
#[cfg_attr(not(windows), allow(dead_code))]
fn cuts_off(frame: [i32; 4], free: [i32; 4]) -> bool {
    frame[0] > free[0] || frame[1] > free[1] || frame[2] < free[2] || frame[3] < free[3]
}

/// Puts a maximised window back over its screen. Other programs move windows (FancyZones, for
/// one), and a maximised one moved down by a few pixels loses the top of its first row.
/// A moment later, not at once: on its way to being maximised it passes places like that itself.
#[cfg(windows)]
pub fn settle(app: &AppHandle, label: &'static str) {
    use std::sync::Mutex;
    static WAITING: Mutex<Vec<&'static str>> = Mutex::new(Vec::new());
    {
        let mut waiting = lock(&WAITING);
        if waiting.contains(&label) {
            return;
        }
        waiting.push(label);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(120)).await;
        lock(&WAITING).retain(|l| *l != label);
        let on = app.clone();
        let _ = app.run_on_main_thread(move || put_back(&on, label));
    });
}

#[cfg(windows)]
fn put_back(app: &AppHandle, label: &str) {
    use std::sync::Mutex;
    use std::time::{Duration, Instant};
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowRect, IsIconic, IsZoomed, SetWindowPos, SM_CXPADDEDBORDER, SM_CXSIZEFRAME,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOZORDER,
    };
    /// A few tries, then a rest: a program that keeps moving it wins, rather than the two of them
    /// going on for ever.
    static TRIES: Mutex<Option<(Instant, u32)>> = Mutex::new(None);

    let Some(window) = app.get_window(label) else {
        return;
    };
    if window.is_fullscreen().unwrap_or(true) {
        return;
    }
    let Ok(handle) = window.hwnd() else { return };
    let handle = HWND(handle.0);
    // SAFETY: plain questions about, and one move of, this process's own window; every pointer is
    // to a local that outlives its call.
    unsafe {
        if !IsZoomed(handle).as_bool() || IsIconic(handle).as_bool() {
            return;
        }
        let mut frame = RECT::default();
        let mut screen = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let monitor = MonitorFromWindow(handle, MONITOR_DEFAULTTONEAREST);
        if GetWindowRect(handle, &mut frame).is_err()
            || !GetMonitorInfoW(monitor, &mut screen).as_bool()
        {
            return;
        }
        let sides = |r: RECT| [r.left, r.top, r.right, r.bottom];
        let free = screen.rcWork;
        if !cuts_off(sides(frame), sides(free)) {
            return;
        }
        {
            let mut tries = lock(&TRIES);
            let (since, n) = tries
                .filter(|(since, _)| since.elapsed() < Duration::from_secs(10))
                .unwrap_or((Instant::now(), 0));
            if n >= 5 {
                return;
            }
            *tries = Some((since, n + 1));
        }
        let dpi = GetDpiForWindow(handle);
        let edge = GetSystemMetricsForDpi(SM_CXSIZEFRAME, dpi)
            + GetSystemMetricsForDpi(SM_CXPADDEDBORDER, dpi);
        tracing::info!("the maximised window was moved off its screen; putting it back");
        // Without `SWP_FRAMECHANGED` its place is right again but the picture stays cut.
        let _ = SetWindowPos(
            handle,
            None,
            free.left - edge,
            free.top - edge,
            free.right - free.left + 2 * edge,
            free.bottom - free.top + 2 * edge,
            SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOZORDER,
        );
    }
}

/// A Mac's window: its three buttons stand in the page's own top row, which is the title bar
/// (`SideSwitch.tsx` leaves the place free), and what the page keeps is its own.
#[cfg(target_os = "macos")]
pub fn as_on_a_mac<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
    keeps: &std::path::Path,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    with_buttons(builder)
        .data_store_identifier(store(keeps))
        // Nothing on the app's own page listens or looks.
        .on_permission_request(|_, _| tauri::webview::PermissionResponse::Deny)
}

/// See above, without the last.
#[cfg(target_os = "macos")]
pub fn with_buttons<'a>(
    builder: WebviewWindowBuilder<'a, tauri::Wry, AppHandle>,
) -> WebviewWindowBuilder<'a, tauri::Wry, AppHandle> {
    builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
}

/// A Mac keeps the cookies and the rest of a page not in a folder that is named, but under a
/// number. The folder it would have been gives it, so that each has its own.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn store(folder: &std::path::Path) -> [u8; 16] {
    use sha2::{Digest, Sha256};
    let all = Sha256::digest(folder.as_os_str().as_encoded_bytes());
    let mut number = [0; 16];
    number.copy_from_slice(&all[..16]);
    number
}

/// A Mac's three buttons back in their place (`mac/buttons.rs`).
#[cfg(target_os = "macos")]
pub fn settle(app: &AppHandle, label: &str) {
    let (on, label) = (app.clone(), label.to_owned());
    let _ = app.run_on_main_thread(move || {
        let Some(window) = on.get_window(&label).and_then(|w| w.ns_window().ok()) else {
            return;
        };
        // SAFETY: on the main thread, where windows live; this one is there for this call.
        let window = unsafe { &*window.cast::<objc2_app_kit::NSWindow>() };
        crate::mac::buttons::place(window);
    });
}

#[cfg(target_os = "linux")]
pub fn settle(_app: &AppHandle, _label: &'static str) {}

/// WebView2's own defaults (a custom list replaces them), plus a remote debugging port in a
/// debug build when `PP_SHELL_DEBUG_PORT` asks for one. A release build never opens one.
#[cfg(windows)]
pub fn browser_args() -> String {
    #[allow(unused_mut)]
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection");
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("PP_SHELL_DEBUG_PORT")
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok())
        .filter(|p| *p > 0)
    {
        tracing::warn!("web view debugging port {port} is open (debug build)");
        args.push_str(&format!(
            " --remote-debugging-port={port} --remote-allow-origins=http://127.0.0.1:{port}"
        ));
    }
    args
}

/// The last private window was closed. With this one closed before it, and nothing to stay in the
/// tray for, the app ends.
#[cfg_attr(not(has_browser), allow(dead_code))]
pub fn left_alone(app: &AppHandle) {
    let seen = main(app).is_some_and(|w| w.is_visible().unwrap_or(true));
    if !seen
        && !crate::apart::any(app)
        && !crate::web::any_private(app)
        && !crate::promptly::stays(app)
    {
        crate::lifecycle::quit(app);
    }
}

/// Brings the app forward (a second launch, the tray): the window that was last in front.
pub fn show_front(app: &AppHandle) {
    match crate::apart::last(app) {
        Some(w) => crate::apart::bring(&w),
        None => show_main(app),
    }
}

/// Brings the first window forward.
pub fn show_main(app: &AppHandle) {
    if let Some(w) = main(app) {
        crate::apart::bring(&w);
    }
}

/// Notes the window's place, in memory.
pub fn remember(app: &AppHandle) {
    let Some(main) = main(app) else {
        return;
    };
    let shell = app.state::<Shell>();
    let mut saved = lock(&shell.window);
    if let Some(now) = place(&main, *saved) {
        *saved = Some(now);
    }
}

/// Where a window is now, if that is a place to remember. `had`: what is remembered of it.
pub fn place(window: &Window, had: Option<WindowState>) -> Option<WindowState> {
    if window.is_minimized().unwrap_or(true) || !window.is_visible().unwrap_or(false) {
        return None;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    let rect = if maximized {
        // Keep the size it had before, for when it is put back.
        had.map(|w| w.rect)
    } else {
        match (window.outer_position(), window.inner_size()) {
            (Ok(at), Ok(size)) if size.width > 0 && size.height > 0 => Some(Rect {
                x: at.x,
                y: at.y,
                width: size.width,
                height: size.height,
            }),
            _ => None,
        }
    };
    rect.map(|rect| WindowState { rect, maximized }.sane())
}

/// Writes the window's place to disk.
pub fn save(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let Some(state) = *lock(&shell.window) else {
        return;
    };
    if let Err(e) = window_state::save(&shell.window_file(), &state) {
        tracing::warn!("could not save the window's place: {e}");
    }
}

/// Puts the window back where it was, if that place is still on a screen.
pub fn restore(window: &WebviewWindow, saved: Option<WindowState>) {
    let Some(saved) = saved else {
        let _ = window.center();
        return;
    };
    let screens: Vec<Rect> = window
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| Rect {
            x: m.position().x,
            y: m.position().y,
            width: m.size().width,
            height: m.size().height,
        })
        .collect();
    let saved = saved.fit(&screens);
    let _ = window.set_size(PhysicalSize::new(saved.rect.width, saved.rect.height));
    if saved.reachable_on(&screens) {
        let _ = window.set_position(PhysicalPosition::new(saved.rect.x, saved.rect.y));
    } else {
        let _ = window.center();
    }
    if saved.maximized {
        let _ = window.maximize();
    }
}

#[cfg(test)]
mod tests {
    use super::cuts_off;

    #[test]
    fn a_maximised_window_moved_down_loses_its_top_row() {
        let free = [0, 0, 3440, 1392];
        assert!(!cuts_off([-8, -8, 3448, 1400], free));
        // Seen for real: fifteen pixels lower than it should be.
        assert!(cuts_off([-8, 7, 3448, 1463], free));
        assert!(cuts_off([12, -8, 3468, 1400], free));
        // A screen left of the main one, with its taskbar at the top.
        assert!(!cuts_off([-1928, 32, 8, 1088], [-1920, 40, 0, 1080]));
        assert!(cuts_off([-1928, 48, 8, 1104], [-1920, 40, 0, 1080]));
    }
}
