//! What the Passwords extension asks of the app. A web view gives an extension no tabs, no windows
//! of its own and no Windows Hello, so those come from here, by way of one hidden page of the
//! extension's (`bridge.ts`). Only that page's web view is listened to, and it can go to no other page.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::WebviewBuilder;
use tauri::{LogicalPosition, LogicalSize, WebviewUrl};
use url::Url;

use super::{
    arrange, cdp, close_tab, open_tab, passwords, session, tell, view, window, with, Space,
};
use crate::hello::{ConsentGate, HelloError, HelloStore, RealGate, RealProtector};

pub const BRIDGE: &str = "web-bridge";
/// What the page calls to speak to the app.
const BINDING: &str = "toPromptly";
/// What the system says it is asked for.
const ENABLES: &str = match cfg!(target_os = "macos") {
    // After "Promptly is trying to".
    true => "unlock your passwords with Touch ID",
    false => "Unlock your passwords with Windows Hello",
};
const UNLOCKS: &str = match cfg!(target_os = "macos") {
    true => "unlock your passwords",
    false => "Unlock your passwords",
};
/// So that what is kept for this can be opened for nothing else.
const PURPOSE: &str = "promptly-browser/hello/v1";

/// Opens the page, and keeps it for as long as the app runs.
pub async fn start(app: &Space) -> Result<(), String> {
    let Some(ext) = with(app, |i| i.extension.clone()) else {
        return Ok(());
    };
    let page = format!("{}://{ext}/bridge.html", view::EXTENSION);
    let at = app.clone();
    let (own, url) = (page.clone(), page.clone());
    tauri::async_runtime::spawn_blocking(move || {
        let blank = WebviewUrl::External("about:blank".parse().map_err(|_| "blank")?);
        let v = window::main(&at)
            .ok_or("no window")?
            .add_child(
                view::extension(&at, WebviewBuilder::new(at.name(BRIDGE), blank))
                    // It is this page and never another.
                    .on_navigation(move |u| u.as_str() == own || u.as_str() == "about:blank"),
                LogicalPosition::new(0.0, 0.0),
                LogicalSize::new(1.0, 1.0),
            )
            .map_err(|e| e.to_string())?;
        let _ = v.hide();
        listen(&at, &v);
        v.navigate(url.parse().map_err(|_| "address")?)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    super::view::theme(app);
    connect(app, &page).await?;
    with(app, |i| i.linked = true);
    let at = tauri::AppHandle::clone(app);
    tracing::info!("the Passwords extension reaches the app");
    session::watch(move || {
        for space in super::space::all(&at) {
            say(&space, json!({ "t": "pcLocked" }));
        }
    });
    Ok(())
}

/// Has the page's `toPromptly` come here.
#[cfg(target_os = "macos")]
fn listen(app: &Space, v: &tauri::Webview) {
    let app = app.clone();
    super::mac::native(v, move |v, here| {
        super::mac::tools::hear(v, here, None, BINDING, false, move |said| {
            if let Ok(m) = serde_json::from_str(&said.said) {
                heard(&app, m);
            }
        });
    });
}

/// Has the page's `toPromptly` come here. By DevTools: WebView2 does not pass on what an
/// extension's page posts.
#[cfg(windows)]
fn listen(app: &Space, v: &tauri::Webview) {
    use webview2_com::{take_pwstr, DevToolsProtocolEventReceivedEventHandler};
    let app = app.clone();
    let _ = v.with_webview(move |v| {
        let mut token = 0i64;
        // SAFETY: called on the web view's own thread, with handlers it keeps.
        let done = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|core| {
                    core.GetDevToolsProtocolEventReceiver(windows_core::w!("Runtime.bindingCalled"))
                })
                .and_then(|calls| {
                    calls.add_DevToolsProtocolEventReceived(
                        &DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                            move |_, args| {
                                let Some(args) = args else { return Ok(()) };
                                let mut text = windows_core::PWSTR::null();
                                args.ParameterObjectAsJson(&mut text)?;
                                if let Some(m) = called(&take_pwstr(text)) {
                                    heard(&app, m);
                                }
                                Ok(())
                            },
                        )),
                        &mut token,
                    )
                })
        };
        if let Err(e) = done {
            tracing::warn!("the Passwords extension is not heard: {e}");
        }
    });
}

