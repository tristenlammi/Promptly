//! THROWAWAY TEST. The third side of the window: a browser for the person, with tabs, the
//! Passwords extension loaded into it, and its bookmarks along the top.
//!
//! Every tab is a web view of its own laid over the app's page, as the Promptly side is
//! (`promptly/layout.rs`). The app's page draws what is around it (tabs, address, bookmarks)
//! and says how much room that takes (`insets`). All tabs share one profile, apart from the
//! app's page, from Promptly's and from the agents' browser window.
//!
//! No capability names these web views, so a page in them can call nothing of the shell's.
//! Windows only: the extension needs WebView2.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine as _;
use serde::{Deserialize, Serialize};
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder};
use tauri::{
    AppHandle, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize, Rect,
    Webview, WebviewUrl, WebviewWindowBuilder,
};
use url::Url;

use crate::state::{lock, Shell};
use crate::{browser, window};

/// The panel beside the page: the extension's own pages (what its toolbar button would open).
const PANEL: &str = "web-panel";
const PANEL_WIDTH: f64 = 360.0;
const STRIP: f64 = 40.0;
/// Pages every tab gets the same browser arguments as: one profile has one browser process.
const ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Tab {
    pub id: u32,
    pub url: String,
    pub title: String,
    #[serde(skip_deserializing)]
    pub icon: Option<String>,
    #[serde(skip_deserializing)]
    pub loading: bool,
    #[serde(skip_deserializing)]
    pub back: bool,
    #[serde(skip_deserializing)]
    pub forward: bool,
    /// Its web view is there. A tab from last time gets one when it is first looked at.
    #[serde(skip)]
    made: bool,
}

