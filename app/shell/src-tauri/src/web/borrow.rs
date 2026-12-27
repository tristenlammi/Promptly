//! The chat beside the page, answered by an agent on another of the person's computers. The
//! work is `pp-feed`'s ([`pp_feed::Borrow`]); this keeps its line to the server the window shows.
//!
//! The line is opened with a ticket Promptly's own page gets, where the person is signed in:
//! no key of it lies on this computer, and it ends when they sign out.

use std::time::Duration;

use pp_feed::Ended;
use serde_json::json;
use tauri::{AppHandle, Manager};

use super::{front, keep};
use crate::state::{lock, Shell};

/// Between two tries: the page may still be loading, or nobody is signed in yet.
const SOON: Duration = Duration::from_secs(5);
const LATER: Duration = Duration::from_secs(60);
/// The server doesn't do it, or not for this person.
const MUCH_LATER: Duration = Duration::from_secs(10 * 60);

fn server(app: &AppHandle) -> Option<String> {
    lock(&app.state::<Shell>().promptly.settings).server.clone()
}

/// For as long as the app runs.
pub fn follow(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (borrow, agents) = {
            let promptly = &app.state::<Shell>().promptly;
            (promptly.borrow.clone(), promptly.agents.clone())
        };
        let mut changes = borrow.changes();
        tauri::async_runtime::spawn(async move {
            while changes.changed().await.is_ok() {
                agents.probe_all().await;
            }
        });
        let mut wait = SOON;
        loop {
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(LATER);
            let Some(at) = server(&app) else { continue };
            // A private window asks nothing of the person's account.
            let space = front(&app);
            if space.is_private() {
                continue;
            }
            let Ok(got) = keep::ask(&space, "borrow", &json!({})).await else {
                continue;
            };
            let Some(ticket) = got["ticket"].as_str() else {
                continue;
            };
            let own = app.state::<Shell>().promptly.feed.known_as();
            let ended = tokio::select! {
                e = borrow.hold(&at, ticket, own) => Some(e),
                () = moved(&app, &at) => None,
            };
            wait = match ended {
                Some(Ended::No) => MUCH_LATER,
                _ => SOON,
            };
        }
    });
}

/// Returns once the window shows another server.
async fn moved(app: &AppHandle, from: &str) {
    while server(app).as_deref() == Some(from) {
        tokio::time::sleep(SOON).await;
    }
}
