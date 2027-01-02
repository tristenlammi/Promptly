//! Promptly, the desktop app. One process holds the window and the engine (`pp-engine`). A
//! switch at the top goes between the web interface of the person's Promptly server
//! (`promptly`), the browser (`web`) and, for who turned it on, Projects: the bundled UI, which
//! reaches the engine over a loopback WebSocket. The browser's side chat uses the engine too.
//!
//! Start: the single-instance check (a second launch brings the first forward and ends), the
//! engine on a free port with a fresh token, the tray, then the window with the engine's
//! address handed to the page before its own scripts run. End: see `lifecycle`.

// No console window in a release build on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod apart;
mod autostart;
mod browser;
mod capture;
mod checks;
mod commands;
mod data_dir;
// Windows Hello and what it keeps, shared with Promptly Passwords for Windows. One source: this
// is what stands between a stranger at the keyboard and the vault.
#[cfg(has_browser)]
#[rustfmt::skip]
#[cfg_attr(windows, path = "../../../../passwords/desktop/native/src/dpapi.rs")]
#[cfg_attr(target_os = "macos", path = "mac/keep.rs")]
mod dpapi;
mod engine;
#[cfg(test)]
mod frontend;
#[cfg(has_browser)]
#[rustfmt::skip]
#[path = "../../../../passwords/desktop/native/src/hello.rs"]
#[allow(dead_code)]
mod hello;
mod init_script;
#[cfg(windows)]
mod jump;
mod lifecycle;
mod limiter;
mod links;
mod logs;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(windows)]
mod marks;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
mod menubar;
mod nav;
mod notify;
mod promptly;
mod sizes;
mod state;
mod tray;
mod update;
#[cfg(has_browser)]
mod web;
#[cfg(not(has_browser))]
#[path = "web_none.rs"]
mod web;
mod window;
mod window_state;

use tauri::{Manager, RunEvent};

use crate::state::Shell;

/// For the tests in `hello`, which come with it.
#[cfg(all(test, has_browser))]
fn random_token() -> String {
    use std::sync::atomic::{AtomicU32, Ordering};
    static LAST: AtomicU32 = AtomicU32::new(0);
    format!(
        "{}-{}",
        std::process::id(),
        LAST.fetch_add(1, Ordering::Relaxed)
    )
}