#[derive(Debug, Clone, Copy, Default, Deserialize)]
pub struct Insets {
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

#[derive(Default)]
struct Inner {
    started: bool,
    showing: bool,
    panel: bool,
    insets: Insets,
    tabs: Vec<Tab>,
    active: Option<u32>,
    next: u32,
    extension: Option<String>,
    /// The site the panel was opened for.
    panel_site: Option<String>,
    note: Option<String>,
}

#[derive(Default)]
pub struct Web {
    inner: Mutex<Inner>,
    /// Web views are made one at a time.
    making: tokio::sync::Mutex<()>,
}

#[derive(Debug, Clone, Serialize)]
pub struct State {
    pub showing: bool,
    pub panel: bool,
    pub tabs: Vec<Tab>,
    pub active: Option<u32>,
    /// The Passwords extension is loaded.
    pub extension: bool,
    /// The last thing worth saying (a download that ended).
    pub note: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Saved {
    tabs: Vec<Tab>,
    active: Option<u32>,
}

fn with<T>(app: &AppHandle, f: impl FnOnce(&mut Inner) -> T) -> T {
    f(&mut lock(&app.state::<Shell>().web.inner))
}

pub fn state(app: &AppHandle) -> State {
    with(app, |i| State {
        showing: i.showing,
        panel: i.panel,
        tabs: i.tabs.clone(),
        active: i.active,
        extension: i.extension.is_some(),
        note: i.note.clone(),
    })
}

fn label(id: u32) -> String {
    format!("web-tab-{id}")
}

fn dir(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join("web")
}

fn save(app: &AppHandle) {
    let saved = with(app, |i| Saved {
        tabs: i.tabs.clone(),
        active: i.active,
    });
    let _ = std::fs::create_dir_all(dir(app));
    if let Ok(json) = serde_json::to_vec(&saved) {
        let _ = std::fs::write(dir(app).join("tabs.json"), json);
    }
}

/// Tells the app's page where the browser stands.
fn tell(app: &AppHandle) {
    if let (Some(page), Ok(json)) = (window::page(app), serde_json::to_string(&state(app))) {
        let _ = page.eval(format!(
            "window.dispatchEvent(new CustomEvent(\"pp-shell:web\", {{ detail: {json} }}));"
        ));
    }
}

fn key(app: &AppHandle, what: &str) {
    if let Some(page) = window::page(app) {
        let _ = page.eval(format!(
            "window.dispatchEvent(new CustomEvent(\"pp-shell:web-key\", {{ detail: \"{what}\" }}));"
        ));
    }
}

fn change(app: &AppHandle, id: u32, f: impl FnOnce(&mut Tab)) {
    with(app, |i| {
        if let Some(t) = i.tabs.iter_mut().find(|t| t.id == id) {
            f(t);
        }
    });
    save(app);
    tell(app);
}

// ---- where things lie -----------------------------------------------------------------------

/// Puts every web view of the browser where it belongs, or out of sight.
pub fn arrange(app: &AppHandle) {
    let Some(main) = window::main(app) else {
        return;
    };
    let (Ok(size), Ok(scale)) = (main.inner_size(), main.scale_factor()) else {
        return;
    };
    let (showing, panel, insets, tabs, active) = with(app, |i| {
        (i.showing, i.panel, i.insets, i.tabs.clone(), i.active)
    });
    let px = |v: f64| (v * scale).round() as i32;
    let left = px(insets.left);
    let top = px(STRIP + insets.top);
    let right = size.width as i32 - px(insets.right);
    let bottom = size.height as i32 - px(insets.bottom);
    let split = if panel {
        right - px(PANEL_WIDTH)
    } else {
        right
    };
    let place = |view: &Webview, x0: i32, x1: i32| {
        let _ = view.set_bounds(Rect {
            position: PhysicalPosition::new(x0, top).into(),
            size: PhysicalSize::new((x1 - x0).max(1) as u32, (bottom - top).max(1) as u32).into(),
        });
        let _ = view.show();
    };
    for t in &tabs {
        if let Some(view) = app.get_webview(&label(t.id)) {
            if showing && active == Some(t.id) && !t.url.is_empty() {
                place(&view, left, split);
            } else {
                let _ = view.hide();
            }
        }
    }
    if let Some(view) = app.get_webview(PANEL) {
        if showing && panel {
            place(&view, split.max(left), right);
        } else {
            let _ = view.hide();
        }
    }
}

// ---- what the page asks ----------------------------------------------------------------------

/// What was typed in the address box: an address, or words to look for.
fn address(typed: &str) -> Option<Url> {
    let typed = typed.trim();
    if typed.is_empty() {
        return None;
    }
    if let Ok(url) = Url::parse(typed) {
        if matches!(url.scheme(), "http" | "https") && url.host_str().is_some() {
            return Some(url);
        }
    }
    let host = typed.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.split(':').next().unwrap_or("");
    let local = name == "localhost" || name.parse::<std::net::Ipv4Addr>().is_ok();
    if !typed.contains(char::is_whitespace)
        && (local || (name.contains('.') && !name.ends_with('.')))
    {
        let scheme = if local { "http" } else { "https" };
        if let Ok(url) = Url::parse(&format!("{scheme}://{typed}")) {
            return Some(url);
        }
    }
    let mut url = Url::parse("https://www.google.com/search").ok()?;
    url.query_pairs_mut().append_pair("q", typed);
    Some(url)
}

pub async fn run(
    app: &AppHandle,
    op: &str,
    id: Option<u32>,
    text: Option<String>,
    insets: Option<Insets>,
) -> Result<serde_json::Value, String> {
    let which = id.or_else(|| with(app, |i| i.active));
    let view = which.and_then(|id| app.get_webview(&label(id)));
    match op {
        "state" => {}
        "show" => {
            crate::promptly::show(app, false);
            with(app, |i| i.showing = true);
            tell(app);
            start(app).await?;
        }
        "hide" => hide(app),
        "insets" => {
            with(app, |i| i.insets = insets.unwrap_or_default());
            arrange(app);
        }
        "new" => {
            open_tab(app, text.as_deref().and_then(address), true).await?;
        }
        "select" => select(app, which.ok_or("There is no such tab.")?).await?,
        "close" => close_tab(app, which.ok_or("There is no such tab.")?).await?,
        "go" => {
            let (Some(id), Some(url)) = (which, text.as_deref().and_then(address)) else {
                return Ok(serde_json::Value::Null);
            };
            change(app, id, |t| t.url = url.to_string());
            match view {
                Some(v) => {
                    let _ = v.navigate(url);
                }
                None => make(app, id).await?,
            }
            arrange(app);
        }
        "back" | "forward" => {
            if let Some(v) = view {
                let _ = v.eval(format!("history.{op}()"));
            }
        }
        "reload" => {
            if let Some(v) = view {
                let _ = v.reload();
            }
        }
        "stop" => {
            if let Some(v) = view {
                let _ = v.eval("window.stop()");
            }
        }
        "focus" => {
            if let Some(v) = view {
                let _ = v.set_focus();
            }
        }
        "panel" => panel(app, text.as_deref()),
        "bookmarks" => return bookmarks(app).await,
        "bookmark" => return bookmark(app).await,
        _ => return Err("The browser does not know how to do that.".into()),
    }
    serde_json::to_value(state(app)).map_err(|e| e.to_string())
}

/// Another side is shown.
pub fn hide(app: &AppHandle) {
    if with(app, |i| std::mem::replace(&mut i.showing, false)) {
        arrange(app);
        tell(app);
    }
}

/// The extension's page beside the tab. `None` opens and closes it.
fn panel(app: &AppHandle, page: Option<&str>) {
    let (ext, front) = with(app, |i| {
        i.panel = page.is_some() || !i.panel;
        let front = i.tabs.iter().find(|t| Some(t.id) == i.active);
        (
            i.extension.clone().filter(|_| i.panel),
            front.map(|t| t.url.clone()).unwrap_or_default(),
        )
    });
    if let (Some(ext), Some(view)) = (ext, app.get_webview(PANEL)) {
        // Anew each time, as a toolbar popup is: it asks which page is in front when it opens.
        let page = page.unwrap_or("popup.html");
        if let Ok(mut url) = format!("chrome-extension://{ext}/{page}").parse::<Url>() {
            url.query_pairs_mut().append_pair("front", &front);
            let site = Url::parse(&front)
                .ok()
                .and_then(|u| u.host_str().map(str::to_owned));
            with(app, |i| i.panel_site = site);
            let _ = view.navigate(url);
        }
    }
    arrange(app);
    tell(app);
}

/// The first time the side is shown: the extension, then the tabs from last time.
async fn start(app: &AppHandle) -> Result<(), String> {
    let shell = app.state::<Shell>();
    let _one = shell.web.making.lock().await;
    if with(app, |i| std::mem::replace(&mut i.started, true)) {
        arrange(app);
        return Ok(());
    }
    let at = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let blank = WebviewUrl::External("about:blank".parse().map_err(|_| "blank")?);
        let own = at.clone();
        let view = window::main(&at)
            .ok_or("no window")?
            .add_child(
                profile(&at, WebviewBuilder::new(PANEL, blank))
                    .on_new_window(move |url, f| new_window(&own, url, f))
                    .on_document_title_changed(|v, title| {
                        if title == "promptly:close" {
                            let app = v.app_handle();
                            with(app, |i| i.panel = false);
                            arrange(app);
                            tell(app);
                        }
                    }),
                LogicalPosition::new(0.0, STRIP),
                LogicalSize::new(1.0, 1.0),
            )
            .map_err(|e| e.to_string())?;
        let _ = view.hide();
        Ok::<_, String>(())
    })
    .await
    .map_err(|e| e.to_string())??;
    let ext = load_extension(app).await;
    tracing::info!(loaded = ext.is_ok(), "the Passwords extension");
    if let Err(e) = &ext {
        tracing::warn!("the Passwords extension: {e}");
    }
    with(app, |i| i.extension = ext.ok());
    let saved = std::fs::read(dir(app).join("tabs.json"))
        .ok()
        .and_then(|b| serde_json::from_slice::<Saved>(&b).ok());
    let first = with(app, |i| {
        if let Some(s) = saved.filter(|s| !s.tabs.is_empty()) {
            i.next = s.tabs.iter().map(|t| t.id).max().unwrap_or(0);
            i.active = s.active.or(s.tabs.first().map(|t| t.id));
            i.tabs = s.tabs;
        } else {
            i.next = 1;
            i.active = Some(1);
            i.tabs = vec![Tab {
                id: 1,
                title: "New tab".into(),
                ..Default::default()
            }];
        }
        i.active
    });
    if let Some(id) = first {
        make_locked(app, id).await?;
    }
    arrange(app);
    tell(app);
    Ok(())
}

