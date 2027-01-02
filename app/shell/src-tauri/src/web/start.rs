//! The start page: under the search box of a new tab lies the person's Today, a page of their
//! own Promptly server (`frontend/src/pages/StartPage.tsx`).
//!
//! There is one such page for all new tabs, made with the sign-in of the Promptly side. It never
//! goes anywhere: what is pressed on it opens in the tab. When there is no server, nobody is
//! signed in there or it is of an older version, a new tab does without.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, WebviewBuilder};
use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, Webview, WebviewUrl};
use url::Url;

use super::{arrange, front, history, load_in, open_tab, tell, view, window, with, Space};
use crate::apart::Side;
use crate::sizes;
use crate::state::lock;

/// Its number among the places the app's page tells of, which no tab has.
pub const ID: u32 = u32::MAX;
const VIEW: &str = "web-start";
const HOOK: &str = "__promptlyStart";
/// So long after a try that came to nothing it is not tried again.
const PATIENCE: Duration = Duration::from_secs(30);
/// Nobody opened a new tab for this long: it goes out of memory.
const REST: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Stage {
    /// None, and a new tab does without.
    Not,
    Coming,
    There,
}

struct Now {
    stage: Stage,
    look: Value,
    server: String,
    failed: Option<Instant>,
    seen: Option<Instant>,
}

static NOW: Mutex<Now> = Mutex::new(Now {
    stage: Stage::Not,
    look: Value::Null,
    server: String::new(),
    failed: None,
    seen: None,
});

pub fn stage(app: &Space) -> Stage {
    match app.is_private() {
        true => Stage::Not,
        false => lock(&NOW).stage,
    }
}

pub fn view(app: &AppHandle) -> Option<Webview> {
    app.get_webview(VIEW)
}

/// May it lie in the window now? Then it was seen.
pub fn may_show(app: &Space) -> bool {
    let yes = stage(app) == Stage::There
        && with(app, |i| {
            let shown = i.book.shown();
            shown
                .iter()
                .any(|id| i.book.get(*id).is_some_and(|t| t.url.is_empty()))
        });
    if yes {
        lock(&NOW).seen = Some(Instant::now());
    }
    yes
}

/// Only a colour is passed on to the page.
fn look_of(dark: bool, colour: &str, colours: &Value) -> Value {
    let colour = colour.trim_start_matches('#');
    let plain = colour.len() == 6 && colour.bytes().all(|b| b.is_ascii_hexdigit());
    json!({ "dark": dark, "bg": plain.then(|| format!("#{colour}")), "colours": colours })
}

fn address(home: &Url, look: &Value) -> Option<Url> {
    let mut url = home.join("/start").ok()?;
    url.query_pairs_mut().append_pair(
        "dark",
        if look["dark"] == json!(true) {
            "1"
        } else {
            "0"
        },
    );
    if let Some(bg) = look["bg"].as_str() {
        url.query_pairs_mut()
            .append_pair("bg", bg.trim_start_matches('#'));
    }
    if look["colours"].is_object() {
        url.query_pairs_mut()
            .append_pair("colours", &look["colours"].to_string());
    }
    Some(url)
}

fn is_it(home: &Url, to: &Url) -> bool {
    to.origin() == home.origin() && to.path() == "/start"
}

/// A new tab is shown, and looks like this.
pub async fn wanted(app: &Space, dark: bool, colour: &str, colours: &Value) {
    if app.is_private() {
        return;
    }
    let Some((home, _)) = crate::promptly::at_home(app) else {
        return gone(app);
    };
    let look = look_of(dark, colour, colours);
    let server = home.origin().ascii_serialization();
    let (moved, failed, coming) = {
        let mut now = lock(&NOW);
        let moved = now.server != server;
        (now.look, now.server) = (look.clone(), server);
        (moved, now.failed, now.stage == Stage::Coming)
    };
    if moved {
        close(app);
    } else if coming {
        return;
    } else if let Some(v) = view(app) {
        if wear(&v, &look).await {
            return set(app, Stage::There);
        }
        // Somebody signed out, or the page is gone.
        close(app);
    } else if failed.is_some_and(|at| at.elapsed() < PATIENCE) {
        return;
    }
    set(app, Stage::Coming);
    let made = {
        let (at, home, look) = (app.clone(), home, look);
        tauri::async_runtime::spawn_blocking(move || add(&at, &home, &look)).await
    };
    if !matches!(made, Ok(Ok(()))) {
        tracing::warn!("the start page could not be made");
        return gone(app);
    }
    with(app, |i| i.stacked = None);
    arrange(app);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        for _ in 0..60 {
            tokio::time::sleep(Duration::from_millis(200)).await;
            let Some(v) = view(&app) else { return };
            // It may have changed while the page was loading.
            let look = lock(&NOW).look.clone();
            if wear(&v, &look).await {
                lock(&NOW).failed = None;
                set(&app, Stage::There);
                return arrange(&app);
            }
        }
        gone(&app);
    });
}

