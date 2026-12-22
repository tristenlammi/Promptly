//! The tray icon (Open, Quit, the unread count in its tooltip) and the taskbar badge.
//!
//! On Linux the tray needs the system's AppIndicator library, and a tray icon there has no
//! tooltip; the count shows on the launcher icon where the desktop supports that.

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

use crate::state::{lock, Shell};
use crate::{lifecycle, window};

const TRAY: &str = "tray";
const NAME: &str = "Promptly Projects";

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Promptly Projects", true, None::<&str>)?;
    let line = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Promptly Projects", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &line, &quit])?;
    let mut builder = TrayIconBuilder::with_id(TRAY)
        .tooltip(NAME)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => window::show_front(app),
            "quit" => lifecycle::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                window::show_front(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)?;
    Ok(())
}

/// The text the tray shows for an unread count.
pub fn tooltip(count: u32) -> String {
    match count {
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
        let _ = tray.set_tooltip(Some(tooltip(count)));
    }
    let Some(main) = window::main(app) else {
        return;
    };
    #[cfg(windows)]
    {
        let _ = main.set_overlay_icon((count > 0).then(dot));
    }
    #[cfg(not(windows))]
    {
        let _ = main.set_badge_count((count > 0).then_some(count as i64));
    }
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
        assert_eq!(tooltip(0), "Promptly Projects");
        assert_eq!(tooltip(1), "Promptly Projects: 1 unread");
        assert_eq!(tooltip(42), "Promptly Projects: 42 unread");
    }
}
