//! A window's three buttons, in the middle of the page's own top row. The system has them higher,
//! and puts them back there whenever it lays the window out anew. (Tauri has a setting for it,
//! which does nothing in a window with several web views.)

use objc2_app_kit::{NSView, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::NSPoint;

/// The height of that row, and where the first button begins.
const ROW: f64 = 40.0;
const FIRST: f64 = 14.0;

pub fn place(window: &NSWindow) {
    // There the system shows them only with its own menu bar, in a bar of theirs.
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }
    let all = [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ]
    .map(|b| window.standardWindowButton(b));
    let [Some(close), Some(small), Some(full)] = all else {
        return;
    };
    // SAFETY: on the main thread, as a window can only be had there; each view is kept while used.
    let bar = unsafe { close.superview().and_then(|v| v.superview()) };
    let Some(bar) = bar else { return };
    let mut frame = NSView::frame(&bar);
    frame.size.height = ROW;
    frame.origin.y = window.frame().size.height - ROW;
    bar.setFrame(frame);
    let apart = NSView::frame(&small).origin.x - NSView::frame(&close).origin.x;
    for (n, button) in [close, small, full].iter().enumerate() {
        let height = NSView::frame(button).size.height;
        button.setFrameOrigin(NSPoint::new(FIRST + n as f64 * apart, (ROW - height) / 2.0));
    }
}
