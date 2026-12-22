//! The app's browser: a window of its own for the web, which the person uses like any
//! browser and which their agents may be allowed to use too (open a page, read it, click,
//! type, take a picture of it).
//!
//! It is apart from the app's own page in every way that matters:
//! - it keeps its own cookies and sign-ins, in a folder of its own, shared with neither the
//!   app's page nor the person's everyday browser;
//! - no capability names it, so nothing a page does there can call the shell's commands, and
//!   the script that hands the engine's address to the app's page is never added to it;
//! - it goes only to `http`/`https` addresses, never to the app's own page, opens no further
//!   windows (a link that wants one is followed in place) and downloads nothing.
//!
//! What an agent asks is done by a small script (`browser_driver.js`) that is in every page
//! before the page's own; the page gets no way to reach back. The script refuses to type
//! into a password field: signing in is the person's to do, in the window.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use url::Url;

use crate::checks;
use crate::state::{lock, Shell};

pub const BROWSER: &str = "browser";
const DRIVER: &str = include_str!("browser_driver.js");
/// How long a page has to load before it is read as it is.
const LOAD_WAIT: Duration = Duration::from_secs(25);
/// How long the page has to answer one request.
const EVAL_WAIT: Duration = Duration::from_secs(10);

/// What the shell remembers about its browser window.
#[derive(Default)]
pub struct Browser {
    /// A page is on its way (between "started" and "finished").
    loading: AtomicBool,
    /// One request at a time: a second waits for the first.
    busy: tokio::sync::Mutex<()>,
}

/// What `browser.state()` answers.
#[derive(Debug, Serialize)]
pub struct BrowserState {
    pub open: bool,
    pub url: Option<String>,
    pub title: Option<String>,
}

/// The title of the window: the site first, so it is plain whose page this is.
pub fn window_title(url: Option<&Url>, page_title: &str) -> String {
    let host = url.and_then(|u| u.host_str()).unwrap_or("");
    let page = checks::clamp_text(page_title, 80);
    match (host.is_empty(), page.is_empty()) {
        (true, true) => "Browser · Promptly Projects".to_owned(),
        (false, true) => format!("{host} · Promptly Projects browser"),
        (true, false) => format!("{page} · Promptly Projects browser"),
        (false, false) => format!("{host}: {page} · Promptly Projects browser"),
    }
}

/// May the browser window go to `url`? Web addresses only, and never the app's own page.
pub fn may_visit(url: &Url, own: &[String]) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    checks::is_web(url) && !crate::nav::is_own(url, own)
}

fn window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(BROWSER)
}

/// Closes the browser window, if there is one (the app is closing).
pub fn close(app: &AppHandle) {
    if let Some(w) = window(app) {
        let _ = w.destroy();
    }
}

/// The window, opened at `url` if there is none yet; otherwise sent there.
fn open_at(app: &AppHandle, url: Url) -> Result<WebviewWindow, String> {
    let shell = app.state::<Shell>();
    shell.browser.loading.store(true, Ordering::SeqCst);
    if let Some(w) = window(app) {
        w.navigate(url)
            .map_err(|_| "The browser could not go to that address.".to_owned())?;
        if !w.is_visible().unwrap_or(true) {
            let _ = w.show();
        }
        if w.is_minimized().unwrap_or(false) {
            let _ = w.unminimize();
        }
        return Ok(w);
    }
    let own_nav = shell.own_origins.clone();
    let new_app = app.clone();
    let own_new = shell.own_origins.clone();
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, BROWSER, WebviewUrl::External(url.clone()))
        .title(window_title(Some(&url), ""))
        .inner_size(1180.0, 820.0)
        .min_inner_size(420.0, 320.0)
        .data_directory(shell.browser_dir())
        .initialization_script(DRIVER)
        // The person may be typing in the app when an agent opens a page.
        .focused(false)
        .on_navigation(move |to| {
            let ok = may_visit(to, &own_nav);
            if !ok {
                tracing::warn!(scheme = to.scheme(), "the browser refused to go somewhere");
            }
            ok
        })
        // A link that wants a window of its own is followed in this one.
        .on_new_window(move |to, _features| {
            if may_visit(&to, &own_new) {
                let app = new_app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(w) = window(&app) {
                        let _ = w.navigate(to);
                    }
                });
            }
            NewWindowResponse::Deny
        })
        // Nothing is downloaded: a file from the web is not the app's to fetch.
        .on_download(|_webview, event| !matches!(event, DownloadEvent::Requested { .. }))
        .on_page_load(|w, payload| {
            let loading = matches!(payload.event(), PageLoadEvent::Started);
            w.app_handle()
                .state::<Shell>()
                .browser
                .loading
                .store(loading, Ordering::SeqCst);
            if loading {
                let _ = w.set_title(&window_title(Some(payload.url()), ""));
            }
        })
        .on_document_title_changed(|w, title| {
            let _ = w.set_title(&window_title(w.url().ok().as_ref(), &title));
        });
    #[cfg(windows)]
    {
        // WebView2's own defaults, with its check of dangerous sites left on.
        builder = builder.additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI");
    }
    builder.build().map_err(|e| {
        tracing::warn!("the browser window could not be opened: {e}");
        "The browser window could not be opened.".to_owned()
    })
}

