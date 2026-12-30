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
use std::sync::{Arc, Mutex, OnceLock};

use tauri::{AppHandle, Manager, Webview, WebviewWindow};

use super::{booking, kin, profiles, search, shield, Inner};
use crate::apart::{self, Side};
use crate::state::{lock, Shell};

/// The number of the first one, which is there for everybody. What is its own has the names and
/// places it had when there was only one.
pub const FIRST: u32 = 0;

/// Every tab of the app has a number of its own, whichever space it is in: this many are set
/// aside for each. So a tab's number also says whose it is.
const SPAN: u32 = 1 << 22;

/// From here on the numbers are of private windows (`private.rs`).
pub const PRIVATE_FROM: u32 = 512;

/// Which space a tab is of.
pub fn whose(tab: u32) -> u32 {
    tab / SPAN
}

/// What there is of one space while the app runs.
#[derive(Default)]
pub(super) struct One {
    pub inner: Mutex<Inner>,
    /// Web views are made one at a time.
    pub making: tokio::sync::Mutex<()>,
    /// The same for the vault's, which can be wanted before the first tab.
    pub vault: tokio::sync::Mutex<()>,
    /// Ads and trackers: what goes for this one, and how far its ad blocker is.
    pub shield: shield::Own,
}

/// The browser side, as the shell keeps it.
#[derive(Default)]
pub struct Web {
    all: Mutex<HashMap<u32, Arc<One>>>,
    /// The one in the app's window.
    front: AtomicU32,
    /// The front one was read from disk.
    looked: OnceLock<()>,
    /// Another profile is being shown.
    pub(super) going: tokio::sync::Mutex<()>,
    pub(super) profiles: Mutex<Option<profiles::Kept>>,
    /// Where words are looked for, once it was read.
    pub(super) search: Mutex<Option<search::Choice>>,
    /// What one profile's vault asked another's.
    pub(super) asked: kin::Asked,
    /// The browser in which Promptly books an appointment.
    pub(super) booking: booking::Booking,
    /// Who was signed in to Promptly when the vault was last shown over its page.
    pub(super) person: Mutex<Option<String>>,
}

impl Web {
    pub(super) fn show(&self, no: u32) {
        self.front.store(no, Ordering::Release);
    }

    /// A closed private window, or a deleted profile.
    pub(super) fn forget(&self, no: u32) {
        lock(&self.all).remove(&no);
    }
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
pub(super) fn numbered(app: &AppHandle, no: u32) -> Space {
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

/// The one in the app's window, or in the browser's own.
pub fn front(app: &AppHandle) -> Space {
    let shell = app.state::<Shell>();
    (shell.web.looked).get_or_init(|| shell.web.show(profiles::first_shown(app)));
    numbered(app, shell.web.front.load(Ordering::Acquire))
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
        name if name == crate::window::MAIN || Side::labelled(name).is_some() => {
            Ok(front(page.app_handle()))
        }
        name => (all(page.app_handle()).into_iter())
            .find(|s| s.is_private() && s.window_name() == name)
            .ok_or("The browser does not answer this page.".into()),
    }
}

impl Space {
    pub(super) fn one(&self) -> &One {
        &self.one
    }

    pub fn no(&self) -> u32 {
        self.no
    }

    pub fn is_private(&self) -> bool {
        self.no >= PRIVATE_FROM
    }

    /// Is it the one its window shows? A private one has a window to itself.
    pub fn in_front(&self) -> bool {
        self.is_private() || self.app.state::<Shell>().web.front.load(Ordering::Acquire) == self.no
    }

    /// The window it is in, and the app's page there.
    pub fn window_name(&self) -> String {
        match self.is_private() {
            true => format!("private-{}", self.no),
            false => apart::label_of(self, Side::Browser).to_owned(),
        }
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

    /// Its small windows (a sign-in, a payment).
    fn popups(&self) -> Vec<WebviewWindow> {
        let name = format!("web-popup-{}-", self.no);
        let all = self.webview_windows().into_iter();
        all.filter(|(n, _)| n.starts_with(&name))
            .map(|(_, w)| w)
            .collect()
    }

    pub fn has_popups(&self) -> bool {
        !self.popups().is_empty()
    }

    pub fn close_popups(&self) {
        for w in self.popups() {
            let _ = w.close();
        }
    }

    /// Where its files are. `None`: nothing of it may be written down (a private window). Asked
    /// for each time, and never kept: whose folder it is depends on the space.
    pub fn dir(&self) -> Option<PathBuf> {
        (!self.is_private()).then(|| profiles::dir(self, self.no))
    }

    /// Where the engine keeps its profile. It cannot do without a folder.
    pub fn engine_dir(&self) -> PathBuf {
        match self.dir() {
            Some(own) => own.join("profile"),
            None => super::private::dir(self),
        }
    }
}
