//! The computer is locked, or goes to sleep: the vault locks with it. Windows says so only to a
//! window, so there is one nobody sees, on a thread of its own.

use std::sync::OnceLock;

use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW, MSG,
    WINDOW_EX_STYLE, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE, WNDCLASSW, WS_OVERLAPPED,
};

const LOCKED: usize = 7;
const SUSPENDS: usize = 4;

static ON_LOCK: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

/// Whether this message says that the person can no longer be at the keyboard.
fn away(message: u32, what: usize) -> bool {
    matches!(
        (message, what),
        (WM_WTSSESSION_CHANGE, LOCKED) | (WM_POWERBROADCAST, SUSPENDS)
    )
}

extern "system" fn heard(window: HWND, message: u32, what: WPARAM, more: LPARAM) -> LRESULT {
    if away(message, what.0) {
        if let Some(f) = ON_LOCK.get() {
            f();
        }
    }
    // SAFETY: passes on what Windows gave.
    unsafe { DefWindowProcW(window, message, what, more) }
}

/// Calls `f` each time the computer is locked or put to sleep. Once for the whole run.
pub fn watch(f: impl Fn() + Send + Sync + 'static) {
    if ON_LOCK.set(Box::new(f)).is_err() {
        return;
    }
    std::thread::spawn(|| {
        // SAFETY: a plain window of our own class, made, read and used on this one thread.
        let made = unsafe {
            (|| -> windows::core::Result<()> {
                let module = GetModuleHandleW(None)?;
                let class = w!("PromptlySession");
                RegisterClassW(&WNDCLASSW {
                    lpfnWndProc: Some(heard),
                    hInstance: module.into(),
                    lpszClassName: class,
                    ..Default::default()
                });
                let window = CreateWindowExW(
                    WINDOW_EX_STYLE(0),
                    class,
                    w!(""),
                    WS_OVERLAPPED,
                    0,
                    0,
                    0,
                    0,
                    None,
                    None,
                    Some(module.into()),
                    None,
                )?;
                WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION)?;
                let mut message = MSG::default();
                while GetMessageW(&mut message, None, 0, 0).0 > 0 {
                    DispatchMessageW(&message);
                }
                Ok(())
            })()
        };
        if let Err(e) = made {
            tracing::warn!("the vault does not lock with the computer: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_locked_or_sleeping_computer_counts() {
        assert!(away(WM_WTSSESSION_CHANGE, 7) && away(WM_POWERBROADCAST, 4));
        // Unlocked again, a screen turned off, awake again.
        assert!(!away(WM_WTSSESSION_CHANGE, 8) && !away(WM_POWERBROADCAST, 7));
        assert!(!away(0x0010, 7));
    }
}
