//! A side of the app in a window of its own: only Promptly, only the browser or only Projects,
//! without the switch at the top. They are opened from the app's icon in the taskbar (`jump.rs`)
//! or in the tray, where "Multi" is the window with the switch.
//!
//! A side is in one window at a time. Its web views go along with it and nothing is loaded
//! again; when its window is closed they go back to the first one, which is there for as long as
//! the app runs, in sight or not. Every such window has the app's own page in it, which is told
//! by its web view's name which side it is for.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

use crate::nav::{self, Nav};
use crate::state::{lock, Shell};
use crate::window::MAIN;
use crate::window_state::{self, WindowState};
use crate::{init_script, promptly, web, window};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Side {
    Promptly,
    Browser,
    Projects,
}

impl Side {
    pub const ALL: [Side; 3] = [Side::Promptly, Side::Browser, Side::Projects];

    pub fn name(self) -> &'static str {
        match self {
            Side::Promptly => "promptly",
            Side::Browser => "browser",
            Side::Projects => "projects",
        }
    }

    pub fn named(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.name() == name)
    }

    /// Its own window, and the app's page in it.
    pub fn label(self) -> &'static str {
        match self {
            Side::Promptly => "only-promptly",
            Side::Browser => "only-browser",
            Side::Projects => "only-projects",
        }
    }

    pub fn labelled(label: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|s| s.label() == label)
    }

    /// What the window is called in the taskbar.
    fn title(self) -> &'static str {
        match self {
            Side::Promptly => "Promptly",
            Side::Browser => "Promptly Browser",
            Side::Projects => "Promptly Projects",
        }
    }

    /// As it is called in a menu.
    pub fn short(self) -> &'static str {
        match self {
            Side::Promptly => "Promptly",
            Side::Browser => "Browser",
            Side::Projects => "Projects",
        }
    }

    /// Is there such a side in this app, on this computer?
    pub fn is_there(self, app: &AppHandle) -> bool {
        match self {
            Side::Promptly => true,
            Side::Browser => cfg!(all(windows, feature = "browser")),
            Side::Projects => promptly::projects_on(app),
        }
    }
}

/// What the app was started with, when that says which window to open.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Asked {
    Multi,
    Only(Side),
}

const ARGUMENT: &str = "--open=";

/// How the app is started for one of them.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn argument(what: Asked) -> String {
    let name = match what {
        Asked::Multi => "multi",
        Asked::Only(side) => side.name(),
    };
    format!("{ARGUMENT}{name}")
}

pub fn asked(args: &[String]) -> Option<Asked> {
    let name = args.get(1)?.strip_prefix(ARGUMENT)?;
    match name {
        "multi" => Some(Asked::Multi),
        _ => Side::named(name).map(Asked::Only),
    }
}

/// Which sides have a window of their own now.
#[derive(Default)]
pub struct Apart {
    /// The one that was last in front comes last.
    out: Mutex<Vec<Side>>,
    /// Opening and closing happen one at a time.
    changing: tokio::sync::Mutex<()>,
    places: Mutex<HashMap<&'static str, WindowState>>,
    /// In Promptly's own window: Promptly, and not the app's settings.
    promptly_shown: AtomicBool,
    /// The window that was last in front is one of these, and not the first.
    in_front: AtomicBool,
}

fn apart(app: &AppHandle) -> tauri::State<'_, Shell> {
    app.state::<Shell>()
}

pub fn is_out(app: &AppHandle, side: Side) -> bool {
    lock(&apart(app).apart.out).contains(&side)
}

pub fn out(app: &AppHandle) -> Vec<Side> {
    lock(&apart(app).apart.out).clone()
}

pub fn any(app: &AppHandle) -> bool {
    !lock(&apart(app).apart.out).is_empty()
}

/// The name of the window a side is in, and of the app's page there.
pub fn label_of(app: &AppHandle, side: Side) -> &'static str {
    if is_out(app, side) {
        side.label()
    } else {
        MAIN
    }
}

