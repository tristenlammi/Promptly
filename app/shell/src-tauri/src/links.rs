//! Promptly as the computer's browser: the links Windows hands over, and whether it is the one
//! the person chose. What makes Windows offer it is written by the installer
//! (`installer-hooks.nsh`); choosing it is only possible in Windows' own settings.

use std::path::Path;

use url::Url;

/// Its name in Windows' list, and what it calls the pages it opens. As in `installer-hooks.nsh`.
#[cfg(windows)]
const NAME: &str = "Promptly";
#[cfg(windows)]
const PAGES: &str = "PromptlyHTML";

/// What the app was started with, if that is a page: a web address, or a page saved on this
/// computer. Anything may stand there, as any program can start this one.
pub fn asked(args: &[String]) -> Option<Url> {
    let first = args.get(1)?;
    crate::checks::external_url(first).or_else(|| saved_page(Path::new(first)))
}

/// What macOS hands over, which is as little to be trusted.
#[cfg(target_os = "macos")]
pub fn handed(url: &Url) -> Option<Url> {
    crate::checks::external_url(url.as_str()).or_else(|| saved_page(&url.to_file_path().ok()?))
}

/// Opens it in the browser, in front.
pub fn opens(app: &tauri::AppHandle, url: Url) {
    crate::apart::front(app, crate::apart::Side::Browser);
    crate::web::open_link(app, url);
}

fn saved_page(path: &Path) -> Option<Url> {
    let url = Url::from_file_path(path).ok()?;
    (is_saved_page(&url) && path.is_file()).then_some(url)
}

/// A page in a file of this computer. Not one on another: looking there would sign in to it.
pub fn is_saved_page(url: &Url) -> bool {
    let path = url.path().to_ascii_lowercase();
    url.scheme() == "file"
        && url.host_str().is_none_or(str::is_empty)
        && (!cfg!(windows) || path.as_bytes().get(1..4).is_some_and(on_a_drive))
        && (path.ends_with(".html") || path.ends_with(".htm"))
}

/// `c:/`: a file on a drive of this computer.
fn on_a_drive(start: &[u8]) -> bool {
    start[0].is_ascii_alphabetic() && start[1..] == *b":/"
}

/// Is it the browser that links open in? `None`: Windows does not offer it, as with a copy that
/// was not installed.
#[cfg(windows)]
pub fn is_default() -> Option<bool> {
    let user = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER);
    user.open_subkey(r"Software\RegisteredApplications")
        .and_then(|k| k.get_value::<String, _>(NAME))
        .ok()?;
    let at = r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https";
    // The newer place first: where there is one, the other is no longer looked at.
    let chosen = [r"UserChoiceLatest\ProgId", "UserChoice"]
        .iter()
        .find_map(|k| {
            let k = user.open_subkey(format!(r"{at}\{k}")).ok()?;
            k.get_value::<String, _>("ProgId").ok()
        });
    Some(chosen.is_some_and(|c| c.eq_ignore_ascii_case(PAGES)))
}

/// See above. `None` for one that is not in an app's folder: macOS knows only those.
#[cfg(target_os = "macos")]
pub fn is_default() -> Option<bool> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSBundle, NSString, NSURL};
    NSBundle::mainBundle().bundleIdentifier()?;
    let own = NSBundle::mainBundle().bundleURL().path()?;
    let any = NSURL::URLWithString(&NSString::from_str("https://example.org"))?;
    let now = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&any);
    let now = now.and_then(|u| u.path());
    Some(now.is_some_and(|now| now.to_string() == own.to_string()))
}