/// What the page said, out of what DevTools says of a call.
#[cfg_attr(not(windows), allow(dead_code))]
fn called(event: &str) -> Option<Value> {
    let event: Value = serde_json::from_str(event).ok()?;
    if event["name"] != BINDING {
        return None;
    }
    serde_json::from_str(event["payload"].as_str()?).ok()
}

/// Once the page is there: gives it the way to speak, and says so.
async fn connect(app: &Space, page: &str) -> Result<(), String> {
    let v = app.bridge().ok_or("no web view")?;
    for _ in 0..40 {
        let there = evaluate(&v, "location.href + (window.fromPromptly ? \"\" : \"?\")").await;
        if there.as_ref().and_then(Value::as_str) == Some(page) {
            cdp(&v, "Runtime.enable", json!({})).await;
            cdp(&v, "Runtime.addBinding", json!({ "name": BINDING })).await;
            evaluate(&v, "window.fromPromptly({ here: true })").await;
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Err("its page did not open".into())
}

async fn evaluate(v: &tauri::Webview, script: &str) -> Option<Value> {
    let r = cdp(
        v,
        "Runtime.evaluate",
        json!({ "expression": script, "returnByValue": true }),
    )
    .await?;
    r.pointer("/result/value").cloned()
}

#[cfg(windows)]
/// Runs a script of the app's own in the page, and waits for what it promises. `None`: there is no
/// such page, or it went wrong.
pub async fn run(app: &Space, script: String) -> Option<Value> {
    let v = app.bridge()?;
    let ask = json!({ "expression": script, "returnByValue": true, "awaitPromise": true });
    let r = view::cdp_within(&v, "Runtime.evaluate", ask, 60).await?;
    if r.get("exceptionDetails").is_some() {
        return None;
    }
    r.pointer("/result/value").cloned()
}

fn post(app: &Space, m: Value) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(v) = app.bridge() {
            evaluate(&v, &format!("window.fromPromptly({m})")).await;
        }
    });
}

/// Tells the extension something.
pub fn say(app: &Space, m: Value) {
    post(app, json!({ "tell": m }));
}

/// One of the extension's shortcuts was pressed in a tab.
pub fn command(app: &Space, id: u32, what: &str) {
    if let Some(url) = with(app, |i| i.book.get(id).map(|t| t.url.clone())) {
        say(
            app,
            json!({ "t": "appCommand", "command": what, "url": url }),
        );
    }
}

fn heard(app: &Space, m: Value) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let n = m["pp"].as_u64().unwrap_or(0);
        let r = match answer(&app, &m["m"]).await {
            Ok(r) => json!({ "ok": true, "r": r }),
            Err(e) => json!({ "ok": false, "error": e }),
        };
        if n > 0 {
            post(&app, json!({ "pp": n, "r": r }));
        }
    });
}

