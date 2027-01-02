//! The web views of the tabs: how one is made, what it may do, and what is followed in it.

use std::sync::atomic::{AtomicU32, Ordering};
#[cfg(windows)]
use std::{sync::Mutex, time::Duration};

#[cfg(windows)]
use base64::Engine as _;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl, WebviewWindowBuilder};
use url::Url;

use super::tabs::Life;
#[cfg(windows)]
use super::{arrange, close_tab, select, tabs};
use super::{change, key, label, open_tab, tell, window, with, Download, Space};
use crate::browser;
#[cfg(windows)]
use crate::state::lock;
use crate::state::Shell;

#[cfg(target_os = "macos")]
#[path = "mac/view.rs"]
mod engine;
#[cfg(target_os = "macos")]
pub use engine::{
    cdp_within, in_the_back, keys, look, looks_only, mute, pause, profile, sounds, stop_trackers,
};
#[cfg(target_os = "macos")]
use engine::{middle_since, watch};

/// As `profile`, for a page of the Passwords extension's own.
pub fn extension(app: &Space, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
    #[cfg(target_os = "macos")]
    return super::mac::extend::page(app, super::passwords::NAME, builder);
    #[cfg(windows)]
    profile(app, builder)
}

/// How the address of a page of an extension begins.
#[cfg(windows)]
pub const EXTENSION: &str = "chrome-extension";
#[cfg(target_os = "macos")]
pub const EXTENSION: &str = "webkit-extension";

/// Pages every tab gets the same browser arguments as: one profile has one browser process.
#[cfg(windows)]
const ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI";

/// What every web view of the browser has in common. They must agree on it: they share one
/// profile, and so one browser process. None takes the keyboard by being made: the person may be
/// typing, or opening one page after another behind this one. `focus` is for what comes to the front.
#[cfg(windows)]
pub fn profile(app: &Space, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
    builder
        .focused(false)
        .data_directory(app.engine_dir())
        .incognito(app.is_private())
        .browser_extensions_enabled(true)
        .general_autofill_enabled(false)
        .additional_browser_args(&args(app))
}

#[cfg(windows)]
#[cfg_attr(not(debug_assertions), allow(unused_variables))]
pub fn args(app: &Space) -> String {
    #[allow(unused_mut)]
    let mut args = String::from(ARGS);
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("PP_WEB_DEBUG_PORT")
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok())
    {
        // Each has an engine of its own, and so a port.
        let port = match app.no() {
            0 => port,
            no if app.is_private() => 20_100 + port % 1000 * 10 + (no % 512) as u16,
            no => 20_000 + port % 1000 * 10 + no as u16,
        };
        args.push_str(&format!(
            " --remote-debugging-port={port} --remote-allow-origins=http://127.0.0.1:{port}"
        ));
    }
    args
}

pub fn may_visit(app: &Space, url: &Url) -> bool {
    url.scheme() == EXTENSION
        || url.scheme() == "blob"
        || browser::may_visit(url, &app.state::<Shell>().own_origins)
}

/// Tells Promptly's page that this window was opened as the app it shows, and not as Promptly:
/// it then leaves its own menus away. What is written is what Promptly itself remembers of a
/// launch (`frontend/src/lib/appLaunch.ts`), and says nothing but how to look.
fn as_its_own_app(origin: &str) -> String {
    format!(
        r#"if (window === top && location.origin === {origin:?}) try {{
  const [, one, two, three] = location.pathname.split("/");
  const own = ["rooms", "mail", "calendar", "notes", "files", "photos", "porch", "maps", "study"];
  const key = own.includes(one) ? one : one !== "app" || !two ? "promptly" : two !== "open" ? "app:" + two : three ? "open:" + three : "promptly";
  sessionStorage.setItem("promptly:launched-app", JSON.stringify({{ key, via: "android" }}));
}} catch {{}}"#
    )
}

/// Is it a page of the person's own Promptly server?
pub fn is_promptly(app: &Space, url: &Url) -> bool {
    // In a private window it is a site like any other: nobody is signed in there.
    !app.is_private()
        && matches!(url.scheme(), "http" | "https")
        && crate::promptly::at_home(app).is_some_and(|(home, _)| home.origin() == url.origin())
}

