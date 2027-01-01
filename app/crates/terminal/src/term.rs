//! One running terminal: a pty, its shell, and the threads that serve it.

use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use pp_protocol::api::terminal::{
    Terminal, TerminalExited, TerminalExitedEvent, TerminalOpenParams, TerminalOutput,
    TerminalOutputEvent,
};
use pp_protocol::{ApiError, WorkspaceRef};
use pp_rpc::Events;
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;

use crate::kill::Tree;
use crate::output::{Scrollback, Utf8Carry};
use crate::shell;

/// Output is sent at most this often...
const BATCH_EVERY: Duration = Duration::from_millis(8);
/// ...or as soon as this much is waiting.
const BATCH_BYTES: usize = 32 * 1024;
/// After the shell exits, how long output may stay quiet before the terminal is finished.
const DRAIN_IDLE: Duration = Duration::from_millis(250);

/// A shell that has printed and then been quiet this long is taken to be at its prompt.
const READY_QUIET: Duration = Duration::from_millis(400);
/// The longest a `command` waits for that.
const READY_AT_MOST: Duration = Duration::from_secs(8);

pub(crate) const MIN_COLS: u16 = 2;
pub(crate) const MAX_COLS: u16 = 1000;
pub(crate) const MIN_ROWS: u16 = 1;
pub(crate) const MAX_ROWS: u16 = 500;

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

pub(crate) fn clamp_size(cols: u16, rows: u16) -> (u16, u16) {
    (
        cols.clamp(MIN_COLS, MAX_COLS),
        rows.clamp(MIN_ROWS, MAX_ROWS),
    )
}

fn pty_size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

pub(crate) struct Term {
    pub id: String,
    pub workspace: WorkspaceRef,
    info: Mutex<Terminal>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    scrollback: Mutex<Scrollback>,
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    tree: Tree,
    closing: AtomicBool,
    /// When the shell last printed something (`None` before its first output).
    last_output: Mutex<Option<std::time::Instant>>,
}

/// Called by a terminal's own task when it has finished (so the owner can schedule its removal).
pub(crate) type OnExit = Box<dyn FnOnce(String) + Send>;