/// Has macOS ask the person whether this is to be their browser.
#[cfg(target_os = "macos")]
pub async fn choose() -> Result<(), String> {
    use block2::RcBlock;
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{NSBundle, NSError, NSString};
    let (tx, rx) = tokio::sync::oneshot::channel();
    {
        let tx = std::sync::Mutex::new(Some(tx));
        let done = RcBlock::new(move |e: *mut NSError| {
            // SAFETY: an error, or nothing, for the length of this call.
            let why = unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string());
            if let Some(tx) = crate::state::lock(&tx).take() {
                let _ = tx.send(why);
            }
        });
        // One of the two stands for both.
        NSWorkspace::sharedWorkspace()
            .setDefaultApplicationAtURL_toOpenURLsWithScheme_completionHandler(
                &NSBundle::mainBundle().bundleURL(),
                &NSString::from_str("http"),
                Some(&done),
            );
    }
    // The person may take their time, or say no: that is no error of the app's.
    let wait = std::time::Duration::from_secs(120);
    if let Ok(Ok(Some(why))) = tokio::time::timeout(wait, rx).await {
        tracing::info!("not the default browser: {why}");
    }
    Ok(())
}

/// Opens Windows' settings where it can be chosen. Settings is ended first: it stays around after
/// its window is closed and keeps the list of apps it read then, so a browser installed since has
/// an empty page there ("We couldn't find anything to show here").
#[cfg(windows)]
pub async fn choose() -> Result<(), String> {
    end_settings().await;
    open::that_detached(format!("ms-settings:defaultapps?registeredAppUser={NAME}"))
        .map_err(|_| "Windows' settings did not open. Look for Default apps there.".to_owned())
}

/// Nothing is said when this does not work: the page then opens as it would have.
#[cfg(windows)]
async fn end_settings() {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let Some(windows) = std::env::var_os("SystemRoot") else {
        return;
    };
    let ended = tokio::process::Command::new(Path::new(&windows).join(r"System32\taskkill.exe"))
        .args(["/F", "/IM", "SystemSettings.exe"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
    let wait = std::time::Duration::from_secs(3);
    if matches!(tokio::time::timeout(wait, ended).await, Ok(Ok(s)) if s.success()) {
        // Windows needs a moment before it starts a new one instead of waking the ended one.
        tokio::time::sleep(std::time::Duration::from_millis(400)).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with(arg: &str) -> Option<String> {
        asked(&["promptly.exe".into(), arg.into()]).map(|u| u.to_string())
    }

    #[test]
    fn a_link_is_opened_and_nothing_else() {
        let link = "https://example.org/a?b=c%20d#e";
        assert_eq!(with(link).as_deref(), Some(link));
        assert_eq!(asked(&["promptly.exe".into()]), None);
        for no in [
            "",
            "--replace",
            "mcp-bridge",
            "javascript:alert(1)",
            "https://who:secret@example.org/",
            "ms-settings:defaultapps",
            "file:///C:/Windows/win.ini",
            "example.org",
        ] {
            assert_eq!(with(no), None, "{no}");
        }
    }

    #[test]
    fn a_page_on_this_computer_and_not_on_another() {
        let dir = std::env::temp_dir().join(format!("pp-links-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        for name in ["A page.HTML", "notes.txt"] {
            std::fs::write(dir.join(name), "x").unwrap();
        }
        let page = with(dir.join("A page.HTML").to_str().unwrap()).unwrap();
        assert!(page.starts_with("file:///") && page.ends_with("/A%20page.HTML"));
        assert_eq!(with(dir.join("notes.txt").to_str().unwrap()), None);
        assert_eq!(with(dir.join("gone.html").to_str().unwrap()), None);
        assert_eq!(with(r"\\server\share\a.html"), None);
        for no in ["file://server/share/a.html", "https://x.example/a.html"] {
            assert!(!is_saved_page(&Url::parse(no).unwrap()), "{no}");
        }
        // Windows alone takes two strokes at the start for another computer, and has no file
        // that is not on a drive.
        for odd in [
            "file:////server/a.html",
            "file://///server/a.html",
            "file:///server/a.html",
        ] {
            let taken = is_saved_page(&Url::parse(odd).unwrap());
            assert_eq!(taken, !cfg!(windows), "{odd}");
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
