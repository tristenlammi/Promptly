//! What sites may ask for: the place the computer is in, notifications, the camera and so on.
//!
//! Two things decide it. A kind the person turned off is refused without a question, for every
//! site (`never`, in `sites.json`). And a site can have an answer of its own, which goes first:
//! those are kept by the web view, in the browser's profile, where the answers to its own
//! questions go too. A site that has one is not asked about again, so this never hears of it.
//!
//! None of it is for the person's own Promptly, whose apps are in another profile.

use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler,
};
use windows_core::{Interface, HSTRING, PWSTR};

use super::{dir, label, view, with};
use crate::state::lock;

const KINDS: [(&str, COREWEBVIEW2_PERMISSION_KIND); 11] = [
    ("location", COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION),
    ("notifications", COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS),
    ("camera", COREWEBVIEW2_PERMISSION_KIND_CAMERA),
    ("microphone", COREWEBVIEW2_PERMISSION_KIND_MICROPHONE),
    ("clipboard", COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ),
    (
        "downloads",
        COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS,
    ),
    ("files", COREWEBVIEW2_PERMISSION_KIND_FILE_READ_WRITE),
    ("sensors", COREWEBVIEW2_PERMISSION_KIND_OTHER_SENSORS),
    (
        "midi",
        COREWEBVIEW2_PERMISSION_KIND_MIDI_SYSTEM_EXCLUSIVE_MESSAGES,
    ),
    ("fonts", COREWEBVIEW2_PERMISSION_KIND_LOCAL_FONTS),
    ("screens", COREWEBVIEW2_PERMISSION_KIND_WINDOW_MANAGEMENT),
];

/// Off until the person says otherwise: hardly a site needs them, and many ask.
const AT_FIRST: [&str; 2] = ["location", "notifications"];

const FILE: &str = "sites.json";

fn name_of(kind: COREWEBVIEW2_PERMISSION_KIND) -> Option<&'static str> {
    KINDS.iter().find(|(_, k)| *k == kind).map(|(n, _)| *n)
}

fn kind_of(name: &str) -> Option<COREWEBVIEW2_PERMISSION_KIND> {
    KINDS.iter().find(|(n, _)| *n == name).map(|(_, k)| *k)
}

/// The kinds in the file, or how it is at first. Anything else in there is passed over.
fn read(text: Option<&str>) -> Vec<&'static str> {
    let kept = text.and_then(|t| serde_json::from_str::<Value>(t).ok());
    match kept.as_ref().and_then(|v| v["never"].as_array()) {
        Some(names) => KINDS
            .iter()
            .map(|(n, _)| *n)
            .filter(|n| names.iter().any(|v| v == n))
            .collect(),
        None => AT_FIRST.to_vec(),
    }
}

fn never(app: &AppHandle) -> &'static Mutex<Vec<&'static str>> {
    static NEVER: OnceLock<Mutex<Vec<&'static str>>> = OnceLock::new();
    NEVER.get_or_init(|| {
        let text = std::fs::read_to_string(dir(app).join(FILE)).ok();
        Mutex::new(read(text.as_deref()))
    })
}

/// Whether a site that asks for this gets a no, without the person hearing of it.
pub fn refuses(app: &AppHandle, asks: &str, kind: COREWEBVIEW2_PERMISSION_KIND) -> bool {
    if Url::parse(asks).is_ok_and(|u| view::is_promptly(app, &u)) {
        return false;
    }
    name_of(kind).is_some_and(|n| lock(never(app)).contains(&n))
}

