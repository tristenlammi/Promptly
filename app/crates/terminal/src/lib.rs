//! The person's terminals: real pseudo-terminals in a workspace (the `terminal.*` methods).
//!
//! Each terminal is the person's own shell (PowerShell 7, Windows PowerShell or `cmd.exe` on
//! Windows through ConPTY; `$SHELL`, bash or sh on Unix through a pty) started in the
//! workspace's folder, so interactive programs work. Output goes out as `terminal.output`
//! events (batched at most every 8 ms or 32 KB, never splitting a character), the last 256 KB
//! is kept for `terminal.attach`, and a shell that exits on its own is reported with
//! `terminal.exited` and stays listed for up to 10 minutes so its output can still be read.
//!
//! # Shutdown
//!
//! A terminal ending means the shell **and everything it started** ends: a job object with
//! kill-on-close on Windows, SIGHUP then SIGKILL to the process group on Unix.
//!
//! * The engine calls [`close_all`] when it shuts down. It closes every terminal that any
//!   [`register`] in this process created, and returns once they have been told to end.
//! * [`register_with`] is the same as [`register`] but gives back the [`Terminals`] handle, which
//!   also has `close_all`.
//! * Dropping the last [`Terminals`] handle kills everything it holds as well.
//!
//! Limits: 32 live terminals; one `write` of at most 1 MB; sizes clamped to 2..=1000 columns
//! and 1..=500 rows.

mod kill;
mod output;
mod shell;
mod term;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, Weak};
use std::time::Duration;

