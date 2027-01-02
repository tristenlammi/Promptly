//! The Passwords extension inside the browser side: it is loaded into the browser's profile, and
//! its own pages are shown in one web view, over the page or in its place. Its bookmarks (the
//! vault's) are the browser's.

use std::path::PathBuf;
#[cfg(windows)]
use std::sync::Mutex;
use std::time::Duration;

use url::Url;

use super::{arrange, focus, tell, view, with, Space};
#[cfg(windows)]
use crate::state::lock;

/// What the extension is called on a Mac, where the app names it: its pages are at this, and what
/// it keeps is kept under it.
#[cfg(target_os = "macos")]
pub const NAME: &str = "passwords";

/// Opens the extension's page: `site` is what it has for the page in front, `vault` all of it.
/// The same one again closes it.
pub fn toggle(app: &Space, what: Option<&str>) {
    let open = with(app, |i| i.panel.clone());
    match what.filter(|w| ["site", "vault"].contains(w) && open.as_deref() != Some(w)) {
        Some(what) => show(app, what, None),
        None => close(app),
    }
}

/// Opens one of the extension's pages. `at`: what comes after its address, such as `#/settings`.
pub fn show(app: &Space, what: &str, at: Option<&str>) {
    unanswered(app);
    let (ext, front) = with(app, |i| {
        i.panel = Some(what.to_owned());
        i.panel_height = None;
        let front = i.book.active.and_then(|a| i.book.get(a));
        (
            i.extension.clone(),
            front.map(|t| t.url.clone()).unwrap_or_default(),
        )
    });
    if let (Some(ext), Some(v)) = (ext, app.panel()) {
        // Anew each time, as a toolbar popup is: it asks which page is in front when it opens.
        let page = match what {
            "vault" => "vault.html",
            "passkey" => "passkey.html",
            _ => "popup.html",
        };
        if let Ok(mut url) = format!("{}://{ext}/{page}", view::EXTENSION).parse::<Url>() {
            url.query_pairs_mut().append_pair("front", &front);
            match at {
                Some(at) if at.starts_with('#') => url.set_fragment(Some(&at[1..])),
                Some(at) => url.set_query(Some(&format!("{at}&{}", url.query().unwrap_or("")))),
                None => {}
            }
            let _ = v.navigate(url);
            let _ = v.set_focus();
        }
    }
    tell(app);
    arrange(app);
}

/// The vault lies over Promptly's page now. It stays as it was left there, unless one of its
/// screens is asked for.
pub fn over_promptly(app: &Space, at: Option<&str>) {
    unanswered(app);
    let ext = with(app, |i| {
        i.panel_height = None;
        i.extension.clone()
    });
    let (Some(ext), Some(v)) = (ext, app.panel()) else {
        return;
    };
    // A click that was meant for the page under it does nothing in it.
    super::stack::rest(&v, Duration::from_millis(500));
    let there = v.url().is_ok_and(|u| u.path() == "/vault.html");
    if there && at.is_none() {
        return;
    }
    if let Ok(mut url) = format!("{}://{ext}/vault.html", view::EXTENSION).parse::<Url>() {
        url.set_fragment(at.and_then(|a| a.strip_prefix('#')));
        let _ = v.navigate(url);
    }
}

/// The page that is there is brought back as it was left.
pub fn again(app: &Space, what: &str) {
    with(app, |i| i.panel = Some(what.to_owned()));
    tell(app);
    arrange(app);
}

/// It is closed, if it was open.
pub fn close(app: &Space) {
    unanswered(app);
    let front = with(app, |i| {
        i.panel_height = None;
        i.panel.take().and(i.book.active)
    });
    if let Some(front) = front {
        tell(app);
        // Promptly's window has the vault, and gets it back.
        if !super::together(app) && crate::promptly::vault_at(app).is_some() {
            over_promptly(app, None);
        }
        arrange(app);
        focus(app, front);
    }
}

/// Another profile is shown: what is open of this one's is closed, and nothing else moves.
pub fn leave(app: &Space) {
    unanswered(app);
    with(app, |i| (i.panel, i.panel_height) = (None, None));
}

