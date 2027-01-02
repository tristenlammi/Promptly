//! What sites may ask for: the place the computer is in, notifications, the camera and so on.
//!
//! Two things decide it. A kind the person turned off is refused without a question, for every
//! site (`never`, in `sites.json`). And a site can have an answer of its own, which goes first:
//! those are kept by the web view, in the browser's profile, where the answers to its own
//! questions go too. A site that has one is not asked about again, so this never hears of it.
//!
//! None of it is for the person's own Promptly, whose apps are in another profile.

#[cfg(windows)]
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::{Manager, Webview};
use url::Url;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::*;
#[cfg(windows)]
use webview2_com::{
    GetNonDefaultPermissionSettingsCompletedHandler, SetPermissionStateCompletedHandler,
};
#[cfg(windows)]
use windows_core::{Interface, HSTRING, PWSTR};

use super::{dir, label, view, with, Space};
#[cfg(windows)]
use crate::state::lock;

/// How the engine calls what is asked for.
#[cfg(windows)]
type Kind = COREWEBVIEW2_PERMISSION_KIND;
/// WebKit has no name for most of it, as its pages cannot ask for it. All are kept all the same:
/// the choices go from one computer of the person's to another.
#[cfg(target_os = "macos")]
type Kind = &'static str;

/// What sites can ask for here.
#[cfg(target_os = "macos")]
pub const HERE: [&str; 2] = ["camera", "microphone"];

#[cfg(target_os = "macos")]
const KINDS: [(&str, Kind); 11] = [
    ("location", "location"),
    ("notifications", "notifications"),
    ("camera", "camera"),
    ("microphone", "microphone"),
    ("clipboard", "clipboard"),
    ("downloads", "downloads"),
    ("files", "files"),
    ("sensors", "sensors"),
    ("midi", "midi"),
    ("fonts", "fonts"),
    ("screens", "screens"),
];

#[cfg(windows)]
const KINDS: [(&str, Kind); 11] = [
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

fn name_of(kind: Kind) -> Option<&'static str> {
    KINDS.iter().find(|(_, k)| *k == kind).map(|(n, _)| *n)
}

fn kind_of(name: &str) -> Option<Kind> {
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

pub fn never(app: &Space) -> Vec<&'static str> {
    if let Some(had) = with(app, |i| i.never.clone()) {
        return had;
    }
    let text = dir(app).and_then(|d| std::fs::read_to_string(d.join(FILE)).ok());
    let now = read(text.as_deref());
    with(app, |i| i.never.get_or_insert(now).clone())
}

/// Whether a site that asks for this gets a no, without the person hearing of it.
pub fn refuses(app: &Space, asks: &str, kind: Kind) -> bool {
    if Url::parse(asks).is_ok_and(|u| view::is_promptly(app, &u)) {
        return false;
    }
    name_of(kind).is_some_and(|n| never(app).contains(&n))
}

/// Whether sites can ask for this at all.
pub fn may_ask(app: &Space, name: &str, yes: bool) -> Result<(), String> {
    let name = KINDS
        .iter()
        .map(|(n, _)| *n)
        .find(|n| *n == name)
        .ok_or("There is no such thing to ask for.")?;
    let mut new = never(app);
    new.retain(|n| *n != name);
    if !yes {
        new.push(name);
    }
    if let Some(at) = dir(app) {
        let part = at.join("sites.part");
        std::fs::create_dir_all(&at)
            .and_then(|()| std::fs::write(&part, json!({ "never": new }).to_string()))
            .and_then(|()| std::fs::rename(&part, at.join(FILE)))
            .map_err(|_| "That could not be saved.")?;
    }
    with(app, |i| i.never = Some(new));
    Ok(())
}

/// Any web view of the browser's own profile, which is where the answers are kept.
pub fn anyone(app: &Space) -> Option<Webview> {
    // On a Mac what the extension keeps is apart from what sites do.
    app.bridge().filter(|_| cfg!(windows)).or_else(|| {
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
#[cfg(windows)]
unsafe fn take(text: PWSTR) -> String {
    webview2_com::take_pwstr(text)
}

/// The answers sites have had, on a Mac: WebKit keeps none.
#[cfg(target_os = "macos")]
pub type Answers = std::collections::BTreeMap<String, std::collections::BTreeMap<String, bool>>;

#[cfg(target_os = "macos")]
const ANSWERS: &str = "answers.json";

#[cfg(target_os = "macos")]
fn kept<T>(app: &Space, f: impl FnOnce(&mut Answers) -> T) -> T {
    if with(app, |i| i.answers.is_none()) {
        let had = super::load(app, ANSWERS).unwrap_or_default();
        with(app, |i| i.answers.get_or_insert(had).len());
    }
    with(app, |i| f(i.answers.get_or_insert_default()))
}

/// What a site was told when it asked for this.
#[cfg(target_os = "macos")]
pub fn said(app: &Space, site: &str, kind: &str) -> Option<bool> {
    kept(app, |all| all.get(site)?.get(kind).copied())
}

/// From now on a site has this answer, or none of its own again.
#[cfg(target_os = "macos")]
pub fn keep(app: &Space, site: &str, kind: &str, allow: Option<bool>) -> bool {
    let text = kept(app, |all| {
        let its = all.entry(site.to_owned()).or_default();
        match allow {
            Some(yes) => its.insert(kind.to_owned(), yes),
            None => its.remove(kind),
        };
        all.retain(|_, its| !its.is_empty());
        serde_json::to_vec(all).unwrap_or_default()
    });
    let Some(at) = dir(app) else { return true };
    let part = at.join("answers.part");
    std::fs::create_dir_all(&at)
        .and_then(|()| std::fs::write(&part, text))
        .and_then(|()| std::fs::rename(&part, at.join(ANSWERS)))
        .is_ok()
}

/// What is chosen, and the sites with an answer of their own. Those are `null` while nothing of
/// the browser has been open yet: then there is nobody to ask.
#[cfg(target_os = "macos")]
pub async fn state(app: &Space) -> Value {
    let sites: Vec<Value> = kept(app, |all| {
        let of = |(site, its): (&String, &std::collections::BTreeMap<String, bool>)| {
            let one = |(kind, allow)| json!({ "site": site, "kind": kind, "allow": allow });
            its.iter().map(one).collect::<Vec<_>>()
        };
        all.iter().flat_map(of).collect()
    });
    json!({ "never": never(app), "sites": sites, "kinds": HERE })
}

/// See above.
#[cfg(windows)]
pub async fn state(app: &Space) -> Value {
    let sites = match anyone(app) {
        Some(v) => answers(&v).await,
        None => None,
    };
    json!({ "never": never(app), "sites": sites })
}

#[cfg(windows)]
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
pub fn set_never(app: &Space, names: &Value) {
    let new = read(Some(&json!({ "never": names }).to_string()));
    for (name, _) in KINDS {
        let had = never(app).contains(&name);
        if names.is_array() && had != new.contains(&name) {
            let _ = may_ask(app, name, had);
        }
    }
}

/// Gives a site an answer of its own, or takes it back (`None`).
pub async fn answer(
    app: &Space,
    text: &str,
    kind: &str,
    allow: Option<bool>,
) -> Result<(), String> {
    let site = site(text).ok_or("That is not a site's address, such as example.com.")?;
    let kind = kind_of(kind).ok_or("There is no such thing to ask for.")?;
    #[cfg(target_os = "macos")]
    return match keep(app, &site, kind, allow) {
        true => Ok(()),
        false => Err("The browser could not keep that.".into()),
    };
    #[cfg(windows)]
    {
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
