//! One set of tabs with everything that is its own: cookies and sign-ins, history, icons,
//! permissions, downloads, files on disk, and its own Passwords beside it.
//!
//! Everything in `web` is handed a `Space` where it would else have had the app: nothing can ask
//! for "the tabs" without saying whose. What a tab's web view reports goes to the space it was
//! made in, however much later that is.

use std::collections::HashMap;
use std::ops::Deref;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use tauri::{AppHandle, Manager, Webview};

use super::Inner;
use crate::state::{lock, Shell};

/// The number of the first one, which is there for everybody. What is its own has the names and
/// places it had when there was only one.
pub const FIRST: u32 = 0;

/// Every tab of the app has a number of its own, whichever space it is in: this many are set
/// aside for each. So a tab's number also says whose it is.
const SPAN: u32 = 1 << 22;

/// What there is of one space while the app runs.
#[derive(Default)]
pub(super) struct One {
    pub inner: Mutex<Inner>,
    /// Web views are made one at a time.
    pub making: tokio::sync::Mutex<()>,
    /// The same for the vault's, which can be wanted before the first tab.
    pub vault: tokio::sync::Mutex<()>,
}

/// The browser side, as the shell keeps it.
#[derive(Default)]
pub struct Web {
    all: Mutex<HashMap<u32, Arc<One>>>,
    /// The one in the app's window.
    front: AtomicU32,
    /// Who was signed in to Promptly when the vault was last shown over its page.
    pub(super) person: Mutex<Option<String>>,
}

/// The app, and which set of tabs in it.
#[derive(Clone)]
pub struct Space {
    app: AppHandle,
    no: u32,
    one: Arc<One>,
}

impl Deref for Space {
    type Target = AppHandle;
    fn deref(&self) -> &AppHandle {
        &self.app
    }
}

/// The space with this number, begun when it is not there yet.
fn numbered(app: &AppHandle, no: u32) -> Space {
    let one = lock(&app.state::<Shell>().web.all)
        .entry(no)
        .or_default()
        .clone();
    Space {
        app: app.clone(),
        no,
        one,
    }
}

/// The one in the app's window.
pub fn front(app: &AppHandle) -> Space {
    let no = app.state::<Shell>().web.front.load(Ordering::Acquire);
    numbered(app, no)
}

/// Every one there is now.
pub fn all(app: &AppHandle) -> Vec<Space> {
    let shell = app.state::<Shell>();
    let all = lock(&shell.web.all);
    all.iter()
        .map(|(no, one)| Space {
            app: app.clone(),
            no: *no,
            one: one.clone(),
        })
        .collect()
}

/// The one whose page asks for something.
pub fn asked_by(page: &Webview) -> Result<Space, String> {
    match page.label() {
        crate::window::MAIN => Ok(front(page.app_handle())),
        _ => Err("The browser does not answer this page.".into()),
    }
}

impl Space {
    pub(super) fn one(&self) -> &One {
        &self.one
    }

    /// Is it the one the app's window shows?
    pub fn in_front(&self) -> bool {
        self.app.state::<Shell>().web.front.load(Ordering::Acquire) == self.no
    }

    /// The last number before those of its own tabs.
    pub fn before_first_tab(&self) -> u32 {
        self.no * SPAN
    }

    /// What a web view of its own is called.
    pub fn name(&self, what: &str) -> String {
        match self.no {
            FIRST => what.to_owned(),
            no => format!("{what}-{no}"),
        }
    }

    /// The web view of the Passwords extension's own pages.
    pub fn panel(&self) -> Option<Webview> {
        self.get_webview(&self.name(super::PANEL))
    }

    /// Its hidden page, by which it speaks with the app.
    pub fn bridge(&self) -> Option<Webview> {
        self.get_webview(&self.name(super::bridge::BRIDGE))
    }

    /// Where its files are. `None`: nothing of it may be written down (a private window). Asked
    /// for each time, and never kept: whose folder it is depends on the space.
    pub fn dir(&self) -> Option<PathBuf> {
        Some(self.state::<Shell>().shell_dir.join("web"))
    }

    /// Where the engine keeps its profile. It cannot do without a folder.
    pub fn engine_dir(&self) -> PathBuf {
        self.state::<Shell>().shell_dir.join("web").join("profile")
    }
}
