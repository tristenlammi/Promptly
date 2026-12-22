//! Where the window was and how big, kept in `<data folder>/shell/window.json` so the next
//! start puts it back. A saved place that is no longer on any screen (a monitor was
//! unplugged) is not used.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub const DEFAULT_WIDTH: u32 = 1280;
pub const DEFAULT_HEIGHT: u32 = 820;
pub const MIN_WIDTH: u32 = 900;
pub const MIN_HEIGHT: u32 = 600;
/// Bigger than any screen; a saved size beyond it is nonsense.
const MAX_SIDE: u32 = 16_384;
/// How much of the window's top strip must be on a screen for the saved place to be used.
const GRAB_WIDTH: i64 = 120;
const GRAB_HEIGHT: i64 = 32;

/// A rectangle in physical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct WindowState {
    /// The window's outer position and inner size when it was last not maximised.
    pub rect: Rect,
    pub maximized: bool,
}

impl WindowState {
    /// The same state with its size inside sensible bounds.
    pub fn sane(mut self) -> Self {
        self.rect.width = self.rect.width.clamp(MIN_WIDTH, MAX_SIDE);
        self.rect.height = self.rect.height.clamp(MIN_HEIGHT, MAX_SIDE);
        self
    }

    /// The same state with its size no bigger than the largest of these screens (a window
    /// saved on a monitor that is gone may not fit the ones that are left).
    pub fn fit(mut self, screens: &[Rect]) -> Self {
        if let Some(width) = screens.iter().map(|s| s.width).max() {
            self.rect.width = self.rect.width.min(width.max(MIN_WIDTH));
        }
        if let Some(height) = screens.iter().map(|s| s.height).max() {
            self.rect.height = self.rect.height.min(height.max(MIN_HEIGHT));
        }
        self
    }

    /// Can the window's title bar be reached on one of these screens? Its top strip must
    /// overlap a screen by at least a grab's worth.
    pub fn reachable_on(&self, screens: &[Rect]) -> bool {
        let (x, y, w) = (
            self.rect.x as i64,
            self.rect.y as i64,
            self.rect.width as i64,
        );
        screens.iter().any(|s| {
            let (sx, sy, sw, sh) = (s.x as i64, s.y as i64, s.width as i64, s.height as i64);
            let across = (x + w).min(sx + sw) - x.max(sx);
            let down = (y + GRAB_HEIGHT).min(sy + sh) - y.max(sy);
            across >= GRAB_WIDTH.min(w) && down >= GRAB_HEIGHT
        })
    }
}

/// The file it is kept in.
pub fn file(shell_dir: &Path) -> PathBuf {
    shell_dir.join("window.json")
}

/// The saved state, if there is a readable one.
pub fn load(path: &Path) -> Option<WindowState> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str::<WindowState>(&text)
        .ok()
        .map(WindowState::sane)
}

/// Writes the state through a temporary file, so a crash never leaves half a file.
pub fn save(path: &Path, state: &WindowState) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let text = serde_json::to_string_pretty(state).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: Rect = Rect {
        x: 0,
        y: 0,
        width: 1920,
        height: 1080,
    };
    const LEFT: Rect = Rect {
        x: -1280,
        y: 0,
        width: 1280,
        height: 1024,
    };

    fn at(x: i32, y: i32) -> WindowState {
        WindowState {
            rect: Rect {
                x,
                y,
                width: 1200,
                height: 800,
            },
            maximized: false,
        }
    }

    #[test]
    fn a_window_on_a_screen_is_reachable() {
        assert!(at(100, 100).reachable_on(&[SCREEN]));
        assert!(at(-1000, 50).reachable_on(&[SCREEN, LEFT]));
        // Mostly off the right edge, but its title bar's left end is still on the screen.
        assert!(at(1700, 10).reachable_on(&[SCREEN]));
    }

    #[test]
    fn a_window_off_every_screen_is_not() {
        // Its right end shows only a sliver on the screen.
        assert!(!at(-1150, 50).reachable_on(&[SCREEN]));
        assert!(!at(3000, 100).reachable_on(&[SCREEN]));
        // Its title bar is above the top of the screen.
        assert!(!at(100, -500).reachable_on(&[SCREEN]));
        // Only a sliver on the screen.
        assert!(!at(1900, 100).reachable_on(&[SCREEN]));
        assert!(!at(100, 100).reachable_on(&[]));
    }

    #[test]
    fn sizes_are_kept_sensible() {
        let tiny = WindowState {
            rect: Rect {
                x: 0,
                y: 0,
                width: 10,
                height: 0,
            },
            maximized: true,
        }
        .sane();
        assert_eq!((tiny.rect.width, tiny.rect.height), (MIN_WIDTH, MIN_HEIGHT));
        assert!(tiny.maximized);
        let huge = WindowState {
            rect: Rect {
                x: 0,
                y: 0,
                width: u32::MAX,
                height: 99_999,
            },
            maximized: false,
        }
        .sane();
        assert_eq!((huge.rect.width, huge.rect.height), (MAX_SIDE, MAX_SIDE));
    }

    #[test]
    fn a_window_too_big_for_the_screens_left_is_made_to_fit() {
        let tall = WindowState {
            rect: Rect {
                x: 0,
                y: 0,
                width: 3000,
                height: 16_000,
            },
            maximized: false,
        };
        let fitted = tall.fit(&[SCREEN, LEFT]);
        assert_eq!((fitted.rect.width, fitted.rect.height), (1920, 1080));
        assert_eq!(tall.fit(&[]), tall);
        assert_eq!(at(0, 0).fit(&[SCREEN]), at(0, 0));
    }

    #[test]
    fn saves_and_loads() {
        let dir = tempfile::tempdir().unwrap();
        let path = file(&dir.path().join("shell"));
        assert_eq!(load(&path), None);
        let state = at(-20, 30);
        save(&path, &state).unwrap();
        assert_eq!(load(&path), Some(state));
        std::fs::write(&path, "not json").unwrap();
        assert_eq!(load(&path), None);
    }
}
