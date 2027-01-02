//! A private window: tabs that nothing is written down of. It is a window of its own, with the
//! app's page in it as in the first one, and a space of its own (`space.rs`) that has no folder.
//!
//! The engine runs in its in-private mode, where it keeps what a browser has to keep in memory.
//! It still cannot do without a folder for itself (its log of crashes, say), so each window gets
//! one with a name of chance, for its tabs and for the app's page in it. That goes with the
//! window; what a crash of the whole app leaves goes at the next start.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};

use super::space::{all, numbered, PRIVATE_FROM};
use super::{arrange, close_views, shield, sites, tell, view, window, with, Space};
use crate::state::Shell;
use crate::{init_script, nav, window_state};

/// What its page may ask of the browser. All that has to do with the person's Promptly, their
/// vault, their chats and what is kept is left out here, whatever that page shows.
const MAY_ASK: &[&str] = &[
    "state",
    "theme",
    // Only for whether what is typed is an address: nothing is kept or shown (`history::run`).
    "history",
    "lay",
    "win",
    "new",
    "select",
    "close",
    "close-others",
    "reopen",
    "go",
    "back",
    "forward",
    "reload",
    "stop",
    "print",
    // One size for the pages of every window, and the size is all it says.
    "zoom",
    "focus",
    "mute",
    "sleep",
    "place",
    "group",
    "group-set",
    "ungroup",
    "group-close",
    "group-place",
    "split",
    "tidy",
    "untidy",
    "unsplit",
    "sizes",
    "picture",
    "icons",
    "download-show",
    "download-open",
    "downloads-clear",
    "private",
    // Only for the windows a page opens by itself (`shield::in_private`): no ad blocker runs here.
    "shield",
    "peek",
    "peek-keep",
    "peek-end",
    "playing",
];

pub fn may_ask(op: &str) -> bool {
    MAY_ASK.contains(&op)
}

/// This run of the app: what has another number is of one before.
fn run() -> u128 {
    static RUN: OnceLock<u128> = OnceLock::new();
    *RUN.get_or_init(|| {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH);
        now.map_or(1, |t| t.as_nanos())
    })
}

fn root(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join("private")
}

/// The engine's folder of one window.
pub fn dir(app: &Space) -> PathBuf {
    root(app).join(format!("{}-{}", run(), app.no()))
}

/// Is it the name of such a folder?
fn is_ours(name: &str) -> bool {
    let number = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    name.split_once('-')
        .is_some_and(|(run, no)| number(run) && number(no))
}

/// Deletes one of those folders. Whether it is gone.
pub fn clear(at: &Path) -> bool {
    match std::fs::symlink_metadata(at) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        // Only a folder that this app made: never what a link leads to.
        Ok(m) if m.is_symlink() || !m.is_dir() => false,
        Ok(_) => std::fs::remove_dir_all(at).is_ok(),
    }
}

/// What a run that did not end as it should has left.
pub async fn sweep(app: &AppHandle) {
    let (root, now) = (root(app), format!("{}-", run()));
    let _ = tauri::async_runtime::spawn_blocking(move || {
        for one in std::fs::read_dir(&root).into_iter().flatten().flatten() {
            let name = one.file_name();
            let name = name.to_string_lossy();
            if is_ours(&name) && !name.starts_with(&now) && !clear(&one.path()) {
                tracing::warn!("what a private window left could not be deleted yet");
            }
        }
    })
    .await;
}

/// Every private window that is open.
fn open_ones(app: &AppHandle) -> Vec<Space> {
    let open = all(app).into_iter().filter(Space::is_private);
    open.collect()
}

pub fn any(app: &AppHandle) -> bool {
    !open_ones(app).is_empty()
}

/// The app ends, and they with it.
pub fn close_all(app: &AppHandle) {
    for space in open_ones(app) {
        if let Some(w) = window::main(&space) {
            let _ = w.close();
        }
    }
}