pub async fn open_tab(app: &AppHandle, url: Option<Url>, front: bool) -> Result<u32, String> {
    let id = with(app, |i| {
        i.next += 1;
        let id = i.next;
        let tab = Tab {
            id,
            url: url.as_ref().map(Url::to_string).unwrap_or_default(),
            title: url
                .as_ref()
                .and_then(|u| u.host_str())
                .unwrap_or("New tab")
                .to_owned(),
            ..Default::default()
        };
        // Below the tab it came from.
        let at = i
            .active
            .and_then(|a| i.tabs.iter().position(|t| t.id == a))
            .map_or(i.tabs.len(), |p| p + 1);
        i.tabs.insert(at, tab);
        if front {
            i.active = Some(id);
        }
        id
    });
    save(app);
    tell(app);
    make(app, id).await?;
    arrange(app);
    Ok(id)
}

async fn select(app: &AppHandle, id: u32) -> Result<(), String> {
    with(app, |i| i.active = Some(id));
    save(app);
    tell(app);
    make(app, id).await?;
    arrange(app);
    if with(app, |i| i.panel) {
        panel(app, Some("popup.html"));
    }
    Ok(())
}

async fn close_tab(app: &AppHandle, id: u32) -> Result<(), String> {
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = v.close();
    }
    let next = with(app, |i| {
        let at = i.tabs.iter().position(|t| t.id == id)?;
        i.tabs.remove(at);
        if i.active == Some(id) {
            i.active = i.tabs.get(at).or(i.tabs.last()).map(|t| t.id);
        }
        i.active
    });
    save(app);
    match next {
        Some(next) => select(app, next).await,
        None => open_tab(app, None, true).await.map(|_| ()),
    }
}