/// Tells the page how to look. False: it is not there.
async fn wear(v: &Webview, look: &Value) -> bool {
    let script =
        format!("typeof window.{HOOK} === \"function\" && (window.{HOOK}({look}), location.pathname === \"/start\")");
    let said = view::cdp_within(
        v,
        "Runtime.evaluate",
        json!({ "expression": script, "returnByValue": true }),
        4,
    )
    .await;
    said.and_then(|r| r.pointer("/result/value").and_then(Value::as_bool)) == Some(true)
}

fn set(app: &Space, stage: Stage) {
    if std::mem::replace(&mut lock(&NOW).stage, stage) != stage {
        tell(app);
    }
}

fn close(app: &AppHandle) {
    if let Some(v) = view(app) {
        let _ = v.close();
    }
}

/// Its engine ended by itself. The next new tab asks for it again.
pub fn lost(app: &AppHandle) {
    close(app);
    set(&front(app), Stage::Not);
}

fn gone(app: &Space) {
    close(app);
    lock(&NOW).failed = Some(Instant::now());
    set(app, Stage::Not);
    arrange(app);
}

/// Takes it out of memory when nobody needed it for a while.
pub fn save_memory(app: &Space) {
    let old = {
        let now = lock(&NOW);
        now.stage == Stage::There && now.seen.is_some_and(|at| at.elapsed() > REST)
    };
    if old && !may_show(app) {
        close(app);
        set(app, Stage::Not);
    }
}

/// Opens what was pressed: in the new tab itself, or in another.
fn follow(app: &AppHandle, to: Url, beside: Option<bool>) {
    let app = front(app);
    if !matches!(to.scheme(), "http" | "https") || !view::may_visit(&app, &to) {
        return;
    }
    let empty = with(&app, |i| {
        let id = i.book.active?;
        i.book.get(id).filter(|t| t.url.is_empty()).map(|t| t.id)
    });
    tauri::async_runtime::spawn(async move {
        let done = match (beside, empty) {
            (None, Some(id)) => {
                history::meant(&app, &to, false);
                load_in(&app, id, to).await.map(|_| ())
            }
            (beside, _) => open_tab(&app, Some(to), beside != Some(false))
                .await
                .map(|_| ()),
        };
        if let Err(e) = done {
            tracing::warn!("a link on the start page did not open: {e}");
        }
    });
}