async fn answer(app: &Space, m: &Value) -> Result<Value, String> {
    let text = |k: &str| m[k].as_str().unwrap_or_default();
    match text("t") {
        "app:server" => {
            let server =
                crate::promptly::at_home(app).map(|(u, _)| u.origin().ascii_serialization());
            // Who is signed in there, when it can say: the vault here is one person's.
            let who = super::keep::ask(app, "whoami", &json!({})).await.ok();
            let computer = super::sync::computer();
            return Ok(json!({
                "server": server, "user": who.map(|w| w["id"].clone()), "computer": computer,
            }));
        }
        // The person is signed in to Promptly in this app, and this is the app's own vault:
        // the page there lets it in, with nobody to ask.
        "app:approve" => {
            super::keep::ask(app, "vault-connect", &json!({ "code": text("code") })).await?;
        }
        "app:open" => {
            let url = Url::parse(text("url")).map_err(|_| "That is no address.")?;
            let own = with(app, |i| i.extension.clone());
            match url.scheme() {
                "http" | "https" => return Ok(json!(open_tab(app, Some(url), true).await?)),
                view::EXTENSION
                    if url.host_str() == own.as_deref() && url.path() == "/vault.html" =>
                {
                    let at = url.fragment().map(|f| format!("#{f}"));
                    passwords::show(app, "vault", at.as_deref());
                }
                _ => return Err("That cannot be opened.".into()),
            }
        }
        "app:panel" => {
            if let Some(id) = m["close"].as_u64() {
                close_tab(app, id as u32).await?;
            }
            match (text("what"), m["keep"].as_bool() == Some(true)) {
                (w @ ("site" | "vault"), true) => passwords::again(app, w),
                ("site", false) => passwords::show(app, "site", Some("page=1")),
                ("vault", false) => passwords::show(app, "vault", None),
                _ => passwords::close(app),
            }
        }
        "app:passkey" => {
            let id = text("id");
            let fine = id.len() <= 64
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b));
            if !fine || !in_sight(app, text("origin")) {
                return Ok(json!(false));
            }
            passwords::show(app, "passkey", Some(&format!("id={id}")));
            with(app, |i| i.asking = Some(id.to_owned()));
            return Ok(json!(true));
        }
        "app:passkey-done" => {
            let mine = with(app, |i| {
                let mine = i.asking.as_deref() == Some(text("id"));
                if mine {
                    i.asking = None;
                }
                mine && i.panel.as_deref() == Some("passkey")
            });
            if mine {
                passwords::close(app);
            }
        }
        "app:size" => {
            with(app, |i| {
                i.panel_height = m["h"].as_f64().map(|h| h.clamp(160.0, 640.0))
            });
            tell(app);
            arrange(app);
        }
        "app:badge" => {
            let (url, badge) = (text("url").to_owned(), text("text").to_owned());
            with(app, |i| {
                // Only what a tab shows; the rest is of pages that are gone.
                let open: Vec<&str> = i.book.tabs.iter().map(|t| t.url.as_str()).collect();
                i.badges.retain(|u, _| open.contains(&u.as_str()));
                if badge.is_empty() || badge.len() > 4 {
                    i.badges.remove(&url);
                } else {
                    i.badges.insert(url, badge);
                }
            });
            tell(app);
        }
        "app:locked" => {
            let on = m["on"].as_bool() != Some(false);
            with(app, |i| {
                i.unlocked = !on;
                if on {
                    i.badges.clear();
                }
            });
            tell(app);
            if !on {
                super::booking::unlocked(app);
            }
        }
        "app:hello" => return hello(app, m).await,
        "app:kin" => return Ok(super::kin::ask(app, m["from"].as_u64()).await),
        "app:kin-here" => super::kin::answered(app, m),
        "app:kin-news" => super::kin::news(app, &m["news"]).await,
        "app:tabs-key" | "app:tabs" | "app:tab-came" => return super::sync::heard(app, m).await,
        _ => return Err("The app does not know that.".into()),
    }
    Ok(Value::Null)
}

fn on_screen(app: &Space) -> bool {
    in_view(window::main(app))
}

fn in_view(window: Option<tauri::Window>) -> bool {
    window.is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
}

/// The page that asks is one the person is looking at.
fn in_sight(app: &Space, origin: &str) -> bool {
    on_screen(app)
        && with(app, |i| {
            i.showing
                && i.panel.is_none()
                && i.book.shown().iter().any(|id| {
                    i.book
                        .get(*id)
                        .and_then(|t| Url::parse(&t.url).ok())
                        .is_some_and(|u| u.origin().ascii_serialization() == origin)
                })
        })
}

// ---- Windows Hello -------------------------------------------------------------------------------