impl Term {
    /// Start the person's shell in `cwd`. Must run on a thread that may block.
    pub fn spawn(
        p: TerminalOpenParams,
        cwd: &Path,
        events: Events,
        on_exit: OnExit,
    ) -> Result<Arc<Term>, ApiError> {
        let TerminalOpenParams {
            workspace,
            cols,
            rows,
            title,
            command,
        } = p;
        let (cols, rows) = clamp_size(cols, rows);
        let sh = shell::pick();
        let pair = native_pty_system()
            .openpty(pty_size(cols, rows))
            .map_err(|e| {
                tracing::warn!("openpty failed: {e}");
                ApiError::internal("The terminal could not be opened on this computer.")
            })?;

        let mut cmd = CommandBuilder::new(&sh.program);
        cmd.args(&sh.args);
        cmd.cwd(cwd);
        cmd.env("TERM", "xterm-256color");
        cmd.env("COLORTERM", "truecolor");
        // An app opened from a Mac's Dock has no language set; without one, programs take every
        // letter outside English for several. Terminal sets it too.
        #[cfg(target_os = "macos")]
        if ["LC_ALL", "LC_CTYPE", "LANG"]
            .iter()
            .all(|name| std::env::var_os(name).is_none_or(|v| v.is_empty()))
        {
            cmd.env("LC_CTYPE", "UTF-8");
        }

        let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
            tracing::warn!("spawning {} failed: {e}", sh.program.display());
            ApiError::internal(format!(
                "Your shell ({}) could not be started in that folder.",
                sh.name
            ))
        })?;
        drop(pair.slave);

        let pid = child.process_id();
        #[cfg(windows)]
        let handle = child.as_raw_handle();
        #[cfg(not(windows))]
        let handle = None;
        let tree = Tree::new(pid, handle);
        let killer = child.clone_killer();

        let reader = pair.master.try_clone_reader().map_err(|e| {
            tracing::warn!("pty reader failed: {e}");
            ApiError::internal("The terminal could not be opened on this computer.")
        });
        let writer = pair.master.take_writer().map_err(|e| {
            tracing::warn!("pty writer failed: {e}");
            ApiError::internal("The terminal could not be opened on this computer.")
        });
        let (reader, writer) = match (reader, writer) {
            (Ok(r), Ok(w)) => (r, w),
            (Err(e), _) | (_, Err(e)) => {
                tree.force();
                let _ = killer_kill(&mut child);
                return Err(e);
            }
        };

        let id = uuid::Uuid::now_v7().to_string();
        let title = title
            .filter(|t| !t.trim().is_empty())
            .or_else(|| command.clone().filter(|c| !c.trim().is_empty()))
            .unwrap_or_else(|| sh.name.clone());
        let term = Arc::new(Term {
            id: id.clone(),
            workspace: workspace.clone(),
            info: Mutex::new(Terminal {
                id: id.clone(),
                workspace,
                title,
                cwd: cwd.to_string_lossy().into_owned(),
                cols,
                rows,
                exit_code: None,
            }),
            writer: Mutex::new(Some(writer)),
            master: Mutex::new(Some(pair.master)),
            scrollback: Mutex::new(Scrollback::default()),
            killer: Mutex::new(killer),
            tree,
            closing: AtomicBool::new(false),
            last_output: Mutex::new(None),
        });

        // The pty is read on a thread of its own; the async side only ever receives.
        let (tx, rx) = mpsc::channel::<Vec<u8>>(64);
        std::thread::Builder::new()
            .name("pp-term-read".into())
            .spawn(move || read_loop(reader, tx))
            .map_err(|_| ApiError::internal("The terminal could not be started right now."))?;

        // Waiting for the shell is on another: ConPTY never reports end of output by itself.
        let (exit_tx, exit_rx) = oneshot::channel::<i32>();
        std::thread::Builder::new()
            .name("pp-term-wait".into())
            .spawn(move || {
                let code = match child.wait() {
                    Ok(status) => status.exit_code() as i32,
                    Err(_) => -1,
                };
                let _ = exit_tx.send(code);
            })
            .map_err(|_| ApiError::internal("The terminal could not be started right now."))?;

        let pump_term = term.clone();
        tokio::spawn(async move {
            pump(pump_term, rx, exit_rx, events, on_exit).await;
        });

        if let Some(command) = command.filter(|c| !c.trim().is_empty()) {
            let typer = term.clone();
            tokio::spawn(async move { type_when_ready(typer, command).await });
        }
        Ok(term)
    }

    pub fn info(&self) -> Terminal {
        lock(&self.info).clone()
    }

    pub fn set_title(&self, title: String) {
        lock(&self.info).title = title;
    }

    pub fn is_live(&self) -> bool {
        lock(&self.info).exit_code.is_none()
    }

    /// The scrollback and the terminal's state, read together so that events sent after
    /// this are exactly the output the snapshot does not contain.
    pub fn snapshot(&self) -> (Terminal, String) {
        let sb = lock(&self.scrollback);
        (self.info(), sb.text())
    }

    pub fn write_blocking(&self, data: &[u8]) -> Result<(), ApiError> {
        let mut guard = lock(&self.writer);
        let Some(w) = guard.as_mut() else {
            return Err(ApiError::conflict(
                "That terminal has ended, so it can't take any more typing.",
            ));
        };
        w.write_all(data).and_then(|_| w.flush()).map_err(|_| {
            ApiError::conflict("That terminal has ended, so it can't take any more typing.")
        })
    }

    pub fn resize(&self, cols: u16, rows: u16) -> Result<(), ApiError> {
        let (cols, rows) = clamp_size(cols, rows);
        let guard = lock(&self.master);
        let Some(m) = guard.as_ref() else {
            return Ok(()); // already ended: nothing to resize
        };
        m.resize(pty_size(cols, rows))
            .map_err(|_| ApiError::internal("The terminal could not be resized."))?;
        let mut info = lock(&self.info);
        info.cols = cols;
        info.rows = rows;
        Ok(())
    }

    /// End the shell and everything it started. Safe to call more than once.
    pub fn close(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.tree.terminate();
        let _ = lock(&self.killer).kill();
        self.release_pty();
    }

    /// Same, without waiting for anything, for a drop.
    pub fn kill_now(&self) {
        self.closing.store(true, Ordering::SeqCst);
        self.tree.force();
        let _ = lock(&self.killer).kill();
        self.release_pty();
    }

    /// Drop the pty's two ends. On Windows that closes the ConPTY. Done on a thread of its
    /// own: closing a pty can wait for the shell's last output to be read.
    fn release_pty(&self) {
        *lock(&self.writer) = None;
        let master = lock(&self.master).take();
        if let Some(m) = master {
            let _ = std::thread::Builder::new()
                .name("pp-term-release".into())
                .spawn(move || drop(m));
        }
    }
}

fn killer_kill(child: &mut Box<dyn portable_pty::Child + Send + Sync>) -> std::io::Result<()> {
    child.kill()
}

impl Drop for Term {
    fn drop(&mut self) {
        self.tree.force();
    }
}

