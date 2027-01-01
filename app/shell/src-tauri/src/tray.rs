//! The tray icon (Open, Quit, the unread count in its tooltip) and the taskbar badge.
//!
//! On Linux the tray needs the system's AppIndicator library, and a tray icon there has no
//! tooltip; the count shows on the launcher icon where the desktop supports that.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::apart::{self, Asked, Side};
use crate::state::{lock, Shell};
use crate::{lifecycle, window};

const TRAY: &str = "tray";
const NAME: &str = "Promptly";

/// The same choices as a right-click on the app's icon in the taskbar (`jump.rs`).
fn menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(app, &[&item("multi", "Multi")?])?;
    for side in Side::ALL {
        if side.is_there(app) {
            menu.append(&item(side.name(), side.short())?)?;
        }
    }
    menu.append(&PredefinedMenuItem::separator(app)?)?;
    menu.append(&item("quit", "Quit Promptly")?)?;
    Ok(menu)
}

/// Projects was turned on or off.
pub fn sides_changed(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY), menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
    #[cfg(windows)]
    crate::jump::list(app);
    #[cfg(target_os = "macos")]
    crate::menubar::set(app);
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let menu = menu(app)?;
    let mut builder = TrayIconBuilder::with_id(TRAY)
        .tooltip(NAME)
        .menu(&menu)
        // On a Mac a click on one opens its menu.
        .show_menu_on_left_click(cfg!(target_os = "macos"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "quit" => lifecycle::quit(app),
            "multi" => apart::open_asked(app, Asked::Multi),
            name => {
                if let Some(side) = Side::named(name) {
                    apart::open_asked(app, Asked::Only(side));
                }
            }
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if cfg!(target_os = "macos") {
                    return;
                }
                window::show_front(tray.app_handle());
            }
        });
    // A Mac draws it itself, light or dark as its menu bar is.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .icon(tauri::include_image!("icons/menubar.png"))
            .icon_as_template(true);
    }
    #[cfg(not(target_os = "macos"))]
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// The text the tray shows for an unread count.
pub fn tooltip(count: u32, booking: bool) -> String {
    match count {
        _ if booking => format!("{NAME}: booking something for you"),
        0 => NAME.to_owned(),
        1 => format!("{NAME}: 1 unread"),
        n => format!("{NAME}: {n} unread"),
    }
}

/// Shows the unread count: the tray's tooltip everywhere, a dot on the taskbar button on
/// Windows, the launcher's count on Linux desktops that have one. It is the sum of both sides.
pub fn refresh_badge(app: &AppHandle) {
    let shell = app.state::<Shell>();
    let promptly = lock(&shell.promptly.live).unread;
    let count = promptly.saturating_add(*lock(&shell.projects_unread));
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_tooltip(Some(tooltip(
            count,
            shell.promptly.feed.status().booking.working,
        )));
    }
    #[cfg(target_os = "macos")]
    if count > 0 {
        ask_for_the_dock(app);
    }
    for window in apart::windows(app) {
        #[cfg(windows)]
        let _ = window.set_overlay_icon((count > 0).then(dot));
        #[cfg(not(windows))]
        let _ = window.set_badge_count((count > 0).then_some(count as i64));
    }
}

/// A Mac shows a number on the app's icon in the Dock only once the person has allowed
/// notifications, and one from before is not shown afterwards: it is set again. Once a run.
#[cfg(target_os = "macos")]
fn ask_for_the_dock(app: &AppHandle) {
    static ASKED: std::sync::Once = std::sync::Once::new();
    ASKED.call_once(|| {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if crate::mac::notes::allowed().is_ok() {
                let inner = app.clone();
                let _ = app.run_on_main_thread(move || refresh_badge(&inner));
            }
        });
    });
}

/// A small round dot, drawn here so there is no extra image to ship.
#[cfg(windows)]
fn dot() -> tauri::image::Image<'static> {
    const SIZE: u32 = 32;
    let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
    let centre = (SIZE as f32 - 1.0) / 2.0;
    for y in 0..SIZE {
        for x in 0..SIZE {
            let distance = ((x as f32 - centre).powi(2) + (y as f32 - centre).powi(2)).sqrt();
            let alpha = ((centre - distance).clamp(0.0, 1.0) * 255.0) as u8;
            rgba.extend_from_slice(&[0xD9, 0x4F, 0x3D, alpha]);
        }
    }
    tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tooltip_says_the_count() {
        assert_eq!(tooltip(0, false), "Promptly");
        assert_eq!(tooltip(1, false), "Promptly: 1 unread");
        assert_eq!(tooltip(42, false), "Promptly: 42 unread");
        assert_eq!(tooltip(3, true), "Promptly: booking something for you");
    }
}