pub fn window_of(app: &AppHandle, side: Side) -> Option<Window> {
    app.get_window(label_of(app, side))
}

pub fn page_of(app: &AppHandle, side: Side) -> Option<Webview> {
    app.get_webview(label_of(app, side))
}

/// The app's own page in every one of its windows. (Private ones are another matter.)
pub fn pages(app: &AppHandle) -> Vec<Webview> {
    let own = out(app).into_iter().map(Side::label);
    std::iter::once(MAIN)
        .chain(own)
        .filter_map(|l| app.get_webview(l))
        .collect()
}

pub fn windows(app: &AppHandle) -> Vec<Window> {
    let own = out(app).into_iter().map(Side::label);
    std::iter::once(MAIN)
        .chain(own)
        .filter_map(|l| app.get_window(l))
        .collect()
}

pub fn promptly_shown(app: &AppHandle) -> bool {
    apart(app).apart.promptly_shown.load(Ordering::Acquire)
}

pub fn show_promptly(app: &AppHandle, on: bool) {
    apart(app).apart.promptly_shown.store(on, Ordering::Release);
}

/// A window came to the front: a side's own, or the first one.
pub fn was_in_front(app: &AppHandle, side: Option<Side>) {
    let apart = &apart(app).apart;
    apart.in_front.store(side.is_some(), Ordering::Release);
    if let Some(side) = side {
        let mut out = lock(&apart.out);
        if out.contains(&side) {
            out.retain(|s| *s != side);
            out.push(side);
        }
    }
}

/// The window that was last in front, when that is a side's own.
pub fn last(app: &AppHandle) -> Option<Window> {
    let side = out(app).pop()?;
    let first = window::main(app).is_some_and(|w| w.is_visible().unwrap_or(false));
    (!first || apart(app).apart.in_front.load(Ordering::Acquire))
        .then(|| app.get_window(side.label()))?
}

pub fn bring(w: &Window) {
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
}

/// Brings the window forward that a side is in.
pub fn front(app: &AppHandle, side: Side) {
    match is_out(app, side) {
        true => {
            if let Some(w) = app.get_window(side.label()) {
                bring(&w);
            }
        }
        false => window::show_main(app),
    }
}

/// Every window of the app says again where each side stands.
pub fn tell(app: &AppHandle) {
    promptly::tell(app);
    web::tell_aside(app);
}

/// What was asked for by the taskbar, the tray, or how the app was started.
pub fn open_asked(app: &AppHandle, what: Asked) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { open_now(&app, what).await });
}

pub async fn open_now(app: &AppHandle, what: Asked) {
    let done = match what {
        Asked::Only(side) if side.is_there(app) => open(app, side).await,
        _ => multi(app).await,
    };
    if let Err(e) = done {
        tracing::warn!("a window could not be opened: {e}");
        window::show_main(app);
    }
}

/// The window with the switch. With every side in a window of its own nothing would be left for
/// it, so then they come back to it.
pub async fn multi(app: &AppHandle) -> Result<(), String> {
    if !settle_first(app) {
        for side in out(app) {
            close(app, side).await;
        }
        settle_first(app);
    }
    window::show_main(app);
    tell(app);
    Ok(())
}

/// Has the first window show a side that is there. Is there one?
pub fn settle_first(app: &AppHandle) -> bool {
    let here = |s: Side| s.is_there(app) && !is_out(app, s);
    let promptly = here(Side::Promptly) && promptly::wanted(app);
    let browser = here(Side::Browser) && web::showing(app);
    if promptly || browser || here(Side::Projects) {
        return true;
    }
    if here(Side::Promptly) {
        promptly::show(app, true);
        return true;
    }
    if here(Side::Browser) {
        web::come(app);
        return true;
    }
    false
}

