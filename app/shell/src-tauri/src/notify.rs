//! System notifications, sent from Rust. A click on one brings the window forward, on the side
//! it came from: a thread of Projects (`pp-shell:open-thread`) or a place in Promptly.
//!
//! The text has already been cut to size and the thread id checked (`checks`).

use tauri::AppHandle;

use crate::apart::{self, Side};
use crate::{init_script, promptly, window};

/// Where a click on a notification leads.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Leads {
    /// Only brings the window forward.
    Nowhere,
    /// The browser side, at a tab.
    #[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
    Tab(u32),
    /// The Projects side, at a thread when there is one.
    Projects(Option<String>),
    /// The Promptly side, at a path inside the server when there is one.
    Promptly(Option<String>),
}

/// Shows a notification. Blocking: call from a blocking thread.
pub fn show(app: &AppHandle, title: &str, body: &str, leads: Leads) -> Result<(), String> {
    show_as(app, title, body, leads, false)
}

/// The same; `silent`: without a sound.
#[cfg(windows)]
pub fn show_as(
    app: &AppHandle,
    title: &str,
    body: &str,
    leads: Leads,
    silent: bool,
) -> Result<(), String> {
    use tauri_winrt_notification::Toast;

    // Windows files a toast under an installed app's id (the installer's Start menu entry
    // carries it). A copy run straight from a build folder has no such entry, and a toast
    // under an unknown id never shows, so such a run borrows PowerShell's.
    let installed = std::env::current_exe().is_ok_and(|exe| {
        !exe.parent()
            .is_some_and(|dir| dir.ends_with("target/debug") || dir.ends_with("target/release"))
    });
    let id = if installed {
        app.config().identifier.clone()
    } else {
        Toast::POWERSHELL_APP_ID.to_owned()
    };
    let handle = app.clone();
    let mut toast = Toast::new(&id).title(title).on_activated(move |_| {
        clicked(&handle, leads.clone());
        Ok(())
    });
    if !body.is_empty() {
        toast = toast.text1(body);
    }
    if silent {
        toast = toast.sound(None);
    }
    toast.show().map_err(|e| {
        tracing::warn!("notification failed: {e}");
        "The notification could not be shown.".to_owned()
    })
}

/// What a click leads to, by the notification's name. The system keeps its notifications longer
/// than the app runs: one from before only brings the window forward.
#[cfg(target_os = "macos")]
static SHOWN: std::sync::Mutex<Vec<(String, Leads)>> = std::sync::Mutex::new(Vec::new());

/// Hears of clicks. Once, as the app starts.
#[cfg(target_os = "macos")]
pub fn listen(app: &AppHandle) {
    let app = app.clone();
    crate::mac::notes::start(move |name| {
        let leads = crate::state::lock(&SHOWN)
            .iter()
            .find(|(n, _)| *n == name)
            .map_or(Leads::Nowhere, |(_, leads)| leads.clone());
        clicked(&app, leads);
    });
}

/// The same; `silent`: without a sound.
#[cfg(target_os = "macos")]
pub fn show_as(
    _: &AppHandle,
    title: &str,
    body: &str,
    leads: Leads,
    silent: bool,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static COUNT: AtomicU64 = AtomicU64::new(0);
    // Not the same again after the next start: it would take that one's place.
    let name = format!(
        "{}-{}",
        std::process::id(),
        COUNT.fetch_add(1, Ordering::Relaxed)
    );
    {
        let mut shown = crate::state::lock(&SHOWN);
        shown.push((name.clone(), leads));
        let over = shown.len().saturating_sub(100);
        shown.drain(..over);
    }
    crate::mac::notes::show(&name, title, body, silent)
}

/// The same; `silent`: without a sound.
#[cfg(target_os = "linux")]
pub fn show_as(
    app: &AppHandle,
    title: &str,
    body: &str,
    leads: Leads,
    silent: bool,
) -> Result<(), String> {
    let mut note = notify_rust::Notification::new();
    note.summary(title).appname("Promptly");
    if !body.is_empty() {
        note.body(body);
    }
    note.action("default", "Open");
    if silent {
        note.hint(notify_rust::Hint::SuppressSound(true));
    }
    let handle = note.show().map_err(|e| {
        tracing::warn!("notification failed: {e}");
        "The notification could not be shown.".to_owned()
    })?;
    // Waits until the notification is clicked or closed (the desktop closes it when it
    // expires or is dismissed). The number of these is bounded by the notification limit.
    let app = app.clone();
    std::thread::spawn(move || {
        handle.wait_for_action(|action| {
            if action == "default" {
                clicked(&app, leads);
            }
        });
    });
    Ok(())
}

/// A notification was clicked. Runs on whatever thread the system calls back on.
fn clicked(app: &AppHandle, leads: Leads) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || match leads {
        Leads::Nowhere => window::show_front(&handle),
        Leads::Tab(id) => {
            apart::front(&handle, Side::Browser);
            crate::web::show_tab(&handle, id);
        }
        Leads::Promptly(path) => {
            apart::front(&handle, Side::Promptly);
            promptly::open_path(&handle, path);
        }
        Leads::Projects(thread) => {
            apart::front(&handle, Side::Projects);
            if !apart::is_out(&handle, Side::Projects) {
                promptly::show(&handle, false);
            }
            let page = apart::page_of(&handle, Side::Projects);
            if let (Some(thread), Some(page)) = (thread, page) {
                let _ = page.eval(init_script::open_thread(&thread));
            }
        }
    });
}
