//! What the Passwords extension asks for and WebKit has no part for.

use super::super::Space;

pub async fn ask(_: &Space, _: &str) -> String {
    String::new()
}