/// Puts a side in a window of its own, or brings that forward.
pub async fn open(app: &AppHandle, side: Side) -> Result<(), String> {
    let shell = apart(app);
    let _one = shell.apart.changing.lock().await;
    if !side.is_there(app) {
        return Err("That is not there in this app.".into());
    }
    if is_out(app, side) {
        front(app, side);
        return Ok(());
    }
    // Before the window is there: its page asks at once which side it is for.
    show_promptly(app, true);
    lock(&shell.apart.out).push(side);
    let at = app.clone();
    let made =
        tauri::async_runtime::spawn_blocking(move || build(&at, side).map_err(|e| e.to_string()))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
    let made = match made {
        Ok(w) => w,
        Err(e) => {
            lock(&shell.apart.out).retain(|s| *s != side);
            tell(app);
            return Err(e);
        }
    };
    move_to(app, side, &made);
    // What is left in the first window, if somebody sees it.
    let first = window::main(app);
    if !settle_first(app) {
        if let Some(w) = &first {
            window::remember(app);
            let _ = w.hide();
        }
    }
    bring(&made);
    tell(app);
    match side {
        Side::Promptly => promptly::show(app, true),
        Side::Browser => web::come(app),
        Side::Projects => {}
    }
    tracing::info!(side = side.name(), "in a window of its own");
    Ok(())
}

/// Takes the web views of a side to a window.
fn move_to(app: &AppHandle, side: Side, to: &Window) {
    match side {
        Side::Promptly => {
            if let Some(pane) = promptly::pane(app) {
                if let Err(e) = pane.reparent(to) {
                    tracing::warn!("Promptly's page did not go along: {e}");
                }
            }
            promptly::arrange(app);
        }
        Side::Browser => web::move_to(app, to),
        // It is the app's own page.
        Side::Projects => {}
    }
}

/// Its window goes, and the side is back in the first one, which stays as it is.
pub async fn close(app: &AppHandle, side: Side) {
    let shell = apart(app);
    let _one = shell.apart.changing.lock().await;
    if !is_out(app, side) {
        return;
    }
    let window = app.get_window(side.label());
    if let Some(w) = &window {
        remember(app, side, w);
        save(app, side);
        let _ = w.hide();
    }
    lock(&shell.apart.out).retain(|s| *s != side);
    if let Some(first) = window::main(app) {
        move_to(app, side, &first);
        settle_first(app);
    }
    if let Some(w) = window {
        let _ = w.destroy();
    }
    tell(app);
    let seen = window::main(app).is_some_and(|w| w.is_visible().unwrap_or(false));
    if !seen && !any(app) && !web::any_private(app) && !promptly::close_to_tray(app) {
        crate::lifecycle::quit(app);
    }
}

/// One was closed by its button, and nothing waits for the answer.
fn close_soon(app: &AppHandle, side: Side) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { close(&app, side).await });
}

/// The app ends.
pub fn hide_all(app: &AppHandle) {
    for side in out(app) {
        if let Some(w) = app.get_window(side.label()) {
            remember(app, side, &w);
            save(app, side);
            let _ = w.hide();
        }
    }
}

fn file(app: &AppHandle, side: Side) -> std::path::PathBuf {
    apart(app)
        .shell_dir
        .join(format!("window-{}.json", side.name()))
}

fn remember(app: &AppHandle, side: Side, w: &Window) {
    let shell = apart(app);
    let mut places = lock(&shell.apart.places);
    let had = places.get(side.label()).copied();
    if let Some(now) = window::place(w, had) {
        places.insert(side.label(), now);
    }
}

fn save(app: &AppHandle, side: Side) {
    let now = lock(&apart(app).apart.places).get(side.label()).copied();
    if let Some(now) = now {
        if let Err(e) = window_state::save(&file(app, side), &now) {
            tracing::warn!("could not save a window's place: {e}");
        }
    }
}