// ---- the web views -----------------------------------------------------------------------------

/// What every web view of the browser has in common. They must agree on it: they share one
/// profile, and so one browser process.
fn profile(app: &AppHandle, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
    builder
        .data_directory(dir(app).join("profile"))
        .browser_extensions_enabled(true)
        .general_autofill_enabled(false)
        .additional_browser_args(&args())
}

fn args() -> String {
    #[allow(unused_mut)]
    let mut args = String::from(ARGS);
    #[cfg(debug_assertions)]
    if let Some(port) = std::env::var("PP_WEB_DEBUG_PORT")
        .ok()
        .and_then(|p| p.trim().parse::<u16>().ok())
    {
        args.push_str(&format!(
            " --remote-debugging-port={port} --remote-allow-origins=http://127.0.0.1:{port}"
        ));
    }
    args
}

async fn make(app: &AppHandle, id: u32) -> Result<(), String> {
    let shell = app.state::<Shell>();
    let _one = shell.web.making.lock().await;
    make_locked(app, id).await
}

async fn make_locked(app: &AppHandle, id: u32) -> Result<(), String> {
    let url = with(app, |i| {
        let t = i.tabs.iter_mut().find(|t| t.id == id)?;
        // A new tab is drawn by the app's page until it goes somewhere.
        let url = Url::parse(&t.url).ok()?;
        (!std::mem::replace(&mut t.made, true)).then_some(url)
    });
    let Some(url) = url else { return Ok(()) };
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || add(&app, id, url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| {
            tracing::warn!("a tab could not be opened: {e}");
            "The tab could not be opened.".to_owned()
        })
}