/// A question about a passkey that is taken away without an answer is a no.
fn unanswered(app: &Space) {
    if let Some(id) = with(app, |i| i.asking.take()) {
        super::bridge::say(app, serde_json::json!({ "t": "pkClosed", "id": id }));
    }
}

/// Where the app's files are, from the program's own folder.
pub const BESIDE: &str = match cfg!(target_os = "macos") {
    true => "../Resources",
    false => "",
};

/// Where the built extension is: beside the program, or in the source it was built from.
fn extension_dir() -> Option<PathBuf> {
    let source = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../../passwords/extension/dist")
        .join(match cfg!(target_os = "macos") {
            true => "safari-app",
            false => "chrome-app",
        });
    let beside = std::env::current_exe().ok().and_then(|e| {
        e.parent()
            .map(|p| p.join(BESIDE).join("passwords-extension"))
    });
    [beside, Some(source)].into_iter().flatten().find_map(|p| {
        p.join("manifest.json")
            .is_file()
            .then(|| p.canonicalize().ok())?
    })
}

/// Loads the Passwords extension into the browser's profile, and says its id.
#[cfg(target_os = "macos")]
pub async fn load_extension(app: &Space) -> Result<String, String> {
    let path = extension_dir().ok_or("it is not built")?;
    super::mac::extend::load(app, &path, NAME, NAME).await?;
    Ok(NAME.to_owned())
}

/// Loads the Passwords extension into the browser's profile, and says its id.
#[cfg(windows)]
pub async fn load_extension(app: &Space) -> Result<String, String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{take_pwstr, ProfileAddBrowserExtensionCompletedHandler};
    use windows_core::{Interface, HSTRING, PWSTR};

    let path = extension_dir().ok_or("it is not built")?;
    // WebView2 does not take the `\\?\` form.
    let path = path
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_owned();
    let view = app.panel().ok_or("no web view")?;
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
pub async fn in_extension(app: &Space, script: &str) -> Result<serde_json::Value, String> {
    in_extension_within(app, script, 12).await
}

/// The same, for what takes longer.
pub async fn in_extension_within(
    app: &Space,
    script: &str,
    seconds: u64,
) -> Result<serde_json::Value, String> {
    with(app, |i| i.extension.clone()).ok_or("The Passwords extension is not loaded.")?;
    // In the page that is always there. One of the others would come to life unseen, and ask for
    // Windows Hello as if someone had opened it.
    let mut tries = 0;
    let v = loop {
        let there = app.bridge();
        match there.filter(|v| v.url().is_ok_and(|u| u.scheme() == view::EXTENSION)) {
            Some(v) => break v,
            None if tries < 50 => tries += 1,
            None => return Err("The Passwords extension did not start.".into()),
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    };
    let v = view::cdp_within(
        &v,
        "Runtime.evaluate",
        serde_json::json!({
            "expression": script, "awaitPromise": true, "returnByValue": true, "userGesture": true,
        }),
        seconds,
    )
    .await
    .ok_or("The Passwords extension did not answer.")?;
    if let Some(why) = v.pointer("/exceptionDetails/exception/description") {
        return Err(why.as_str().unwrap_or("It failed.").to_owned());
    }
    Ok(v.pointer("/result/value").cloned().unwrap_or_default())
}

/// Asks the extension's worker something, as one of its own pages does.
pub async fn ask_worker(app: &Space, m: &serde_json::Value) -> Result<serde_json::Value, String> {
    ask_worker_within(app, m, 12).await
}

pub async fn ask_worker_within(
    app: &Space,
    m: &serde_json::Value,
    seconds: u64,
) -> Result<serde_json::Value, String> {
    let script = format!("chrome.runtime.sendMessage({m})");
    let said = in_extension_within(app, &script, seconds).await?;
    if said["ok"] == serde_json::json!(true) {
        return Ok(said["r"].clone());
    }
    let why = said["error"].as_str().unwrap_or("That did not work.");
    Err(crate::checks::clamp_text(why, 300))
}

/// When the vault locks itself. `when`: minutes, `browser` (not while the app runs) or `never`.
pub async fn lock_choice(
    app: &Space,
    when: Option<&str>,
    on_sleep: Option<bool>,
) -> Result<serde_json::Value, String> {
    let had = ask_worker(app, &serde_json::json!({ "t": "lockChoice" })).await?;
    let when = match when {
        None if on_sleep.is_none() => return Ok(had),
        None => had["when"].clone(),
        Some(w @ ("browser" | "never")) => w.into(),
        Some(n) => n.parse::<u32>().map_err(|_| "That is not a time.")?.into(),
    };
    let on_sleep = on_sleep.map_or_else(|| had["onSleep"].clone(), Into::into);
    ask_worker(
        app,
        &serde_json::json!({ "t": "setLockChoice", "when": when, "onSleep": on_sleep }),
    )
    .await
}

pub async fn lock_now(app: &Space) -> Result<serde_json::Value, String> {
    ask_worker(app, &serde_json::json!({ "t": "lock" })).await
}

pub async fn vaults(app: &Space) -> Result<serde_json::Value, String> {
    ask_worker(app, &serde_json::json!({ "t": "vaultNames" })).await
}

/// The person's saved names and addresses, by title only, for the form on a page; or, with
/// `item`, fills that one in there. What it holds goes from the extension into the page.
pub async fn details(
    app: &Space,
    url: &str,
    item: Option<&str>,
) -> Result<serde_json::Value, String> {
    let m = serde_json::json!({ "t": "appDetails", "url": url, "itemId": item });
    ask_worker(app, &m).await
}

/// The bookmarks bar, as the browser's profile has it (the extension keeps it as the vault's).
pub async fn bookmarks(app: &Space) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "macos")]
    return super::mac::marks::run(app, "getTree", &[]).map(|mut t| t[0]["children"].take());
    #[cfg(windows)]
    in_extension(
        app,
        "chrome.bookmarks.getTree().then(([t]) => { const slim = (n) => ({ id: n.id, title: n.title, url: n.url, children: n.children && n.children.map(slim) }); return t.children.map(slim); })",
    )
    .await
}