async fn until_loaded(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let end = tokio::time::Instant::now() + LOAD_WAIT;
    // A navigation takes a moment to say it has started.
    tokio::time::sleep(Duration::from_millis(350)).await;
    while shell.browser.loading.load(Ordering::SeqCst) && tokio::time::Instant::now() < end {
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
}

/// Runs a script in the page and hands back what its last expression came to, as JSON.
async fn eval(w: &WebviewWindow, js: String) -> Result<String, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<String>();
    let tx = Mutex::new(Some(tx));
    w.eval_with_callback(js, move |answer| {
        if let Some(tx) = lock(&tx).take() {
            let _ = tx.send(answer);
        }
    })
    .map_err(|_| "The browser window is not there any more.".to_owned())?;
    match tokio::time::timeout(EVAL_WAIT, rx).await {
        Ok(Ok(answer)) => Ok(answer),
        _ => Err("The page did not answer in time.".to_owned()),
    }
}

/// The script for one request: the driver, then the call. Both arguments are written as JSON.
pub fn request_script(op: &str, args: &serde_json::Value) -> String {
    let op = serde_json::to_string(op).unwrap_or_else(|_| "\"\"".into());
    format!("{DRIVER}\nwindow.__ppBrowser.run({op}, {args});")
}

/// What the driver answered: `Ok` with its text, `Err` with why it could not. `None` when
/// the answer is not the driver's (the page is not one a script can run in, or is still
/// being replaced by the next one).
pub fn read_answer(raw: &str) -> Option<Result<String, String>> {
    let inner: String = serde_json::from_str(raw).ok()?;
    let answer: serde_json::Value = serde_json::from_str(&inner).ok()?;
    let text = answer.get("text")?.as_str()?.to_owned();
    Some(if answer.get("ok")?.as_bool()? {
        Ok(text)
    } else {
        Err(text)
    })
}

async fn run(w: &WebviewWindow, op: &str, args: &serde_json::Value) -> Result<String, String> {
    let raw = eval(w, request_script(op, args)).await?;
    read_answer(&raw).unwrap_or_else(|| {
        Err("This page cannot be read or used by the app's tools (it may be a file or an error page, or still loading).".to_owned())
    })
}

