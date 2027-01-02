//! The menus at the top of a Mac's screen. They also are what makes ⌘C, ⌘V and the like work in a
//! page there, and a key that stands in one is taken before any page gets it: so only keys that
//! no page of ours uses, or that do the same thing in both.

use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu,
};
use tauri::{AppHandle, Wry};

use crate::apart::{self, Asked, Side};
use crate::{init_script, promptly, sizes, window};

/// What one of the app's own entries does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Does {
    Settings,
    Print,
    Reload,
    /// Larger, smaller, or 100%.
    Size(Option<bool>),
    Show(Side),
    Own(Side),
    Together,
}

/// The tray's menu has names of its own (`tray.rs`), and both hear of every entry.
const OURS: &str = "bar:";

impl Does {
    fn name(self) -> String {
        let name = match self {
            Does::Settings => "settings",
            Does::Print => "print",
            Does::Reload => "reload",
            Does::Size(Some(true)) => "larger",
            Does::Size(Some(false)) => "smaller",
            Does::Size(None) => "actual",
            Does::Show(side) => return format!("{OURS}show-{}", side.name()),
            Does::Own(side) => return format!("{OURS}own-{}", side.name()),
            Does::Together => "together",
        };
        format!("{OURS}{name}")
    }

    fn named(name: &str) -> Option<Self> {
        let sides = Side::ALL
            .into_iter()
            .flat_map(|s| [Does::Show(s), Does::Own(s)]);
        [
            Does::Settings,
            Does::Print,
            Does::Reload,
            Does::Size(Some(true)),
            Does::Size(Some(false)),
            Does::Size(None),
            Does::Together,
        ]
        .into_iter()
        .chain(sides)
        .find(|d| d.name() == name)
    }
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |does: Does, text: &str, keys: Option<&str>| {
        MenuItem::with_id(app, does.name(), text, true, keys)
    };
    let line = || PredefinedMenuItem::separator(app);
    let about = AboutMetadata {
        name: Some("Promptly".into()),
        version: Some(app.package_info().version.to_string()),
        copyright: app.config().bundle.copyright.clone(),
        icon: app.default_window_icon().cloned(),
        ..Default::default()
    };
    let own = Submenu::with_items(
        app,
        "Promptly",
        true,
        &[
            &PredefinedMenuItem::about(app, Some("About Promptly"), Some(about))?,
            &line()?,
            &item(Does::Settings, "Settings…", Some("CmdOrCtrl+,"))?,
            &line()?,
            &PredefinedMenuItem::services(app, None)?,
            &line()?,
            &PredefinedMenuItem::hide(app, Some("Hide Promptly"))?,
            &PredefinedMenuItem::hide_others(app, None)?,
            &PredefinedMenuItem::show_all(app, None)?,
            &line()?,
            &PredefinedMenuItem::quit(app, Some("Quit Promptly"))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        "File",
        true,
        &[
            &PredefinedMenuItem::close_window(app, Some("Close Window"))?,
            &line()?,
            &item(Does::Print, "Print…", Some("CmdOrCtrl+P"))?,
        ],
    )?;
    let edit = Submenu::with_items(
        app,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &line()?,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &PredefinedMenuItem::select_all(app, None)?,
        ],
    )?;
    let sides = || Side::ALL.into_iter().filter(|s| s.is_there(app));
    let several = sides().count() > 1;
    let view = Submenu::new(app, "View", true)?;
    if several {
        for (n, side) in sides().enumerate() {
            let keys = format!("CmdOrCtrl+{}", n + 1);
            view.append(&item(Does::Show(side), side.short(), Some(&keys))?)?;
        }
        view.append(&line()?)?;
    }
    let rest: [&dyn IsMenuItem<Wry>; 7] = [
        &item(Does::Reload, "Reload", Some("CmdOrCtrl+R"))?,
        &line()?,
        &item(Does::Size(None), "Actual Size", Some("CmdOrCtrl+0"))?,
        &item(Does::Size(Some(true)), "Zoom In", Some("CmdOrCtrl+="))?,
        &item(Does::Size(Some(false)), "Zoom Out", Some("CmdOrCtrl+-"))?,
        &line()?,
        &PredefinedMenuItem::fullscreen(app, None)?,
    ];
    view.append_items(&rest)?;
    let windows = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, Some("Zoom"))?,
            &line()?,
        ],
    )?;
    if several {
        for side in sides() {
            let text = format!("{} in Its Own Window", side.short());
            windows.append(&item(Does::Own(side), &text, None)?)?;
        }
        windows.append(&item(Does::Together, "All in One Window", None)?)?;
        windows.append(&line()?)?;
    }
    windows.append(&PredefinedMenuItem::bring_all_to_front(app, None)?)?;
    let help = Submenu::new(app, "Help", true)?;
    let all = Menu::with_items(app, &[&own, &file, &edit, &view, &windows, &help])?;
    Ok(all)
}

/// Puts the menus there, or anew when Projects was turned on or off.
pub fn set(app: &AppHandle) {
    let done = menu(app).and_then(|menu| {
        app.set_menu(menu.clone())?;
        // The system adds its own to these two: the open windows, and the search field.
        #[cfg(target_os = "macos")]
        for entry in menu.items()? {
            if let Some(sub) = entry.as_submenu() {
                match sub.text()?.as_str() {
                    "Window" => sub.set_as_windows_menu_for_nsapp()?,
                    "Help" => sub.set_as_help_menu_for_nsapp()?,
                    _ => {}
                }
            }
        }
        Ok(())
    });
    if let Err(e) = done {
        tracing::warn!("the menus could not be made: {e}");
    }
}

pub fn chosen(app: &AppHandle, event: &MenuEvent) {
    let Some(does) = Does::named(event.id().as_ref()) else {
        return;
    };
    match does {
        Does::Settings => {
            window::show_front(app);
            let page = sizes::page_in_front(app).or_else(|| window::page(app));
            if let Some(page) = page {
                let _ = page.eval(init_script::settings("general"));
            }
        }
        #[cfg(target_os = "macos")]
        Does::Print | Does::Reload if crate::web::from_menu(app, does == Does::Print) => {}
        Does::Print => promptly::print(app),
        Does::Reload => promptly::reload(app),
        Does::Size(up) => {
            if let Some(side) = sizes::in_front(app) {
                sizes::change(app, side, up);
            }
        }
        Does::Show(side) => {
            apart::front(app, side);
            if !apart::is_out(app, side) {
                promptly::show(app, side == Side::Promptly);
            }
        }
        Does::Own(side) => apart::open_asked(app, Asked::Only(side)),
        Does::Together => apart::open_asked(app, Asked::Multi),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_entry_is_known_by_its_name_and_the_trays_are_not() {
        for does in [
            Does::Settings,
            Does::Size(None),
            Does::Size(Some(true)),
            Does::Show(Side::Projects),
            Does::Own(Side::Projects),
            Does::Together,
        ] {
            assert_eq!(Does::named(&does.name()), Some(does));
            assert_eq!(Side::named(&does.name()), None);
        }
        for trays in ["quit", "multi", "promptly", "projects", ""] {
            assert_eq!(Does::named(trays), None, "{trays}");
        }
    }
}
