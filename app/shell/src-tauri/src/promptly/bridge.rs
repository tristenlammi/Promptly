//! What the server's page can ask of the app: eight things, and that is the list. The names are
//! those Promptly's web app already knows (`frontend/src/lib/desktop.ts`).
//!
//! The page is remote. If the server were ever taken over, its page is the attacker, so
//! nothing here runs a command, reads a file, says anything of what is in Projects, or
//! changes a setting. The worst each can do:
//!
//!   desktop_info           learn the app's version, and whether Projects is on
//!   desktop_open_external  open a web link in the normal browser (counted)
//!   desktop_notify         show a notification (counted, cut to size); a click leads to a
//!                          path inside this same server and nowhere else
//!   desktop_badge          put a wrong unread number on the tray icon
//!   desktop_look           give the row above it colours that do not suit it
//!   desktop_vault          have the person's own vault lie over its page, or not (counted).
//!                          It learns nothing of it and cannot reach into it. It says only how
//!                          much room its menus need, and the vault takes no click in its first
//!                          moment, so that it cannot be slid under one meant for the page
//!   desktop_size           be shown at 100% again
//!   desktop_settings       show the app's own settings, at the browser's or at Projects' (counted).
//!                          It changes none and learns none
//!
//! Tauri lets a remote page call a command only when a capability names its origin; the one
//! made here names the server's origin, the one web view and these. Each command then
//! checks its caller again, so a server the person has left has nothing any more.

use serde::{Deserialize, Serialize};
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Webview};
use url::Url;

use super::PANE;
use crate::apart::{self, Side};
use crate::init_script;
use crate::notify::{self, Leads};
use crate::state::{lock, Shell};
use crate::{checks, tray};

const PERMISSIONS: [&str; 8] = [
    "allow-desktop-info",
    "allow-desktop-open-external",
    "allow-desktop-notify",
    "allow-desktop-badge",
    "allow-desktop-look",
    "allow-desktop-vault",
    "allow-desktop-settings",
    "allow-desktop-size",
];
const PATH_MAX: usize = 512;

/// Opens the bridge to this origin's pages in the Promptly web view, and to nothing else.
pub fn allow(app: &AppHandle, origin: &str) {
    let mut capability = CapabilityBuilder::new(format!("promptly-{}", super::folder_name(origin)))
        .local(false)
        .remote(format!("{origin}/*"))
        .webview(PANE);
    for permission in PERMISSIONS {
        capability = capability.permission(permission);
    }
    // Without it the page is a plain web page: still usable.
    if let Err(e) = app.add_capability(capability) {
        tracing::warn!("Promptly's page has no way to reach the app: {e}");
    }
}

fn from_server(webview: &Webview, shell: &Shell) -> Result<(), String> {
    // Let go of before the web view is asked: that waits for the main thread, which may be
    // waiting for this very lock.
    let pin = lock(&shell.promptly.live).pin.clone();
    let ours = webview.label() == PANE
        && pin.is_some_and(|pin| webview.url().is_ok_and(|u| pin.is_same_origin(&u)));
    ours.then_some(())
        .ok_or_else(|| "Not available here.".to_owned())
}

/// Where a clicked notification may lead: a path inside the server, such as
/// `/rooms/r/1?m=2`. Never a whole address, `//host`, a backslash or a control character.
/// What comes back is the path as a URL parser reads it.
pub fn in_app_path(asked: &str) -> Option<String> {
    let odd = |c: char| c.is_control() || c == '\\';
    if asked.len() > PATH_MAX
        || !asked.starts_with('/')
        || asked.starts_with("//")
        || asked.contains(odd)
    {
        return None;
    }
    let base = Url::parse("https://in-app.invalid/").ok()?;
    let url = base.join(asked).ok()?;
    if url.origin() != base.origin() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let path = url[url::Position::BeforePath..].to_owned();
    (!path.starts_with("//") && path.len() <= PATH_MAX).then_some(path)
}

#[derive(Serialize)]
pub struct Info {
    app: &'static str,
    version: String,
    os: &'static str,
    /// Goes up when calls are added. 2: a notification can carry where it leads. 3: `vault`.
    /// 4: `desktop_settings`.
    bridge: u32,
    /// Projects is on in this app, beside the page, so the page offers none.
    projects: bool,
    /// The app has the vault itself, and lays it over the page (`desktop_vault`).
    vault: bool,
}

#[tauri::command]
pub fn desktop_info(webview: Webview, app: AppHandle) -> Result<Info, String> {
    from_server(&webview, &app.state::<Shell>())?;
    Ok(Info {
        app: "promptly-desktop",
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        bridge: 4,
        projects: super::projects_on(&app),
        vault: crate::web::HAS_VAULT,
    })
}