/// What the page holds, asked a few times while it settles.
async fn snapshot(w: &WebviewWindow) -> Result<String, String> {
    let mut last = Err("The page could not be read.".to_owned());
    for _ in 0..4 {
        last = run(w, "snapshot", &serde_json::Value::Null).await;
        if last.is_ok() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    last
}

/// Goes to an address and says what the page holds.
pub async fn open(app: &AppHandle, raw: &str) -> Result<String, String> {
    let url = checks::external_url(raw).ok_or_else(|| {
        "Only web addresses can be opened in the browser: http:// or https://, with no user name or password in them.".to_owned()
    })?;
    let shell = app.state::<Shell>();
    if !may_visit(&url, &shell.own_origins) {
        return Err("That is the app's own page, which the browser does not open.".into());
    }
    let _one = shell.browser.busy.lock().await;
    let w = open_at(app, url)?;
    until_loaded(app).await;
    snapshot(&w).await
}

/// Does one thing in the page that is open: "snapshot", "click", "type", "back" or
/// "screenshot".
pub async fn drive(
    app: &AppHandle,
    op: &str,
    target: Option<String>,
    text: Option<String>,
    submit: bool,
) -> Result<String, String> {
    let shell = app.state::<Shell>();
    let _one = shell.browser.busy.lock().await;
    let Some(w) = window(app) else {
        return Err(
            "Nothing is open in the browser yet. Use browser_open with an address first.".into(),
        );
    };
    match op {
        "snapshot" => snapshot(&w).await,
        "screenshot" => screenshot(&w).await,
        "click" | "type" | "back" => {
            let args = serde_json::json!({
                "target": target.unwrap_or_default(),
                "text": text.unwrap_or_default(),
                "submit": submit,
            });
            let did = run(&w, op, &args).await?;
            // What was done may have sent the page somewhere else.
            until_loaded(app).await;
            let now = snapshot(&w)
                .await
                .unwrap_or_else(|why| format!("(The page could not be read afterwards: {why})"));
            Ok(format!("{did}\n\n{now}"))
        }
        _ => Err("The browser does not know how to do that.".into()),
    }
}

pub fn state(app: &AppHandle) -> BrowserState {
    match window(app) {
        Some(w) => BrowserState {
            open: true,
            url: w.url().ok().map(|u| u.to_string()),
            title: w.title().ok(),
        },
        None => BrowserState {
            open: false,
            url: None,
            title: None,
        },
    }
}

/// Brings the browser window forward. False when there is none.
pub fn show(app: &AppHandle) -> bool {
    match window(app) {
        Some(w) => {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            true
        }
        None => false,
    }
}

/// A picture of the page as it is on screen, as a `data:image/jpeg;base64,…` address.
#[cfg(windows)]
async fn screenshot(w: &WebviewWindow) -> Result<String, String> {
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::{w, HSTRING};

    const FAILED: &str =
        "A picture of the page could not be taken. Use browser_snapshot to read it.";
    if w.is_minimized().unwrap_or(false) {
        return Err("The browser window is minimised, so there is nothing to take a picture of. Use browser_snapshot to read the page.".into());
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
    let failed = tx.clone();
    w.with_webview(move |webview| {
        let asked = (|| -> windows_core::Result<()> {
            // SAFETY: on the main thread, where the web view lives; the handler is kept
            // alive by the web view until it has been called.
            unsafe {
                let core = webview.controller().CoreWebView2()?;
                let done = tx.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, answer: String| {
                        if let Some(tx) = lock(&done).take() {
                            let _ = tx.send(status.is_ok().then_some(answer));
                        }
                        Ok(())
                    },
                ));
                let params = HSTRING::from(r#"{"format":"jpeg","quality":72}"#);
                core.CallDevToolsProtocolMethod(w!("Page.captureScreenshot"), &params, &handler)
            }
        })();
        if asked.is_err() {
            if let Some(tx) = lock(&failed).take() {
                let _ = tx.send(None);
            }
        }
    })
    .map_err(|_| FAILED.to_owned())?;
    let answer = match tokio::time::timeout(EVAL_WAIT, rx).await {
        Ok(Ok(Some(answer))) => answer,
        _ => return Err(FAILED.into()),
    };
    let data = serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(str::to_owned))
        .filter(|d| !d.is_empty())
        .ok_or_else(|| FAILED.to_owned())?;
    Ok(format!("data:image/jpeg;base64,{data}"))
}

#[cfg(not(windows))]
async fn screenshot(_w: &WebviewWindow) -> Result<String, String> {
    Err("Pictures of the page are not available on this system yet. Use browser_snapshot to read it.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn only_the_web_and_never_the_apps_own_page() {
        let own = vec!["http://tauri.localhost".to_owned()];
        assert!(may_visit(&u("https://example.com/a"), &own));
        assert!(may_visit(&u("http://localhost:5173/"), &own));
        assert!(may_visit(&u("about:blank"), &own));
        for bad in [
            "file:///C:/Windows/win.ini",
            "tauri://localhost/",
            "http://tauri.localhost/index.html",
            "javascript:alert(1)",
            "data:text/html,hi",
            "ms-settings:privacy",
            "https://user:pw@example.com/",
        ] {
            assert!(!may_visit(&u(bad), &own), "{bad} let through");
        }
    }

    #[test]
    fn the_title_names_the_site_first() {
        assert_eq!(
            window_title(Some(&u("https://example.com/x")), "Welcome"),
            "example.com: Welcome · Promptly Projects browser"
        );
        assert_eq!(
            window_title(Some(&u("https://example.com/x")), ""),
            "example.com · Promptly Projects browser"
        );
        assert_eq!(window_title(None, ""), "Browser · Promptly Projects");
        // A page cannot write a title that runs on or holds control characters.
        let long = window_title(Some(&u("https://e.com/")), &"a\n".repeat(300));
        assert!(long.chars().count() < 140 && !long.contains('\n'));
    }

    #[test]
    fn a_request_is_written_as_json_and_its_answer_read_back() {
        let s = request_script(
            "click",
            &serde_json::json!({"target": "\"); alert(1); (\""}),
        );
        assert!(s.ends_with(r#"window.__ppBrowser.run("click", {"target":"\"); alert(1); (\""});"#));
        let raw = serde_json::to_string(r#"{"ok":true,"text":"Page: x"}"#).unwrap();
        assert_eq!(read_answer(&raw), Some(Ok("Page: x".into())));
        let raw = serde_json::to_string(r#"{"ok":false,"text":"Nothing matches."}"#).unwrap();
        assert_eq!(read_answer(&raw), Some(Err("Nothing matches.".into())));
        assert_eq!(read_answer("null"), None);
        assert_eq!(read_answer("\"not json\""), None);
    }
}