fn may_visit(app: &AppHandle, url: &Url) -> bool {
    url.scheme() == "chrome-extension"
        || url.scheme() == "blob"
        || browser::may_visit(url, &app.state::<Shell>().own_origins)
}

fn add(app: &AppHandle, id: u32, url: Url) -> tauri::Result<()> {
    let main = window::main(app).ok_or(tauri::Error::WindowNotFound)?;
    let (nav, new) = (app.clone(), app.clone());
    let builder = profile(
        app,
        WebviewBuilder::new(label(id), WebviewUrl::External(url)),
    )
    .on_navigation(move |to| may_visit(&nav, to))
    .on_new_window(move |url, features| new_window(&new, url, features))
    .on_document_title_changed(move |v, title| {
        change(v.app_handle(), id, |t| {
            t.title = crate::checks::clamp_text(&title, 200)
        });
    })
    .on_page_load(move |v, p| {
        let started = matches!(p.event(), PageLoadEvent::Started);
        change(v.app_handle(), id, |t| t.loading = started);
        // The panel is about the page in front: another site, another panel.
        let app = v.app_handle();
        let site = p.url().host_str().map(str::to_owned);
        if !started
            && with(app, |i| {
                i.panel && i.active == Some(id) && i.panel_site != site
            })
        {
            panel(app, Some("popup.html"));
        }
    })
    .on_download(|v, event| {
        if let DownloadEvent::Finished { path, success, .. } = event {
            let name = path
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| "The file".into());
            let app = v.app_handle();
            with(app, |i| {
                i.note = Some(if success {
                    format!("{name} is in your Downloads folder")
                } else {
                    format!("{name} was not downloaded")
                })
            });
            tell(app);
        }
        true
    });
    let view = main.add_child(
        builder,
        LogicalPosition::new(0.0, STRIP),
        LogicalSize::new(1.0, 1.0),
    )?;
    let _ = view.hide();
    watch(app, &view, id);
    Ok(())
}

/// A page wants a window. A small one (a sign-in, a payment) is a window of its own that still
/// knows the page it came from; anything else is a new tab.
fn new_window(
    app: &AppHandle,
    url: Url,
    features: tauri::webview::NewWindowFeatures,
) -> NewWindowResponse<tauri::Wry> {
    if !may_visit(app, &url) {
        return NewWindowResponse::Deny;
    }
    // The extension's own prompt asks for a small window too, but its size does not come through.
    let prompt = url.scheme() == "chrome-extension" && url.path() == "/passkey.html";
    if features.size().is_none() && !prompt {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let _ = open_tab(&app, Some(url), true).await;
        });
        return NewWindowResponse::Deny;
    }
    let name = format!(
        "web-popup-{}",
        with(app, |i| {
            i.next += 1;
            i.next
        })
    );
    let blank = match "about:blank".parse() {
        Ok(b) => b,
        Err(_) => return NewWindowResponse::Deny,
    };
    let mut builder = WebviewWindowBuilder::new(app, &name, WebviewUrl::External(blank))
        .window_features(features);
    if prompt {
        builder = builder.inner_size(420.0, 440.0).center().focused(true);
    }
    let made = builder
        .browser_extensions_enabled(true)
        .general_autofill_enabled(false)
        .title(url.host_str().unwrap_or("Promptly").to_owned())
        .on_document_title_changed(|w, title| {
            let host = w.url().ok().and_then(|u| u.host_str().map(str::to_owned));
            let _ = w.set_title(&format!(
                "{}: {}",
                host.filter(|_| w.url().is_ok_and(|u| u.scheme() != "chrome-extension"))
                    .unwrap_or_else(|| "Promptly".into()),
                crate::checks::clamp_text(&title, 80)
            ));
        })
        .build();
    match made {
        Ok(window) => NewWindowResponse::Create { window },
        Err(e) => {
            tracing::warn!("a pop-up could not be opened: {e}");
            NewWindowResponse::Deny
        }
    }
}

