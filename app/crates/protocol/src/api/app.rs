//! The app itself.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::{events, methods};

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AppInfo {
    pub version: String,
    /// "windows", "linux" or "macos".
    pub platform: String,
    /// Where the engine keeps its database, saved points and worktrees.
    pub data_dir: String,
    /// The person's home folder, for showing paths as `~/...`.
    pub home_dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PreviewOpenParams {
    /// The page to show: http on `localhost` or `127.0.0.1`, with a port.
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PreviewOpenResult {
    /// The same page through the engine's own door for that dev server: what to frame.
    pub url: String,
    /// The origin of that door, to tell its messages from anyone else's.
    pub origin: String,
}

/// Something an agent wants done in the preview of the running app. The agent asks the
/// engine through the tools it was given; the engine asks the window that has the thread's
/// preview on screen, which does it and says what came of it (`preview.answer`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "op", rename_all = "snake_case")]
#[ts(export)]
pub enum PreviewCommand {
    /// Show this address (on this computer only) and say what the page holds.
    Open {
        url: String,
        /// The screen to show it at: "fit" (the panel's own size), "phone", "tablet" or
        /// "desktop". Left as it is when not given.
        #[serde(default)]
        size: Option<String>,
    },
    /// Say what the page holds: its address and title, its text, and the things on it that
    /// can be clicked or typed into, each with a number to name it by.
    Snapshot,
    /// Click the thing with this number (from the last snapshot), or matching this selector.
    Click { target: String },
    /// Type into the thing with this number or selector, replacing what it holds.
    Type {
        target: String,
        text: String,
        /// Then send its form, as Enter would.
        #[serde(default)]
        submit: bool,
    },
    /// What the page wrote to its console, and its errors, since it loaded.
    Console,
    /// A picture of the part of the page that is on screen, or of one thing on it (answered
    /// as a `data:image` URL).
    Screenshot {
        /// The number (from the last snapshot) or selector of the one thing to picture.
        #[serde(default)]
        target: Option<String>,
    },
    /// Go back one page (the browser only).
    Back,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PreviewCommandEvent {
    pub thread_id: String,
    pub request_id: String,
    pub command: PreviewCommand,
    /// For the app's browser window (the web) rather than the thread's preview. The desktop
    /// app does it, whichever thread is on screen; a window in an ordinary browser cannot.
    #[serde(default)]
    pub browser: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PreviewAnswerParams {
    pub request_id: String,
    /// False when it could not be done; `text` then says why, for the agent to read.
    pub ok: bool,
    pub text: String,
}

events! {
    /// An agent asked for something in a thread's preview. The window does it in the panel
    /// when it has that thread open, and out of sight when it has not, and answers.
    PreviewCommanded = "preview.command": PreviewCommandEvent;
}

methods! {
    AppInfoGet = "app.info": Empty => AppInfo;
    PreviewAnswer = "preview.answer": PreviewAnswerParams => Empty;
    /// Opens a door of the engine's own onto a dev server on this computer, for the Preview
    /// panel to frame: the same pages, with the app's element picker added to each and the
    /// headers that forbid framing left out. Only this computer can reach it.
    PreviewOpen = "preview.open": PreviewOpenParams => PreviewOpenResult;
}
