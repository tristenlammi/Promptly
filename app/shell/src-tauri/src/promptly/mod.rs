//! The Promptly side of the window. Promptly is an application of its own, on the person's
//! server; this only shows its web interface, as a browser would. It is shown in a second web
//! view that lies over the app's page, below the strip with the switch. The app's page stays
//! where it is underneath, so switching loses nothing on either side.
//!
//! The server's page is remote and treated as hostile: it is held to its one origin (`pin`),
//! keeps its cookies in a folder of its own, is given neither the engine's address nor any of
//! the shell's commands, and may ask for four harmless things only (`bridge`).
//!
//! Nothing of this happens until the person has typed their server's address.

pub mod address;
pub mod away;
pub mod bridge;
mod from_setup;
mod layout;
pub mod lend;
pub mod pin;
pub mod settings;
pub mod there;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use url::Url;

use self::address::CheckError;
use self::pin::{Nav, Pin};
use self::settings::Settings;
use crate::apart::{self, Side};
use crate::limiter::Limiter;
use crate::sizes::{self, Sizes};
use crate::state::{lock, Shell};
use crate::{init_script, tray, update, window};

/// The web view's label. The app's own page is `window::MAIN`; both are in that one window.
#[cfg_attr(not(all(windows, feature = "browser")), allow(unused_imports))]
pub use bridge::in_app_path;

pub const PANE: &str = "promptly";
/// How often a server that could not be reached is looked for again.
const LOOK_AGAIN: Duration = Duration::from_secs(5);

/// Where the Promptly side stands.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    /// No server has been chosen.
    #[default]
    None,
    /// The first page is on its way.
    Opening,
    Ready,
    /// The server does not answer. It is looked for every few seconds.
    Unreachable,
}

/// What is true now; the settings are what is remembered.
#[derive(Default)]
pub struct Live {
    pub pin: Option<Pin>,
    /// The sign-in provider the server names for single sign-on: asked of the server, never
    /// of a page.
    provider: Option<Pin>,
    /// The last address the side was let go to: the page it is on, or the step of a redirect
    /// it has reached. `Pin::decide` reads it.
    heading: Option<Url>,
    status: Status,
    /// Where "Try again" goes: the page that failed.
    retry: Option<Url>,
    signing_in_at: Option<String>,
    pub unread: u32,
    /// The page has a place for the vault, so its own copy of it is not opened here.
    pub places_vault: bool,
    /// The colours the page wears, as it said. What lies around it follows.
    pub look: Option<serde_json::Value>,
    /// And it is there now, with this much room for the page's menus.
    pub vault: Option<bridge::Room>,
    /// Counts what the page said about it. An answer that took a while is for the last one only.
    pub vault_turn: u64,
}

pub struct Promptly {
    pub settings: Mutex<Settings>,
    pub live: Mutex<Live>,
    /// Opening and closing the side happen one at a time.
    changing: tokio::sync::Mutex<()>,
    watching: AtomicBool,
    notifications: Mutex<Limiter>,
    vault_moves: Mutex<Limiter>,
    settings_shown: Mutex<Limiter>,
    /// This computer's models, lent to the person's account there (see `lend`).
    pub feed: pp_feed::Feed,
    /// The other way round: an agent on another of the person's computers, for the chat beside
    /// the browser's pages.
    pub borrow: pp_feed::Borrow,
    /// The projects of those computers, opened from here.
    pub there: pp_feed::There,
    pub held: there::Held,
    /// The agents of this computer, and that one.
    pub agents: pp_providers::Registry,
}

impl Promptly {
    pub fn new(
        shell_dir: &Path,
        providers: pp_providers::Registry,
        borrow: pp_feed::Borrow,
    ) -> Self {
        let feed = lend::feed(shell_dir, providers.clone());
        let there = shell_dir.join("there");
        Self {
            settings: Mutex::new(settings::load(shell_dir)),
            live: Mutex::default(),
            changing: tokio::sync::Mutex::default(),
            watching: AtomicBool::new(false),
            notifications: Mutex::new(Limiter::new(6, Duration::from_secs(30))),
            vault_moves: Mutex::new(Limiter::new(40, Duration::from_secs(10))),
            settings_shown: Mutex::new(Limiter::new(6, Duration::from_secs(30))),
            there: pp_feed::There::new(&there, lend::computer_name(), feed.clone(), borrow.clone()),
            held: Default::default(),
            feed,
            borrow,
            agents: providers,
        }
    }

    pub fn may_notify(&self) -> bool {
        lock(&self.notifications).allow(Instant::now())
    }

    fn may_place_vault(&self) -> bool {
        lock(&self.vault_moves).allow(Instant::now())
    }