/// Makes a tab's web view, out of sight.
pub fn add(app: &Space, id: u32, url: Url, scroll: f64) -> tauri::Result<()> {
    let main = window::main(app).ok_or(tauri::Error::WindowNotFound)?;
    let (nav, new) = (app.clone(), app.clone());
    let (titled, loads, saves) = (app.clone(), app.clone(), app.clone());
    // One of the person's own Promptly apps: it is opened with the sign-in of the Promptly side,
    // in that one's profile. It is a page like any other all the same; what the Promptly side
    // may ask of this computer goes by the web view's name, and this one has another.
    let home = is_promptly(app, &url)
        .then(|| crate::promptly::at_home(app))
        .flatten();
    let own = home.is_some();
    let origin = url.origin().ascii_serialization();
    let plain = WebviewBuilder::new(label(id), WebviewUrl::External(url));
    let mut builder = match home {
        #[cfg(windows)]
        Some((_, folder)) => plain
            .focused(false)
            .data_directory(folder)
            .additional_browser_args(&crate::promptly::engine_args()),
        #[cfg(target_os = "macos")]
        Some((_, folder)) => plain
            .focused(false)
            .data_store_identifier(crate::window::store(&folder)),
        None => profile(app, plain),
    }
    .zoom_hotkeys_enabled(cfg!(windows))
    .on_navigation(move |to| {
        // A link to one of the apps opens there too, whatever page it is on.
        if !own && is_promptly(&nav, to) {
            if super::agent::takes(&nav, id, to) {
                return false;
            }
            let (app, to) = (nav.clone(), to.clone());
            tauri::async_runtime::spawn(async move {
                let _ = open_tab(&app, Some(to), true).await;
            });
            return false;
        }
        // A page of this computer is not for a site to open.
        if to.scheme() == "file" {
            let from = with(&nav, |i| i.book.get(id).map(|t| t.url.starts_with("file:")));
            return from == Some(true) && crate::links::is_saved_page(to);
        }
        may_visit(&nav, to)
    })
    .on_new_window(move |url, features| {
        if may_visit(&new, &url) && super::agent::takes(&new, id, &url) {
            return NewWindowResponse::Deny;
        }
        if super::shield::stops(&new, id, &url) {
            return NewWindowResponse::Deny;
        }
        new_window(&new, Some(id), url, features)
    })
    .on_document_title_changed(move |_, title| {
        change(&titled, id, |t| {
            t.title = crate::checks::clamp_text(&title, 200)
        });
    })
    .on_page_load(move |v, p| {
        let started = matches!(p.event(), PageLoadEvent::Started);
        if started && !own {
            super::history::there(&loads, id, p.url());
        }
        super::select::enter(&loads, &v);
        change(&loads, id, |t| {
            t.loading = started;
            if started {
                t.calling = false;
                (t.tongue, t.turned) = (None, None);
            }
        });
        if started {
            super::playing::over(&loads, id);
            super::shield::new_page(&loads, id);
        }
    })
    .on_download(move |_, event| {
        downloaded(&saves, event);
        true
    });
    if own {
        builder = builder.initialization_script(as_its_own_app(&origin));
    }
    if scroll > 0.0 {
        // Back to where it was read to, once the page is long enough for that.
        builder = builder.initialization_script(format!(
            "if (window === top && performance.getEntriesByType('navigation')[0]?.type === 'navigate' && !window.__ppScrolled) {{ Object.defineProperty(window, '__ppScrolled', {{ value: true }}); addEventListener('load', () => {{ if (!scrollY && !location.hash) scrollTo(0, {scroll}); }}, {{ once: true }}); }}"
        ));
    }
    let view = main.add_child(
        builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(1.0, 1.0),
    )?;
    let _ = view.hide();
    watch(app, &view, id, own);
    super::select::follow(app, &view, id);
    // A new web view sets its whole profile to the computer's look.
    if let Some(dark) = with(app, |i| i.dark) {
        look(&view, dark);
    }
    Ok(())
}

