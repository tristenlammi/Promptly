//! What a Mac's own system is asked directly. Nothing here knows of Tauri or the rest of the
//! app, so that a test can use it by itself.

pub mod buttons;
pub mod loads;
pub mod login;
pub mod notes;
pub mod picture;

use objc2_foundation::{NSDistributedNotificationCenter, NSString};

/// A file came down. The Downloads folder in the Dock jumps, as it does for every browser.
pub fn downloaded(file: &std::path::Path) {
    let Some(file) = file.to_str() else { return };
    // SAFETY: the one thing to send along is text, as whoever listens expects.
    unsafe {
        NSDistributedNotificationCenter::defaultCenter().postNotificationName_object(
            &NSString::from_str("com.apple.DownloadFileFinished"),
            Some(&NSString::from_str(file)),
        );
    }
}