    fn may_open_settings(&self) -> bool {
        lock(&self.settings_shown).allow(Instant::now())
    }
}

/// Ctrl+0 on the server's page, unless the page has a use for it itself, as a drawing has. The
/// engine would only go back to what the size was when the page came.
const SIZE_BACK: &str = r#"addEventListener("keydown", function (e) {
  if (e.defaultPrevented || !e.ctrlKey || e.altKey || e.shiftKey || (e.code !== "Digit0" && e.code !== "Numpad0")) return;
  var tauri = window.__TAURI_INTERNALS__;
  if (!tauri || typeof tauri.invoke !== "function") return;
  e.preventDefault();
  tauri.invoke("desktop_size").catch(function () {});
});"#;

/// A Mac's web view does nothing when a page asks to be printed. So the page goes to an address
/// that is none, which `navigating` takes for the wish it is.
#[cfg(target_os = "macos")]
const PRINT: &str = r#"window.print = function () { location.href = "promptly-print:"; };"#;
const PRINTS: &str = "promptly-print";

/// What the app's page is told (`promptly.state()` and the `pp-shell:promptly` event).
#[derive(Debug, Clone, Serialize)]
pub struct State {
    /// The Promptly side is the one showing.
    pub showing: bool,
    pub status: Status,
    /// The server, without its scheme when that is https.
    pub server: Option<String>,
    /// While the side is on the sign-in provider's site: whose site that is. There is no
    /// address bar to show it.
    pub signing_in_at: Option<String>,
    pub unread: u32,
    /// Projects is turned on. While it is off the app's own page is only its settings.
    pub projects_on: bool,
    /// This computer's models in the person's account there.
    pub lend: pp_feed::Status,
    /// The sides that are in a window of their own.
    pub apart: Vec<&'static str>,
    /// The colours of the page there, as it said (`desktop_look`).
    pub look: Option<serde_json::Value>,
    /// How large each side is shown, in percent.
    pub sizes: Sizes,
    /// The scale of the screen this page is on, without its own size.
    pub scale: Option<f64>,
}

/// Is it the Promptly side that shows in the window with this page of the app's?
pub fn shows(app: &AppHandle, page: &str) -> bool {
    apart::label_of(app, Side::Promptly) == page && showing(app)
}

/// As one of the app's own pages sees it: a side shows only in the window it is in.
pub fn state(app: &AppHandle, page: &str) -> State {
    let shown = shows(app, page);
    let shell = app.state::<Shell>();
    let (server, projects_on, sizes) = {
        let s = lock(&shell.promptly.settings);
        (s.server.clone(), s.projects == Some(true), s.sizes)
    };
    let live = lock(&shell.promptly.live);
    State {
        showing: shown,
        status: live.status,
        server: server.map(|s| s.strip_prefix("https://").map(str::to_owned).unwrap_or(s)),
        signing_in_at: live.signing_in_at.clone(),
        unread: live.unread,
        look: live.look.clone(),
        projects_on,
        lend: shell.promptly.feed.status(),
        apart: apart::out(app).into_iter().map(Side::name).collect(),
        sizes,
        scale: sizes::scale(app, page),
    }
}

/// Was the Promptly side the one that showed in the first window?
pub fn wanted(app: &AppHandle) -> bool {
    lock(&app.state::<Shell>().promptly.settings).showing
}

/// Is it the one that shows in the window it is in?
fn showing(app: &AppHandle) -> bool {
    match apart::is_out(app, Side::Promptly) {
        true => apart::promptly_shown(app),
        false => wanted(app),
    }
}

/// At the start: settles whether Projects is on, for someone who was never asked. While it is
/// off the app opens on Promptly, not on its settings.
pub fn settle(app: &AppHandle, has_projects: bool) {
    let on = {
        let shell = app.state::<Shell>();
        let mut s = lock(&shell.promptly.settings);
        let on = *s.projects.get_or_insert(has_projects);
        s.showing |= !on;
        if let Some(engine) = lock(&shell.engine).as_ref() {
            engine.rest_jobs(!on);
        }
        on
    };
    tracing::info!(on, "Projects");
    save(app);
}

pub fn projects_on(app: &AppHandle) -> bool {
    lock(&app.state::<Shell>().promptly.settings).projects == Some(true)
}

/// The person turns Projects on or off. Off, nothing of it runs by itself or can be opened
/// from another device; the projects themselves stay as they are.
pub fn use_projects(app: &AppHandle, on: bool) {
    {
        let shell = app.state::<Shell>();
        lock(&shell.promptly.settings).projects = Some(on);
        if let Some(engine) = lock(&shell.engine).as_ref() {
            engine.rest_jobs(!on);
        }
        if !on {
            shell.promptly.feed.open_projects(false);
        }
    }
    save(app);
    tray::sides_changed(app);
    if !on {
        let app = app.clone();
        tauri::async_runtime::spawn(async move { apart::close(&app, Side::Projects).await });
    }
    tell(app);
}