fn read_loop(mut reader: Box<dyn Read + Send>, tx: mpsc::Sender<Vec<u8>>) {
    let mut buf = vec![0u8; 16 * 1024];
    loop {
        match reader.read(&mut buf) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                if tx.blocking_send(buf[..n].to_vec()).is_err() {
                    return;
                }
            }
        }
    }
}

/// Take `pending` apart into pieces of at most [`BATCH_BYTES`], on character boundaries.
fn take_batch(pending: &mut String, all: bool) -> Option<String> {
    if pending.is_empty() || (!all && pending.len() < BATCH_BYTES) {
        return None;
    }
    if pending.len() <= BATCH_BYTES {
        return Some(std::mem::take(pending));
    }
    let mut cut = BATCH_BYTES;
    while !pending.is_char_boundary(cut) {
        cut -= 1;
    }
    let rest = pending.split_off(cut);
    Some(std::mem::replace(pending, rest))
}

fn emit(term: &Term, events: &Events, text: &str) {
    // Scrollback is held while the event is sent, so `attach` sees a consistent cut.
    let mut sb = lock(&term.scrollback);
    *lock(&term.last_output) = Some(std::time::Instant::now());
    sb.push(text);
    events.emit::<TerminalOutput>(&TerminalOutputEvent {
        terminal_id: term.id.clone(),
        data: text.to_owned(),
    });
}

fn flush(term: &Term, events: &Events, pending: &mut String, all: bool) {
    while let Some(piece) = take_batch(pending, all) {
        emit(term, events, &piece);
    }
}

/// Reads what the pty printed, batches it into events, and reports the shell's exit.
async fn pump(
    term: Arc<Term>,
    mut rx: mpsc::Receiver<Vec<u8>>,
    mut exit_rx: oneshot::Receiver<i32>,
    events: Events,
    on_exit: OnExit,
) {
    let mut decoder = Utf8Carry::default();
    let mut pending = String::new();
    let mut flush_at: Option<Instant> = None;
    let mut exit_code: Option<i32> = None;
    let mut idle_at: Option<Instant> = None;
    let far = Duration::from_secs(3600 * 24);

    loop {
        let flush_sleep =
            tokio::time::sleep_until(flush_at.unwrap_or_else(|| Instant::now() + far));
        let idle_sleep = tokio::time::sleep_until(idle_at.unwrap_or_else(|| Instant::now() + far));
        tokio::select! {
            chunk = rx.recv() => match chunk {
                Some(bytes) => {
                    decoder.push(&bytes, &mut pending);
                    flush(&term, &events, &mut pending, false);
                    if !pending.is_empty() && flush_at.is_none() {
                        flush_at = Some(Instant::now() + BATCH_EVERY);
                    }
                    if exit_code.is_some() {
                        idle_at = Some(Instant::now() + DRAIN_IDLE);
                    }
                }
                None => break,
            },
            code = &mut exit_rx, if exit_code.is_none() => {
                exit_code = Some(code.unwrap_or(-1));
                idle_at = Some(Instant::now() + DRAIN_IDLE);
            }
            _ = flush_sleep, if flush_at.is_some() => {
                flush(&term, &events, &mut pending, true);
                flush_at = None;
            }
            _ = idle_sleep, if idle_at.is_some() => break,
        }
    }

    decoder.finish(&mut pending);
    flush(&term, &events, &mut pending, true);

    // Output ended; the shell is gone or about to be.
    let code = match exit_code {
        Some(c) => c,
        None => exit_rx.await.unwrap_or(-1),
    };
    lock(&term.info).exit_code = Some(code);
    term.release_pty();
    if !term.closing.load(Ordering::SeqCst) {
        events.emit::<TerminalExited>(&TerminalExitedEvent {
            terminal_id: term.id.clone(),
            exit_code: Some(code),
        });
    }
    on_exit(term.id.clone());
}

/// Type `command` into the shell once it has started drawing and gone quiet (some shells,
/// PowerShell above all, throw away what is typed before their prompt is up). If the shell
/// says nothing for [`READY_AT_MOST`], type it anyway.
async fn type_when_ready(term: Arc<Term>, command: String) {
    let start = std::time::Instant::now();
    loop {
        tokio::time::sleep(Duration::from_millis(50)).await;
        if term.closing.load(Ordering::SeqCst) || !term.is_live() {
            return;
        }
        let quiet = lock(&term.last_output).is_some_and(|t| t.elapsed() >= READY_QUIET);
        if quiet || start.elapsed() >= READY_AT_MOST {
            break;
        }
    }
    let mut line = command;
    line.push('\r');
    let _ = tokio::task::spawn_blocking(move || term.write_blocking(line.as_bytes())).await;
}
