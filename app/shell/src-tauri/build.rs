//! Chooses the page to bundle (see `src/frontend.rs`) and runs Tauri's build step.
//!
//! Naming the shell's commands here is what makes Tauri check every call against a
//! capability: without the list the page could call any command; with it, the main window
//! gets only what `capabilities/main.json` grants (and Promptly's page what `promptly::bridge` does).

#[path = "src/frontend.rs"]
mod frontend;

use std::path::Path;

const COMMANDS: &[&str] = &[
    "shell_pick_folder",
    "shell_pick_file",
    "shell_notify",
    "shell_open_external",
    "shell_set_badge",
    "shell_info",
    "shell_set_open_at_login",
    "shell_get_open_at_login",
    "shell_quit",
    "shell_browser_open",
    "shell_browser_drive",
    "shell_browser_state",
    "shell_browser_show",
    "shell_capture",
    "shell_report",
    "shell_web",
    "shell_booking",
    "shell_update_state",
    "shell_update_look",
    "shell_update_install",
    "shell_update_auto",
    "shell_promptly_state",
    "shell_promptly_show",
    "shell_apart",
    "shell_promptly_connect",
    "shell_promptly_disconnect",
    "shell_promptly_home",
    "shell_promptly_reload",
    "shell_size",
    "shell_promptly_lend",
    "shell_promptly_lend_end",
    "shell_promptly_lend_agent",
    "shell_promptly_projects",
    "shell_promptly_use_projects",
    "shell_promptly_device",
    "shell_promptly_device_remove",
    "shell_there_open",
    "shell_there",
    "desktop_info",
    "desktop_open_external",
    "desktop_notify",
    "desktop_badge",
    "desktop_look",
    "desktop_vault",
    "desktop_settings",
    "desktop_size",
];

/// The icons of the browser and of Projects, beside the program's own (`src/marks.rs`).
const MARKS: [(u16, &str); 2] = [(40001, "icons/browser.ico"), (40002, "icons/projects.ico")];

/// The browser side is there on Windows and on a Mac, unless it was left out.
fn browser() {
    println!("cargo:rustc-check-cfg=cfg(has_browser)");
    let system = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let wanted = std::env::var_os("CARGO_FEATURE_BROWSER").is_some();
    if wanted && ["windows", "macos"].contains(&system.as_str()) {
        println!("cargo:rustc-cfg=has_browser");
    }
}

fn main() {
    browser();
    let ui_dist = Path::new(frontend::UI_DIST);
    let choice = frontend::choose(ui_dist);
    // Build again when the UI is built (or removed). Watching `ui/` while `dist` is missing
    // sees `dist` appear; once it is there, watching `dist` alone is enough.
    if ui_dist.exists() {
        println!("cargo:rerun-if-changed={}", frontend::UI_DIST);
    } else {
        println!("cargo:rerun-if-changed=../../ui");
    }
    println!("cargo:rerun-if-changed={}", frontend::FALLBACK);

    let existing = std::env::var("TAURI_CONFIG").ok();
    match frontend::tauri_config(choice, existing.as_deref()) {
        Ok(Some(config)) => {
            // For tauri-build, in this process (single-threaded here)...
            std::env::set_var("TAURI_CONFIG", &config);
            // ...and for `tauri::generate_context!`, which runs inside the compiler.
            println!("cargo:rustc-env=TAURI_CONFIG={config}");
        }
        Ok(None) => {}
        Err(e) => panic!("{e}"),
    }

    let here = std::env::var("CARGO_MANIFEST_DIR").unwrap_or_default();
    let mut windows = tauri_build::WindowsAttributes::new();
    for (number, file) in MARKS {
        println!("cargo:rerun-if-changed={file}");
        let path = format!("{here}/{file}").replace('\\', "/");
        windows = windows.append_rc_content(format!("{number} ICON \"{path}\"\n"));
    }
    let attributes = tauri_build::Attributes::new()
        .windows_attributes(windows)
        .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS));
    if let Err(e) = tauri_build::try_build(attributes) {
        panic!("tauri build step failed: {e:#}");
    }
}
