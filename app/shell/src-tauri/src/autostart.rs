//! "Open Promptly when I sign in". Off until the person turns it on.
//!
//! * Windows: a value named after the app's id in the per-user Run list
//!   (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`), holding this program's quoted path.
//! * Linux: an XDG autostart entry, `$XDG_CONFIG_HOME/autostart/<app id>.desktop` (or under
//!   `~/.config`), whose `Exec` is this program's path (the AppImage's own path when run
//!   from one).
//!
//! * Mac: the app itself in the system's list of login items (`mac/login.rs`).
//!
//! Only this program's own entry counts as on: one left by a copy somewhere else is off, and
//! turning the setting on replaces it. Nothing from the page reaches the entry but the yes
//! or no.

use std::path::Path;
#[cfg(not(target_os = "macos"))]
use std::path::PathBuf;

/// The entry's name: the app's identifier, so it cannot collide with another program's.
#[cfg_attr(target_os = "macos", allow(dead_code))]
pub const ENTRY: &str = "org.promptly.projects";
#[cfg(windows)]
const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";

/// The Windows Run entry for `exe`: its full path in quotes and nothing else. `None` for a
/// path that is not absolute or cannot be quoted safely.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn run_command(exe: &Path) -> Option<String> {
    let text = exe.to_str()?;
    if !exe.is_absolute()
        || text.contains('"')
        || text.chars().any(char::is_control)
        || text.len() > 1000
    {
        return None;
    }
    Some(format!("\"{text}\""))
}

/// The XDG autostart file for `exe`. `None` for a path that is not absolute or holds a
/// character the desktop-entry format would need escaping for (such a path is refused
/// rather than escaped).
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn desktop_entry(exe: &Path) -> Option<String> {
    let text = exe.to_str()?;
    let unsafe_char =
        |c: char| c.is_control() || matches!(c, '"' | '\'' | '\\' | '`' | '$' | '%' | '=' | ';');
    if !exe.is_absolute() || text.chars().any(unsafe_char) || text.len() > 1000 {
        return None;
    }
    Some(format!(
        "[Desktop Entry]\nType=Application\nName=Promptly\nExec=\"{text}\"\nTerminal=false\nX-GNOME-Autostart-enabled=true\n"
    ))
}

/// Is a stored Run value ours, for this very program?
#[cfg_attr(not(windows), allow(dead_code))]
pub fn is_our_run_command(stored: &str, exe: &Path) -> bool {
    run_command(exe).is_some_and(|c| c.eq_ignore_ascii_case(stored.trim()))
}

/// Is a stored Run value that of the app from when it was called Promptly Projects?
#[cfg_attr(not(windows), allow(dead_code))]
fn is_from_before(stored: &str) -> bool {
    stored
        .trim()
        .trim_matches('"')
        .to_ascii_lowercase()
        .ends_with(r"\promptly projects\promptly-projects.exe")
}

/// The app has another name and place since 0.4: an entry for the old one goes on for this one.
#[cfg(windows)]
pub fn carry_over() {
    let installed =
        std::env::current_exe().is_ok_and(|exe| exe.with_file_name("uninstall.exe").is_file());
    let stored = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY)
        .and_then(|run| run.get_value::<String, _>(ENTRY));
    if installed && stored.is_ok_and(|s| is_from_before(&s)) {
        if let Err(e) = set(true) {
            tracing::warn!("{e}");
        }
    }
}

#[cfg(not(windows))]
pub fn carry_over() {}

/// Is a stored autostart file ours, for this very program? (Its line endings may be `\r\n`.)
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
pub fn is_our_desktop_entry(stored: &str, exe: &Path) -> bool {
    let Some(ours) = desktop_entry(exe) else {
        return false;
    };
    let exec = |text: &str| {
        text.lines()
            .map(|l| l.trim_end_matches('\r').trim())
            .find(|l| l.starts_with("Exec="))
            .map(str::to_owned)
    };
    exec(stored).is_some() && exec(stored) == exec(&ours)
}

/// The program that should be opened at sign-in: this one, or on Linux the AppImage it was
/// started from.
#[cfg(not(target_os = "macos"))]
fn program() -> Result<PathBuf, String> {
    #[cfg(target_os = "linux")]
    if let Some(image) = std::env::var_os("APPIMAGE")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
    {
        return Ok(image);
    }
    std::env::current_exe().map_err(|_| "The app could not find its own program file.".to_owned())
}

#[cfg(windows)]
pub fn is_on() -> bool {
    let Ok(exe) = program() else { return false };
    let Ok(run) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER).open_subkey(RUN_KEY)
    else {
        return false;
    };
    run.get_value::<String, _>(ENTRY)
        .is_ok_and(|stored| is_our_run_command(&stored, &exe))
}

