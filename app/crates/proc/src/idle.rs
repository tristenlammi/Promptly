//! How long nobody has touched the keyboard or mouse: whether the person is at the computer.

use std::time::Duration;

/// Time since the last input anywhere in this sign-in. `None` where it cannot be known
/// (Linux: Wayland desktops do not say).
#[cfg(windows)]
pub fn since_input() -> Option<Duration> {
    use windows_sys::Win32::System::SystemInformation::GetTickCount;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    let mut last = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: `last` is a valid LASTINPUTINFO that says its own size, written to only during
    // the call. GetTickCount takes nothing.
    let now = unsafe { (GetLastInputInfo(&mut last) != 0).then(|| GetTickCount()) }?;
    // Both count milliseconds since the start and turn over together after 49 days.
    Some(Duration::from_millis(now.wrapping_sub(last.dwTime).into()))
}

#[cfg(target_os = "macos")]
pub fn since_input() -> Option<Duration> {
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventSourceSecondsSinceLastEventType(source: i32, event: u32) -> f64;
    }
    /// `kCGEventSourceStateHIDSystemState`: the keyboard, mouse and trackpad themselves, not
    /// what a program pretends was typed.
    const DEVICES: i32 = 1;
    /// `kCGAnyInputEventType`
    const ANY: u32 = u32::MAX;
    // SAFETY: takes two numbers and returns one.
    let seconds = unsafe { CGEventSourceSecondsSinceLastEventType(DEVICES, ANY) };
    Duration::try_from_secs_f64(seconds).ok()
}

#[cfg(target_os = "linux")]
pub fn since_input() -> Option<Duration> {
    None
}

#[cfg(test)]
mod tests {
    #[test]
    fn it_is_known_on_windows_and_a_mac() {
        assert_eq!(super::since_input().is_some(), !cfg!(target_os = "linux"));
    }
}
