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

/// The same; `silent`: without a sound.
#[cfg(not(windows))]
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
    #[cfg(target_os = "linux")]
    if silent {
        note.hint(notify_rust::Hint::SuppressSound(true));
    }
    // A Mac's notification is silent until it is given a sound.
    #[cfg(target_os = "macos")]
    if !silent {
        note.sound_name("default");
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
