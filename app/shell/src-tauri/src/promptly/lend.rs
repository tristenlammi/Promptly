//! Lending this computer's models to the person's account on their Promptly server, so that
//! they can be used from their phone. The work is `pp-feed`'s; this ties it to the server the
//! window shows and to the settings page.

use std::path::Path;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::state::{lock, Shell};

const LOOK: Duration = Duration::from_secs(3);

pub fn feed(shell_dir: &Path, providers: pp_providers::Registry) -> pp_feed::Feed {
    pp_feed::Feed::new(&shell_dir.join("lend"), computer_name(), providers)
}

/// What this computer is called, for the person to know it by in Promptly.
pub fn computer_name() -> String {
    let named = if cfg!(windows) {
        std::env::var("COMPUTERNAME").ok()
    } else {
        std::fs::read_to_string("/etc/hostname").ok()
    };
    named
        .map(|n| n.trim().chars().take(60).collect::<String>())
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| "My computer".into())
}

/// Takes up the lending where the last run left it, and tells the app's page of every change
/// for as long as the app runs.
pub async fn follow(app: &AppHandle) {
    same_server(app).await;
    crate::web::begin_booking(app);
    let feed = app.state::<Shell>().promptly.feed.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut changes = feed.changes();
        let mut told = feed.status();
        loop {
            // Which agents are on this computer is found out elsewhere: looked at now and then.
            match tokio::time::timeout(LOOK, changes.changed()).await {
                Ok(Err(_)) => return,
                Ok(Ok(())) | Err(_) => {}
            }
            let now = feed.status();
            if now != told {
                let asked = told.projects.asking.as_ref().map(|a| &a.id);
                if let Some(asking) = &now.projects.asking {
                    if asked != Some(&asking.id) {
                        super::away::someone_asks(&app, asking);
                    }
                }
                super::tell(&app);
                if now.booking.working != told.booking.working {
                    crate::tray::refresh_badge(&app);
                }
                told = now;
            }
        }
    });
}

/// The window may show another server than before: what was allowed on one is not taken to
/// the next.
pub async fn same_server(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let server = lock(&shell.promptly.settings).server.clone();
    shell.promptly.feed.server_is(server.as_deref()).await;
}

/// Asks the server, then shows its page where the person, signed in, compares the code and
/// says yes. The page is Promptly's own: this app never says yes for them.
pub async fn ask(app: &AppHandle) -> Result<(), String> {
    let shell = app.state::<Shell>();
    let Some(server) = lock(&shell.promptly.settings).server.clone() else {
        return Err("Connect your Promptly server first.".into());
    };
    let code = shell.promptly.feed.connect(&server).await?;
    // Letters, digits and dashes, or it is no code: it goes into an address.
    if code.is_empty() || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        shell.promptly.feed.stop().await;
        return Err("Your Promptly server gave an answer this app can't use.".into());
    }
    super::open_path(app, Some(format!("/account/devices?computer={code}")));
    Ok(())
}

pub async fn end(app: &AppHandle) {
    app.state::<Shell>().promptly.feed.disconnect().await;
}

pub fn agent(app: &AppHandle, agent: &str, on: bool) -> Result<(), String> {
    let feed = &app.state::<Shell>().promptly.feed;
    if !feed.status().agents.iter().any(|a| a.id == agent) {
        return Err("That agent isn't on this computer.".into());
    }
    feed.offer(agent, on);
    Ok(())
}