pub(super) fn downloaded(app: &Space, event: DownloadEvent<'_>) {
    let name = |p: &std::path::Path| {
        p.file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| "A file".into())
    };
    with(app, |i| match event {
        DownloadEvent::Requested { url, destination } => {
            i.next_download += 1;
            i.downloads.insert(
                0,
                Download {
                    id: i.next_download,
                    name: name(destination),
                    path: destination.clone(),
                    url: url.to_string(),
                    done: None,
                },
            );
            i.downloads.truncate(50);
        }
        DownloadEvent::Finished { url, path, success } => {
            let url = url.to_string();
            if let Some(d) = i
                .downloads
                .iter_mut()
                .find(|d| d.url == url && d.done.is_none())
            {
                d.done = Some(success);
                if let Some(path) = path {
                    d.name = name(&path);
                    d.path = path;
                }
                #[cfg(target_os = "macos")]
                if success {
                    super::mac::save::from_the_web(&d.path);
                    crate::mac::downloaded(&d.path);
                }
            }
        }
        _ => {}
    });
    tell(app);
}

/// A page wants a window. A small one (a sign-in, a payment) is a window of its own that still
/// knows the page it came from; anything else is a new tab.
pub fn new_window(
    app: &Space,
    from: Option<u32>,
    url: Url,
    features: tauri::webview::NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    if !may_visit(app, &url) {
        return NewWindowResponse::Deny;
    }
    // The extension's own prompt asks for a small window too, but its size does not come through.
    let prompt = url.scheme() == EXTENSION && url.path() == "/passkey.html";
    if features.size().is_none() && !prompt && super::peek::asked(app, from) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(e) = super::peek::begin(&app, url).await {
                tracing::warn!("a link could not be looked at: {e}");
            }
        });
        return NewWindowResponse::Deny;
    }
    if features.size().is_none() && !prompt {
        let (app, front) = (app.clone(), !in_the_back(app, from));
        tauri::async_runtime::spawn(async move {
            let _ = open_tab(&app, Some(url), front).await;
        });
        return NewWindowResponse::Deny;
    }
    static MADE: AtomicU32 = AtomicU32::new(1);
    let name = format!(
        "web-popup-{}-{}",
        app.no(),
        MADE.fetch_add(1, Ordering::Relaxed)
    );
    let blank = match "about:blank".parse() {
        Ok(b) => b,
        Err(_) => return NewWindowResponse::Deny,
    };
    let mut builder = WebviewWindowBuilder::new(&**app, &name, WebviewUrl::External(blank))
        .window_features(features);
    if prompt {
        builder = builder.inner_size(420.0, 440.0).center().focused(true);
    }
    let made = builder
        .incognito(app.is_private())
        .browser_extensions_enabled(true)
        .general_autofill_enabled(false)
        .title(url.host_str().unwrap_or("Promptly").to_owned())
        .on_document_title_changed(|w, title| {
            let host = w.url().ok().and_then(|u| u.host_str().map(str::to_owned));
            let _ = w.set_title(&format!(
                "{}: {}",
                host.filter(|_| w.url().is_ok_and(|u| u.scheme() != EXTENSION))
                    .unwrap_or_else(|| "Promptly".into()),
                crate::checks::clamp_text(&title, 80)
            ));
        })
        .build();
    match made {
        Ok(window) => {
            #[cfg(target_os = "macos")]
            engine::follow_popup(app, &window);
            NewWindowResponse::Create { window }
        }
        Err(e) => {
            tracing::warn!("a pop-up could not be opened: {e}");
            NewWindowResponse::Deny
        }
    }
}

/// The page of a tab says with which button it was pressed (`select.js`).
pub fn pressed(app: &Space, id: u32, button: u8) {
    // From here on Windows only counts what comes after this one.
    middle_since();
    with(app, |i| i.pressed = Some((id, button)));
}

/// Whether the middle button went down since this was last asked.
#[cfg(windows)]
fn middle_since() -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_MBUTTON};
    // SAFETY: reads the state of a button. The lowest bit: pressed since it was last asked.
    unsafe { GetAsyncKeyState(VK_MBUTTON.0 as i32) & 1 == 1 }
}

/// Was the link opened with Ctrl or the middle button? Then the tab opens behind this one.
#[cfg(windows)]
pub fn in_the_back(app: &Space, from: Option<u32>) -> bool {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_SHIFT};
    // SAFETY: reads the state of keys: below zero while one is held.
    let (ctrl, shift) = unsafe {
        (
            GetAsyncKeyState(VK_CONTROL.0 as i32) < 0,
            GetAsyncKeyState(VK_SHIFT.0 as i32) < 0,
        )
    };
    // Counts once: a later one can be in a frame, which says nothing.
    let said = with(app, |i| i.pressed.take())
        .filter(|(id, _)| Some(*id) == from)
        .map(|(_, button)| button);
    waits_behind(ctrl, shift, said, middle_since())
}

