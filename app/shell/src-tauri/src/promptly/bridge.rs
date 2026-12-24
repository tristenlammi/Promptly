//! What the server's page can ask of the app: four things, and that is the list. The names are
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
//!
//! Tauri lets a remote page call a command only when a capability names its origin; the one
//! made here names the server's origin, the one web view and these four. Each command then
//! checks its caller again, so a server the person has left has nothing any more.

use serde::Serialize;
use tauri::ipc::CapabilityBuilder;
use tauri::{AppHandle, Manager, Webview};
use url::Url;

use super::PANE;
use crate::notify::{self, Leads};
use crate::state::{lock, Shell};
use crate::{checks, tray};

const PERMISSIONS: [&str; 4] = [
    "allow-desktop-info",
    "allow-desktop-open-external",
    "allow-desktop-notify",
    "allow-desktop-badge",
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
    let live = lock(&shell.promptly.live);
    let ours = webview.label() == PANE
        && live
            .pin
            .as_ref()
            .is_some_and(|pin| webview.url().is_ok_and(|u| pin.is_same_origin(&u)));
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
    /// Goes up when calls are added. 2: a notification can carry where it leads.
    bridge: u32,
    /// Projects is on in this app, beside the page, so the page offers none.
    projects: bool,
}

#[tauri::command]
pub fn desktop_info(webview: Webview, app: AppHandle) -> Result<Info, String> {
    from_server(&webview, &app.state::<Shell>())?;
    Ok(Info {
        app: "promptly-desktop",
        version: app.package_info().version.to_string(),
        os: std::env::consts::OS,
        bridge: 2,
        projects: super::projects_on(&app),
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
    tauri::async_runtime::spawn_blocking(move || notify::show(&handle, &title, &body, leads))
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

#[cfg(test)]
mod tests {
    use super::*;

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