/// Windows itself. A debug build can be told what it answers, for a test with nobody there.
fn gate() -> Box<dyn ConsentGate> {
    #[cfg(debug_assertions)]
    if let Ok(says) = std::env::var("PP_TEST_HELLO") {
        use crate::hello::{MockGate, Verdict};
        return Box::new(MockGate::new(
            true,
            if says == "yes" {
                Verdict::Approved
            } else {
                Verdict::Cancelled
            },
        ));
    }
    Box::new(RealGate)
}

struct Gate(Box<dyn ConsentGate>);

impl ConsentGate for Gate {
    fn available(&self) -> bool {
        self.0.available()
    }
    fn verify(&self, window: isize, message: &str) -> crate::hello::Verdict {
        self.0.verify(window, message)
    }
}

async fn hello(app: &Space, m: &Value) -> Result<Value, String> {
    use base64::Engine;
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    // The one its page is in, which may be Promptly's own.
    let panel = app.panel().map(|v| v.window());
    #[cfg(windows)]
    let window = (panel.clone())
        .and_then(|w| w.hwnd().ok())
        .map_or(0, |h| h.0 as isize);
    // The system's own box needs none on a Mac.
    #[cfg(target_os = "macos")]
    let window = 0;
    let store = HelloStore {
        // One for the whole app, as there is one vault.
        path: super::profiles::dir(app, super::space::FIRST).join("hello.bin"),
        gate: Gate(gate()),
        protector: RealProtector(PURPOSE),
    };
    let what = m["do"].as_str().unwrap_or_default().to_owned();
    let secret = match m["secret"].as_str() {
        Some(s) => zeroize::Zeroizing::new(b64.decode(s).map_err(|_| "That is no secret.")?),
        None => zeroize::Zeroizing::default(),
    };
    let message: String = m["message"]
        .as_str()
        .unwrap_or("Promptly")
        .chars()
        .filter(|c| !c.is_control())
        .take(160)
        .collect();
    let app = app.clone();
    let asks = matches!(what.as_str(), "enable" | "unlock" | "verify");
    // Never out of nowhere: only from one of the extension's own pages, open in front.
    let over = crate::promptly::vault_at(&app).is_some();
    if asks && !(in_view(panel) && (over || with(&app, |i| i.showing && i.panel.is_some()))) {
        return Err("Open Passwords first.".into());
    }
    let answer = tauri::async_runtime::spawn_blocking(move || {
        let done = match what.as_str() {
            "status" => {
                return Ok(json!({
                    "ok": true, "available": store.available(), "enabled": store.is_enabled(),
                }))
            }
            "enable" => store.enable(window, &secret, ENABLES).map(|()| None),
            "unlock" => store.unlock(window, UNLOCKS).map(Some),
            "verify" => match store.gate.verify(window, &message) {
                crate::hello::Verdict::Approved => Ok(None),
                crate::hello::Verdict::Cancelled => Err(HelloError::Cancelled),
                crate::hello::Verdict::Unavailable => Err(HelloError::Unavailable),
            },
            "disable" => store.disable().map(|()| None),
            _ => return Err("The app does not know that.".to_owned()),
        };
        Ok(match done {
            Ok(Some(secret)) => json!({ "ok": true, "secret": b64.encode(&*secret) }),
            Ok(None) => json!({ "ok": true }),
            Err(e) => json!({
                "ok": false, "cancelled": e == HelloError::Cancelled, "error": e.to_string(),
            }),
        })
    })
    .await
    .map_err(|e| e.to_string())?;
    // Windows' own box took the keyboard; the page that asked gets it back.
    if asks && (over || with(&app, |i| i.panel.is_some())) {
        if let Some(v) = app.panel() {
            let _ = v.set_focus();
        }
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_bridge_s_own_call_is_heard() {
        let said = r#"{"name":"toPromptly","payload":"{\"pp\":3,\"m\":{\"t\":\"app:server\"}}","executionContextId":1}"#;
        assert_eq!(called(said).unwrap()["m"]["t"], "app:server");
        assert!(called(&said.replace("toPromptly", "other")).is_none());
        assert!(called("no").is_none());
    }
}