/// The app ends: the folders of the windows that were just closed are waited for, but not long.
/// What is still there then goes at the next start.
pub async fn ended(app: &AppHandle) {
    let (root, own) = (root(app), format!("{}-", run()));
    for _ in 0..40 {
        let left = std::fs::read_dir(&root).is_ok_and(|all| {
            (all.flatten()).any(|f| f.file_name().to_string_lossy().starts_with(&own))
        });
        if !left {
            return;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
}

/// Opens one. `left`: the side the tabs are on, as in the window it is opened from.
pub async fn open(from: &Space, left: bool) -> Result<Space, String> {
    static LAST: AtomicU32 = AtomicU32::new(PRIVATE_FROM);
    let no = LAST.fetch_add(1, Ordering::Relaxed);
    if no >= PRIVATE_FROM * 2 {
        return Err("Start Promptly again to open more private windows.".into());
    }
    let app = numbered(from, no);
    let dark = with(from, |i| i.dark);
    let never = sites::never(from);
    with(&app, |i| {
        (i.showing, i.dark, i.never) = (true, dark, Some(never));
    });
    shield::as_in(&app, from);
    let at = app.clone();
    let made =
        tauri::async_runtime::spawn_blocking(move || show(&at, left).map_err(|e| e.to_string()))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
    if let Err(e) = made {
        tracing::warn!("a private window could not be opened: {e}");
        closed(&app);
        return Err("The private window could not be opened.".into());
    }
    super::start(&app).await?;
    Ok(app)
}

fn show(app: &Space, left: bool) -> tauri::Result<()> {
    let own = app.state::<Shell>().own_origins.clone();
    let script = init_script::private(&own);
    let builder = WebviewWindowBuilder::new(
        &**app,
        app.window_name(),
        WebviewUrl::App(
            if left {
                "private.html?left"
            } else {
                "private.html"
            }
            .into(),
        ),
    )
    .title("Private window")
    .inner_size(1180.0, 800.0)
    .min_inner_size(
        window_state::MIN_WIDTH as f64,
        window_state::MIN_HEIGHT as f64,
    )
    .center()
    .decorations(cfg!(target_os = "macos"))
    .shadow(true)
    .visible(false)
    .incognito(true)
    .general_autofill_enabled(false)
    .initialization_script(script)
    .on_navigation(move |url| matches!(nav::decide(url, &own), nav::Nav::Stay))
    .on_new_window(|_, _| NewWindowResponse::Deny);
    #[cfg(windows)]
    let builder = builder
        .data_directory(app.engine_dir())
        .browser_extensions_enabled(true)
        .additional_browser_args(&view::args(app));
    #[cfg(target_os = "macos")]
    let builder = crate::window::with_buttons(builder);
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    crate::window::settle(app, &app.window_name());
    // As for the app's own window: the resizing edges of one without a frame.
    let _ = window.set_resizable(true);
    #[cfg(windows)]
    crate::marks::wear(&window, crate::apart::Side::Browser);
    // Its tabs are in the same profile, and none of them is there yet.
    if let Some(page) = app.get_webview(&app.window_name()) {
        view::stop_trackers(&page);
        super::alive::watch(&page);
    }
    let _ = window.show();
    let _ = window.set_focus();
    let at = app.clone();
    window.on_window_event(move |event| match event {
        WindowEvent::Moved(_) => super::moved(&at),
        WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. } => {
            #[cfg(target_os = "macos")]
            crate::window::settle(&at, &at.window_name());
            tell(&at);
            arrange(&at);
        }
        WindowEvent::Destroyed => closed(&at),
        _ => {}
    });
    Ok(())
}

/// Its window is gone, and all of it goes.
fn closed(app: &Space) {
    if with(app, |i| std::mem::replace(&mut i.gone, true)) {
        return;
    }
    app.close_popups();
    close_views(app);
    with(app, |i| i.book = Default::default());
    app.state::<Shell>().web.forget(app.no());
    #[cfg(target_os = "macos")]
    super::mac::forget(app, app.no());
    let at = dir(app);
    let handle = AppHandle::clone(app);
    tauri::async_runtime::spawn(async move {
        // The engine lets go of its folder when it has ended.
        for _ in 0..60 {
            let at = at.clone();
            let gone = tauri::async_runtime::spawn_blocking(move || clear(&at)).await;
            if gone.unwrap_or(false) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        // Closed last, after the app's own window: then nothing is left to stay for.
        crate::window::left_alone(&handle);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_folders_of_private_windows_are_deleted() {
        assert!(is_ours("1766650000000000000-512"));
        for not in [
            "", "-", "web", "12", "12-", "-12", "1-2-3", "../1-2", "12-x",
        ] {
            assert!(!is_ours(not), "{not}");
        }
        let at = tempfile::tempdir().unwrap();
        let one = at.path().join("1-512");
        std::fs::create_dir_all(one.join("EBWebView")).unwrap();
        std::fs::write(one.join("EBWebView/x"), "x").unwrap();
        assert!(clear(&one) && !one.exists());
        // Not there is as good as gone; a file is not one of them.
        assert!(clear(&one));
        std::fs::write(&one, "x").unwrap();
        assert!(!clear(&one) && one.exists());
    }

    #[test]
    fn its_page_reaches_nothing_of_the_persons_own() {
        for op in [
            "agent",
            "keep",
            "chat",
            "tie",
            "project",
            "app",
            "panel",
            "bookmarks",
            "bookmark",
            "mark",
            "vault-lock",
            "vault-lock-now",
            "sites",
            "sites-ask",
            "sites-answer",
            "search",
            "strip",
            "show",
            "hide",
            "profile",
            "profiles",
            "profile-remove",
        ] {
            assert!(!may_ask(op), "{op}");
        }
        assert!(may_ask("zoom"));
    }
}