fn main() {
    // Started by an agent as the go-between to the app's tools: no window, no engine.
    if let Some(code) = pp_engine::bridge::run_if_asked() {
        std::process::exit(code);
    }
    let data_dir = data_dir::data_dir();
    // The log first, so everything after it (a failure to start included) is written down:
    // a release build on Windows has no console.
    logs::init(data_dir.as_ref().ok().map(|d| d.join("shell")).as_deref());
    let data_dir = match data_dir {
        Ok(dir) => dir,
        Err(why) => fatal(&why),
    };
    // Before anything looks for a program or starts one: what the Dock hands over is next to
    // nothing. Longer than this, and the person looks at no window for a slow shell.
    #[cfg(target_os = "macos")]
    pp_proc::take_login_path(std::time::Duration::from_secs(5));

    let mut builder = tauri::Builder::default();
    // A debug build being driven by a test has its own data, and may run beside the person's.
    let driven = cfg!(debug_assertions) && std::env::var_os("PP_SHELL_DEBUG_PORT").is_some();
    if !driven {
        // First, so a second launch ends here, before it opens the database.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // A new build being tried takes the place of the one that runs.
            if cfg!(debug_assertions) && args.iter().any(|a| a == "--replace") {
                return lifecycle::quit(app);
            }
            tracing::info!("a second launch: bringing this one forward");
            match (apart::asked(&args), links::asked(&args)) {
                (Some(what), _) => apart::open_asked(app, what),
                (None, Some(url)) => links::opens(app, url),
                (None, None) => window::show_front(app),
            }
        }));
    }
    let app = builder
        .register_asynchronous_uri_scheme_protocol(promptly::there::SCHEME, |ctx, ask, to| {
            let (app, page) = (ctx.app_handle().clone(), ctx.webview_label().to_owned());
            tauri::async_runtime::spawn(async move {
                to.respond(promptly::there::file(app, page, ask).await);
            });
        })
        .invoke_handler(tauri::generate_handler![
            commands::shell_pick_folder,
            commands::shell_pick_file,
            commands::shell_notify,
            commands::shell_open_external,
            commands::shell_set_badge,
            commands::shell_info,
            commands::shell_set_open_at_login,
            commands::shell_get_open_at_login,
            commands::shell_quit,
            commands::shell_browser_open,
            commands::shell_browser_drive,
            commands::shell_browser_state,
            commands::shell_browser_show,
            commands::shell_capture,
            commands::shell_report,
            commands::shell_web,
            commands::shell_booking,
            commands::shell_update_state,
            commands::shell_update_look,
            commands::shell_update_install,
            commands::shell_update_auto,
            commands::shell_promptly_state,
            commands::shell_promptly_show,
            commands::shell_apart,
            commands::shell_promptly_connect,
            commands::shell_promptly_disconnect,
            commands::shell_promptly_home,
            commands::shell_promptly_reload,
            commands::shell_size,
            commands::shell_promptly_lend,
            commands::shell_promptly_lend_end,
            commands::shell_promptly_lend_agent,
            commands::shell_promptly_projects,
            commands::shell_promptly_use_projects,
            commands::shell_promptly_device,
            commands::shell_promptly_device_remove,
            commands::shell_there_open,
            commands::shell_there,
            promptly::bridge::desktop_info,
            promptly::bridge::desktop_open_external,
            promptly::bridge::desktop_notify,
            promptly::bridge::desktop_badge,
            promptly::bridge::desktop_look,
            promptly::bridge::desktop_vault,
            promptly::bridge::desktop_settings,
            promptly::bridge::desktop_size,
        ])
        .setup(move |app| {
            lifecycle::begun();
            // From here on this is the only copy running, so the run before is over.
            tracing::info!(
                version = %app.package_info().version,
                debug = cfg!(debug_assertions),
                "the app started"
            );
            if let Some(file) = logs::cut_short(&logs::dir(&data_dir.join("shell"))) {
                tracing::warn!(
                    "the run before did not end as it should (it crashed, was killed, or the computer shut down): {}",
                    file.file_name().unwrap_or_default().to_string_lossy()
                );
            }
            if update::install_waiting(&data_dir.join("shell")) {
                tracing::info!("{}", logs::END);
                logs::settle();
                std::process::exit(0);
            }
            let borrow = pp_feed::Borrow::new(&data_dir.join("shell").join("borrow"));
            let providers = engine::providers(borrow.provider());
            let running = match engine::start(data_dir.clone(), providers.clone()) {
                Ok(running) => running,
                Err(e) => fatal(&format!(
                    "Promptly could not start its engine.\n\n{e:#}"
                )),
            };
            let has_projects = tauri::async_runtime::block_on(running.has_projects());
            tracing::info!(port = running.port, data_dir = %data_dir.display(), "engine started");
            let url = running.ws_url();
            let away = running.away();
            let dev_url = if cfg!(dev) {
                app.config().build.dev_url.clone()
            } else {
                None
            };
            let shell_dir = data_dir.join("shell");
            let saved = window_state::load(&window_state::file(&shell_dir));
            app.manage(Shell::new(
                shell_dir,
                running,
                providers,
                borrow,
                nav::own_origins(dev_url.as_ref()),
                saved,
            ));
            promptly::settle(app.handle(), has_projects);
            autostart::carry_over();
            promptly::away::follow(app.handle(), away);
            promptly::there::follow(app.handle());
            web::sweep(app.handle());
            #[cfg(all(target_os = "macos", debug_assertions))]
            web::mac::drive::listen(app.handle());
            tray::build(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                menubar::set(app.handle());
                app.on_menu_event(|app, event| menubar::chosen(app, &event));
                notify::listen(app.handle());
            }
            #[cfg(windows)]
            {
                jump::name_process(app.handle());
                jump::list(app.handle());
            }
            let args = std::env::args().collect::<Vec<_>>();
            let only = match apart::asked(&args) {
                Some(apart::Asked::Only(side)) if side.is_there(app.handle()) => Some(side),
                _ => None,
            };
            window::open(app.handle(), &url, only.is_none())?;
            tracing::info!("window opened");
            if let Some(url) = links::asked(&args) {
                web::open_link(app.handle(), url);
            }
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // First, so that Promptly's page finds the window it belongs in.
                if let Some(side) = only {
                    apart::open_now(&handle, apart::Asked::Only(side)).await;
                }
                promptly::first_start(&handle).await;
                if let Err(e) = promptly::open(&handle).await {
                    tracing::warn!("{e}");
                }
                promptly::lend::follow(&handle).await;
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move { update::follow(&handle).await });
            Ok(())
        })
        .build(tauri::generate_context!());

    let app = match app {
        Ok(app) => app,
        Err(e) => fatal(&format!("Promptly could not start.\n\n{e}")),
    };
    app.run(|app, event| match &event {
        RunEvent::ExitRequested { api, .. } => lifecycle::exit_requested(app, api),
        RunEvent::Exit => lifecycle::exiting(app),
        // The app's icon in the Dock was clicked, or the app opened again.
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows: false,
            ..
        } => window::show_front(app),
        // A link in another app, and this is the person's browser; or a saved page.
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => urls
            .iter()
            .filter_map(links::handed)
            .for_each(|url| links::opens(app, url)),
        _ => {}
    });
}

/// Says why the app cannot start, in a plain system dialog, and ends.
fn fatal(why: &str) -> ! {
    tracing::error!("{why}");
    // It could not start, and says so: not a crash.
    tracing::info!("{}", logs::END);
    logs::settle();
    rfd::MessageDialog::new()
        .set_level(rfd::MessageLevel::Error)
        .set_title("Promptly")
        .set_description(why)
        .set_buttons(rfd::MessageButtons::Ok)
        .show();
    std::process::exit(1);
}
