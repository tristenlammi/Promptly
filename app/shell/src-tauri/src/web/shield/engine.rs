//! uBlock Origin Lite in a browser profile, and talking to it. A profile is reached by way of any
//! web view that is in it, so this can be done for each one there is.
//!
//! Its settings are its own. They are read and set as its popup and its settings page do, with the
//! same messages to its worker, from one of its own files opened out of sight (an empty page).

use std::path::Path;
#[cfg(windows)]
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use url::Url;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;
#[cfg(windows)]
use webview2_com::{
    take_pwstr, BrowserExtensionEnableCompletedHandler, BrowserExtensionRemoveCompletedHandler,
    CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    ProfileAddBrowserExtensionCompletedHandler, ProfileGetBrowserExtensionsCompletedHandler,
};
#[cfg(windows)]
use windows_core::{Interface, BOOL, HSTRING, PWSTR};

use super::super::view::{self, cdp_within};
use super::super::{window, Space};
use super::pack;
#[cfg(windows)]
use crate::state::lock;

#[cfg(windows)]
const NAME: &str = "uBlock Origin Lite";
/// How long it may take, in seconds. WebKit makes all of its rules anew for each change to its
/// lists, which is many seconds of work, and a slow Mac does it twice at the first start.
const MOST: u64 = if cfg!(target_os = "macos") { 300 } else { 60 };
/// The web view that talks to it, one in each profile. There only while there is something to say.
const PAGE: &str = "web-shield";

/// How it came to be in the profile.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Loaded {
    pub id: String,
    /// It was not there, or was off: pages from before this are without it.
    pub new: bool,
    /// It was put in just now, and knows nothing of what the person chose.
    pub bare: bool,
}

#[cfg(windows)]
type Answer = Arc<Mutex<Option<tokio::sync::oneshot::Sender<Result<Loaded, String>>>>>;

#[cfg(windows)]
fn say(to: &Answer, what: Result<Loaded, String>) {
    if let Some(to) = lock(to).take() {
        let _ = to.send(what);
    }
}

/// Has the version in `folder` in the profile that `view` is in, on or off, and no other. The
/// engine keeps it from one start of the app to the next, so mostly there is nothing to do.
/// `None`: it is off, and is not there either.
pub async fn load(app: &Space, folder: &Path, on: bool) -> Result<Option<Loaded>, String> {
    // Any web view of the profile will do, and this one is always there.
    #[cfg(windows)]
    return load_at(&app.panel().ok_or("the browser is not open")?, folder, on).await;
    #[cfg(target_os = "macos")]
    {
        use super::super::mac::extend;
        let id = pack::id_in(folder);
        if !on {
            extend::unload(app, &id);
            return Ok(None);
        }
        let new = extend::load(app, folder, &id, &id).await?;
        // What it was told the last time is kept, under this name.
        let bare = false;
        Ok(Some(Loaded { id, new, bare }))
    }
}

/// The same, where a web view is that is in none of the person's profiles.
#[cfg(target_os = "macos")]
pub async fn load_at(view: &Webview, folder: &Path, _: bool) -> Result<Option<Loaded>, String> {
    let id = pack::id_in(folder);
    let new = super::super::mac::extend::load_at(view, folder, &id).await?;
    let bare = false;
    Ok(Some(Loaded { id, new, bare }))
}

