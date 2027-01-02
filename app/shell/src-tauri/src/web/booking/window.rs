//! The window in which it is booked. While nobody has to see it, it is out of sight and all the
//! same shown, as far as its pages can tell: WebView2 slows a page down that is hidden, covered
//! or minimised, and some never finish then. So it lies far outside of the screens, cloaked
//! (Windows draws it for nobody), without a place in the taskbar or in Alt+Tab, and never takes
//! the keyboard. It is not owned by the app's own window, so it does not go when that is minimised.
//!
//! When the person wants to see it, it comes to the middle of the screen, with a strip on top.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::window::WindowBuilder;
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect,
    Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent,
};
use url::Url;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;
#[cfg(windows)]
use webview2_com::{
    take_pwstr, BasicAuthenticationRequestedEventHandler, FocusChangedEventHandler,
    HistoryChangedEventHandler, LaunchingExternalUriSchemeEventHandler,
    NavigationCompletedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler,
    ScriptDialogOpeningEventHandler, SourceChangedEventHandler, WindowCloseRequestedEventHandler,
};
#[cfg(windows)]
use windows::Win32::Foundation::HWND;
#[cfg(windows)]
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};
#[cfg(windows)]
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_LBUTTON};
#[cfg(windows)]
use windows::Win32::UI::WindowsAndMessaging::*;
#[cfg(windows)]
use windows_core::{Interface, BOOL, PWSTR};

#[cfg(windows)]
use super::super::trouble::{self, Trouble};
use super::super::{agent, passwords, shield, space, view};
#[cfg(windows)]
use super::steps;
use super::{change, feed, may_open, way, with, Shell, Tab, MOST_TABS};
use crate::apart::{self, Side};
use crate::init_script;

#[cfg(target_os = "macos")]
#[path = "mac.rs"]
mod mac;
#[cfg(target_os = "macos")]
use mac::{follow, put_away};

pub const WINDOW: &str = "booking";
/// The strip on top: the app's own page, and the only one here that may ask the app for anything.
pub const BAR: &str = "booking-bar";
const VIEW: &str = "booking-tab-";
const POPUP: &str = "booking-popup-";
/// How high it is (`booking.css`).
const BAR_HIGH: f64 = 52.0;
const SIZE: LogicalSize<f64> = LogicalSize {
    width: 1180.0,
    height: 880.0,
};
/// Outside of every screen, and not where Windows puts what is minimised.
const AWAY: i32 = -20_000;
/// For how long the page can get the keyboard without a click, once the window has come up.
const COMES_UP: Duration = Duration::from_millis(700);

/// What the engine is started with. It draws and counts time as for a page that is looked at,
/// asks nobody for the number of a name, and connects to nothing but the way out.
#[cfg(windows)]
fn args(port: u16) -> String {
    #[allow(unused_mut)]
    let mut args = format!(
        "--disable-features=msWebOOUI,msPdfOOUI,CalculateNativeWinOcclusion \
         --disable-backgrounding-occluded-windows --disable-renderer-backgrounding \
         --disable-background-timer-throttling \
         --proxy-server=socks5://127.0.0.1:{port} --proxy-bypass-list=<-loopback> \
         --host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE 127.0.0.1\" \
         --webrtc-ip-handling-policy=disable_non_proxied_udp"
    );
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("PP_BOOKING_DEBUG_PORT")
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok())
    {
        args.push_str(&format!(
            " --remote-debugging-port={port} --remote-allow-origins=http://127.0.0.1:{port}"
        ));
    }
    args
}

/// Its cookies and what else the engine keeps, and nothing besides.
pub fn folder(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join("booking")
}

fn label(id: u32) -> String {
    format!("{VIEW}{id}")
}

fn window(app: &AppHandle) -> Option<Window> {
    app.get_window(WINDOW)
}

fn is_seen(app: &AppHandle) -> bool {
    *app.state::<Shell>().web.booking.seen.borrow()
}

/// The person has taken it over.
fn is_held(app: &AppHandle) -> bool {
    *app.state::<Shell>().web.booking.held.borrow()
}

