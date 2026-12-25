//! The window a space is in, and the app's own page there. In place of `crate::window`, which
//! knows only the app's first one.

use tauri::{Webview, Window};

use super::Space;

pub fn main(app: &Space) -> Option<Window> {
    crate::window::main(app)
}

pub fn page(app: &Space) -> Option<Webview> {
    crate::window::page(app)
}
