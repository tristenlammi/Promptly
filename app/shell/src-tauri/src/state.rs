//! What the running shell holds, in Tauri's managed state.

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use url::Url;

use crate::limiter::Limiter;
use crate::window_state::WindowState;

pub struct Shell {
    /// The shell's own files: `<data folder>/shell`.
    pub shell_dir: PathBuf,
    /// The engine, until the app stops it.
    pub engine: Mutex<Option<pp_engine::Running>>,
    /// Where the app's page may be (see `nav`).
    pub own_origins: Vec<String>,
    /// The window's place as last seen; written to disk when the window closes.
    pub window: Mutex<Option<WindowState>>,
    /// Set once quitting has begun: the engine is being stopped.
    pub stopping: AtomicBool,
    /// Set once the engine has stopped (or the time for it ran out): the app may exit.
    pub stopped: AtomicBool,
    /// A folder dialog is open.
    pub picking: AtomicBool,
    /// The app's browser window (see `browser`).
    pub browser: crate::browser::Browser,
    /// The browser side of the window (see `web`).
    #[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
    pub web: crate::web::Web,
    /// The sides that are in windows of their own (see `apart`).
    pub apart: crate::apart::Apart,
    /// The Promptly side of the window (see `promptly`).
    pub promptly: crate::promptly::Promptly,
    /// New versions of the app (see `update`).
    pub update: crate::update::Update,
    /// What waits on the Projects side; the badge adds Promptly's.
    pub projects_unread: Mutex<u32>,
    opens: Mutex<Limiter>,
    notifications: Mutex<Limiter>,
    reports: Mutex<Limiter>,
}

impl Shell {
    pub fn new(
        shell_dir: PathBuf,
        engine: pp_engine::Running,
        providers: pp_providers::Registry,
        borrow: pp_feed::Borrow,
        own_origins: Vec<String>,
        window: Option<WindowState>,
    ) -> Self {
        Self {
            promptly: crate::promptly::Promptly::new(&shell_dir, providers, borrow),
            update: crate::update::Update::new(&shell_dir),
            projects_unread: Mutex::new(0),
            shell_dir,
            engine: Mutex::new(Some(engine)),
            own_origins,
            window: Mutex::new(window),
            stopping: AtomicBool::new(false),
            stopped: AtomicBool::new(false),
            picking: AtomicBool::new(false),
            browser: Default::default(),
            web: Default::default(),
            apart: Default::default(),
            opens: Mutex::new(Limiter::new(8, Duration::from_secs(10))),
            notifications: Mutex::new(Limiter::new(6, Duration::from_secs(30))),
            reports: Mutex::new(Limiter::new(30, Duration::from_secs(60))),
        }
    }

    pub fn window_file(&self) -> PathBuf {
        crate::window_state::file(&self.shell_dir)
    }

    pub fn webview_dir(&self) -> PathBuf {
        self.shell_dir.join("webview")
    }

    /// Where the browser window keeps its cookies and sign-ins: apart from the app's page.
    pub fn browser_dir(&self) -> PathBuf {
        self.shell_dir.join("browser")
    }

    /// May another notification be shown now? At most 6 in 30 seconds.
    pub fn may_notify(&self) -> bool {
        lock(&self.notifications).allow(Instant::now())
    }

    /// May another of the page's errors be written down now? At most 30 in a minute.
    pub fn may_report(&self) -> bool {
        lock(&self.reports).allow(Instant::now())
    }

    /// Hands a web link to the system browser. At most 8 in 10 seconds.
    pub fn open_outside(&self, url: &Url) -> Result<(), String> {
        if !lock(&self.opens).allow(Instant::now()) {
            return Err("Too many links were opened at once. Try again in a moment.".into());
        }
        open::that_detached(url.as_str()).map_err(|e| {
            tracing::warn!("could not open a link: {e}");
            "The link could not be opened in the browser.".to_owned()
        })
    }
}

/// Locks a mutex, carrying on with the data if a panic elsewhere poisoned it.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