/// Follows what Tauri does not pass on: the address without a load, back and forward, the
/// site's icon, the browser's shortcuts, and a page that closes itself.
fn watch(app: &AppHandle, view: &Webview, id: u32) {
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
                let at = app.clone();
                core.add_SourceChanged(
                    &SourceChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let mut s = PWSTR::null();
                        core.Source(&mut s)?;
                        let url = take_pwstr(s);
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
                        core.cast::<ICoreWebView2_15>()?.GetFavicon(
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
                                change(&at, id, |t| t.icon = icon);
                                Ok(())
                            })),
                        )
                    })),
                    &mut token,
                )?;
                let at = app.clone();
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
                        if let Some(what) = shortcut(vk) {
                            args.SetHandled(true)?;
                            key(&at, what);
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
            }
            Ok(())
        };
        if let Err(e) = set() {
            tracing::warn!("a tab is not followed: {e}");
        }
    });
}

fn shortcut(vk: u32) -> Option<&'static str> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    // SAFETY: reads the state of a key.
    let down = |k: u16| unsafe { GetKeyState(k as i32) } < 0;
    let (ctrl, shift, alt) = (down(VK_CONTROL.0), down(VK_SHIFT.0), down(VK_MENU.0));
    if !ctrl || alt {
        return None;
    }
    match (vk, shift) {
        (0x54, false) => Some("new"),
        (0x57, false) => Some("close"),
        (0x4C, false) => Some("address"),
        (0x44, false) => Some("bookmark"),
        (0x09, false) => Some("next"),
        (0x09, true) => Some("previous"),
        _ => None,
    }
}

// ---- the extension -------------------------------------------------------------------------------

/// Where the built extension is: beside the program, or in the source it was built from.
fn extension_dir() -> Option<PathBuf> {
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../passwords/extension/dist/chrome-app");
    let beside = std::env::current_exe()
        .ok()
        .and_then(|e| e.parent().map(|p| p.join("passwords-extension")));
    [beside, Some(source)].into_iter().flatten().find_map(|p| {
        p.join("manifest.json")
            .is_file()
            .then(|| p.canonicalize().ok())?
    })
}