/// `said`: the last button the page itself told of. `middle`: the middle one went down after
/// that, which is so in a frame of another site, as nothing is heard of those.
fn waits_behind(ctrl: bool, shift: bool, said: Option<u8>, middle: bool) -> bool {
    !shift && (ctrl || middle || said == Some(1))
}

/// Asks the web view's own debugging interface, from inside the app (no port is open).
pub async fn cdp(
    view: &Webview,
    method: &'static str,
    params: serde_json::Value,
) -> Option<serde_json::Value> {
    cdp_within(view, method, params, 12).await
}

/// The same, for what takes longer.
#[cfg(windows)]
pub async fn cdp_within(
    view: &Webview,
    method: &'static str,
    params: serde_json::Value,
    seconds: u64,
) -> Option<serde_json::Value> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::HSTRING;
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    view.with_webview(move |v| {
        let tx = Mutex::new(Some(tx));
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |status, answer: String| {
                if let Some(tx) = lock(&tx).take() {
                    let _ = tx.send(status.is_ok().then_some(answer));
                }
                Ok(())
            },
        ));
        // SAFETY: as in `watch`.
        unsafe {
            if let Ok(core) = v.controller().CoreWebView2() {
                let _ = core.CallDevToolsProtocolMethod(
                    &HSTRING::from(method),
                    &HSTRING::from(params.to_string()),
                    &handler,
                );
            }
        }
    })
    .ok()?;
    let raw = tokio::time::timeout(Duration::from_secs(seconds), rx)
        .await
        .ok()?
        .ok()??;
    serde_json::from_str(&raw).ok()
}

/// Pages that have a light and a dark look use the app's.
pub fn theme(app: &Space) {
    let Some(dark) = with(app, |i| i.dark) else {
        return;
    };
    // One of each profile: the browser's, and Promptly's, which its own apps are open in.
    let ours = with(app, |i| {
        let mut apps = i.book.tabs.iter().filter(|t| t.life != Life::Resting);
        // On a Mac it is not the profile's but each view's own.
        if cfg!(target_os = "macos") {
            return apps.map(|t| label(t.id)).collect();
        }
        apps.find(|t| Url::parse(&t.url).is_ok_and(|u| is_promptly(app, &u)))
            .map(|t| vec![label(t.id)])
            .unwrap_or_default()
    });
    for name in std::iter::once(app.name(super::PANEL)).chain(ours) {
        if let Some(v) = app.get_webview(&name) {
            look(&v, dark);
        }
    }
}

/// The engine's own list of trackers, at its strictest, for the profile this web view is in. It is
/// what a private window has: the ad blocker cannot run there (D166).
#[cfg(windows)]
pub fn stop_trackers(v: &Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::Interface;
    let _ = v.with_webview(move |v| {
        // SAFETY: as in `watch`.
        let set = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile3>())
                .and_then(|p| {
                    p.SetPreferredTrackingPreventionLevel(
                        COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
                    )
                })
        };
        if let Err(e) = set {
            tracing::warn!("trackers are not stopped in a private window: {e}");
        }
    });
}

#[cfg(windows)]
pub fn look(v: &Webview, dark: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::Interface;
    let _ = v.with_webview(move |v| {
        // SAFETY: as in `watch`.
        let set = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| {
                    p.SetPreferredColorScheme(if dark {
                        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_DARK
                    } else {
                        COREWEBVIEW2_PREFERRED_COLOR_SCHEME_LIGHT
                    })
                })
        };
        if let Err(e) = set {
            tracing::warn!("pages do not follow the app's look: {e}");
        }
    });
}