/// Whether sites can ask for this at all.
pub fn may_ask(app: &AppHandle, name: &str, yes: bool) -> Result<(), String> {
    let name = KINDS
        .iter()
        .map(|(n, _)| *n)
        .find(|n| *n == name)
        .ok_or("There is no such thing to ask for.")?;
    let mut never = lock(never(app));
    let mut new = never.clone();
    new.retain(|n| *n != name);
    if !yes {
        new.push(name);
    }
    let at = dir(app);
    let part = at.join("sites.part");
    std::fs::create_dir_all(&at)
        .and_then(|()| std::fs::write(&part, json!({ "never": new }).to_string()))
        .and_then(|()| std::fs::rename(&part, at.join(FILE)))
        .map_err(|_| "That could not be saved.")?;
    *never = new;
    Ok(())
}

/// Any web view of the browser's own profile, which is where the answers are kept.
pub fn anyone(app: &AppHandle) -> Option<Webview> {
    app.get_webview(super::bridge::BRIDGE).or_else(|| {
        let tabs: Vec<(u32, String)> = with(app, |i| {
            i.book.tabs.iter().map(|t| (t.id, t.url.clone())).collect()
        });
        tabs.into_iter()
            .filter(|(_, url)| !Url::parse(url).is_ok_and(|u| view::is_promptly(app, &u)))
            .find_map(|(id, _)| app.get_webview(&label(id)))
    })
}

/// Reads a text the web view hands over, and gives its memory back.
///
/// # Safety
/// `text` must be a string the web view allocated for the caller, or null.
unsafe fn take(text: PWSTR) -> String {
    webview2_com::take_pwstr(text)
}

/// What is chosen, and the sites with an answer of their own. Those are `null` while nothing of
/// the browser has been open yet: then there is nobody to ask.
pub async fn state(app: &AppHandle) -> Value {
    let sites = match anyone(app) {
        Some(v) => answers(&v).await,
        None => None,
    };
    json!({ "never": *lock(never(app)), "sites": sites })
}

async fn answers(v: &Webview) -> Option<Vec<Value>> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Vec<Value>>();
    v.with_webview(move |v| {
        let tx = Mutex::new(Some(tx));
        let handler =
            GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(move |done, all| {
                let mut list = Vec::new();
                if let (Ok(()), Some(all)) = (done, all) {
                    // SAFETY: as in `view::watch`: the web view's own calls, on its own thread.
                    unsafe {
                        let mut n = 0;
                        all.Count(&mut n)?;
                        for at in 0..n {
                            let one = all.GetValueAtIndex(at)?;
                            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                            let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
                            let mut origin = PWSTR::null();
                            one.PermissionKind(&mut kind)?;
                            one.PermissionState(&mut state)?;
                            one.PermissionOrigin(&mut origin)?;
                            let site = take(origin);
                            // Not what the vault inside the browser was given.
                            if !site.starts_with("http") {
                                continue;
                            }
                            if let Some(kind) = name_of(kind) {
                                let allow = state == COREWEBVIEW2_PERMISSION_STATE_ALLOW;
                                list.push(json!({ "site": site, "kind": kind, "allow": allow }));
                            }
                        }
                    }
                }
                if let Some(tx) = lock(&tx).take() {
                    let _ = tx.send(list);
                }
                Ok(())
            }));
        // SAFETY: as in `view::watch`.
        let _ = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile4>())
                .and_then(|p| p.GetNonDefaultPermissionSettings(&handler))
        };
    })
    .ok()?;
    let mut list = tokio::time::timeout(std::time::Duration::from_secs(5), rx)
        .await
        .ok()?
        .ok()?;
    list.sort_by_key(|s| (s["site"].to_string(), s["kind"].to_string()));
    Some(list)
}

/// The site an address belongs to, as the answers are kept: `https://maps.example.org`.
fn site(text: &str) -> Option<String> {
    let text = text.trim();
    let whole = match text.contains("://") {
        true => text.to_owned(),
        false => format!("https://{text}"),
    };
    let url = Url::parse(&whole).ok()?;
    let host = url.host_str()?;
    let web = matches!(url.scheme(), "http" | "https");
    (web && (host.contains('.') || host == "localhost")).then(|| url.origin().ascii_serialization())
}