/// Tells the app's pages where the Promptly side stands.
pub fn tell(app: &AppHandle) {
    sizes::pages(app);
    for page in apart::pages(app) {
        if let Ok(json) = serde_json::to_string(&state(app, page.label())) {
            let _ = page.eval(init_script::promptly(&json));
        }
    }
}

/// The folder a server's cookies are kept in: letters, digits, dots and dashes only.
/// The chosen server's address and the folder its sign-in is kept in, for the browser's tabs
/// that show one of its apps.
#[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
pub fn at_home(app: &AppHandle) -> Option<(Url, std::path::PathBuf)> {
    let shell = app.state::<Shell>();
    let origin = lock(&shell.promptly.settings).server.clone()?;
    let folder = shell.shell_dir.join(PANE).join(folder_name(&origin));
    Some((origin.parse().ok()?, folder))
}

/// The engine's arguments for the server's own pages. All of them share one profile, and so
/// have to agree on these.
#[cfg(windows)]
pub fn engine_args() -> String {
    // WebView2's own defaults, with its check of dangerous sites left on.
    #[allow(unused_mut)]
    let mut args = String::from("--disable-features=msWebOOUI,msPdfOOUI");
    // To set the test account up. Debug builds only.
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("PP_PANE_DEBUG_PORT")
        .ok()
        .and_then(|p| p.parse::<u16>().ok())
    {
        args.push_str(&format!(
            " --remote-debugging-port={port} --remote-allow-origins=http://127.0.0.1:{port}"
        ));
    }
    args
}

fn folder_name(origin: &str) -> String {
    origin
        .chars()
        .map(|c| match c {
            'a'..='z' | '0'..='9' | '.' | '-' => c,
            _ => '-',
        })
        .collect()
}

pub fn pane(app: &AppHandle) -> Option<Webview> {
    app.get_webview(PANE)
}

pub fn save(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let s = lock(&shell.promptly.settings).clone();
    if let Err(e) = settings::save(&shell.shell_dir, &s) {
        tracing::warn!("could not save the Promptly settings: {e}");
    }
}

/// Runs something on the main thread a moment later, never inside the web view's own callback
/// that asked for it.
fn later(app: &AppHandle, f: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let inner = handle.clone();
        let _ = handle.run_on_main_thread(move || f(&inner));
    });
}

// ---- showing one side or the other ------------------------------------------------------------

/// One of the app's pages wants the Promptly side, or itself, to be seen.
pub fn show_from(app: &AppHandle, page: &str, on: bool) {
    match Side::labelled(page) {
        Some(Side::Promptly) => show_in_own(app, on),
        Some(Side::Browser) if !on => crate::web::hide(app),
        Some(_) if !on => {}
        // From another window than the one it is in.
        Some(_) => {
            show(app, true);
            apart::front(app, Side::Promptly);
        }
        None => {
            show(app, on);
            if on && apart::is_out(app, Side::Promptly) {
                apart::front(app, Side::Promptly);
            }
        }
    }
}

/// In a window of its own there is it, and the app's settings.
fn show_in_own(app: &AppHandle, on: bool) {
    apart::show_promptly(app, on);
    arrange(app);
    take_keys(app, on);
    tell(app);
}

/// The keyboard goes to what is shown.
fn take_keys(app: &AppHandle, on: bool) {
    let seen = |v: &Webview| v.window().is_visible().unwrap_or(false);
    let front = if !on {
        // The app's page where the side is, or was.
        match apart::is_out(app, Side::Promptly) && !apart::promptly_shown(app) {
            true => apart::page_of(app, Side::Promptly),
            false => window::page(app),
        }
    } else if vault_at(app).is_some() {
        crate::web::vault_back(app)
    } else if covers(app) {
        pane(app)
    } else {
        apart::page_of(app, Side::Promptly)
    };
    if let Some(front) = front.filter(seen) {
        let _ = front.set_focus();
    }
}

/// Shows the Promptly side, or the app's own page.
pub fn show(app: &AppHandle, on: bool) {
    if on && apart::is_out(app, Side::Promptly) {
        return show_in_own(app, true);
    }
    if !apart::is_out(app, Side::Browser) {
        crate::web::hide(app);
    }
    let changed = {
        let shell = app.state::<Shell>();
        let mut s = lock(&shell.promptly.settings);
        std::mem::replace(&mut s.showing, on) != on
    };
    if changed {
        save(app);
    }
    arrange(app);
    take_keys(app, on);
    tell(app);
}