/// Puts the page in front on the bookmarks bar, or takes it off again.
pub async fn bookmark(app: &Space) -> Result<serde_json::Value, String> {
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
    #[cfg(target_os = "macos")]
    return super::mac::marks::turn(
        app,
        page["url"].as_str().unwrap_or_default(),
        page["title"].as_str().unwrap_or_default(),
    );
    #[cfg(windows)]
    in_extension(
        app,
        &format!(
            "(async (p) => {{ const had = await chrome.bookmarks.search({{ url: p.url }}); if (had.length) {{ for (const b of had) await chrome.bookmarks.remove(b.id); return false; }} const [t] = await chrome.bookmarks.getTree(); await chrome.bookmarks.create({{ parentId: t.children[0].id, title: p.title, url: p.url }}); return true; }})({page})"
        ),
    )
    .await
}

/// Moves, adds, renames and removes bookmarks. Places are counted as the browser does: before
/// anything is moved.
#[cfg(windows)]
const EDIT: &str = r#"(async (a) => {
  const B = chrome.bookmarks;
  const at = { parentId: a.parent, ...(a.at == null ? {} : { index: a.at }) };
  switch (a.do) {
    case "move": await B.move(a.id, at); return a.id;
    case "add": return (await B.create({ ...at, title: a.title, url: a.url })).id;
    case "folder": {
      const made = await B.create({ ...at, title: a.title });
      for (const id of a.ids ?? []) await B.move(id, { parentId: made.id });
      return made.id;
    }
    case "set": await B.update(a.id, { title: a.title, ...(a.url ? { url: a.url } : {}) }); return a.id;
    case "remove": {
      const [b] = await B.get(a.id);
      if (b.url) await B.remove(a.id); else await B.removeTree(a.id);
      return a.id;
    }
  }
  throw new Error("That cannot be done with a bookmark.");
})"#;

pub async fn edit_marks(
    app: &Space,
    what: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    // Only what a page can be: never a script that would run in the page in front.
    if let Some(url) = what["url"].as_str() {
        let web = Url::parse(url).is_ok_and(|u| matches!(u.scheme(), "http" | "https"));
        if !web {
            return Err("Only a web address can be a bookmark.".into());
        }
    }
    #[cfg(target_os = "macos")]
    return super::mac::marks::edit(app, what);
    #[cfg(windows)]
    in_extension(app, &format!("{EDIT}({what})")).await
}