/// Has the page do nothing until it is looked at again (WebView2 wakes it when it is shown).
#[cfg(windows)]
pub fn pause(app: &Space, view: &Webview, id: u32) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::TrySuspendCompletedHandler;
    use windows_core::Interface;
    let app = app.clone();
    let _ = view.with_webview(move |v| {
        // SAFETY: as in `watch`.
        let _ = (|| -> windows_core::Result<()> {
            unsafe {
                let core = v.controller().CoreWebView2()?.cast::<ICoreWebView2_3>()?;
                core.TrySuspend(&TrySuspendCompletedHandler::create(Box::new(
                    move |status, done| {
                        if status.is_ok() && done {
                            with(&app, |i| {
                                let shown = i.visible.contains(&id);
                                if let Some(t) = i.book.get_mut(id).filter(|_| !shown) {
                                    t.life = Life::Paused;
                                }
                            });
                            tell(&app);
                        }
                        Ok(())
                    },
                )))
            }
        })();
    });
}

#[cfg(windows)]
pub fn mute(view: &Webview, on: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows_core::Interface;
    let _ = view.with_webview(move |v| {
        // SAFETY: as in `watch`.
        unsafe {
            if let Ok(core) = v
                .controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_8>())
            {
                let _ = core.SetIsMuted(on);
            }
        }
    });
}