/// The web view of a tab.
pub fn page(app: &AppHandle, id: u32) -> Option<Webview> {
    app.get_webview(&label(id))
}

// ---- in sight and out of it --------------------------------------------------------------------------

#[cfg(windows)]
fn handle(window: &Window) -> Option<HWND> {
    window.hwnd().ok().map(|h| HWND(h.0))
}

/// Changes how Windows takes the window. It looks at that only when it comes up anew.
///
/// # Safety
/// `hwnd` is a window of this process, on the thread it was made on.
#[cfg(windows)]
unsafe fn restyle(hwnd: HWND, away: bool) {
    let _ = ShowWindow(hwnd, SW_HIDE);
    let quiet = (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE).0 as isize;
    let had = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    let new = match away {
        true => (had | quiet) & !(WS_EX_APPWINDOW.0 as isize),
        false => (had & !quiet) | WS_EX_APPWINDOW.0 as isize,
    };
    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new);
    let cloak = BOOL::from(away);
    let set = DwmSetWindowAttribute(
        hwnd,
        DWMWA_CLOAK,
        std::ptr::from_ref(&cloak).cast(),
        size_of::<BOOL>() as u32,
    );
    if let Err(e) = set {
        tracing::warn!("the booking window is only put aside: {e}");
    }
}

/// Out of sight, and at work all the same.
#[cfg(windows)]
fn put_away(window: &Window) {
    let at = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(hwnd) = handle(&at) else { return };
        // SAFETY: a window of this process, on its own thread.
        unsafe {
            restyle(hwnd, true);
            if IsIconic(hwnd).as_bool() || IsZoomed(hwnd).as_bool() {
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            }
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_BOTTOM),
                AWAY,
                AWAY,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW | SWP_FRAMECHANGED,
            );
        }
        let size = SIZE.to_physical::<u32>(at.scale_factor().unwrap_or(1.0));
        let _ = at.set_size(size);
        arrange(at.app_handle());
    });
}

/// In the middle of the screen the person is at.
fn bring_up(window: &Window) {
    let at = window.clone();
    let _ = window.run_on_main_thread(move || {
        let app = at.app_handle();
        let beside = apart::last(app).filter(|w| w.is_visible().unwrap_or(false));
        let screen = beside
            .and_then(|w| w.current_monitor().ok().flatten())
            .or_else(|| at.primary_monitor().ok().flatten());
        let (mut x, mut y, mut w, mut h) = (80, 60, 1180, 880);
        if let Some(m) = screen {
            let (area, scale) = (m.work_area(), m.scale_factor());
            let want = SIZE.to_physical::<i32>(scale);
            let room = area.size;
            w = want.width.min(room.width as i32 - 40).max(400);
            h = want.height.min(room.height as i32 - 40).max(300);
            x = area.position.x + (room.width as i32 - w) / 2;
            y = area.position.y + (room.height as i32 - h) / 2;
        }
        #[cfg(target_os = "macos")]
        mac::come_to(&at, x, y, w, h);
        // SAFETY: as in `put_away`.
        #[cfg(windows)]
        unsafe {
            let Some(hwnd) = handle(&at) else { return };
            restyle(hwnd, false);
            let flags = SWP_SHOWWINDOW | SWP_FRAMECHANGED;
            let _ = SetWindowPos(hwnd, Some(HWND_TOP), x, y, w, h, flags);
        }
        // On a screen with another scale it was given another size on the way.
        let _ = at.set_size(PhysicalSize::new(w as u32, h as u32));
        let _ = at.set_focus();
        arrange(app);
    });
}

/// Shows the person the page: to do there what they are asked to (`theirs`), or to look on.
pub async fn show(app: &AppHandle, why: Option<String>, theirs: bool) {
    let web = &app.state::<Shell>().web;
    let _one = web.booking.making.lock().await;
    if !super::working(app) {
        return;
    }
    let Ok(window) = there(app).await else { return };
    with(app, |n| {
        if theirs && why.is_some() {
            n.why = why;
        }
        n.up = Some(Instant::now());
    });
    web.booking.seen.send_replace(true);
    if theirs {
        take(app);
    }
    bring_up(&window);
    news(app);
}