/// The same, where a web view is that is in none of the person's profiles.
#[cfg(windows)]
pub async fn load_at(view: &Webview, folder: &Path, on: bool) -> Result<Option<Loaded>, String> {
    let path = pack::written(folder);
    let id = pack::id_of(&path);
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx: Answer = Arc::new(Mutex::new(Some(tx)));
    view.with_webview(move |v| {
        // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
        let asked = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile7>())
                .and_then(|profile| {
                    let (at, tx) = (profile.clone(), tx.clone());
                    profile.GetBrowserExtensions(
                        &ProfileGetBrowserExtensionsCompletedHandler::create(Box::new(
                            move |r, list| {
                                let done = r.and_then(|()| match list {
                                    Some(list) => settle(&at, &list, &id, &path, on, &tx),
                                    None => Err(windows_core::Error::empty()),
                                });
                                if let Err(e) = done {
                                    say(&tx, Err(e.to_string()));
                                }
                                Ok(())
                            },
                        )),
                    )
                })
        };
        if let Err(e) = asked {
            say(&tx, Err(e.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    let loaded = match tokio::time::timeout(Duration::from_secs(60), rx).await {
        Ok(Ok(answer)) => answer?,
        _ => return Err("the engine did not answer".into()),
    };
    Ok(on.then_some(loaded))
}

/// # Safety
/// On the web view's own thread, with what it handed over.
#[cfg(windows)]
unsafe fn settle(
    profile: &ICoreWebView2Profile7,
    list: &ICoreWebView2BrowserExtensionList,
    id: &str,
    path: &str,
    on: bool,
    tx: &Answer,
) -> windows_core::Result<()> {
    let mut n = 0;
    list.Count(&mut n)?;
    let mut ours = None;
    for at in 0..n {
        let one = list.GetValueAtIndex(at)?;
        let (mut this, mut name) = (PWSTR::null(), PWSTR::null());
        one.Id(&mut this)?;
        one.Name(&mut name)?;
        if take_pwstr(this) == id {
            ours = Some(one);
        } else if take_pwstr(name) == NAME {
            // The version before this one.
            one.Remove(&BrowserExtensionRemoveCompletedHandler::create(Box::new(
                |r| {
                    if let Err(e) = r {
                        tracing::warn!("an old version of the ad blocker stays loaded: {e}");
                    }
                    Ok(())
                },
            )))?;
        }
    }
    let there = Loaded {
        id: id.to_owned(),
        new: false,
        bare: false,
    };
    match ours {
        Some(one) => {
            let mut is = BOOL::default();
            one.IsEnabled(&mut is)?;
            if is.as_bool() == on {
                say(tx, Ok(there));
                return Ok(());
            }
            let tx = tx.clone();
            one.Enable(
                on,
                &BrowserExtensionEnableCompletedHandler::create(Box::new(move |r| {
                    let there = Loaded { new: on, ..there };
                    say(&tx, r.map(|()| there).map_err(|e| e.to_string()));
                    Ok(())
                })),
            )
        }
        None if !on => {
            say(tx, Ok(there));
            Ok(())
        }
        None => {
            let tx = tx.clone();
            profile.AddBrowserExtension(
                &HSTRING::from(path),
                &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |r, ext| {
                    let id = r.and_then(|()| {
                        let ext = ext.ok_or_else(windows_core::Error::empty)?;
                        let mut s = PWSTR::null();
                        ext.Id(&mut s)?;
                        Ok(take_pwstr(s))
                    });
                    let made = id.map(|id| Loaded {
                        id,
                        new: true,
                        bare: true,
                    });
                    say(&tx, made.map_err(|e| e.to_string()));
                    Ok(())
                })),
            )
        }
    }
}

// ---- talking to it ---------------------------------------------------------------------------------

/// Runs a script in its page and gives back what it promises. The page is made when it is not
/// there. Callers take turns (`super::Own`).
pub async fn run(app: &Space, id: &str, script: &str) -> Result<Value, String> {
    let v = page(app, id).await?;
    #[cfg(target_os = "macos")]
    return run_long(&v, script).await;
    #[cfg(windows)]
    run_in(&v, script).await
}

/// WebKit gives up on a promise that it is asked for and that takes long. So the page is only told
/// to begin, and asked now and then whether it is done.
#[cfg(target_os = "macos")]
async fn run_long(v: &Webview, script: &str) -> Result<Value, String> {
    let begin = format!(
        "(() => {{ const run = globalThis.promptlyRun = {{}}; \
         run.all = Promise.resolve({script}).then((r) => (run.done = [r]), (e) => (run.failed = String(e))); \
         return true; }})()"
    );
    run_in(v, &begin).await?;
    let until = std::time::Instant::now() + Duration::from_secs(MOST);
    while std::time::Instant::now() < until {
        tokio::time::sleep(Duration::from_millis(150)).await;
        let look = "(({ done, failed }) => ({ done, failed }))(globalThis.promptlyRun ?? { failed: 'its page is another now' })";
        let now = run_in(v, look).await?;
        if let Some(why) = now["failed"].as_str() {
            return Err(why.to_owned());
        }
        if let Some([said]) = now["done"].as_array().map(Vec::as_slice) {
            return Ok(said.clone());
        }
    }
    Err("the ad blocker did not answer".into())
}

async fn run_in(v: &Webview, script: &str) -> Result<Value, String> {
    let most = if cfg!(target_os = "macos") { 20 } else { MOST };
    let said = cdp_within(
        v,
        "Runtime.evaluate",
        json!({ "expression": script, "awaitPromise": true, "returnByValue": true }),
        most,
    )
    .await
    .ok_or("the ad blocker did not answer")?;
    if let Some(why) = said.pointer("/exceptionDetails/exception/description") {
        return Err(why.as_str().unwrap_or("the ad blocker failed").to_owned());
    }
    Ok(said.pointer("/result/value").cloned().unwrap_or_default())
}

async fn page(app: &Space, id: &str) -> Result<Webview, String> {
    let own: Url = format!(
        "{}://{id}/web_accessible_resources/noop.html",
        view::EXTENSION
    )
    .parse()
    .map_err(|_| "no address")?;
    let v = match app.get_webview(&app.name(PAGE)) {
        Some(v) if v.url().is_ok_and(|u| u == own) => return Ok(v),
        // Of another version.
        Some(old) => {
            let _ = old.close();
            tokio::time::sleep(Duration::from_millis(100)).await;
            make(app, own.clone()).await?
        }
        None => make(app, own.clone()).await?,
    };
    for _ in 0..100 {
        let there = cdp_within(
            &v,
            "Runtime.evaluate",
            json!({
                "expression": "document.readyState === 'complete' && !!globalThis.chrome?.runtime?.id && location.href",
                "returnByValue": true,
            }),
            5,
        )
        .await;
        let there = there.and_then(|t| t.pointer("/result/value").cloned());
        if there.as_ref().and_then(Value::as_str) == Some(own.as_str()) {
            return Ok(v);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    close(app);
    Err("the ad blocker's page did not open".into())
}

async fn make(app: &Space, own: Url) -> Result<Webview, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let only = own.clone();
        let new = WebviewBuilder::new(app.name(PAGE), WebviewUrl::External(own));
        #[cfg(windows)]
        let new = view::profile(&app, new);
        #[cfg(target_os = "macos")]
        let new = super::super::mac::extend::page(&app, only.host_str().unwrap_or_default(), new);
        let v = window::main(&app)
            .ok_or("no window")?
            .add_child(
                new
                    // It is this page and never another.
                    .on_navigation(move |u| *u == only),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1.0, 1.0),
            )
            .map_err(|e| e.to_string())?;
        let _ = v.hide();
        Ok(v)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Takes its page away again, and the memory it uses.
pub fn close(app: &Space) {
    if let Some(v) = app.get_webview(&app.name(PAGE)) {
        let _ = v.close();
    }
}

// ---- what was stopped ------------------------------------------------------------------------------

/// Where the things came from that were stopped on a page, one for each. The engine keeps a line
/// for each load that failed, and why; those lines are read when somebody asks, so nothing is
/// done for it while pages load. What frames of other sites did is not among them, nor what was
/// swapped for something harmless: there may have been more.
#[cfg(windows)]
pub async fn stopped(view: &Webview) -> Vec<String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let asked = view.with_webview(move |v| {
        // SAFETY: as in `load`.
        let done = (|| -> windows_core::Result<()> {
            unsafe {
                let core = v.controller().CoreWebView2()?;
                let lines =
                    core.GetDevToolsProtocolEventReceiver(windows_core::w!("Log.entryAdded"))?;
                let seen = Arc::new(Mutex::new(Vec::new()));
                let (hear, tx) = (seen.clone(), Mutex::new(Some(tx)));
                let mut token = 0i64;
                lines.add_DevToolsProtocolEventReceived(
                    &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut text = PWSTR::null();
                        args.ParameterObjectAsJson(&mut text)?;
                        if let Some(from) = blocked(&take_pwstr(text)) {
                            lock(&hear).push(from);
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
                // The lines there are come before the answer to this.
                let nothing = windows_core::w!("{}");
                let at = core.clone();
                core.CallDevToolsProtocolMethod(
                    windows_core::w!("Log.enable"),
                    nothing,
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| {
                        if let Some(tx) = lock(&tx).take() {
                            let _ = tx.send(std::mem::take(&mut *lock(&seen)));
                        }
                        lines.remove_DevToolsProtocolEventReceived(token)?;
                        at.CallDevToolsProtocolMethod(
                            windows_core::w!("Log.disable"),
                            nothing,
                            &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                                |_, _| Ok(()),
                            )),
                        )
                    })),
                )
            }
        })();
        if let Err(e) = done {
            tracing::warn!("what was stopped on a page is not known: {e}");
        }
    });
    if asked.is_err() {
        return Vec::new();
    }
    match tokio::time::timeout(Duration::from_secs(5), rx).await {
        Ok(Ok(list)) => list,
        _ => Vec::new(),
    }
}

/// The host of what a line of the engine's says was stopped by an extension.
#[cfg(windows)]
fn blocked(line: &str) -> Option<String> {
    let line: Value = serde_json::from_str(line).ok()?;
    let entry = &line["entry"];
    let ours = entry["source"] == "network"
        && entry["text"]
            .as_str()
            .is_some_and(|t| t.contains("net::ERR_BLOCKED_BY_CLIENT"));
    let url = Url::parse(entry["url"].as_str().filter(|_| ours)?).ok()?;
    url.host_str().map(str::to_owned)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn only_what_was_stopped_counts() {
        let line = r#"{"entry":{"source":"network","level":"error","text":"Failed to load resource: net::ERR_BLOCKED_BY_CLIENT","timestamp":1,"url":"https://ad.doubleclick.net/x.js?u=1"}}"#;
        assert_eq!(blocked(line).as_deref(), Some("ad.doubleclick.net"));
        assert!(blocked(&line.replace("BLOCKED_BY_CLIENT", "NAME_NOT_RESOLVED")).is_none());
        assert!(blocked(&line.replace("network", "security")).is_none());
        assert!(blocked("no").is_none());
    }
}
