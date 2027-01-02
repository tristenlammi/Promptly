//! The Mac is locked, or goes to sleep: the vault locks with it.

use block2::RcBlock;
use objc2_app_kit::NSWorkspaceWillSleepNotification;
use objc2_app_kit::{NSWorkspace, NSWorkspaceSessionDidResignActiveNotification};
use objc2_foundation::{NSDistributedNotificationCenter, NSNotification, NSString};
use std::ptr::NonNull;
use std::sync::{Arc, OnceLock};

static ON_LOCK: OnceLock<()> = OnceLock::new();

/// Calls `f` each time the computer is locked or put to sleep. Once for the whole run.
pub fn watch(f: impl Fn() + Send + Sync + 'static) {
    if ON_LOCK.set(()).is_err() {
        return;
    }
    let f = Arc::new(f);
    let hears = || {
        let f = f.clone();
        RcBlock::new(move |_: NonNull<NSNotification>| f())
    };
    // SAFETY: blocks that may be called from anywhere, and stay for as long as the app runs.
    unsafe {
        let here = NSWorkspace::sharedWorkspace().notificationCenter();
        // Asleep, or another person at the same Mac.
        for name in [
            NSWorkspaceWillSleepNotification,
            NSWorkspaceSessionDidResignActiveNotification,
        ] {
            let kept =
                here.addObserverForName_object_queue_usingBlock(Some(name), None, None, &hears());
            std::mem::forget(kept);
        }
        let all = NSDistributedNotificationCenter::defaultCenter();
        let locked = NSString::from_str("com.apple.screenIsLocked");
        let kept =
            all.addObserverForName_object_queue_usingBlock(Some(&locked), None, None, &hears());
        std::mem::forget(kept);
    }
}