#[tauri::command]
pub fn desktop_open_external(webview: Webview, app: AppHandle, url: String) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    let url = checks::external_url(&url).ok_or("Only web links can be opened.")?;
    shell.open_outside(&url)
}

#[tauri::command]
pub async fn desktop_notify(
    webview: Webview,
    app: AppHandle,
    title: String,
    body: Option<String>,
    path: Option<String>,
    silent: Option<bool>,
) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    let title = checks::clamp_text(&title, checks::TITLE_MAX);
    let body = checks::clamp_text(body.as_deref().unwrap_or(""), checks::BODY_MAX);
    if title.is_empty() {
        return Err("A notification needs a title.".into());
    }
    if !shell.promptly.may_notify() {
        return Ok(());
    }
    // A path that is not plainly inside the server is dropped: the notification still shows,
    // and a click on it just brings Promptly forward.
    let leads = Leads::Promptly(path.as_deref().and_then(in_app_path));
    let handle = app.clone();
    let silent = silent.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        notify::show_as(&handle, &title, &body, leads, silent)
    })
    .await
    .map_err(|_| "The notification could not be shown.".to_owned())?
}

#[tauri::command]
pub fn desktop_badge(webview: Webview, app: AppHandle, count: u32) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    lock(&shell.promptly.live).unread = checks::badge(count.into());
    tray::refresh_badge(&app);
    super::tell(&app);
    Ok(())
}

/// The colours the page wears, for the row above it. The app's own page takes from it what is a
/// colour and nothing else (`app/ui/src/lib/palette.ts`).
#[tauri::command]
pub fn desktop_look(
    webview: Webview,
    app: AppHandle,
    look: serde_json::Value,
) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    if !look.is_object() || look.to_string().len() > 1000 {
        return Err("That is not a look.".into());
    }
    if lock(&shell.promptly.live).look.replace(look.clone()) != Some(look) {
        super::tell(&app);
    }
    Ok(())
}

/// The most the page's dock takes at the bottom, names and the space around it included
/// (`DOCK_ROOM` in the web app's `frame/dockState.ts` is 108).
const DOCK: f64 = 120.0;

/// What the page keeps for its own menus around the vault, in the screen's pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Room {
    left: f64,
    top: f64,
    bottom: f64,
    /// The page is dark now, and what lies in it is to match.
    #[serde(default)]
    dark: Option<bool>,
}

impl Room {
    #[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
    pub fn dark(&self) -> Option<bool> {
        self.dark
    }

    /// Left, top, width and height of what is left for the vault in a page of this size. Never
    /// a sliver: a page that asks for more room than a menu needs does not get it. `px`: how many
    /// of the screen's pixels one of the page's is, which grows with the size it is shown at.
    pub fn around(&self, width: f64, height: f64, px: f64) -> [f64; 4] {
        let at_most = |asked: f64, most: f64| {
            if asked.is_finite() {
                asked.clamp(0.0, most)
            } else {
                0.0
            }
        };
        let left = at_most(self.left, width * 0.45);
        let top = at_most(self.top, height * 0.25);
        // The dock is as high in a low window as in a tall one.
        let bottom = at_most(
            self.bottom,
            (height * 0.2).max((DOCK * px).min(height * 0.4)),
        );
        [left, top, width - left, height - top - bottom]
    }
}

/// The page has a place for the vault, and wants it there or not (`room` empty). `at`: one of the
/// vault's own screens, such as `#/security`. `left`: the person signed out, so it locks.
#[tauri::command]
pub async fn desktop_vault(
    webview: Webview,
    app: AppHandle,
    room: Option<Room>,
    at: Option<String>,
    left: Option<bool>,
) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    if !crate::web::HAS_VAULT {
        return Err("Not available here.".into());
    }
    if room.is_some() && !shell.promptly.may_place_vault() {
        return Err("Too often.".into());
    }
    let (turn, new) = {
        let mut live = lock(&shell.promptly.live);
        live.places_vault = true;
        live.vault_turn += 1;
        (live.vault_turn, live.vault.is_none() && room.is_some())
    };
    if left == Some(true) {
        crate::web::signed_out(&app).await;
    }
    // Before any of it is seen: somebody else may have signed in since it was last there.
    if new {
        crate::web::whose_vault(&app).await;
    }
    let opened = {
        let mut live = lock(&shell.promptly.live);
        if live.vault_turn != turn {
            return Ok(());
        }
        let before = std::mem::replace(&mut live.vault, room);
        before.is_none() && room.is_some()
    };
    let at = at.filter(|_| opened).and_then(|a| vault_screen(&a));
    crate::web::vault_moved(&app, opened, at.as_deref()).await
}

