//! The window a space is in, and the app's own page there. In place of `crate::window`, which
//! knows only the app's first one.

use tauri::{Manager, Webview, Window};

use super::Space;

pub fn main(app: &Space) -> Option<Window> {
    app.get_window(&app.window_name())
}

pub fn page(app: &Space) -> Option<Webview> {
    app.get_webview(&app.window_name())
}