fn add(app: &Space, home: &Url, look: &Value) -> tauri::Result<()> {
    let main = window::main(app).ok_or(tauri::Error::WindowNotFound)?;
    let (_, folder) = crate::promptly::at_home(app).ok_or(tauri::Error::WindowNotFound)?;
    let at = address(home, look).ok_or(tauri::Error::WindowNotFound)?;
    let (nav, new, own) = ((**app).clone(), app.clone(), home.clone());
    let builder = WebviewBuilder::new(VIEW, WebviewUrl::External(at))
        // The person may be typing in the box above it already.
        .focused(false)
        .zoom_hotkeys_enabled(cfg!(windows))
        .on_navigation(move |to| {
            if is_it(&own, to) {
                return true;
            }
            follow(&nav, to.clone(), None);
            false
        })
        .on_new_window(move |url, _| {
            let front = !view::in_the_back(&new, None);
            follow(&new, url, Some(front));
            NewWindowResponse::Deny
        })
        .on_download(|_, _| false);
    #[cfg(windows)]
    let builder = builder
        .data_directory(folder)
        .additional_browser_args(&crate::promptly::engine_args());
    #[cfg(target_os = "macos")]
    let builder = builder.data_store_identifier(crate::window::store(&folder));
    let v = main.add_child(
        builder,
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(1.0, 1.0),
    )?;
    let _ = v.hide();
    super::alive::watch(&v);
    sizes::follow(app, &v, false, |_| Some(Side::Browser));
    sizes::put(&v, app, |app| sizes::of(app, Side::Browser));
    let (app, home) = (app.clone(), home.clone());
    let look = with(&app, |i| i.dark);
    if let Some(dark) = look {
        view::look(&v, dark);
    }
    #[cfg(target_os = "macos")]
    super::mac::native(&v, move |v, here| {
        view::keys(&app, v, here, None);
        // The page went to the sign-in by itself: that is for the Promptly side.
        super::mac::tab::follow(v, here, Stays { app, home });
    });
    #[cfg(windows)]
    let _ = v.with_webview(move |v| {
        use webview2_com::Microsoft::Web::WebView2::Win32::*;
        use webview2_com::{take_pwstr, SourceChangedEventHandler};
        use windows_core::{Interface, PWSTR};
        let set = || -> windows_core::Result<()> {
            // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
            unsafe {
                let controller = v.controller();
                let core = controller.CoreWebView2()?;
                let settings = core.Settings()?;
                settings.SetAreDefaultContextMenusEnabled(false)?;
                settings
                    .cast::<ICoreWebView2Settings3>()?
                    .SetAreBrowserAcceleratorKeysEnabled(false)?;
                view::keys(&app, &controller, None)?;
                let (at, mut token) = (app.clone(), 0i64);
                // The page went to the sign-in by itself: that is for the Promptly side.
                core.add_SourceChanged(
                    &SourceChangedEventHandler::create(Box::new(move |core, _| {
                        let Some(core) = core else { return Ok(()) };
                        let mut s = PWSTR::null();
                        core.Source(&mut s)?;
                        let now = Url::parse(&take_pwstr(s));
                        if now.is_ok_and(|u| u.scheme() != "about" && !is_it(&home, &u)) {
                            let at = at.clone();
                            tauri::async_runtime::spawn(async move { gone(&at) });
                        }
                        Ok(())
                    })),
                    &mut token,
                )?;
            }
            Ok(())
        };
        if let Err(e) = set() {
            tracing::warn!("the start page is not followed: {e}");
        }
    });
    Ok(())
}

/// The page under a new tab, on a Mac.
#[cfg(target_os = "macos")]
struct Stays {
    app: Space,
    home: Url,
}

#[cfg(target_os = "macos")]
impl super::mac::tab::Follows for Stays {
    fn changed(&self, view: &objc2_web_kit::WKWebView, _: bool) {
        let now = Url::parse(&super::mac::tab::address(view));
        if now.is_ok_and(|u| u.scheme() != "about" && !is_it(&self.home, &u)) {
            let at = self.app.clone();
            tauri::async_runtime::spawn(async move { gone(&at) });
        }
    }

    fn crashed(&self) {
        lost(&self.app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_colour_is_a_colour() {
        assert_eq!(
            look_of(true, "#1a1B1c", &Value::Null),
            json!({ "dark": true, "bg": "#1a1B1c", "colours": null })
        );
        assert_eq!(
            look_of(false, "red;}", &Value::Null),
            json!({ "dark": false, "bg": null, "colours": null })
        );
        assert_eq!(look_of(false, "#12345é", &Value::Null)["bg"], Value::Null);
    }

    #[test]
    fn it_stays_where_it_is() {
        let home = Url::parse("https://home.example").unwrap();
        let at = address(&home, &look_of(true, "#101112", &Value::Null)).unwrap();
        assert_eq!(at.as_str(), "https://home.example/start?dark=1&bg=101112");
        assert!(is_it(&home, &at));
        let look = look_of(false, "", &json!({ "name": "ocean" }));
        let at = address(&home, &look).unwrap();
        assert!(at
            .as_str()
            .ends_with("&colours=%7B%22name%22%3A%22ocean%22%7D"));
        assert!(is_it(&home, &at));
        for other in [
            "https://home.example/login",
            "https://home.example/start/x",
            "http://home.example/start",
            "https://elsewhere.example/start",
        ] {
            assert!(!is_it(&home, &Url::parse(other).unwrap()), "{other}");
        }
    }
}