/// The strip over the page is this high in that window, in the page's pixels.
pub fn set_strip(app: &AppHandle, window: &str, height: f64) {
    layout::set_strip(window, height);
    arrange(app);
}

/// Is the server's page to be seen now? Otherwise the app's own page says why not.
fn covers(app: &AppHandle) -> bool {
    showing(app) && lock(&app.state::<Shell>().promptly.live).status == Status::Ready
}

/// Puts the server's page where it belongs in the window, or out of sight. Also called when
/// the window changes size.
pub fn arrange(app: &AppHandle) {
    let Some(main) = apart::window_of(app, Side::Promptly) else {
        return;
    };
    if let Some(pane) = pane(app) {
        layout::place(&main, &pane, covers(app));
    }
    // What lies over it goes with it.
    crate::web::rearrange(app);
}

/// Whether the server's page around the vault is dark.
#[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
pub fn vault_dark(app: &AppHandle) -> Option<bool> {
    vault_at(app)?;
    lock(&app.state::<Shell>().promptly.live).vault?.dark()
}

/// Where the vault lies over the server's page now, in the window's own pixels: left, top, width
/// and height. `None`: not there.
pub fn vault_at(app: &AppHandle) -> Option<[i32; 4]> {
    if !covers(app) {
        return None;
    }
    let room = lock(&app.state::<Shell>().promptly.live).vault?;
    let main = apart::window_of(app, Side::Promptly)?;
    let (size, scale) = (main.inner_size().ok()?, main.scale_factor().ok()?);
    let strip = f64::from(layout::strip_pixels(&main, scale));
    let page = (f64::from(size.height) - strip).max(1.0);
    let px = scale * f64::from(sizes::of(app, Side::Promptly)) / 100.0;
    let [left, top, w, h] = room.around(f64::from(size.width), page, px);
    Some([left, top + strip, w, h].map(|n| n.round() as i32))
}

fn set_status(app: &AppHandle, status: Status) {
    let changed = {
        let shell = app.state::<Shell>();
        let mut live = lock(&shell.promptly.live);
        std::mem::replace(&mut live.status, status) != status
    };
    if changed {
        tracing::info!(?status, "Promptly");
    }
    arrange(app);
    tell(app);
}

// ---- choosing the server ------------------------------------------------------------------------

/// Checks what was typed, asks that server whether it is Promptly, and opens it.
pub async fn connect(app: &AppHandle, typed: &str) -> Result<(), String> {
    let origin = address::normalise(typed).map_err(|e| e.to_string())?;
    check(&origin).await.map_err(|e| e.to_string())?;
    let shell = app.state::<Shell>();
    if lock(&shell.promptly.settings).server.as_deref() != Some(&origin) {
        leave(app).await;
        lock(&shell.promptly.settings).server = Some(origin);
        save(app);
    }
    open(app).await?;
    lend::same_server(app).await;
    update::server_changed(app);
    Ok(())
}

/// The first start after the app was downloaded from a Promptly: that one is opened, with nothing
/// to type. Without an answer from it the person is asked as ever.
pub async fn first_start(app: &AppHandle) {
    let beside = std::env::current_exe().ok();
    #[allow(unused_mut)]
    let mut dir = beside.as_deref().and_then(Path::parent).map(Path::to_owned);
    // A test has no installer.
    #[cfg(debug_assertions)]
    if let Some(d) = std::env::var_os("PP_TEST_INSTALLED_IN") {
        dir = Some(d.into());
    }
    let Some(from) = dir.as_deref().and_then(from_setup::take) else {
        return;
    };
    if lock(&app.state::<Shell>().promptly.settings)
        .server
        .is_some()
    {
        return;
    }
    tracing::info!("opening the Promptly this app was downloaded from");
    if let Err(e) = connect(app, &from).await {
        tracing::warn!("the Promptly this app was downloaded from: {e}");
    }
}

/// Leaves the server: its page is closed and its sign-in and stored data are thrown away.
pub async fn disconnect(app: &AppHandle) {
    // First, while its address is still known: the server is told.
    app.state::<Shell>().promptly.feed.disconnect().await;
    leave(app).await;
    save(app);
    set_status(app, Status::None);
    tray::refresh_badge(app);
    update::server_changed(app);
}