/// The person pressed Ctrl+0 on the page.
#[tauri::command]
pub fn desktop_size(webview: Webview, app: AppHandle) -> Result<(), String> {
    from_server(&webview, &app.state::<Shell>())?;
    crate::sizes::change(&app, Side::Promptly, None);
    Ok(())
}

/// The parts of the app's own settings a page can lead to, and no others.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Browser,
    Projects,
}

impl Place {
    pub fn name(self) -> &'static str {
        match self {
            Place::Browser => "browser",
            Place::Projects => "projects",
        }
    }
}

/// "Browser" or "Projects" was pressed in Promptly's Settings: the app's own come up, in the
/// window the page is in.
#[tauri::command]
pub fn desktop_settings(webview: Webview, app: AppHandle, place: Place) -> Result<(), String> {
    let shell = app.state::<Shell>();
    from_server(&webview, &shell)?;
    if !shell.promptly.may_open_settings() {
        return Err("Too often.".into());
    }
    let page = apart::page_of(&app, Side::Promptly).ok_or("Not available here.")?;
    page.eval(init_script::settings(place.name()))
        .map_err(|_| "The settings could not be opened.".to_owned())
}

/// A screen of the vault's that a page may open it on: a plain name, never one item or a request.
fn vault_screen(asked: &str) -> Option<String> {
    let name = asked.strip_prefix("#/")?;
    let plain = !name.is_empty()
        && name.len() <= 24
        && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'-');
    plain.then(|| asked.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_vault_is_never_a_sliver_of_the_page() {
        let room = |left, top, bottom| Room {
            left,
            top,
            bottom,
            dark: None,
        };
        assert_eq!(
            room(260.0, 48.0, 0.0).around(1200.0, 800.0, 1.0),
            [260.0, 48.0, 940.0, 752.0]
        );
        // A low window: the dock keeps all of its room, and the vault still most of the page.
        assert_eq!(
            room(0.0, 0.0, 108.0).around(900.0, 492.0, 1.0),
            [0.0, 0.0, 900.0, 384.0]
        );
        // Shown at 200% the dock is twice as high.
        assert_eq!(
            room(0.0, 0.0, 216.0).around(1200.0, 800.0, 2.0),
            [0.0, 0.0, 1200.0, 584.0]
        );
        let [_, _, _, h] = room(0.0, 0.0, 1e9).around(420.0, 270.0, 5.0);
        assert!(h >= 160.0);
        for odd in [
            room(1e9, 1e9, 1e9),
            room(f64::INFINITY, f64::NAN, -5.0),
            room(-50.0, -50.0, 1e300),
        ] {
            let [left, top, w, h] = odd.around(1000.0, 1000.0, 1.0);
            assert!(left >= 0.0 && top >= 0.0 && w >= 550.0 && h >= 550.0);
            assert!(left + w <= 1000.0 && top + h <= 1000.0);
        }
    }

    #[test]
    fn a_page_leads_to_two_parts_of_the_settings_only() {
        let place = |s: &str| serde_json::from_value::<Place>(serde_json::json!(s)).ok();
        assert_eq!(place("browser").map(Place::name), Some("browser"));
        assert_eq!(place("projects").map(Place::name), Some("projects"));
        for bad in [
            "",
            "Browser",
            "permissions",
            "general",
            "browser\"); alert(1); (\"",
        ] {
            assert_eq!(place(bad), None, "{bad}");
        }
    }

    #[test]
    fn a_page_opens_only_the_vault_s_plain_screens() {
        assert_eq!(vault_screen("#/security").as_deref(), Some("#/security"));
        for bad in [
            "",
            "#/",
            "security",
            "#/item/1234",
            "#/a?b",
            "#/A",
            "https://x",
        ] {
            assert!(vault_screen(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn a_clicked_notification_only_leads_inside_the_server() {
        for (asked, path) in [
            ("/", "/"),
            ("/rooms/r/1", "/rooms/r/1"),
            ("/calendar?event=3#top", "/calendar?event=3#top"),
            ("/a b", "/a%20b"),
            ("/a/../b", "/b"),
        ] {
            assert_eq!(in_app_path(asked).as_deref(), Some(path), "{asked}");
        }
        for bad in [
            "",
            "rooms",
            "//evil.example.net/x",
            "/\\evil.example.net/x",
            "https://evil.example.net/x",
            "javascript:alert(1)",
            "/rooms\n/x",
            "/..//evil.example.net",
        ] {
            assert!(in_app_path(bad).is_none(), "{bad}");
        }
        assert!(in_app_path(&format!("/{}", "a".repeat(PATH_MAX))).is_none());
    }
}
