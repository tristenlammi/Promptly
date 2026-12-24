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

/// Opens the main window on the app's page, with the engine's address handed to it.
pub fn open(app: &AppHandle, engine_url: &str) -> tauri::Result<WebviewWindow> {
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
        .decorations(cfg!(not(all(windows, feature = "browser"))))
        .shadow(true)
        .visible(false)
        .data_directory(shell.webview_dir())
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
    let window = builder.build()?;

    // Without the system's frame the top edge is a strip the framework lays over the page. It
    // does so by itself only in a window with one web view, and otherwise when asked again.
    #[cfg(windows)]
    let _ = window.set_resizable(true);
    restore(&window, *lock(&shell.window));
    let _ = window.show();
    let _ = window.set_focus();

    let events_app = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => {
            remember(&events_app);
            crate::web::moved(&events_app);
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            remember(&events_app);
            crate::promptly::arrange(&events_app);
            crate::web::resized(&events_app);
        }
        // Closing the window quits the app, unless there is a Promptly server whose messages
        // or a repeat job it stays for (see `promptly::close_to_tray`).
        WindowEvent::CloseRequested { api, .. } => {
            remember(&events_app);
            save(&events_app);
            crate::web::flush(&events_app);
            if crate::promptly::close_to_tray(&events_app) {
                api.prevent_close();
                return;
            }
            // The browser window goes with the app: left open, it would keep the app running.
            crate::browser::close(&events_app);
        }
        _ => {}
    });
    Ok(window)
}

/// WebView2's own defaults (a custom list replaces them), plus a remote debugging port in a
/// debug build when `PP_SHELL_DEBUG_PORT` asks for one. A release build never opens one.
#[cfg(windows)]
fn browser_args() -> String {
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

/// Brings the main window forward (a second launch, the tray, a notification click).
pub fn show_front(app: &AppHandle) {
    if let Some(w) = main(app) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

/// Notes the window's place, in memory.
pub fn remember(app: &AppHandle) {
    let Some(main) = main(app) else {
        return;
    };
    if main.is_minimized().unwrap_or(true) || !main.is_visible().unwrap_or(false) {
        return;
    }
    let maximized = main.is_maximized().unwrap_or(false);
    let shell = app.state::<Shell>();
    let mut saved = lock(&shell.window);
    let rect = if maximized {
        // Keep the size it had before, for when it is put back.
        saved.map(|w| w.rect)
    } else {
        match (main.outer_position(), main.inner_size()) {
            (Ok(at), Ok(size)) if size.width > 0 && size.height > 0 => Some(Rect {
                x: at.x,
                y: at.y,
                width: size.width,
                height: size.height,
            }),
            _ => None,
        }
    };
    if let Some(rect) = rect {
        *saved = Some(WindowState { rect, maximized }.sane());
    }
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
fn restore(window: &WebviewWindow, saved: Option<WindowState>) {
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