async fn leave(app: &AppHandle) {
    there::forget(app);
    crate::web::signed_out(app).await;
    let shell = app.state::<Shell>();
    let _one = shell.promptly.changing.lock().await;
    lock(&shell.promptly.settings).server = None;
    *lock(&shell.promptly.live) = Live::default();
    if let Some(pane) = pane(app) {
        if let Err(e) = pane.clear_all_browsing_data() {
            tracing::warn!("could not clear the sign-in of the server that was left: {e}");
        }
        // The clearing runs in the web view: give it a moment before that goes.
        tokio::time::sleep(Duration::from_millis(400)).await;
        let _ = pane.close();
    }
}

/// Asks a server for one of its small public answers.
async fn ask(url: &str) -> Result<(u16, Vec<u8>), CheckError> {
    let http = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(12))
        .user_agent(concat!("PromptlyDesktop/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| CheckError::Unreachable)?;
    let mut answer = http.get(url).send().await.map_err(|e| {
        // The chain of causes is where a complaint about the certificate is.
        let why = format!("{e:?}").to_lowercase();
        if ["certificate", "cert_", "untrusted"]
            .iter()
            .any(|w| why.contains(w))
        {
            CheckError::NotTrusted
        } else {
            CheckError::Unreachable
        }
    })?;
    let status = answer.status().as_u16();
    let mut body = Vec::new();
    while let Some(chunk) = answer.chunk().await.map_err(|_| CheckError::NotPromptly)? {
        body.extend_from_slice(&chunk);
        if body.len() > address::HEALTH_MAX_BYTES {
            return Err(CheckError::NotPromptly);
        }
    }
    Ok((status, body))
}

async fn check(origin: &str) -> Result<(), CheckError> {
    let (status, body) = ask(&address::health_url(origin)).await?;
    address::is_promptly_health(status, &body)
        .then_some(())
        .ok_or(CheckError::NotPromptly)
}

/// Asks the server which provider its single sign-on uses, and keeps the answer. A server
/// that cannot be asked just now leaves the last answer as it was.
async fn ask_provider(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let Some(origin) = lock(&shell.promptly.settings).server.clone() else {
        return;
    };
    let Ok((status, body)) = ask(&address::sso_status_url(&origin)).await else {
        return;
    };
    let named = address::provider_from_sso_status(status, &body);
    let mut live = lock(&shell.promptly.live);
    // The server may have been changed while it was asked.
    if live.pin.is_some() && live.pin == Pin::new(&origin) {
        live.provider = named.and_then(|n| live.pin.as_ref()?.provider(&n));
    }
}

// ---- the web view -------------------------------------------------------------------------------

/// Opens the chosen server's page, if there is one and it is not open yet. It loads out of
/// sight when the other side is showing, so that its notifications arrive.
pub async fn open(app: &AppHandle) -> Result<(), String> {
    let shell = app.state::<Shell>();
    let _one = shell.promptly.changing.lock().await;
    let Some(origin) = lock(&shell.promptly.settings).server.clone() else {
        return Ok(());
    };
    if pane(app).is_some() {
        return Ok(());
    }
    let (Some(pin), Ok(home)) = (Pin::new(&origin), origin.parse::<Url>()) else {
        return Err("That address cannot be used.".into());
    };
    *lock(&shell.promptly.live) = Live {
        pin: Some(pin.clone()),
        heading: Some(home),
        status: Status::Opening,
        ..Default::default()
    };
    tell(app);
    bridge::allow(app, &origin);
    let profile = shell.shell_dir.join(PANE).join(folder_name(&origin));
    let handle = app.clone();
    // Not on the main thread: WebView2 answers there, and would wait for itself.
    let made = tauri::async_runtime::spawn_blocking(move || add(&handle, pin, profile)).await;
    match made {
        Ok(Ok(())) => {}
        Ok(Err(e)) => {
            tracing::error!("the Promptly side could not be opened: {e}");
            set_status(app, Status::Unreachable);
            return Err(
                "Promptly could not be opened in this window. Quit the app and open it again."
                    .into(),
            );
        }
        Err(_) => return Err("Promptly could not be opened in this window.".into()),
    }
    let asks = app.clone();
    tauri::async_runtime::spawn(async move { ask_provider(&asks).await });
    Ok(())
}

fn add(app: &AppHandle, pin: Pin, profile: std::path::PathBuf) -> tauri::Result<()> {
    let main = apart::window_of(app, Side::Promptly).ok_or(tauri::Error::WindowNotFound)?;
    let (nav_app, nav_pin) = (app.clone(), pin.clone());
    let (new_app, new_pin) = (app.clone(), pin.clone());
    // It starts empty and is sent to the server once the app listens for failed loads: a
    // server that refuses at once would otherwise be missed.
    let blank: Url = "about:blank"
        .parse()
        .map_err(|_| tauri::Error::WindowNotFound)?;
    #[cfg(target_os = "macos")]
    let keeps = profile.clone();
    #[allow(unused_mut)]
    let mut builder = WebviewBuilder::new(PANE, WebviewUrl::External(blank))
        .data_directory(profile)
        .zoom_hotkeys_enabled(cfg!(windows))
        .initialization_script(SIZE_BACK)
        .on_navigation(move |url| navigating(&nav_app, &nav_pin, url))
        // A link that wants a new window never gets one of ours: the server's own pages load
        // in place, the rest of the web goes to the normal browser.
        .on_new_window(move |url, _features| {
            let shell = new_app.state::<Shell>();
            let from = lock(&shell.promptly.live).heading.clone();
            // No provider here on purpose: a new-window link is never a sign-in step.
            match new_pin.decide(&url, from.as_ref(), None) {
                Nav::Stay if matches!(url.scheme(), "http" | "https") => {
                    if from.as_ref().is_some_and(|f| new_pin.is_same_origin(f)) {
                        later(&new_app, move |app| go(app, url));
                    }
                }
                Nav::Outside | Nav::AskSignIn | Nav::SignIn => {
                    let _ = shell.open_outside(&url);
                }
                _ => {}
            }
            NewWindowResponse::Deny
        });
    #[cfg(windows)]
    {
        builder = builder.additional_browser_args(&engine_args());
    }
    #[cfg(target_os = "macos")]
    {
        builder = as_on_a_mac(builder, pin, &keeps);
    }
    // As small as can be until there is something to see.
    let pane = main.add_child(
        builder,
        LogicalPosition::new(0.0, layout::STRIP),
        LogicalSize::new(1.0, 1.0),
    )?;
    layout::place(&main, &pane, false);
    let handle = app.clone();
    crate::web::watch(&pane);
    sizes::follow(app, &pane, false, |_| Some(Side::Promptly));
    sizes::put(&pane, app, |app| sizes::of(app, Side::Promptly));
    layout::watch_loads(&pane, app, |app, ok| {
        later(app, if ok { landed } else { unreachable });
    });
    later(&handle, home);
    Ok(())
}

/// What WebView2 does by itself and a Mac's web view leaves to the app: the sign-in kept apart from
/// that of every other page, downloads, the microphone and camera, and printing.
#[cfg(target_os = "macos")]
fn as_on_a_mac(
    builder: WebviewBuilder<tauri::Wry>,
    pin: Pin,
    keeps: &Path,
) -> WebviewBuilder<tauri::Wry> {
    use tauri::webview::{DownloadEvent, PageLoadEvent, PermissionKind, PermissionResponse};
    // The place of each, which is not said again when it is there.
    let places = Mutex::new(std::collections::HashMap::<Url, std::path::PathBuf>::new());
    let asks = pin.clone();
    builder
        .data_store_identifier(window::store(keeps))
        .initialization_script(PRINT)
        .on_page_load(|pane, load| {
            if matches!(load.event(), PageLoadEvent::Finished) {
                later(pane.app_handle(), landed);
            }
        })
        // The system itself asks the person once whether the app may. A sign-in page never.
        .on_permission_request(move |pane, kind| {
            let own = pane.url().is_ok_and(|at| asks.is_same_origin(&at));
            match kind {
                PermissionKind::Microphone | PermissionKind::Camera if own => {
                    PermissionResponse::Allow
                }
                _ => PermissionResponse::Deny,
            }
        })
        .on_download(move |pane, event| match event {
            // The place is settled already: in Downloads, under a name that is free.
            DownloadEvent::Requested { url, destination } => {
                let own = pane.url().is_ok_and(|at| pin.is_same_origin(&at));
                if own {
                    lock(&places).insert(url, destination.clone());
                }
                own
            }
            DownloadEvent::Finished { url, success, .. } => {
                let place = lock(&places).remove(&url);
                tracing::info!(success, "a download ended");
                match place {
                    Some(place) if success => crate::mac::downloaded(&place),
                    _ => {
                        let app = pane.app_handle().clone();
                        tauri::async_runtime::spawn_blocking(move || {
                            let _ = crate::notify::show(
                                &app,
                                "The download did not finish",
                                "Try it again in Promptly.",
                                crate::notify::Leads::Promptly(None),
                            );
                        });
                    }
                }
                true
            }
            _ => true,
        })
}

fn go(app: &AppHandle, to: Url) {
    if let Some(pane) = pane(app) {
        let _ = pane.navigate(to);
    }
}

/// Its web view is of no use any more (`web/alive.rs`): away with it, and `again` for a new one.
#[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
pub async fn lost(app: &AppHandle, again: bool) {
    let shell = app.state::<Shell>();
    {
        let _one = shell.promptly.changing.lock().await;
        if let Some(pane) = pane(app) {
            let _ = pane.close();
        }
    }
    let made = match again {
        true => open(app).await.is_ok(),
        false => false,
    };
    if !made {
        set_status(app, Status::Unreachable);
    }
    later(app, arrange);
}

/// The system's window for printing Promptly's page, when that is what is to be seen.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn print(app: &AppHandle) {
    if let Some(pane) = pane(app).filter(|_| covers(app)) {
        if let Err(e) = pane.print() {
            tracing::warn!("the page could not be printed: {e}");
        }
    }
}

