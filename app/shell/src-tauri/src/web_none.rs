//! In the browser side's place where it is not there: outside Windows, as the Passwords extension
//! and the way its pages lie in the window need WebView2. The app's page is told so and then
//! shows no Browser at the top.

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::AppHandle;

#[derive(Default)]
pub struct Web;

/// Only the row at the top is the app's page's to size on every system.
#[derive(Default, Deserialize)]
#[serde(default)]
pub struct Args {
    height: Option<f64>,
}

pub async fn run(app: &AppHandle, op: &str, a: Args) -> Result<Value, String> {
    match op {
        "state" => Ok(json!(null)),
        "strip" => {
            if let Some(height) = a.height {
                crate::promptly::set_strip(app, height);
            }
            Ok(json!(null))
        }
        _ => Err("The browser is only in the app for Windows so far.".into()),
    }
}

/// The vault is the Passwords extension, and so not here either: the server's page has its own.
pub const HAS_VAULT: bool = false;

pub async fn signed_out(_: &AppHandle) {}

pub async fn whose_vault(_: &AppHandle) {}

pub async fn vault_moved(_: &AppHandle, _: bool, _: Option<&str>) -> Result<(), String> {
    Ok(())
}
pub async fn end(_: &AppHandle) {}
pub fn vault_back(_: &AppHandle) -> Option<tauri::Webview> {
    None
}

pub fn arrange(_: &AppHandle) {}
pub fn show_tab(_: &AppHandle, _: u32) {}
pub fn hide(_: &AppHandle) {}
pub fn moved(_: &AppHandle) {}
pub fn resized(_: &AppHandle) {}
pub fn flush(_: &AppHandle) {}
