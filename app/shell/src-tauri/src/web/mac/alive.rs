//! When an engine ends by itself, on a Mac. WebKit has no one engine behind all the pages: each
//! has a process of its own, and when that ends only its page is gone (`view.rs`, `crashed`).

use tauri::{AppHandle, Webview};

use super::Space;

pub fn watch(_: &Webview) {}

pub async fn check(_: &Space) {}

pub async fn look(_: &AppHandle) {}