/// The server's start page.
pub fn home(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let to = lock(&shell.promptly.settings)
        .server
        .as_deref()
        .and_then(|s| s.parse().ok());
    if let Some(to) = to {
        go(app, to);
    }
}

/// Loads the page again; when the server was out of reach, tries it again.
pub fn reload(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if pane(app).is_none() {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = open(&app).await;
            later(&app, arrange);
        });
        return;
    }
    let (status, retry) = {
        let live = lock(&shell.promptly.live);
        (live.status, live.retry.clone())
    };
    match (status, retry) {
        (Status::Unreachable, Some(to)) => go(app, to),
        (Status::Unreachable, None) => home(app),
        _ => {
            if let Some(pane) = pane(app) {
                let _ = pane.reload();
            }
        }
    }
}

/// A page arrived.
fn landed(app: &AppHandle) {
    let Some(at) = pane(app).and_then(|p| p.url().ok()) else {
        return;
    };
    if !matches!(at.scheme(), "http" | "https") {
        return;
    }
    {
        let shell = app.state::<Shell>();
        let mut live = lock(&shell.promptly.live);
        live.signing_in_at = live
            .provider
            .as_ref()
            .filter(|p| p.is_same_origin(&at))
            .map(|p| p.host().to_owned());
        // `heading` is left alone: "finished" for a page that was left behind can arrive
        // after the next load has begun.
    }
    set_status(app, Status::Ready);
}

