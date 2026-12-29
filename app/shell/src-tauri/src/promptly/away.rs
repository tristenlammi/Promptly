//! Projects for the person's other devices: what `pp-feed` needs from the app to let them be
//! opened in Promptly (the engine, and the app's own page), and the news from the engine that
//! reaches them there. Who may open them is `pp-feed`'s to decide.

use std::sync::Arc;
use std::time::Duration;

use pp_engine::away::{Away, NewsKind};
use tauri::{AppHandle, Manager};
use tokio::sync::mpsc;

use crate::notify::{self, Leads};
use crate::state::Shell;

/// The page for a device elsewhere (`ui/away.html`).
const PAGE: &str = "away.html";
/// Nobody has touched the computer for this long: the person is not at it.
const LEFT: Duration = Duration::from_secs(2 * 60);

struct App {
    app: AppHandle,
    engine: Away,
    build: String,
}

impl pp_feed::away::Projects for App {
    fn connect(&self) -> (mpsc::Sender<String>, mpsc::Receiver<String>) {
        self.engine.connect()
    }

    fn file(&self, path: &str) -> Option<Vec<u8>> {
        file(&self.app, path)
    }

    fn build(&self) -> String {
        self.build.clone()
    }
}

/// Exactly that file. (The resolver answers with `index.html` for one it does not have.)
fn file(app: &AppHandle, path: &str) -> Option<Vec<u8>> {
    let resolver = app.asset_resolver();
    let there = resolver
        .iter()
        .any(|(name, _)| name.trim_start_matches('/') == path);
    there
        .then(|| resolver.get(path.to_owned()))
        .flatten()
        .map(|asset| asset.bytes)
}

/// Hands the engine to the feed, and passes its news on while the person is not here.
pub fn follow(app: &AppHandle, engine: Away) {
    let shell = app.state::<Shell>();
    let feed = shell.promptly.feed.clone();
    let Some(page) = file(app, PAGE) else {
        // The UI's dev server, or the fallback page: there is nothing to show elsewhere.
        tracing::info!("this build has no page for other devices");
        return;
    };
    let telling = engine.clone();
    feed.projects_are(Arc::new(App {
        app: app.clone(),
        engine,
        // The page names its scripts by what is in them, so it changes when they do.
        build: pp_feed::away::build_of(&page),
    }));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // In here and not above: it needs the runtime, and the app is only being set up there.
        let mut news = telling.news();
        while let Some(n) = news.recv().await {
            // An answer given here takes the question off their other devices too.
            if n.kind != NewsKind::Answered && here(&app) {
                continue;
            }
            feed.news(pp_feed::away::News {
                kind: match n.kind {
                    NewsKind::NeedsYou => "needs_you",
                    NewsKind::Answered => "answered",
                    NewsKind::Finished => "finished",
                    NewsKind::Failed => "failed",
                },
                thread_id: n.thread_id,
                title: n.title,
                project: n.project,
            });
        }
    });
}

/// Is the person at this computer? Where that cannot be known: are they in this window?
fn here(app: &AppHandle) -> bool {
    match pp_proc::since_input() {
        Some(idle) => idle < LEFT,
        None => (crate::apart::windows(app).iter()).any(|w| w.is_focused().unwrap_or(false)),
    }
}

/// A device asks to be let in: said aloud, for the window may be behind others or away.
pub fn someone_asks(app: &AppHandle, asking: &pp_feed::away::Asking) {
    let title = format!("{} wants to open your projects", asking.name);
    let body = "If that is you, say yes in the Promptly app on this computer.";
    let app = app.clone();
    // Windows can take half a minute over one, and this is called where the connections run.
    tauri::async_runtime::spawn_blocking(move || {
        let asked = std::time::Instant::now();
        if let Err(e) = notify::show(&app, &title, body, Leads::Projects(None)) {
            tracing::warn!("a notification could not be shown: {e}");
        }
        tracing::debug!(
            ms = asked.elapsed().as_millis() as u64,
            "a notification was shown"
        );
    });
}