#[cfg(windows)]
pub fn set(on: bool) -> Result<(), String> {
    let failed = |_| "Windows did not let the app change its sign-in setting.".to_owned();
    let (run, _) = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .create_subkey(RUN_KEY)
        .map_err(failed)?;
    if on {
        let exe = program()?;
        let entry = run_command(&exe).ok_or_else(|| {
            "This copy of the app is in a folder that can't be opened at sign-in.".to_owned()
        })?;
        run.set_value(ENTRY, &entry).map_err(failed)
    } else {
        match run.delete_value(ENTRY) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e)),
            _ => Ok(()),
        }
    }
}

#[cfg(target_os = "macos")]
pub use crate::mac::login::{is_on, set};

#[cfg(target_os = "linux")]
fn autostart_file() -> Result<PathBuf, String> {
    let dir = |name: &str| {
        std::env::var_os(name)
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    };
    let config = dir("XDG_CONFIG_HOME")
        .or_else(|| dir("HOME").map(|h| h.join(".config")))
        .ok_or_else(|| "There is no settings folder to put the sign-in entry in.".to_owned())?;
    Ok(config.join("autostart").join(format!("{ENTRY}.desktop")))
}

#[cfg(target_os = "linux")]
pub fn is_on() -> bool {
    let (Ok(exe), Ok(file)) = (program(), autostart_file()) else {
        return false;
    };
    std::fs::read_to_string(file).is_ok_and(|stored| is_our_desktop_entry(&stored, &exe))
}

#[cfg(target_os = "linux")]
pub fn set(on: bool) -> Result<(), String> {
    let file = autostart_file()?;
    let failed = |_| "The sign-in entry could not be changed.".to_owned();
    if on {
        let exe = program()?;
        let entry = desktop_entry(&exe).ok_or_else(|| {
            "This copy of the app is in a folder that can't be opened at sign-in.".to_owned()
        })?;
        if let Some(dir) = file.parent() {
            std::fs::create_dir_all(dir).map_err(failed)?;
        }
        std::fs::write(&file, entry).map_err(failed)
    } else {
        match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(failed(e)),
            _ => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    const EXE: &str = r"C:\Users\Sam Jones\AppData\Local\Promptly\promptly.exe";
    #[cfg(not(windows))]
    const EXE: &str = "/home/sam jones/Apps/Promptly.AppImage";

    #[test]
    fn the_run_entry_is_the_quoted_path_and_nothing_else() {
        let exe = Path::new(EXE);
        assert_eq!(run_command(exe).unwrap(), format!("\"{EXE}\""));
        assert!(is_our_run_command(&format!(" \"{EXE}\" "), exe));
        assert!(!is_our_run_command(EXE, exe));
        assert!(!is_our_run_command(&format!("\"{EXE}\" --evil"), exe));
        assert!(!is_our_run_command("\"C:\\Elsewhere\\promptly.exe\"", exe));
        assert_eq!(run_command(Path::new("promptly.exe")), None);
        assert_eq!(run_command(Path::new("")), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn the_desktop_entry_runs_this_program() {
        let exe = Path::new(EXE);
        let entry = desktop_entry(exe).unwrap();
        assert!(entry.starts_with("[Desktop Entry]\n"));
        assert!(entry.contains(&format!("\nExec=\"{EXE}\"\n")));
        assert!(is_our_desktop_entry(&entry, exe));
        assert!(is_our_desktop_entry(&entry.replace('\n', "\r\n"), exe));
        assert!(!is_our_desktop_entry(
            "[Desktop Entry]\nExec=\"/opt/other\"\n",
            exe
        ));
        assert!(!is_our_desktop_entry("", exe));
    }

    #[cfg(not(windows))]
    #[test]
    fn odd_paths_are_refused_for_the_desktop_entry() {
        for bad in [
            "relative/app",
            "/tmp/a\"b",
            "/tmp/$HOME/app",
            "/tmp/100%/app",
            "/tmp/a\nExec=/bin/sh",
            "/tmp/a`id`",
        ] {
            assert_eq!(desktop_entry(Path::new(bad)), None, "{bad:?}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn odd_paths_are_refused_for_the_desktop_entry() {
        // Backslashes would need escaping in a desktop entry; it only exists on Linux.
        assert_eq!(desktop_entry(Path::new(EXE)), None);
    }

    #[test]
    fn an_entry_from_before_the_app_was_renamed_is_known() {
        assert!(is_from_before(
            r#""C:\Users\Sam\AppData\Local\Promptly Projects\promptly-projects.exe""#
        ));
        for other in [
            r#""C:\Users\Sam\AppData\Local\Promptly\promptly.exe""#,
            r"C:\x\promptly-projects.exe",
            "",
        ] {
            assert!(!is_from_before(other), "{other}");
        }
    }

    #[test]
    fn the_entry_has_the_apps_own_name() {
        assert_eq!(ENTRY, "org.promptly.projects");
    }
}