/// The server (or the sign-in provider) could not be reached or trusted.
fn unreachable(app: &AppHandle) {
    {
        let shell = app.state::<Shell>();
        let mut live = lock(&shell.promptly.live);
        let failed = live.heading.clone();
        // Back to what failed when that was a page of the server's; home otherwise.
        live.retry = failed.filter(|u| {
            live.pin.as_ref().is_some_and(|p| p.is_same_origin(u)) && !u.path().starts_with("/api/")
        });
        live.signing_in_at = None;
    }
    set_status(app, Status::Unreachable);
    look_for_it(app);
}

/// Looks for the server every few seconds while it is out of reach, and goes back by itself
/// when it answers. One loop at a time.
fn look_for_it(app: &AppHandle) {
    let shell = app.state::<Shell>();
    if shell.promptly.watching.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let shell = app.state::<Shell>();
        loop {
            tokio::time::sleep(LOOK_AGAIN).await;
            if lock(&shell.promptly.live).status != Status::Unreachable {
                break;
            }
            let Some(origin) = lock(&shell.promptly.settings).server.clone() else {
                break;
            };
            if check(&origin).await.is_ok() {
                later(&app, reload);
                // The load may fail again, and is then looked for again.
                break;
            }
        }
        shell.promptly.watching.store(false, Ordering::SeqCst);
    });
}

/// The side is about to go somewhere. True lets it.
fn navigating(app: &AppHandle, pin: &Pin, url: &Url) -> bool {
    let shell = app.state::<Shell>();
    if url.scheme() == PRINTS {
        if cfg!(target_os = "macos") {
            later(app, print);
        }
        return false;
    }
    let (from, provider) = {
        let live = lock(&shell.promptly.live);
        (live.heading.clone(), live.provider.clone())
    };
    match pin.decide(url, from.as_ref(), provider.as_ref()) {
        Nav::Stay | Nav::SignIn => {
            if matches!(url.scheme(), "http" | "https") {
                let mut live = lock(&shell.promptly.live);
                // The vault is the app's own here, in the place the page has for it.
                if live.places_vault && pin.is_same_origin(url) {
                    if let Some(path) = vault_page(url) {
                        later(app, move |app| go_to_path(app, Some(path)));
                        return false;
                    }
                }
                live.heading = Some(url.clone());
                // This page goes. The next one says again what it has a place for.
                live.places_vault = false;
                if live.vault.take().is_some() {
                    later(app, arrange);
                }
            }
            true
        }
        Nav::Outside => {
            let _ = shell.open_outside(url);
            false
        }
        // Straight after "start single sign-on", to a site not known as the provider. Held
        // here while the server is asked which provider it uses now; gone on with only if it
        // names this very site.
        Nav::AskSignIn => {
            let (app, target) = (app.clone(), url.clone());
            tauri::async_runtime::spawn(async move {
                ask_provider(&app).await;
                later(&app, move |app| {
                    let shell = app.state::<Shell>();
                    let named = lock(&shell.promptly.live)
                        .provider
                        .as_ref()
                        .is_some_and(|p| p.is_same_origin(&target));
                    if named {
                        // `heading` is still the start address, so this passes as the step
                        // after it.
                        go(app, target);
                    } else {
                        let _ = shell.open_outside(&target);
                    }
                });
            });
            false
        }
        Nav::Refuse => {
            tracing::warn!(scheme = url.scheme(), "refused to take Promptly somewhere");
            false
        }
    }
}