/// The server hears where the window is, and so does the strip.
fn news(app: &AppHandle) {
    feed(app).hand_window(is_seen(app), is_held(app));
    tell(app);
}

/// From here on it is the person's, and the steps wait for them.
fn take(app: &AppHandle) {
    if app.state::<Shell>().web.booking.held.send_replace(true) {
        return;
    }
    // The page may know who they are from now on.
    with(app, |n| n.about = true);
    set_dialogs(app, true);
    let ids: Vec<u32> = with(app, |n| n.tabs.iter().map(|t| t.id).collect());
    for v in ids.into_iter().filter_map(|id| page(app, id)) {
        // What was covered for who looks on from afar.
        tauri::async_runtime::spawn(async move {
            let _ = agent::evaluate(&v, "globalThis.pp?.cover(false)").await;
        });
    }
}

/// They give it back. The window can stay.
fn give_back(app: &AppHandle) {
    let web = &app.state::<Shell>().web;
    with(app, |n| n.why = None);
    if !web.booking.held.send_replace(false) {
        return;
    }
    set_dialogs(app, false);
    for (name, popup) in app.webview_windows() {
        if name.starts_with(POPUP) {
            let _ = popup.close();
        }
    }
}

/// The page has the keyboard. That is so after a click in it, which takes it over; and by itself
/// when the window comes up, which does not.
fn touched(app: &AppHandle) {
    if !is_seen(app) || is_held(app) {
        return;
    }
    let by_itself = with(app, |n| n.up.is_some_and(|at| at.elapsed() < COMES_UP));
    if by_itself && !pressed_on_page(app) {
        // The next click is to be heard as one.
        if let Some(bar) = app.get_webview(BAR) {
            let _ = bar.set_focus();
        }
        return;
    }
    take(app);
    news(app);
}

fn pressed_on_page(app: &AppHandle) -> bool {
    let Some(window) = window(app) else {
        return false;
    };
    let (Ok(at), Ok(size), Ok(scale), Ok(mouse)) = (
        window.inner_position(),
        window.inner_size(),
        window.scale_factor(),
        app.cursor_position(),
    ) else {
        return false;
    };
    let (x, y) = (mouse.x - f64::from(at.x), mouse.y - f64::from(at.y));
    let over =
        x >= 0.0 && x < f64::from(size.width) && y > BAR_HIGH * scale && y < f64::from(size.height);
    // SAFETY: asks for the state of a mouse button, and nothing else.
    #[cfg(windows)]
    return over && unsafe { GetAsyncKeyState(i32::from(VK_LBUTTON.0)) } != 0;
    // Only a click or a key is heard of there (`mac.rs`).
    #[cfg(target_os = "macos")]
    over
}

/// Out of sight again, and the booking goes on.
pub fn hide(app: &AppHandle) {
    let web = &app.state::<Shell>().web;
    if !web.booking.seen.send_replace(false) {
        return;
    }
    give_back(app);
    if let Some(window) = window(app) {
        put_away(&window);
    }
    news(app);
}

// ---- making it ----------------------------------------------------------------------------------------

/// The window, made when it is not there. In `making`.
async fn there(app: &AppHandle) -> Result<Window, String> {
    if let Some(window) = window(app) {
        return Ok(window);
    }
    let at = app.clone();
    tauri::async_runtime::spawn_blocking(move || make(&at))
        .await
        .map_err(|e| e.to_string())
        .and_then(|made| made.map_err(|e| e.to_string()))
        .map_err(|e| {
            tracing::warn!("the booking window could not be made: {e}");
            "The booking browser could not be opened.".into()
        })
}