/// The site as `site` writes it, where an answer of it can be given on another computer as well.
/// The browser puts a stroke behind it.
pub fn plain(name: &str) -> Option<String> {
    let name = name.strip_suffix('/').unwrap_or(name);
    site(name).filter(|s| s == name)
}

/// All the kinds no site may ask for, as another computer has them.
pub fn set_never(app: &AppHandle, names: &Value) {
    let new = read(Some(&json!({ "never": names }).to_string()));
    for (name, _) in KINDS {
        let had = lock(never(app)).contains(&name);
        if names.is_array() && had != new.contains(&name) {
            let _ = may_ask(app, name, had);
        }
    }
}

/// Gives a site an answer of its own, or takes it back (`None`).
pub async fn answer(
    app: &AppHandle,
    text: &str,
    kind: &str,
    allow: Option<bool>,
) -> Result<(), String> {
    let site = site(text).ok_or("That is not a site's address, such as example.com.")?;
    let kind = kind_of(kind).ok_or("There is no such thing to ask for.")?;
    let state = match allow {
        Some(true) => COREWEBVIEW2_PERMISSION_STATE_ALLOW,
        Some(false) => COREWEBVIEW2_PERMISSION_STATE_DENY,
        None => COREWEBVIEW2_PERMISSION_STATE_DEFAULT,
    };
    let v = anyone(app).ok_or("Open the browser first, then try again.")?;
    let (tx, rx) = tokio::sync::oneshot::channel::<bool>();
    v.with_webview(move |v| {
        let tx = Mutex::new(Some(tx));
        let handler = SetPermissionStateCompletedHandler::create(Box::new(move |done| {
            if let Some(tx) = lock(&tx).take() {
                let _ = tx.send(done.is_ok());
            }
            Ok(())
        }));
        // SAFETY: as in `view::watch`.
        let _ = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|c| c.cast::<ICoreWebView2_13>())
                .and_then(|c| c.Profile())
                .and_then(|p| p.cast::<ICoreWebView2Profile4>())
                .and_then(|p| p.SetPermissionState(kind, &HSTRING::from(site), state, &handler))
        };
    })
    .map_err(|_| "The browser did not answer.")?;
    match tokio::time::timeout(std::time::Duration::from_secs(5), rx).await {
        Ok(Ok(true)) => Ok(()),
        _ => Err("The browser could not keep that.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn place_and_notifications_are_off_at_first() {
        assert_eq!(read(None), ["location", "notifications"]);
        assert_eq!(read(Some("not json")), ["location", "notifications"]);
        assert!(read(Some(r#"{"never":[]}"#)).is_empty());
        assert_eq!(
            read(Some(r#"{"never":["camera","nonsense",3]}"#)),
            ["camera"]
        );
    }

    #[test]
    fn an_answer_for_one_plain_site_can_be_given_elsewhere() {
        assert_eq!(
            plain("https://maps.example.org/").as_deref(),
            Some("https://maps.example.org")
        );
        assert_eq!(plain("https://[*.]example.org:443"), None);
        assert_eq!(plain("https://a.example/x"), None);
    }

    #[test]
    fn a_site_is_its_address_without_the_rest() {
        let is = |t: &str| site(t);
        assert_eq!(
            is("maps.example.org").as_deref(),
            Some("https://maps.example.org")
        );
        assert_eq!(
            is(" https://a.example/x?y#z ").as_deref(),
            Some("https://a.example")
        );
        assert_eq!(
            is("http://localhost:8080/").as_deref(),
            Some("http://localhost:8080")
        );
        for bad in [
            "",
            "maps",
            "javascript:alert(1)",
            "chrome-extension://abc",
            "file:///c:/x",
        ] {
            assert_eq!(is(bad), None, "{bad}");
        }
    }

    #[test]
    fn every_kind_has_one_name() {
        for (n, k) in KINDS {
            assert_eq!(kind_of(n), Some(k));
            assert_eq!(name_of(k), Some(n));
        }
    }
}