/// Follows what Tauri does not pass on: the address without a load, back and forward, the
/// site's icon, the browser's shortcuts, and a page that closes itself.
#[cfg(windows)]
fn watch(app: &Space, view: &Webview, id: u32, own: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::*;
    use windows_core::{Interface, BOOL, PWSTR};

    let app = app.clone();
    let _ = view.with_webview(move |v| {
        // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
        let set = || -> windows_core::Result<()> {
            unsafe {
                let controller = v.controller();
                let core = controller.CoreWebView2()?;
                let mut token = 0i64;
                if !own {
                    super::history::follow(&app, &core, id)?;
                }
                super::menu::follow(&app, &core, id)?;
                super::zoom::follow(&app, &controller, id)?;
                let at = app.clone();
                core.add_SourceChanged(
                    &SourceChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let mut s = PWSTR::null();
                        core.Source(&mut s)?;
                        let url = super::shield::plain(take_pwstr(s));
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
                        let (mut b, mut f) = (BOOL::default(), BOOL::default());
                        core.CanGoBack(&mut b)?;
                        core.CanGoForward(&mut f)?;
                        change(&at, id, |t| {
                            (t.back, t.forward) = (b.as_bool(), f.as_bool())
                        });
                        Ok(())
                    })),
                    &mut token,
                )?;
                // Whether somebody clicked for a window is not passed on.
                let at = app.clone();
                core.add_NewWindowRequested(
                    &NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let (mut clicked, mut s) = (BOOL::default(), PWSTR::null());
                        args.IsUserInitiated(&mut clicked)?;
                        args.Uri(&mut s)?;
                        super::shield::window_asked(&at, id, take_pwstr(s), clicked.as_bool());
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_WindowCloseRequested(
                    &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                        let at = at.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = close_tab(&at, id).await;
                        });
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.cast::<ICoreWebView2_15>()?.add_FaviconChanged(
                    &FaviconChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let at = at.clone();
                        let core = core.cast::<ICoreWebView2_15>()?;
                        // A site without an icon of its own gets the engine's pale globe, which
                        // is worse than the letter the app draws.
                        let mut from = windows_core::PWSTR::null();
                        core.FaviconUri(&mut from)?;
                        if webview2_com::take_pwstr(from).is_empty() {
                            return Ok(());
                        }
                        core.GetFavicon(
                            COREWEBVIEW2_FAVICON_IMAGE_FORMAT_PNG,
                            &GetFaviconCompletedHandler::create(Box::new(move |_, stream| {
                                let mut bytes = Vec::new();
                                if let Some(stream) = stream {
                                    let mut buf = [0u8; 8192];
                                    loop {
                                        let mut n = 0u32;
                                        let _ = stream.Read(
                                            buf.as_mut_ptr().cast(),
                                            buf.len() as u32,
                                            Some(&mut n),
                                        );
                                        if n == 0 || bytes.len() > 512 * 1024 {
                                            break;
                                        }
                                        bytes.extend_from_slice(&buf[..n as usize]);
                                    }
                                }
                                let icon = (!bytes.is_empty()).then(|| {
                                    format!(
                                        "data:image/png;base64,{}",
                                        base64::engine::general_purpose::STANDARD.encode(&bytes)
                                    )
                                });
                                if let Some(icon) = icon {
                                    super::icon(&at, id, icon);
                                }
                                Ok(())
                            })),
                        )
                    })),
                    &mut token,
                )?;
                // A pinned tab stays on its site: what leads elsewhere opens in a tab of its own.
                // So does one of the Promptly apps, whose profile is not for the rest of the web.
                let at = app.clone();
                core.add_NavigationStarting(
                    &NavigationStartingEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let pin = with(&at, |i| {
                            i.book.get(id).and_then(|t| match &t.home {
                                Some(home) if t.pinned => Some((home.clone(), t.url.clone())),
                                _ => own.then(|| (t.url.clone(), t.url.clone())),
                            })
                        });
                        let Some((home, now)) = pin else {
                            return Ok(());
                        };
                        let mut s = PWSTR::null();
                        args.Uri(&mut s)?;
                        let Ok(to) = Url::parse(&take_pwstr(s)) else {
                            return Ok(());
                        };
                        let (mut clicked, mut posts) = (BOOL::default(), BOOL::default());
                        args.IsUserInitiated(&mut clicked)?;
                        let _ = args
                            .RequestHeaders()
                            .and_then(|h| h.Contains(windows_core::w!("Content-Type"), &mut posts));
                        if tabs::leaves_pin(&home, &now, &to, clicked.as_bool(), posts.as_bool()) {
                            args.SetCancel(true)?;
                            if super::agent::takes(&at, id, &to) {
                                return Ok(());
                            }
                            let (at, front) = (at.clone(), !in_the_back(&at, Some(id)));
                            tauri::async_runtime::spawn(async move {
                                let _ = open_tab(&at, Some(to), front).await;
                            });
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_PermissionRequested(
                    &PermissionRequestedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                        args.PermissionKind(&mut kind)?;
                        let mut asks = windows_core::PWSTR::null();
                        args.Uri(&mut asks)?;
                        if super::sites::refuses(&at, &webview2_com::take_pwstr(asks), kind) {
                            // Not kept as the site's own answer: it is only so while this is off.
                            if let Ok(args) =
                                args.cast::<ICoreWebView2PermissionRequestedEventArgs3>()
                            {
                                args.SetSavesInProfile(false)?;
                            }
                            return args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY);
                        }
                        if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                            || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA
                        {
                            change(&at, id, |t| t.calling = true);
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                core.add_ContainsFullScreenElementChanged(
                    &ContainsFullScreenElementChangedEventHandler::create(Box::new(
                        move |core, _| {
                            let Some(core) = core else { return Ok(()) };
                            let mut on = BOOL::default();
                            core.ContainsFullScreenElement(&mut on)?;
                            let (at, on) = (at.clone(), on.as_bool());
                            // Not in the handler: a window that changes its size asks the page.
                            tauri::async_runtime::spawn(async move {
                                with(&at, |i| i.full = on.then_some(id));
                                if let Some(w) = window::main(&at) {
                                    let _ = w.set_fullscreen(on);
                                }
                                tell(&at);
                                arrange(&at);
                            });
                            Ok(())
                        },
                    )),
                    &mut token,
                )?;
                let at = app.clone();
                core.cast::<ICoreWebView2_8>()?
                    .add_IsDocumentPlayingAudioChanged(
                        &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(
                            move |core, _| {
                                let Some(core) = core else { return Ok(()) };
                                let mut on = BOOL::default();
                                core.cast::<ICoreWebView2_8>()?
                                    .IsDocumentPlayingAudio(&mut on)?;
                                change(&at, id, |t| t.sound = on.as_bool());
                                super::playing::heard(&at, on.as_bool());
                                Ok(())
                            },
                        )),
                        &mut token,
                    )?;
                // The page of a split that is clicked in is the one the address box is about.
                let at = app.clone();
                controller.add_GotFocus(
                    &FocusChangedEventHandler::create(Box::new(move |_, _| {
                        let beside = with(&at, |i| {
                            i.book.active != Some(id) && i.book.shown().contains(&id)
                        });
                        if beside {
                            let at = at.clone();
                            tauri::async_runtime::spawn(async move {
                                let _ = select(&at, id, false).await;
                            });
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                let at = app.clone();
                keys(&at, &controller, Some(id))?;
                // Last: it sees what the others above have stopped.
                super::trouble::follow(&app, &core, id)?;
            }
            Ok(())
        };
        if let Err(e) = set() {
            tracing::warn!("a tab is not followed: {e}");
        }
    });
}

/// The browser's shortcuts, while the keyboard is in this web view. `id`: the tab it is.
#[cfg(windows)]
pub fn keys(
    app: &Space,
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    id: Option<u32>,
) -> windows_core::Result<()> {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    let (at, mut token) = (app.clone(), 0i64);
    // SAFETY: as in `watch`.
    unsafe {
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN {
                    return Ok(());
                }
                let mut vk = 0u32;
                args.VirtualKey(&mut vk)?;
                if vk == 0x1B && super::peek::escape(&at, id) {
                    return args.SetHandled(true);
                }
                if let Some(what) = shortcut(vk).filter(|w| there(&at, w)) {
                    args.SetHandled(true)?;
                    does(&at, id, &what);
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

/// Does what a shortcut says that was pressed in the page of tab `id`.
fn does(app: &Space, id: Option<u32>, what: &str) {
    if ["chat", "history", "clear-data", "profiles", "find"].contains(&what) {
        if let Some(page) = window::page(app) {
            let _ = page.set_focus();
        }
    }
    match what.strip_prefix("vault:") {
        Some(command) => {
            if let Some(id) = id {
                super::bridge::command(app, id, command)
            }
        }
        None => key(app, what),
    }
}

/// A key that means nothing here is the page's own.
fn there(app: &Space, what: &str) -> bool {
    if what.starts_with("profile") {
        return !app.is_private() && super::profiles::on(app);
    }
    !(app.is_private() && (what == "chat" || what == "bookmark" || what.starts_with("vault:")))
}

/// The browser's shortcuts, wherever the keyboard is. The page's side of them is in `keys.ts`.
#[cfg(windows)]
fn shortcut(vk: u32) -> Option<String> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    // SAFETY: reads the state of a key.
    let down = |k: u16| unsafe { GetKeyState(k as i32) } < 0;
    let (ctrl, shift, alt) = (down(VK_CONTROL.0), down(VK_SHIFT.0), down(VK_MENU.0));
    if vk == 0x72 && !ctrl && !alt {
        return Some(if shift { "find-back" } else { "find-on" }.to_owned());
    }
    if !ctrl || alt {
        return None;
    }
    let what = match (vk, shift) {
        (0x54, false) => "new",
        (0x54, true) => "reopen",
        (0x57, false) => "close",
        (0x4C, false) => "address",
        (0x44, false) => "bookmark",
        (0x4A, false) => "downloads",
        (0x46, false) => "find",
        (0x47, false) => "find-on",
        // The keys above the letters, and those at the side.
        (0xBB | 0x6B, _) => "zoom-in",
        (0xBD | 0x6D, _) => "zoom-out",
        (0x30 | 0x60, false) => "zoom-reset",
        (0x48, false) => "history",
        (0x2E, true) => "clear-data",
        (0x45, true) => "chat",
        // The Passwords extension's own, which a web view does not listen for.
        (0x4C, true) => "vault:fill-last",
        (0x59, true) => "vault:open-menu",
        (0x47, true) => "vault:generate",
        (0x4E, true) => "private",
        (0x4D, true) => "profiles",
        (0x31..=0x39, true) => return Some(format!("profile-{}", vk - 0x30)),
        (0x09, false) => "next",
        (0x09, true) => "previous",
        (0x31..=0x39, false) => return Some(format!("tab-{}", vk - 0x30)),
        _ => return None,
    };
    Some(what.to_owned())
}

#[cfg(test)]
mod tests {
    use super::waits_behind;

    #[test]
    fn a_link_pressed_with_the_middle_button_waits_behind() {
        assert!(waits_behind(false, false, Some(1), false));
        assert!(waits_behind(true, false, Some(0), false));
        // In a frame nothing is heard of.
        assert!(waits_behind(false, false, Some(0), true));
        assert!(!waits_behind(false, false, Some(0), false));
        assert!(!waits_behind(false, false, None, false));
        // Shift asks for it in front.
        assert!(!waits_behind(true, true, Some(1), false));
    }
}