use pp_protocol::api::terminal::{
    Terminal, TerminalAttach, TerminalAttachResult, TerminalClose, TerminalList,
    TerminalListParams, TerminalListResult, TerminalOpen, TerminalOpenParams, TerminalRef,
    TerminalResize, TerminalResizeParams, TerminalWrite, TerminalWriteParams,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::{Ctx, Router, Workspaces};

use term::Term;

/// Most terminals that may run at once.
pub const MAX_LIVE_TERMINALS: usize = 32;
/// Largest `terminal.write`.
pub const MAX_WRITE_BYTES: usize = 1024 * 1024;
/// How long an exited terminal stays listed.
pub const EXITED_RETENTION: Duration = Duration::from_secs(10 * 60);

struct Inner {
    events: pp_rpc::Events,
    workspaces: Arc<dyn Workspaces>,
    terms: Mutex<HashMap<String, Arc<Term>>>,
    max_live: usize,
    retention: Duration,
}

impl Drop for Inner {
    fn drop(&mut self) {
        let terms = self.terms.get_mut().unwrap_or_else(|p| p.into_inner());
        for t in terms.values() {
            t.kill_now();
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

static ACTIVE: OnceLock<Mutex<Vec<Weak<Inner>>>> = OnceLock::new();

fn active() -> &'static Mutex<Vec<Weak<Inner>>> {
    ACTIVE.get_or_init(|| Mutex::new(Vec::new()))
}

/// The set of terminals one engine serves. Cheap to clone.
#[derive(Clone)]
pub struct Terminals {
    inner: Arc<Inner>,
}

impl Terminals {
    pub fn new(ctx: &Ctx) -> Self {
        Self::with_limits(ctx, MAX_LIVE_TERMINALS, EXITED_RETENTION)
    }

    pub(crate) fn with_limits(ctx: &Ctx, max_live: usize, retention: Duration) -> Self {
        let inner = Arc::new(Inner {
            events: ctx.events.clone(),
            workspaces: ctx.workspaces.clone(),
            terms: Mutex::new(HashMap::new()),
            max_live,
            retention,
        });
        let mut act = lock(active());
        act.retain(|w| w.strong_count() > 0);
        act.push(Arc::downgrade(&inner));
        Self { inner }
    }

    pub async fn open(&self, p: TerminalOpenParams) -> Result<Terminal, ApiError> {
        let cwd = self.inner.workspaces.resolve(&p.workspace).await?;
        self.check_room()?;
        let unnamed = p.title.as_deref().is_none_or(|t| t.trim().is_empty())
            && p.command.as_deref().is_none_or(|c| c.trim().is_empty());
        let events = self.inner.events.clone();
        let weak = Arc::downgrade(&self.inner);
        let retention = self.inner.retention;
        let on_exit: term::OnExit = Box::new(move |id: String| {
            // Forget the terminal once it has been over for the retention time.
            tokio::spawn(async move {
                tokio::time::sleep(retention).await;
                if let Some(inner) = weak.upgrade() {
                    let mut terms = lock(&inner.terms);
                    if terms.get(&id).is_some_and(|t| !t.is_live()) {
                        terms.remove(&id);
                    }
                }
            });
        });
        let term = tokio::task::spawn_blocking(move || Term::spawn(p, &cwd, events, on_exit))
            .await
            .map_err(|_| ApiError::internal("The terminal could not be started."))??;

        let mut terms = lock(&self.inner.terms);
        let live = terms.values().filter(|t| t.is_live()).count();
        if live >= self.inner.max_live {
            drop(terms);
            term.kill_now();
            return Err(too_many(self.inner.max_live));
        }
        // Exited terminals are kept for reading; never more than one limit's worth of them.
        let mut exited: Vec<String> = terms
            .values()
            .filter(|t| !t.is_live())
            .map(|t| t.id.clone())
            .collect();
        exited.sort();
        let surplus = exited.len().saturating_sub(self.inner.max_live);
        for id in exited.into_iter().take(surplus) {
            terms.remove(&id);
        }
        if unnamed {
            // "Terminal", "Terminal 2", ...: the first number no terminal of this workspace
            // is called by.
            let taken: Vec<String> = terms
                .values()
                .filter(|t| t.workspace == term.workspace)
                .map(|t| t.info().title)
                .collect();
            term.set_title(default_title(&taken));
        }
        terms.insert(term.id.clone(), term.clone());
        Ok(term.info())
    }

    fn check_room(&self) -> Result<(), ApiError> {
        let terms = lock(&self.inner.terms);
        if terms.values().filter(|t| t.is_live()).count() >= self.inner.max_live {
            return Err(too_many(self.inner.max_live));
        }
        Ok(())
    }

    fn get(&self, id: &str) -> Result<Arc<Term>, ApiError> {
        lock(&self.inner.terms)
            .get(id)
            .cloned()
            .ok_or_else(|| ApiError::not_found("That terminal isn't open any more."))
    }

    pub fn list(&self, p: TerminalListParams) -> TerminalListResult {
        let terms = lock(&self.inner.terms);
        let mut out: Vec<Terminal> = terms
            .values()
            .filter(|t| p.workspace.as_ref().is_none_or(|w| *w == t.workspace))
            .map(|t| t.info())
            .collect();
        // Ids are time-ordered, so this is the order they were opened in.
        out.sort_by(|a, b| a.id.cmp(&b.id));
        TerminalListResult { terminals: out }
    }

    pub fn attach(&self, id: &str) -> Result<TerminalAttachResult, ApiError> {
        let (terminal, scrollback) = self.get(id)?.snapshot();
        Ok(TerminalAttachResult {
            terminal,
            scrollback,
        })
    }

    pub async fn write(&self, p: TerminalWriteParams) -> Result<(), ApiError> {
        if p.data.len() > MAX_WRITE_BYTES {
            return Err(ApiError::invalid(
                "That is too much to send to a terminal at once (the limit is 1 MB).",
            ));
        }
        let term = self.get(&p.terminal_id)?;
        tokio::task::spawn_blocking(move || term.write_blocking(p.data.as_bytes()))
            .await
            .map_err(|_| ApiError::internal("The terminal could not be written to."))?
    }

    pub async fn resize(&self, p: TerminalResizeParams) -> Result<(), ApiError> {
        let term = self.get(&p.terminal_id)?;
        tokio::task::spawn_blocking(move || term.resize(p.cols, p.rows))
            .await
            .map_err(|_| ApiError::internal("The terminal could not be resized."))?
    }

    /// End the terminal and everything it started. Closing one that is gone is not an error.
    pub async fn close(&self, id: &str) -> Result<(), ApiError> {
        let term = lock(&self.inner.terms).remove(id);
        if let Some(term) = term {
            term.close();
        }
        Ok(())
    }

    /// Close every terminal. For the engine's shutdown.
    pub async fn close_all(&self) {
        let all: Vec<Arc<Term>> = lock(&self.inner.terms).drain().map(|(_, t)| t).collect();
        for t in all {
            t.close();
        }
    }
}

/// The first of "Terminal", "Terminal 2", "Terminal 3", ... not in `taken`.
fn default_title(taken: &[String]) -> String {
    (1..)
        .map(|n| {
            if n == 1 {
                "Terminal".to_owned()
            } else {
                format!("Terminal {n}")
            }
        })
        .find(|t| !taken.contains(t))
        .unwrap_or_else(|| "Terminal".to_owned())
}

fn too_many(max: usize) -> ApiError {
    ApiError::conflict(format!(
        "There are already {max} terminals open. Close one before opening another."
    ))
}

/// Serve every `terminal.*` method and send `terminal.output` and `terminal.exited`.
pub fn register(router: &mut Router, ctx: &Ctx) {
    register_with(router, ctx);
}

/// [`register`], giving back the handle that owns the terminals.
pub fn register_with(router: &mut Router, ctx: &Ctx) -> Terminals {
    let t = Terminals::new(ctx);
    serve(router, &t);
    t
}

fn serve(router: &mut Router, t: &Terminals) {
    let s = t.clone();
    router.add::<TerminalOpen, _, _>(move |p: TerminalOpenParams| {
        let s = s.clone();
        async move { s.open(p).await }
    });
    let s = t.clone();
    router.add::<TerminalList, _, _>(move |p: TerminalListParams| {
        let s = s.clone();
        async move { Ok(s.list(p)) }
    });
    let s = t.clone();
    router.add::<TerminalAttach, _, _>(move |p: TerminalRef| {
        let s = s.clone();
        async move { s.attach(&p.terminal_id) }
    });
    let s = t.clone();
    router.add::<TerminalWrite, _, _>(move |p: TerminalWriteParams| {
        let s = s.clone();
        async move { s.write(p).await.map(|_| Empty {}) }
    });
    let s = t.clone();
    router.add::<TerminalResize, _, _>(move |p: TerminalResizeParams| {
        let s = s.clone();
        async move { s.resize(p).await.map(|_| Empty {}) }
    });
    let s = t.clone();
    router.add::<TerminalClose, _, _>(move |p: TerminalRef| {
        let s = s.clone();
        async move { s.close(&p.terminal_id).await.map(|_| Empty {}) }
    });
}

/// Close every terminal created by any [`register`] in this process. The engine calls this at
/// shutdown, so no shell or program started from a terminal outlives the app.
pub async fn close_all() {
    let live: Vec<Arc<Inner>> = lock(active()).iter().filter_map(Weak::upgrade).collect();
    for inner in live {
        Terminals { inner }.close_all().await;
    }
}
