//! The Passwords extension inside the browser side: it is loaded into the browser's profile, and
//! its own pages are shown in one web view, over the page or in its place. Its bookmarks (the
//! vault's) are the browser's.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use tauri::{AppHandle, Manager};
use url::Url;

use super::{arrange, cdp, tell, with, PANEL};
use crate::state::lock;

/// Opens the extension's page: `site` is what it has for the page in front, `vault` all of it.
/// The same one again closes it.
pub fn toggle(app: &AppHandle, what: Option<&str>) {
    let what = match what {
        Some("site") => Some("site"),
        Some("vault") => Some("vault"),
        _ => None,
    };
    let (ext, front) = with(app, |i| {
        i.panel = what.filter(|w| i.panel.as_deref() != Some(w)).map(str::to_owned);
        let front = i.book.active.and_then(|a| i.book.get(a));
        (
            i.extension.clone().filter(|_| i.panel.is_some()),
            front.map(|t| t.url.clone()).unwrap_or_default(),
        )
    });
    if let (Some(ext), Some(view)) = (ext, app.get_webview(PANEL)) {
        // Anew each time, as a toolbar popup is: it asks which page is in front when it opens.
        let page = if what == Some("vault") { "vault.html" } else { "popup.html" };
        if let Ok(mut url) = format!("chrome-extension://{ext}/{page}").parse::<Url>() {
            url.query_pairs_mut().append_pair("front", &front);
            let _ = view.navigate(url);
            let _ = view.set_focus();
        }
    }
    tell(app);
    arrange(app);
}

/// It is closed, if it was open.
pub fn close(app: &AppHandle) {
    if with(app, |i| i.panel.take()).is_some() {
        tell(app);
        arrange(app);
    }
}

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
pub async fn load_extension(app: &AppHandle) -> Result<String, String> {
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

/// Runs a script in the extension's page and waits for what it promises.
async fn in_extension(app: &AppHandle, script: &str) -> Result<serde_json::Value, String> {
    let view = app.get_webview(PANEL).ok_or("no panel")?;
    let ext = with(app, |i| i.extension.clone()).ok_or("The Passwords extension is not loaded.")?;
    if !view.url().is_ok_and(|u| u.scheme() == "chrome-extension") {
        if let Ok(url) = format!("chrome-extension://{ext}/popup.html").parse() {
            let _ = view.navigate(url);
        }
        tokio::time::sleep(Duration::from_millis(900)).await;
    }
    let v = cdp(
        &view,
        "Runtime.evaluate",
        serde_json::json!({
            "expression": script, "awaitPromise": true, "returnByValue": true, "userGesture": true,
        }),
    )
    .await
    .ok_or("The Passwords extension did not answer.")?;
    if let Some(why) = v.pointer("/exceptionDetails/exception/description") {
        return Err(why.as_str().unwrap_or("It failed.").to_owned());
    }
    Ok(v.pointer("/result/value").cloned().unwrap_or_default())
}

/// The bookmarks bar, as the browser's profile has it (the extension keeps it as the vault's).
pub async fn bookmarks(app: &AppHandle) -> Result<serde_json::Value, String> {
    in_extension(
        app,
        "chrome.bookmarks.getTree().then(([t]) => { const slim = (n) => ({ id: n.id, title: n.title, url: n.url, children: n.children && n.children.map(slim) }); return t.children.map(slim); })",
    )
    .await
}

/// Puts the page in front on the bookmarks bar, or takes it off again.
pub async fn bookmark(app: &AppHandle) -> Result<serde_json::Value, String> {
    let page = with(app, |i| {
        i.book
            .active
            .and_then(|a| i.book.get(a))
            .filter(|t| !t.url.is_empty())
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