fn make(app: &AppHandle) -> tauri::Result<Window> {
    let window = WindowBuilder::new(app, WINDOW)
        .title("Promptly is booking for you")
        .inner_size(SIZE.width, SIZE.height)
        .min_inner_size(560.0, 420.0)
        .position(f64::from(AWAY), f64::from(AWAY))
        .decorations(false)
        .shadow(true)
        .visible(false)
        .focused(false)
        .skip_taskbar(true)
        .build()?;
    // As for the app's first window: the resizing edges of one without a frame.
    let _ = window.set_resizable(true);
    let shell = app.state::<Shell>();
    let own = shell.own_origins.clone();
    let bar = WebviewBuilder::new(BAR, WebviewUrl::App("booking.html".into()))
        .focused(false)
        .initialization_script(init_script::booking(&own))
        .on_navigation({
            let own = own.clone();
            move |url| matches!(crate::nav::decide(url, &own), crate::nav::Nav::Stay)
        })
        .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(windows)]
    let bar = bar
        .data_directory(shell.webview_dir())
        .additional_browser_args(&crate::window::browser_args());
    #[cfg(target_os = "macos")]
    let bar = bar.data_store_identifier(crate::window::store(&shell.webview_dir()));
    window.add_child(
        bar,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(SIZE.width, BAR_HIGH),
    )?;
    put_away(&window);
    let at = app.clone();
    window.on_window_event(move |event| match event {
        // It is only put aside: what is booked goes on.
        WindowEvent::CloseRequested { api, .. } => {
            if !with(&at, |n| n.tabs.is_empty()) || is_seen(&at) {
                api.prevent_close();
                hide(&at);
            }
        }
        WindowEvent::Focused(true) => with(&at, |n| n.up = Some(Instant::now())),
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            let Some(w) = self::window(&at) else { return };
            if w.is_minimized().unwrap_or(false) {
                // Minimised, its pages would stand still. The same is meant by it as by Hide.
                match is_seen(&at) {
                    true => hide(&at),
                    false => put_away(&w),
                }
            } else {
                arrange(&at);
            }
        }
        _ => {}
    });
    Ok(window)
}

/// The strip on top, and the page in front below it, over the others.
fn arrange(app: &AppHandle) {
    let Some(window) = window(app) else { return };
    let (Ok(size), Ok(scale)) = (window.inner_size(), window.scale_factor()) else {
        return;
    };
    if size.width < 50 || size.height < 100 {
        return;
    }
    let bar = (BAR_HIGH * scale).round() as u32;
    let put = |v: &Webview, y: u32, h: u32| {
        let _ = v.set_bounds(Rect {
            position: PhysicalPosition::new(0, y as i32).into(),
            size: PhysicalSize::new(size.width, h).into(),
        });
    };
    if let Some(v) = app.get_webview(BAR) {
        put(&v, 0, bar);
    }
    let (ids, front) = with(app, |n| {
        let ids: Vec<u32> = n.tabs.iter().map(|t| t.id).collect();
        (ids, n.front)
    });
    for id in ids {
        if let Some(v) = app.get_webview(&label(id)) {
            if Some(id) == front {
                put(&v, bar, size.height.saturating_sub(bar));
                let _ = v.show();
            } else {
                let _ = v.hide();
            }
        }
    }
}

/// The web view of a tab, which is in front from now on.
pub fn bring(app: &AppHandle, id: u32) -> Option<Webview> {
    let v = app.get_webview(&label(id))?;
    let other = with(app, |n| n.front.replace(id)) != Some(id);
    if other {
        arrange(app);
        tell(app);
    }
    Some(v)
}

