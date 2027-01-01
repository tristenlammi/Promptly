//! In the browser side's place where it is not there: outside Windows, as the Passwords extension
//! and the way its pages lie in the window need WebView2. The app's page is told so and then
//! shows no Browser at the top.

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

#[derive(Default)]
pub struct Web;

/// Only the row at the top is the app's page's to size on every system.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Args {
    height: Option<f64>,
    text: Option<String>,
}

pub async fn asked(page: &tauri::Webview, op: &str, a: Args) -> Result<Value, String> {
    match op {
        "state" => Ok(json!(null)),
        "strip" => {
            if let Some(height) = a.height {
                crate::promptly::set_strip(page.app_handle(), page.label(), height);
            }
            Ok(json!(null))
        }
        // That row is the title bar on a Mac. Elsewhere the system draws one.
        "win" => {
            if cfg!(target_os = "macos") {
                let w = page.window();
                let _ = match a.text.as_deref() {
                    Some("drag") => w.start_dragging(),
                    Some("max") if w.is_maximized().unwrap_or(false) => w.unmaximize(),
                    Some("max") => w.maximize(),
                    _ => Ok(()),
                };
            }
            Ok(json!(null))
        }
        _ => Err("The browser is only in the app for Windows so far.".into()),
    }
}

/// The vault is the Passwords extension, and so not here either: the server's page has its own.
pub const HAS_VAULT: bool = false;

/// The engine of a web view ending by itself is WebView2's way.
pub fn watch(_: &tauri::Webview) {}

/// Appointments are booked in that browser.
pub async fn booking(_: &tauri::Webview, _: &str, _: &Value) -> Result<Value, String> {
    Err("Booking is only in the app for Windows so far.".into())
}
pub fn begin_booking(_: &AppHandle) {}

pub async fn signed_out(_: &AppHandle) {}

pub async fn whose_vault(_: &AppHandle) {}

pub async fn vault_moved(_: &AppHandle, _: bool, _: Option<&str>) -> Result<(), String> {
    Ok(())
}
pub async fn end(_: &AppHandle) {}
pub fn vault_back(_: &AppHandle) -> Option<tauri::Webview> {
    None
}

pub fn sized(_: &AppHandle, _: Option<&str>) {}
pub fn vault_sized(_: &AppHandle) {}

pub fn move_to(_: &AppHandle, _: &tauri::Window) {}
pub fn showing(_: &AppHandle) -> bool {
    false
}
pub fn come(_: &AppHandle) {}
pub fn tell_aside(_: &AppHandle) {}
pub fn rearrange(_: &AppHandle) {}
pub fn show_tab(_: &AppHandle, _: u32) {}
pub fn open_link(_: &AppHandle, _: url::Url) {}
pub fn hide(_: &AppHandle) {}
pub fn sweep(_: &AppHandle) {}
pub fn any_private(_: &AppHandle) -> bool {
    false
}
pub fn close_private(_: &AppHandle) {}
pub fn moved(_: &AppHandle) {}
pub fn resized(_: &AppHandle) {}
pub fn flush_all(_: &AppHandle) {}