/// The server's page with the vault: where Promptly has the app's instead. Its other pages under
/// that address (a link someone sent, an approval) are the server's as ever.
fn vault_page(url: &Url) -> Option<String> {
    let at = url.fragment().map(|f| format!("#{f}")).unwrap_or_default();
    matches!(url.path(), "/passwords" | "/passwords/").then(|| format!("/vault{at}"))
}

/// A notification from Promptly was clicked: shows that side, at the place it leads to. The
/// path was checked by `bridge::in_app_path`.
pub fn open_path(app: &AppHandle, path: Option<String>) {
    apart::front(app, Side::Promptly);
    go_to_path(app, path);
}

fn go_to_path(app: &AppHandle, path: Option<String>) {
    show(app, true);
    let (Some(path), Some(pane)) = (path, pane(app)) else {
        return;
    };
    let shell = app.state::<Shell>();
    let mut live = lock(&shell.promptly.live);
    let there = pane
        .url()
        .is_ok_and(|at| live.pin.as_ref().is_some_and(|p| p.is_same_origin(&at)));
    match live.status {
        // Never while it is on the sign-in provider's site.
        Status::Ready if there => {
            // The page goes there itself if it knows how (no reload); otherwise a plain load.
            // The path is written in as a JSON string, so it is data there, not script.
            let Ok(quoted) = serde_json::to_string(&path) else {
                return;
            };
            let _ = pane.eval(format!("(function(p){{try{{if(typeof window.__promptlyDesktopOpen==='function'&&window.__promptlyDesktopOpen(p))return}}catch(e){{}}location.assign(p)}})({quoted})"));
        }
        Status::Unreachable => {
            let home = lock(&shell.promptly.settings).server.clone();
            live.retry = home.and_then(|h| format!("{h}{path}").parse().ok());
        }
        _ => {}
    }
}

/// Does the app stay in the tray without a window?
pub fn stays(app: &AppHandle) -> bool {
    // On a Mac an app goes on without a window, until the person quits it.
    if cfg!(target_os = "macos") {
        return true;
    }
    let shell = app.state::<Shell>();
    let jobs = lock(&shell.engine).as_ref().is_some_and(|e| e.has_jobs());
    let server = lock(&shell.promptly.settings).server.is_some();
    server || jobs
}

/// The window's close button. With a Promptly server or a repeat job that is switched on the
/// app keeps running in the tray, so that messages still arrive and the job is done (said
/// once); without either it quits, and this says false.
pub fn close_to_tray(app: &AppHandle) -> bool {
    if !stays(app) {
        return false;
    }
    let shell = app.state::<Shell>();
    // Nobody with a Mac needs to be told.
    let first = !cfg!(target_os = "macos")
        && !std::mem::replace(&mut lock(&shell.promptly.settings).tray_hint_shown, true);
    if let Some(main) = window::main(app) {
        let _ = main.hide();
    }
    if first {
        save(app);
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _ = crate::notify::show(
                &app,
                "Promptly is still running",
                "It is in the tray, so messages still reach you and agents carry on. To close it completely, right-click its icon there and choose Quit.",
                crate::notify::Leads::Nowhere,
            );
        });
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_vault_itself_is_the_app_s_own() {
        let to = |p: &str| vault_page(&format!("https://home.example.org{p}").parse().unwrap());
        assert_eq!(to("/passwords").as_deref(), Some("/vault"));
        assert_eq!(
            to("/passwords/#/security").as_deref(),
            Some("/vault#/security")
        );
        for other in [
            "/passwords/connect?code=AB",
            "/passwords/send/abc",
            "/passwordsx",
            "/",
        ] {
            assert!(to(other).is_none(), "{other}");
        }
    }

    #[test]
    fn a_servers_folder_is_a_plain_name() {
        assert_eq!(
            folder_name("https://home.example.org:8443"),
            "https---home.example.org-8443"
        );
        assert_eq!(folder_name("http://[::1]:80"), "http------1--80");
    }
}