/// Opens a page in a tab of its own.
pub async fn open_tab(app: &AppHandle, url: Url, front: bool) -> Result<u32, String> {
    let port = way(app).await?;
    let web = &app.state::<Shell>().web;
    let _one = web.booking.making.lock().await;
    // It may have ended while this waited.
    if !super::working(app) {
        return Err("This booking has ended.".into());
    }
    let window = there(app).await?;
    let (id, first) = with(app, |n| {
        n.last += 1;
        n.tabs.push(Tab {
            id: n.last,
            url: url.to_string(),
            loading: true,
            // On a Mac the empty page is there at once, and looks as if it were the one asked for.
            going: cfg!(target_os = "macos"),
            ..Tab::default()
        });
        if front || n.front.is_none() {
            n.front = Some(n.last);
        }
        (n.last, n.tabs.len() == 1)
    });
    let made = {
        let (app, url) = (app.clone(), url.clone());
        tauri::async_runtime::spawn_blocking(move || add(&app, &window, id, first, url, port)).await
    };
    let v = match made.map_err(|e| e.to_string()) {
        Ok(Ok(v)) => v,
        Ok(Err(e)) | Err(e) => {
            tracing::warn!("a page to book at could not be opened: {e}");
            with(app, |n| {
                n.tabs.retain(|t| t.id != id);
                n.front = n.tabs.last().map(|t| t.id);
            });
            return Err("The booking browser could not be opened.".into());
        }
    };
    arrange(app);
    if first {
        // Before the first page, which would be without it.
        if let Err(e) = shield::load_beside(&v).await {
            tracing::warn!("no ad blocker while booking: {e}");
        }
        view::stop_trackers(&v);
        v.navigate(url)
            .map_err(|_| "That page could not be opened.")?;
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    }
    tell(app);
    Ok(id)
}