/// Loads the Passwords extension into the browser's profile, and says its id.
async fn load_extension(app: &AppHandle) -> Result<String, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{take_pwstr, ProfileAddBrowserExtensionCompletedHandler};
    use windows_core::{Interface, HSTRING, PWSTR};

    let path = extension_dir().ok_or("it is not built")?;
    // WebView2 does not take the `\\?\` form.
    let path = path
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned();
    let view = app.get_webview(PANEL).ok_or("no web view")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    view.with_webview(move |v| {
        let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
        let done = tx.clone();
        // SAFETY: as in `watch`.
        let asked = (|| -> windows_core::Result<()> {
            unsafe {
                let profile = v
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_13>()?
                    .Profile()?
                    .cast::<ICoreWebView2Profile7>()?;
                let handler =
                    ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |r, ext| {
                        let id = r.and_then(|()| {
                            let ext = ext.ok_or_else(windows_core::Error::empty)?;
                            let mut s = PWSTR::null();
                            ext.Id(&mut s)?;
                            Ok(take_pwstr(s))
                        });
                        if let Some(tx) = lock(&done).take() {
                            let _ = tx.send(id.map_err(|e| e.to_string()));
                        }
                        Ok(())
                    }));
                profile.AddBrowserExtension(&HSTRING::from(path), &handler)
            }
        })();
        let left = if asked.is_err() {
            lock(&tx).take()
        } else {
            None
        };
        if let (Err(e), Some(tx)) = (asked, left) {
            let _ = tx.send(Err(e.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(20), rx).await {
        Ok(Ok(answer)) => answer,
        _ => Err("it did not answer".into()),
    }
}

/// Runs a script in the extension's page beside the tabs and waits for what it promises.
async fn in_extension(app: &AppHandle, script: &str) -> Result<serde_json::Value, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::{w, HSTRING};

    let view = app.get_webview(PANEL).ok_or("no panel")?;
    let ext = with(app, |i| i.extension.clone()).ok_or("The Passwords extension is not loaded.")?;
    if !view.url().is_ok_and(|u| u.scheme() == "chrome-extension") {
        if let Ok(url) = format!("chrome-extension://{ext}/popup.html").parse() {
            let _ = view.navigate(url);
        }
        tokio::time::sleep(Duration::from_millis(900)).await;
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    let params = serde_json::json!({
        "expression": script, "awaitPromise": true, "returnByValue": true, "userGesture": true,
    })
    .to_string();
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
                    w!("Runtime.evaluate"),
                    &HSTRING::from(params),
                    &handler,
                );
            }
        }
    })
    .map_err(|e| e.to_string())?;
    let raw = match tokio::time::timeout(Duration::from_secs(12), rx).await {
        Ok(Ok(Some(raw))) => raw,
        _ => return Err("The Passwords extension did not answer.".into()),
    };
    let v: serde_json::Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    if let Some(why) = v.pointer("/exceptionDetails/exception/description") {
        return Err(why.as_str().unwrap_or("It failed.").to_owned());
    }
    Ok(v.pointer("/result/value").cloned().unwrap_or_default())
}

/// The bookmarks bar, as the browser's profile has it (the extension keeps it as the vault's).
async fn bookmarks(app: &AppHandle) -> Result<serde_json::Value, String> {
    in_extension(
        app,
        "chrome.bookmarks.getTree().then(([t]) => { const slim = (n) => ({ id: n.id, title: n.title, url: n.url, children: n.children && n.children.map(slim) }); return t.children.map(slim); })",
    )
    .await
}

/// Puts the page in front on the bookmarks bar, or takes it off again.
async fn bookmark(app: &AppHandle) -> Result<serde_json::Value, String> {
    let page = with(app, |i| {
        i.tabs
            .iter()
            .find(|t| Some(t.id) == i.active && !t.url.is_empty())
            .map(|t| serde_json::json!({ "url": t.url, "title": t.title }))
    });
    let Some(page) = page else {
        return Ok(serde_json::Value::Null);
    };
    in_extension(
        app,
        &format!(
            "(async (p) => {{ const had = await chrome.bookmarks.search({{ url: p.url }}); if (had.length) {{ for (const b of had) await chrome.bookmarks.remove(b.id); return false; }} const [t] = await chrome.bookmarks.getTree(); await chrome.bookmarks.create({{ parentId: t.children[0].id, title: p.title, url: p.url }}); return true; }})({page})"
        ),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_typed_is_an_address_or_a_search() {
        let go = |s: &str| address(s).map(|u| u.to_string()).unwrap_or_default();
        assert_eq!(go("example.com/a"), "https://example.com/a");
        assert_eq!(go("http://localhost:8093"), "http://localhost:8093/");
        assert_eq!(go("localhost:8093/x"), "http://localhost:8093/x");
        assert_eq!(go("192.168.1.4"), "http://192.168.1.4/");
        assert_eq!(
            go("best pizza"),
            "https://www.google.com/search?q=best+pizza"
        );
        assert_eq!(
            go("javascript:alert(1)"),
            "https://www.google.com/search?q=javascript%3Aalert%281%29"
        );
        assert_eq!(address("  "), None);
    }
}
