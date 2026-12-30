//! The commands behind `window.__PP_SHELL__` (see `init_script` and `app/shell/pp-shell.d.ts`).
//! Only the main window may call them (`capabilities/main.json`). None takes a path to read,
//! write or run; whatever the page sends is checked in `checks` first.

use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::{AppHandle, Manager, Window};

use crate::state::{lock, Shell};
use crate::{autostart, checks, lifecycle, notify, promptly, tray, update};

/// What `info()` answers.
#[derive(Debug, Serialize)]
pub struct ShellInfo {
    pub version: String,
    /// "windows", "linux" or "macos".
    pub platform: &'static str,
}

/// The system's folder dialog. `None` when the person cancels. One at a time.
#[tauri::command]
pub async fn shell_pick_folder(app: AppHandle, window: Window) -> Result<Option<String>, String> {
    let shell = app.state::<Shell>();
    if shell.picking.swap(true, Ordering::SeqCst) {
        return Err("A folder window is already open.".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    // On the main thread: GTK wants that on Linux, and the dialog is modal to the window.
    let shown = app.run_on_main_thread(move || {
        let picked = rfd::FileDialog::new()
            .set_title("Choose a project folder")
            .set_parent(&window)
            .pick_folder();
        let _ = tx.send(picked);
    });
    let picked = match shown {
        Ok(()) => Ok(rx.await.unwrap_or(None)),
        Err(_) => Err("The folder window could not be opened.".to_owned()),
    };
    shell.picking.store(false, Ordering::SeqCst);
    let picked = picked?;
    match picked {
        None => Ok(None),
        Some(path) => path
            .into_os_string()
            .into_string()
            .map(Some)
            .map_err(|_| "That folder's name can't be used by the app. Choose another.".into()),
    }
}

/// The system's file dialog, for one file the person wants agents to be able to read. Only
/// its path comes back: the shell opens nothing. `None` when the person cancels. One dialog
/// at a time, shared with the folder dialog.
#[tauri::command]
pub async fn shell_pick_file(app: AppHandle, window: Window) -> Result<Option<String>, String> {
    let shell = app.state::<Shell>();
    if shell.picking.swap(true, Ordering::SeqCst) {
        return Err("A file or folder window is already open.".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    let shown = app.run_on_main_thread(move || {
        let picked = rfd::FileDialog::new()
            .set_title("Choose a file")
            .set_parent(&window)
            .pick_file();
        let _ = tx.send(picked);
    });
    let picked = match shown {
        Ok(()) => Ok(rx.await.unwrap_or(None)),
        Err(_) => Err("The file window could not be opened.".to_owned()),
    };
    shell.picking.store(false, Ordering::SeqCst);
    match picked? {
        None => Ok(None),
        Some(path) => path
            .into_os_string()
            .into_string()
            .map(Some)
            .map_err(|_| "That file's name can't be used by the app. Choose another.".into()),
    }
}

/// A system notification. Title and body are cut to 80 and 300 characters.
#[tauri::command]
pub async fn shell_notify(
    app: AppHandle,
    title: String,
    body: String,
    thread_id: Option<String>,
) -> Result<(), String> {
    let shell = app.state::<Shell>();
    if !shell.may_notify() {
        return Err("Too many notifications at once. Try again in a moment.".into());
    }
    let title = checks::clamp_text(&title, checks::TITLE_MAX);
    let body = checks::clamp_text(&body, checks::BODY_MAX);
    if title.is_empty() && body.is_empty() {
        return Err("A notification needs a title or some text.".into());
    }
    let thread = checks::thread_id(thread_id.as_deref());
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        notify::show(&handle, &title, &body, notify::Leads::Projects(thread))
    })
    .await
    .map_err(|_| "The notification could not be shown.".to_owned())?
}

/// Opens an `http`/`https` link in the system browser.
#[tauri::command]
pub fn shell_open_external(app: AppHandle, url: String) -> Result<(), String> {
    let url = checks::external_url(&url)
        .ok_or_else(|| "Only web links (http or https) can be opened.".to_owned())?;
    app.state::<Shell>().open_outside(&url)
}

/// The unread count on the taskbar and in the tray. `0` clears it.
#[tauri::command]
pub fn shell_set_badge(app: AppHandle, count: i64) {
    *lock(&app.state::<Shell>().projects_unread) = checks::badge(count);
    tray::refresh_badge(&app);
}

#[tauri::command]
pub fn shell_info(app: AppHandle) -> ShellInfo {
    ShellInfo {
        version: app.package_info().version.to_string(),
        platform: platform(),
    }
}

/// Opens the app when the person signs in to the computer, or stops doing so.
#[tauri::command]
pub async fn shell_set_open_at_login(on: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || autostart::set(on))
        .await
        .map_err(|_| "The sign-in setting could not be changed.".to_owned())?
}

#[tauri::command]
pub async fn shell_get_open_at_login() -> bool {
    tauri::async_runtime::spawn_blocking(autostart::is_on)
        .await
        .unwrap_or(false)
}

/// Opens a web address in the app's browser window and says what the page holds.
#[tauri::command]
pub async fn shell_browser_open(app: AppHandle, url: String) -> Result<String, String> {
    crate::browser::open(&app, &url).await
}

/// Does one thing in the browser window's page: "snapshot", "click", "type", "back" or
/// "screenshot". What it answers is text for an agent to read (a picture comes as a
/// `data:image` address).
#[tauri::command]
pub async fn shell_browser_drive(
    app: AppHandle,
    op: String,
    target: Option<String>,
    text: Option<String>,
    submit: Option<bool>,
) -> Result<String, String> {
    crate::browser::drive(&app, &op, target, text, submit.unwrap_or(false)).await
}

/// A picture of a piece of the app's own page as it is on screen: the preview, for an agent to
/// see what the person sees.
#[tauri::command]
pub async fn shell_capture(
    webview: tauri::Webview,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
) -> Result<String, String> {
    let area = crate::capture::Area {
        x,
        y,
        width,
        height,
        scale,
    };
    crate::capture::area(&webview, area).await
}

/// Whether the browser window is open, and where it is.
#[tauri::command]
pub fn shell_browser_state(app: AppHandle) -> crate::browser::BrowserState {
    crate::browser::state(&app)
}

/// Brings the browser window forward. False when there is none.
#[tauri::command]
pub fn shell_browser_show(app: AppHandle) -> bool {
    crate::browser::show(&app)
}

/// Where the Promptly side stands.
#[tauri::command]
pub fn shell_promptly_state(webview: tauri::Webview) -> promptly::State {
    promptly::state(webview.app_handle(), webview.label())
}

/// Shows the Promptly side, or this one.
#[tauri::command]
pub fn shell_promptly_show(webview: tauri::Webview, on: bool) {
    promptly::show_from(webview.app_handle(), webview.label(), on);
}

/// Puts a side in a window of its own, or brings that forward.
#[tauri::command]
pub async fn shell_apart(app: AppHandle, side: String) -> Result<(), String> {
    let side = crate::apart::Side::named(&side).ok_or("There is no such side.")?;
    crate::apart::open(&app, side).await
}

/// Opens the Promptly server at an address the person typed, and remembers it.
#[tauri::command]
pub async fn shell_promptly_connect(app: AppHandle, address: String) -> Result<(), String> {
    promptly::connect(&app, &address).await
}

/// Leaves the server, throwing away its sign-in here.
#[tauri::command]
pub async fn shell_promptly_disconnect(app: AppHandle) {
    promptly::disconnect(&app).await;
}

#[tauri::command]
pub fn shell_promptly_home(app: AppHandle) {
    promptly::home(&app);
}

/// Loads Promptly's page again, or tries a server that was out of reach again.
#[tauri::command]
pub fn shell_promptly_reload(app: AppHandle) {
    promptly::reload(&app);
}

/// How large a side is shown: larger, smaller, or 100% (without `up`).
#[tauri::command]
pub fn shell_size(app: AppHandle, side: String, up: Option<bool>) -> Result<(), String> {
    let side = crate::apart::Side::named(&side).ok_or("There is no such side.")?;
    crate::sizes::change(&app, side, up);
    Ok(())
}

/// Asks the Promptly server to let the person use this computer's models there, and shows
/// the page where they say yes.
#[tauri::command]
pub async fn shell_promptly_lend(app: AppHandle) -> Result<(), String> {
    promptly::lend::ask(&app).await
}

#[tauri::command]
pub async fn shell_promptly_lend_end(app: AppHandle) {
    promptly::lend::end(&app).await;
}

/// Lends one agent's models, or stops lending them.
#[tauri::command]
pub fn shell_promptly_lend_agent(app: AppHandle, agent: String, on: bool) -> Result<(), String> {
    promptly::lend::agent(&app, &agent, on)
}

/// Turns Projects, the side for coding agents, on or off.
#[tauri::command]
pub fn shell_promptly_use_projects(app: AppHandle, on: bool) {
    promptly::use_projects(&app, on);
}

/// Lets the person open this computer's projects from their other devices, or not.
#[tauri::command]
pub fn shell_promptly_projects(app: AppHandle, on: bool) {
    app.state::<Shell>().promptly.feed.open_projects(on);
}

/// The person's answer to a device that asks to open them.
#[tauri::command]
pub fn shell_promptly_device(app: AppHandle, id: String, yes: bool) {
    app.state::<Shell>().promptly.feed.answer_device(&id, yes);
}

#[tauri::command]
pub fn shell_promptly_device_remove(app: AppHandle, id: String) {
    app.state::<Shell>().promptly.feed.remove_device(&id);
}

/// Connects to another of the person's computers; what comes of it goes to `to`.
#[tauri::command]
pub async fn shell_there_open(
    webview: tauri::Webview,
    computer: String,
    ask: bool,
    to: tauri::ipc::Channel<pp_feed::Said>,
) -> u64 {
    promptly::there::open(&webview, &computer, ask, to)
}

/// The other calls for those computers' projects. Not `async`: what is said keeps its order.
#[tauri::command]
pub fn shell_there(
    webview: tauri::Webview,
    op: String,
    args: serde_json::Value,
) -> Result<serde_json::Value, String> {
    promptly::there::asked(&webview, &op, &args)
}

/// Writes an error of the page in the log. Past the limit it is dropped: a page that fails
/// over and over says the same thing each time.
#[tauri::command]
pub fn shell_report(app: AppHandle, what: String) {
    if app.state::<Shell>().may_report() {
        tracing::error!("the page: {}", pp_engine::redact::for_log(&what, 2500));
    }
}

/// The browser side: one call for all of it (see `web::run`).
#[tauri::command]
pub async fn shell_web(
    webview: tauri::Webview,
    op: String,
    args: Option<crate::web::Args>,
) -> Result<serde_json::Value, String> {
    crate::web::asked(&webview, &op, args.unwrap_or_default()).await
}

/// Booking appointments: its switches in the settings, and the strip over a page that is booked
/// at (see `web::booking`).
#[tauri::command]
pub async fn shell_booking(
    webview: tauri::Webview,
    op: String,
    args: Option<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    crate::web::booking(&webview, &op, &args.unwrap_or_default()).await
}

/// Where new versions of the app stand.
#[tauri::command]
pub fn shell_update_state(app: AppHandle) -> update::State {
    update::state(&app)
}

/// Looks for a new version now.
#[tauri::command]
pub async fn shell_update_look(app: AppHandle) {
    update::look(&app).await;
}

/// Quits, installs the version that waits and opens the app again.
#[tauri::command]
pub fn shell_update_install(app: AppHandle) -> Result<(), String> {
    update::install(&app)
}

/// Looks for new versions by itself, or not.
#[tauri::command]
pub fn shell_update_auto(app: AppHandle, on: bool) {
    update::set_auto(&app, on);
}

/// Quits the app (stopping the engine first).
#[tauri::command]
pub fn shell_quit(app: AppHandle) {
    lifecycle::quit(&app);
}

fn platform() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    }
}