fn add(
    app: &AppHandle,
    window: &Window,
    id: u32,
    first: bool,
    url: Url,
    port: u16,
) -> Result<Webview, String> {
    let begins = match first {
        true => "about:blank".parse().map_err(|_| "blank")?,
        false => url,
    };
    let (nav, new, titled, loads) = (app.clone(), app.clone(), app.clone(), app.clone());
    let builder = WebviewBuilder::new(label(id), WebviewUrl::External(begins))
        .focused(false)
        .general_autofill_enabled(false)
        // It would open a window of Windows' own, which nobody sees.
        .initialization_script("window.print = () => {};")
        .on_navigation(move |to| {
            let goes = goes(&nav, to);
            if goes && to.scheme() != "about" {
                change(&nav, id, |t| t.going = true);
            }
            goes
        })
        .on_new_window(move |url, features| wants_window(&new, id, url, features))
        .on_document_title_changed(move |_, title| {
            change(&titled, id, |t| {
                t.title = crate::checks::clamp_text(&title, 200)
            });
        })
        .on_page_load(move |_, p| {
            let started = matches!(p.event(), PageLoadEvent::Started);
            change(&loads, id, |t| {
                t.loading = started;
                t.going = false;
                if started {
                    t.trouble = None;
                }
            });
        })
        .on_download(|_, event| !matches!(event, DownloadEvent::Requested { .. }));
    #[cfg(windows)]
    let builder = builder
        .data_directory(folder(app))
        .browser_extensions_enabled(true)
        .additional_browser_args(&args(port));
    #[cfg(target_os = "macos")]
    let builder = {
        use super::super::mac::{booking, on_main, Held};
        let at = folder(app);
        let how = on_main(app, move |here| Held::new(booking(&at, port, here)));
        builder.with_webview_configuration(how.ok_or("the engine is not there")?.take())
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let size = size.to_logical::<f64>(scale);
    let v = window
        .add_child(
            builder,
            LogicalPosition::new(0.0, BAR_HIGH),
            LogicalSize::new(size.width, (size.height - BAR_HIGH).max(200.0)),
        )
        .map_err(|e| e.to_string())?;
    view::mute(&v, true);
    follow(app, &v, id);
    Ok(v)
}

/// May a page go there? What an ad blocker puts in the place of a page is its own.
fn goes(app: &AppHandle, to: &Url) -> bool {
    let empty = to.as_str() == "about:blank" || to.as_str() == "about:srcdoc";
    let blocked = to.scheme() == view::EXTENSION && to.path() == "/strictblock.html";
    empty || blocked || to.scheme() == "blob" || may_open(app, to).is_ok()
}

/// A page wants a window. While nobody looks it is a tab of this booking. For the person, a small
/// one (a sign-in with another account) is a window that still knows the page it came from.
fn wants_window(
    app: &AppHandle,
    from: u32,
    url: Url,
    features: tauri::webview::NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    let empty = url.as_str() == "about:blank";
    if !empty && may_open(app, &url).is_err() {
        return NewWindowResponse::Deny;
    }
    if is_held(app) && features.size().is_some() {
        let name = format!(
            "{POPUP}{}",
            with(app, |n| {
                n.last += 1;
                n.last
            })
        );
        let Ok(blank) = "about:blank".parse() else {
            return NewWindowResponse::Deny;
        };
        let nav = app.clone();
        let made = WebviewWindowBuilder::new(app, &name, WebviewUrl::External(blank))
            .window_features(features)
            .general_autofill_enabled(false)
            .title(url.host_str().unwrap_or("Promptly").to_owned())
            .on_navigation(move |to| goes(&nav, to))
            .on_download(|_, event| !matches!(event, DownloadEvent::Requested { .. }))
            .build();
        return match made {
            Ok(window) => {
                #[cfg(target_os = "macos")]
                mac::follow_popup(app, &window);
                NewWindowResponse::Create { window }
            }
            Err(e) => {
                tracing::warn!("a small window could not be opened: {e}");
                NewWindowResponse::Deny
            }
        };
    }
    if !empty && with(app, |n| n.tabs.len()) < MOST_TABS {
        let (app, front) = (app.clone(), is_held(app));
        tauri::async_runtime::spawn(async move {
            if let Ok(id) = open_tab(&app, url, front).await {
                with(&app, |n| {
                    if n.press.as_ref().is_some_and(|p| p.0 == from) {
                        n.opened = Some(id);
                    }
                });
            }
        });
    }
    NewWindowResponse::Deny
}

/// Small windows of a page (`alert`, `confirm`): while nobody is there the app takes them, and
/// for the person they are as they always are.
#[cfg(target_os = "macos")]
fn set_dialogs(_: &AppHandle, _: bool) {}

/// See above.
#[cfg(windows)]
fn set_dialogs(app: &AppHandle, own: bool) {
    let ids: Vec<u32> = with(app, |n| n.tabs.iter().map(|t| t.id).collect());
    for v in ids.into_iter().filter_map(|id| app.get_webview(&label(id))) {
        let _ = v.with_webview(move |v| {
            // SAFETY: plain COM calls on the web view's own thread.
            let _ = unsafe {
                v.controller()
                    .CoreWebView2()
                    .and_then(|core| core.Settings())
                    .and_then(|s| s.SetAreDefaultScriptDialogsEnabled(own))
            };
        });
    }
}

/// What Tauri does not pass on, and what a page is not to do here.
#[cfg(windows)]
fn follow(app: &AppHandle, view: &Webview, id: u32) {
    let app = app.clone();
    let _ = view.with_webview(move |v| {
        let set = || -> windows_core::Result<()> {
            let mut token = 0i64;
            // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
            unsafe {
                let at = app.clone();
                v.controller().add_GotFocus(
                    &FocusChangedEventHandler::create(Box::new(move |_, _| {
                        let at = at.clone();
                        tauri::async_runtime::spawn(async move { touched(&at) });
                        Ok(())
                    })),
                    &mut token,
                )?;
                let core = v.controller().CoreWebView2()?;
                let settings = core.Settings()?;
                settings.SetIsBuiltInErrorPageEnabled(false)?;
                settings.SetIsStatusBarEnabled(false)?;
                settings.SetAreDefaultScriptDialogsEnabled(is_held(&app))?;
                settings
                    .cast::<ICoreWebView2Settings3>()?
                    .SetAreBrowserAcceleratorKeysEnabled(false)?;
                let at = app.clone();
                core.add_SourceChanged(
                    &SourceChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let mut s = PWSTR::null();
                        core.Source(&mut s)?;
                        let url = shield::plain(take_pwstr(s));
                        if url != "about:blank" {
                            change(&at, id, |t| t.url = url);
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_HistoryChanged(
                    &HistoryChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let mut back = BOOL::default();
                        core.CanGoBack(&mut back)?;
                        change(&at, id, |t| t.back = back.as_bool());
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_NavigationCompleted(
                    &NavigationCompletedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut good = BOOL::default();
                        args.IsSuccess(&mut good)?;
                        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                        args.WebErrorStatus(&mut status)?;
                        let mut http = 0;
                        if let Ok(more) = args.cast::<ICoreWebView2NavigationCompletedEventArgs2>()
                        {
                            more.HttpStatusCode(&mut http)?;
                        }
                        // A server can say no with a page of its own, which is there to be read.
                        let stopped = matches!(status.0, 9 | 14);
                        // One that was given up for the next says so when that has begun.
                        if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                            change(&at, id, |t| t.going = false);
                        }
                        if !good.as_bool() && !stopped && http == 0 {
                            change(&at, id, |t| {
                                t.loading = false;
                                t.trouble = trouble::of(status.0, http, &t.url);
                            });
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_WindowCloseRequested(
                    &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                        let at = at.clone();
                        tauri::async_runtime::spawn(async move { close_tab(&at, id).await });
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_ProcessFailed(
                    &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                        args.ProcessFailedKind(&mut kind)?;
                        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                            tracing::warn!("the engine of the booking browser ended by itself");
                            with(&at, |n| n.dead = !n.tabs.is_empty());
                        } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                            change(&at, id, |t| {
                                t.loading = false;
                                t.trouble = Some(Trouble::crashed(&t.url));
                            });
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                // Neither the camera nor where they are, nor notes on the screen.
                core.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                        let Some(args) = args else { return Ok(()) };
                        if let Ok(args) = args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                        {
                            args.SetSavesInProfile(false)?;
                        }
                        args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_ScriptDialogOpening(
                    &ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND::default();
                        args.Kind(&mut kind)?;
                        if kind == COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD {
                            return args.Accept();
                        }
                        let mut words = PWSTR::null();
                        args.Message(&mut words)?;
                        let asks = kind != COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT;
                        // Something to type into is always a no: nobody says what.
                        let yes = steps::page_asks(&at, id, asks, &take_pwstr(words));
                        match yes && kind != COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT {
                            true => args.Accept(),
                            false => Ok(()),
                        }
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.cast::<ICoreWebView2_10>()?
                    .add_BasicAuthenticationRequested(
                        &BasicAuthenticationRequestedEventHandler::create(Box::new(
                            move |_, args| match args {
                                Some(args) if !is_held(&at) => args.SetCancel(true),
                                _ => Ok(()),
                            },
                        )),
                        &mut token,
                    )?;
                // Another program: a phone call, a mail.
                if let Ok(core) = core.cast::<ICoreWebView2_18>() {
                    core.add_LaunchingExternalUriScheme(
                        &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, args| {
                            args.map_or(Ok(()), |args| args.SetCancel(true))
                        })),
                        &mut token,
                    )?;
                }
            }
            Ok(())
        };
        if let Err(e) = set() {
            tracing::warn!("a page that is booked at is not followed: {e}");
        }
    });
}

// ---- closing it --------------------------------------------------------------------------------------

pub async fn close_tab(app: &AppHandle, id: u32) {
    let web = &app.state::<Shell>().web;
    let _one = web.booking.making.lock().await;
    with(app, |n| {
        n.tabs.retain(|t| t.id != id);
        if n.front == Some(id) {
            n.front = n.tabs.last().map(|t| t.id);
        }
    });
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = v.close();
    }
    arrange(app);
    tell(app);
}

/// Its engine has ended: the web views are of no use any more, and the window stays.
pub async fn drop_all(app: &AppHandle) {
    let ids: Vec<u32> = with(app, |n| n.tabs.iter().map(|t| t.id).collect());
    for id in ids {
        close_tab(app, id).await;
    }
}

/// All of it. In `making`.
pub async fn close(app: &AppHandle) {
    let Some(window) = window(app) else { return };
    with(app, |n| n.tabs.clear());
    for (name, v) in app.webviews() {
        if name.starts_with(VIEW) || name.starts_with(POPUP) {
            let _ = v.close();
        }
    }
    let _ = window.destroy();
    #[cfg(target_os = "macos")]
    super::super::mac::booked(app);
    for _ in 0..40 {
        if app.get_window(WINDOW).is_none() {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(25)).await;
    }
}

// ---- the strip ---------------------------------------------------------------------------------------

/// What the strip shows. All of it stays on this computer.
fn state(app: &AppHandle) -> Value {
    with(app, |n| {
        let front = n.front.and_then(|id| n.tab(id));
        let url = front.and_then(|t| Url::parse(&t.url).ok());
        let several = n.tabs.len() > 1;
        json!({
            "host": url.as_ref().and_then(Url::host_str).unwrap_or(""),
            "safe": url.as_ref().is_some_and(|u| u.scheme() == "https"),
            "title": front.map_or("", |t| t.title.as_str()),
            "loading": front.is_some_and(|t| t.loading),
            "back": front.is_some_and(|t| t.back),
            "why": n.why,
            "held": is_held(app),
            "vault": n.waits_for_vault,
            "tabs": n.tabs.iter().filter(|_| several).map(|t| json!({
                "id": t.id, "title": t.title, "front": Some(t.id) == n.front,
            })).collect::<Vec<_>>(),
        })
    })
}

pub fn tell(app: &AppHandle) {
    if !is_seen(app) {
        return;
    }
    if let Some(bar) = app.get_webview(BAR) {
        let _ = bar.eval(init_script::booking_is(&state(app).to_string()));
    }
}

/// One of its buttons.
pub async fn asked(app: &AppHandle, op: &str, args: &Value) -> Result<Value, String> {
    let front = with(app, |n| n.front).and_then(|id| app.get_webview(&label(id)));
    let window = window(app).ok_or("The window is closed.")?;
    match op {
        "state" => return Ok(state(app)),
        // These are for who has it. The steps have a place in the pages otherwise.
        "back" | "reload" | "tab" if !is_held(app) => {}
        "take" => {
            take(app);
            news(app);
        }
        // And it goes on in sight. It counts as "Done" too, when that was waited for.
        "go" => {
            with(app, |n| n.waits_for_vault = false);
            give_back(app);
            news(app);
            feed(app).hand_done();
        }
        "done" => {
            with(app, |n| n.waits_for_vault = false);
            hide(app);
            feed(app).hand_done();
        }
        "hide" => hide(app),
        "back" => {
            if let Some(v) = front {
                let _ = v.eval("history.back()");
            }
        }
        "reload" => {
            if let Some(v) = front {
                let _ = v.eval("location.reload()");
            }
        }
        "tab" => {
            let id = args["id"].as_u64().and_then(|n| u32::try_from(n).ok());
            if let Some(v) = id.and_then(|id| bring(app, id)) {
                let _ = v.set_focus();
            }
        }
        "vault" => {
            // The person's own browser, where Passwords is.
            apart::front(app, Side::Browser);
            passwords::show(&space::front(app), "vault", None);
        }
        "drag" => {
            let _ = window.start_dragging();
        }
        "grow" => {
            let _ = match window.is_maximized().unwrap_or(false) {
                true => window.unmaximize(),
                false => window.maximize(),
            };
        }
        _ => return Err("The app does not know that.".into()),
    }
    Ok(Value::Null)
}

#[cfg(all(test, windows))]
mod tests {
    use super::args;

    #[test]
    fn nothing_leaves_but_through_the_way_out() {
        let args = args(4321);
        assert!(args.contains("--proxy-server=socks5://127.0.0.1:4321 "));
        // Without this the engine goes past it for addresses of this computer.
        assert!(args.contains("--proxy-bypass-list=<-loopback> "));
        assert!(args.contains("--host-resolver-rules=\"MAP * ~NOTFOUND , EXCLUDE 127.0.0.1\""));
        assert!(args.contains("disable_non_proxied_udp"));
        // Given twice, only the last list would count.
        assert_eq!(args.matches("--disable-features").count(), 1);
    }
}
