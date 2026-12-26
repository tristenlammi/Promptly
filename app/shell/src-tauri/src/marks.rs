//! The icons of the sides, which stand in the program beside its own: a window for the browser or
//! for Projects shows its own one in the taskbar, and so does the taskbar's list (`jump.rs`).

use tauri::WebviewWindow;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
use windows::Win32::UI::WindowsAndMessaging::{
    LoadImageW, SendMessageW, ICON_BIG, ICON_SMALL, IMAGE_ICON, LR_SHARED, SM_CXICON, SM_CXSMICON,
    WM_SETICON,
};

use crate::apart::Side;

/// Its number in the program, as `build.rs` puts it there. Promptly's is the program's own, and
/// the lowest: that is the one Windows shows the program with.
pub fn number(side: Side) -> u16 {
    match side {
        Side::Promptly => 32512,
        Side::Browser => 40001,
        Side::Projects => 40002,
    }
}

/// Gives a window the icon of a side. Without it the window keeps the app's.
pub fn wear(window: &WebviewWindow, side: Side) {
    let Ok(handle) = window.hwnd() else { return };
    let handle = HWND(handle.0);
    // SAFETY: a window of this process, and icons out of its own program: shared ones, which
    // Windows keeps for as long as the program runs.
    unsafe {
        let Ok(program) = GetModuleHandleW(None) else {
            return;
        };
        let dpi = GetDpiForWindow(handle);
        for (which, size) in [(ICON_SMALL, SM_CXSMICON), (ICON_BIG, SM_CXICON)] {
            let size = GetSystemMetricsForDpi(size, dpi);
            let name = PCWSTR(number(side) as usize as *const u16);
            match LoadImageW(
                Some(program.into()),
                name,
                IMAGE_ICON,
                size,
                size,
                LR_SHARED,
            ) {
                Ok(icon) => {
                    SendMessageW(
                        handle,
                        WM_SETICON,
                        Some(WPARAM(which as usize)),
                        Some(LPARAM(icon.0 as isize)),
                    );
                }
                Err(e) => tracing::warn!("a window's icon is not there: {e}"),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_programs_own_icon_comes_first() {
        for side in [Side::Browser, Side::Projects] {
            assert!(number(side) > number(Side::Promptly));
        }
    }

    #[test]
    fn they_have_the_numbers_they_are_built_with() {
        let build = include_str!("../build.rs");
        for (side, file) in [(Side::Browser, "browser"), (Side::Projects, "projects")] {
            let line = format!("({}, \"icons/{file}.ico\")", number(side));
            assert!(build.contains(&line), "{line}");
        }
    }
}
