//! Quitting. Whichever way the app is asked to end (the window's close button when there is no
//! Promptly server to stay for, Quit in the tray, `__PP_SHELL__.quit()`), the engine and every terminal are stopped first, waiting at
//! most `engine::STOP_LIMIT`, so no agent program or shell is left running.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use tauri::{AppHandle, ExitRequestApi, Manager};

use crate::state::{lock, Shell};
use crate::{engine, update, window};

static BEGUN: OnceLock<Instant> = OnceLock::new();
/// The app starts again once it has ended.
static AGAIN: AtomicBool = AtomicBool::new(false);

/// The app has started.
pub fn begun() {
    let _ = BEGUN.set(Instant::now());
}

/// The app was asked to end (`RunEvent::ExitRequested`). Holds the exit until the engine has
/// stopped, then lets it through.
pub fn exit_requested(app: &AppHandle, api: &ExitRequestApi) {
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    if shell.stopped.load(Ordering::SeqCst) {
        return;
    }
    api.prevent_exit();
    quit(app);
}

/// The app is ending now, and no one may hold it up any more. A Mac's own Quit (⌘Q, the Dock, the
/// computer shutting down) comes here without asking first, so the engine is stopped here, while
/// the system waits. Nothing is left to do when it ended by [`quit`].
pub fn exiting(app: &AppHandle) {
    let Some(shell) = app.try_state::<Shell>() else {
        return;
    };
    if shell.stopping.swap(true, Ordering::SeqCst) {
        // `quit` is at it, or has done it.
        let since = Instant::now();
        while !shell.stopped.load(Ordering::SeqCst) && since.elapsed() < engine::STOP_LIMIT {
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        return;
    }
    tracing::info!("the system ends the app: stopping the engine");
    window::remember(app);
    window::save(app);
    crate::apart::hide_all(app);
    let running = lock(&shell.engine).take();
    let feed = shell.promptly.feed.clone();
    let in_time = tauri::async_runtime::block_on(engine::stop(running, feed));
    shell.stopped.store(true, Ordering::SeqCst);
    tracing::info!(in_time, "engine stopped; exiting");
    tracing::info!("{}", crate::logs::END);
    crate::logs::settle();
}

/// Begins quitting: hides the window, stops the engine, then exits. Asking again while that
/// is under way does nothing.
pub fn quit(app: &AppHandle) {
    quit_and(app, None);
}

/// The window can do nothing any more: the app ends as it always does, and starts again. Not one
/// that has only just started, which would go on doing so.
#[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
pub fn start_again(app: &AppHandle) {
    let long = BEGUN.get().is_some_and(|at| at.elapsed().as_secs() > 60);
    tracing::error!(
        again = long,
        "the engine of the app's own page ended by itself"
    );
    AGAIN.store(long, Ordering::SeqCst);
    quit(app);
}

/// Quits, and with an `installer` (a new version that `update` has checked) starts it last of
/// all, once nothing of the app is left running.
pub fn quit_and(app: &AppHandle, installer: Option<PathBuf>) {
    let Some(shell) = app.try_state::<Shell>() else {
        app.exit(0);
        return;
    };
    if shell.stopping.swap(true, Ordering::SeqCst) {
        return;
    }
    tracing::info!("quitting: stopping the engine");
    window::remember(app);
    window::save(app);
    crate::browser::close(app);
    crate::web::close_private(app);
    crate::apart::hide_all(app);
    if let Some(main) = window::main(app) {
        let _ = main.hide();
    }
    let running = lock(&shell.engine).take();
    let feed = shell.promptly.feed.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        crate::web::end(&handle).await;
        let in_time = engine::stop(running, feed).await;
        tracing::info!(in_time, "engine stopped; exiting");
        handle
            .state::<Shell>()
            .stopped
            .store(true, Ordering::SeqCst);
        if let Some(file) = installer {
            update::run(&file);
        }
        tracing::info!("{}", crate::logs::END);
        crate::logs::settle();
        if AGAIN.load(Ordering::SeqCst) {
            return handle.request_restart();
        }
        handle.exit(0);
    });
}