fn build(app: &AppHandle, side: Side) -> tauri::Result<Window> {
    let shell = app.state::<Shell>();
    let own = shell.own_origins.clone();
    let new_own = own.clone();
    let (nav_app, new_app) = (app.clone(), app.clone());
    let engine = lock(&shell.engine)
        .as_ref()
        .map(|e| e.ws_url())
        .ok_or(tauri::Error::WindowNotFound)?;
    let script = init_script::only(&engine, &own, side.name());
    #[allow(unused_mut)]
    let mut builder =
        WebviewWindowBuilder::new(app, side.label(), WebviewUrl::App("index.html".into()))
            .title(side.title())
            .inner_size(
                window_state::DEFAULT_WIDTH as f64,
                window_state::DEFAULT_HEIGHT as f64,
            )
            .min_inner_size(
                window_state::MIN_WIDTH as f64,
                window_state::MIN_HEIGHT as f64,
            )
            .decorations(cfg!(not(all(windows, feature = "browser"))))
            .shadow(true)
            .visible(false)
            .data_directory(shell.webview_dir())
            .zoom_hotkeys_enabled(cfg!(windows))
            .initialization_script(script)
            // As in the app's first window.
            .on_navigation(move |url| match nav::decide(url, &own) {
                Nav::Stay => true,
                Nav::Browser(link) => {
                    let _ = nav_app.state::<Shell>().open_outside(&link);
                    false
                }
                Nav::Refuse => false,
            })
            .on_new_window(move |url, _| {
                if let Nav::Browser(link) = nav::decide_new_window(&url, &new_own) {
                    let _ = new_app.state::<Shell>().open_outside(&link);
                }
                NewWindowResponse::Deny
            });
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&window::browser_args());
    }
    #[cfg(target_os = "macos")]
    {
        builder = window::as_on_a_mac(builder, &shell.webview_dir());
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    window::settle(app, side.label());
    // As for the app's first window: the resizing edges of one without a frame.
    #[cfg(windows)]
    let _ = window.set_resizable(true);
    #[cfg(windows)]
    crate::marks::wear(&window, side);
    if let Some(page) = app.get_webview(side.label()) {
        crate::sizes::page(app, &page);
    }
    let had = window_state::load(&file(app, side));
    window::restore(&window, had);
    if let Some(had) = had {
        lock(&shell.apart.places).insert(side.label(), had);
    }
    let at = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => {
            window::settle(&at, side.label());
            changed(&at, side);
            web::moved(&at);
        }
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            window::settle(&at, side.label());
            changed(&at, side);
            match side {
                Side::Promptly => promptly::arrange(&at),
                Side::Browser => web::resized(&at),
                Side::Projects => {}
            }
            if side != Side::Browser {
                web::tell_aside(&at);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            web::flush_all(&at);
            close_soon(&at, side);
        }
        WindowEvent::Focused(true) => {
            window::settle(&at, side.label());
            was_in_front(&at, Some(side));
        }
        _ => {}
    });
    app.get_window(side.label())
        .ok_or(tauri::Error::WindowNotFound)
}

fn changed(app: &AppHandle, side: Side) {
    if let Some(w) = app.get_window(side.label()) {
        remember(app, side, &w);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn started_for_one_window_or_another() {
        let of = |arg: &str| asked(&["promptly.exe".into(), arg.into()]);
        assert_eq!(of("--open=multi"), Some(Asked::Multi));
        assert_eq!(of("--open=browser"), Some(Asked::Only(Side::Browser)));
        for what in [Asked::Multi].into_iter().chain(Side::ALL.map(Asked::Only)) {
            assert_eq!(of(&argument(what)), Some(what));
        }
        for no in ["--open=", "--open=vault", "https://example.org/", "browser"] {
            assert_eq!(of(no), None, "{no}");
        }
        assert_eq!(asked(&["promptly.exe".into()]), None);
    }

    #[test]
    fn a_window_is_known_by_its_name() {
        for side in Side::ALL {
            assert_eq!(Side::labelled(side.label()), Some(side));
            assert_ne!(side.label(), MAIN);
        }
        assert_eq!(Side::labelled("private-512"), None);
        assert_eq!(Side::labelled("promptly"), None);
    }
}
