//! A running agent program.

use std::ffi::OsString;
use std::path::PathBuf;
use std::process::{ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::{ChildStdin, ChildStdout};
use tokio::sync::{watch, Notify};

use super::command::command_for;
use super::lines::{JsonLines, LineReader, LineWriter};
use super::tree::TreeGuard;
use super::ProcessError;

/// How much of the program's standard error is kept: the last 64 KB.
pub const STDERR_TAIL_BYTES: usize = 64 * 1024;

/// After a polite stop request (Unix SIGTERM) how long the tree gets before it is killed.
const TERM_GRACE: Duration = Duration::from_secs(2);
/// After the kill, how long to wait for the system to report the exit.
const REAP_WAIT: Duration = Duration::from_secs(5);

/// What to start.
#[derive(Debug, Clone)]
pub struct SpawnOptions {
    /// The program: a path from [`super::find_program`].
    pub program: PathBuf,
    pub args: Vec<OsString>,
    /// Working directory. `None` is this process's.
    pub cwd: Option<PathBuf>,
    /// Added to the parent's environment. Names that look like credentials are refused.
    pub env: Vec<(OsString, OsString)>,
    /// Taken out of the parent's environment before [`SpawnOptions::env`] is added: for
    /// variables that describe the program that started this app rather than the person's
    /// own setup. Matched without regard to case on Windows, exactly elsewhere.
    pub env_remove: Vec<OsString>,
    /// Every inherited variable whose name starts with one of these is taken out too (same
    /// matching as [`SpawnOptions::env_remove`]).
    pub env_remove_prefixes: Vec<String>,
}

impl SpawnOptions {
    pub fn new(program: impl Into<PathBuf>) -> Self {
        SpawnOptions {
            program: program.into(),
            args: Vec::new(),
            cwd: None,
            env: Vec::new(),
            env_remove: Vec::new(),
            env_remove_prefixes: Vec::new(),
        }
    }

    pub fn args<I, S>(mut self, args: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<OsString>,
    {
        self.args.extend(args.into_iter().map(Into::into));
        self
    }

    pub fn cwd(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd = Some(cwd.into());
        self
    }

    pub fn env(mut self, key: impl Into<OsString>, value: impl Into<OsString>) -> Self {
        self.env.push((key.into(), value.into()));
        self
    }

    /// Do not pass `key` on from this process's environment.
    pub fn env_remove(mut self, key: impl Into<OsString>) -> Self {
        self.env_remove.push(key.into());
        self
    }

    /// Do not pass on any variable whose name starts with `prefix`.
    pub fn env_remove_prefix(mut self, prefix: impl Into<String>) -> Self {
        self.env_remove_prefixes.push(prefix.into());
        self
    }

    /// The inherited variables this removes, looked up in `inherited` (this process's
    /// environment, in [`Child::spawn`]).
    pub fn removed_from<I, K>(&self, inherited: I) -> Vec<OsString>
    where
        I: IntoIterator<Item = K>,
        K: Into<OsString>,
    {
        let mut out: Vec<OsString> = Vec::new();
        for key in inherited {
            let key = key.into();
            let name = key.to_string_lossy();
            let gone = self
                .env_remove
                .iter()
                .any(|r| same_name(&name, &r.to_string_lossy()))
                || self
                    .env_remove_prefixes
                    .iter()
                    .any(|p| !p.is_empty() && starts_with_name(&name, p));
            if gone {
                out.push(key);
            }
        }
        out
    }
}

/// Environment names are not case-sensitive on Windows.
fn same_name(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        a.eq_ignore_ascii_case(b)
    } else {
        a == b
    }
}

fn starts_with_name(name: &str, prefix: &str) -> bool {
    if cfg!(windows) {
        name.len() >= prefix.len()
            && name.is_char_boundary(prefix.len())
            && name[..prefix.len()].eq_ignore_ascii_case(prefix)
    } else {
        name.starts_with(prefix)
    }
}

#[derive(Clone, Copy)]
enum ExitState {
    Running,
    Exited(ExitStatus),
    /// The system could not say how it ended.
    Unknown,
}

struct Shared {
    tree: TreeGuard,
    /// Ask the task that owns the system's child handle to kill the leader.
    kill_leader: Notify,
    exited: AtomicBool,
}

impl Shared {
    fn kill_everything(&self) {
        self.tree.kill();
        self.kill_leader.notify_one();
    }
}

/// A program running as a child process, with its input and output piped.
///
/// Dropping a `Child` that is still running kills it and everything it started.
pub struct Child {
    pid: u32,
    shared: Arc<Shared>,
    stdin: LineWriter<ChildStdin>,
    stdout: StdMutex<Option<ChildStdout>>,
    exit: watch::Receiver<ExitState>,
    tail: Arc<StdMutex<Tail>>,
    stderr_task: StdMutex<Option<tokio::task::JoinHandle<()>>>,
}

impl Child {
    /// Start the program. Standard input and output are piped, standard error is kept as a
    /// bounded tail ([`Child::stderr_tail`]). Needs a tokio runtime.
    pub fn spawn(opts: SpawnOptions) -> Result<Child, ProcessError> {
        for (key, _) in &opts.env {
            refuse_credential_name(&key.to_string_lossy())?;
        }
        let mut cmd = command_for(&opts.program, &opts.args)?;
        if let Some(cwd) = &opts.cwd {
            cmd.current_dir(cwd);
        }
        for key in &opts.env_remove {
            cmd.env_remove(key);
        }
        for key in opts.removed_from(std::env::vars_os().map(|(k, _)| k)) {
            cmd.env_remove(key);
        }
        for (key, value) in &opts.env {
            cmd.env(key, value);
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        #[cfg(unix)]
        cmd.process_group(0);
        // Linux: the program and its group die with the app, however the app ends (L4).
        pp_proc::die_with_parent(&mut cmd);

        let mut inner = cmd.spawn().map_err(|e| ProcessError::Spawn {
            program: opts
                .program
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or_else(|| opts.program.display().to_string()),
            reason: spawn_reason(&e),
        })?;
        let pid = inner.id().unwrap_or(0);
        let tree = TreeGuard::attach(&inner);
        let stdin = inner.stdin.take();
        let stdout = inner.stdout.take();
        let stderr = inner.stderr.take();
        let (Some(stdin), Some(stdout), Some(stderr)) = (stdin, stdout, stderr) else {
            tree.kill();
            return Err(ProcessError::Io(
                "The program's input and output could not be connected.".into(),
            ));
        };

        let shared = Arc::new(Shared {
            tree,
            kill_leader: Notify::new(),
            exited: AtomicBool::new(false),
        });
        let (tx, exit) = watch::channel(ExitState::Running);
        let waiter = shared.clone();
        tokio::spawn(async move {
            let status = tokio::select! {
                r = inner.wait() => r,
                _ = waiter.kill_leader.notified() => {
                    let _ = inner.start_kill();
                    inner.wait().await
                }
            };
            waiter.exited.store(true, Ordering::SeqCst);
            // Whatever the program left running goes with it.
            waiter.tree.kill();
            let _ = tx.send(match status {
                Ok(s) => ExitState::Exited(s),
                Err(_) => ExitState::Unknown,
            });
        });

        let tail = Arc::new(StdMutex::new(Tail::default()));
        let stderr_task = tokio::spawn(drain_stderr(stderr, tail.clone()));

        Ok(Child {
            pid,
            shared,
            stdin: LineWriter::new(stdin),
            stdout: StdMutex::new(Some(stdout)),
            exit,
            tail,
            stderr_task: StdMutex::new(Some(stderr_task)),
        })
    }

    /// The system's id for the program.
    pub fn id(&self) -> u32 {
        self.pid
    }

    /// The program's input, as a writer of JSON lines. Every call returns a handle to the same
    /// stream.
    pub fn writer(&self) -> LineWriter<ChildStdin> {
        self.stdin.clone()
    }

    /// The program's output as lines. Only the first call gets it; later calls get `None`.
    pub fn take_lines(&self) -> Option<LineReader<ChildStdout>> {
        let out = self.stdout.lock().ok()?.take()?;
        Some(LineReader::new(out))
    }

    /// The raw output stream, for callers that do their own reading. Only the first call
    /// gets it.
    pub(super) fn take_stdout_raw(&self) -> Option<ChildStdout> {
        self.stdout.lock().ok()?.take()
    }

    /// The program's output as JSON lines. Only the first call gets it.
    pub fn take_json_lines(&self) -> Option<JsonLines<ChildStdout>> {
        self.take_lines().map(JsonLines::from_lines)
    }

    /// The last [`STDERR_TAIL_BYTES`] of what the program wrote to standard error, for error
    /// messages. Not valid UTF-8 is replaced.
    pub fn stderr_tail(&self) -> String {
        self.tail
            .lock()
            .map(|t| String::from_utf8_lossy(&t.bytes).into_owned())
            .unwrap_or_default()
    }

    /// Wait (at most `max`) until everything the program wrote to standard error has been
    /// read into the tail. Useful after it has ended, before the tail is shown.
    pub async fn settle_stderr(&self, max: Duration) {
        let task = self.stderr_task.lock().ok().and_then(|mut t| t.take());
        if let Some(task) = task {
            let _ = tokio::time::timeout(max, task).await;
        }
    }

    /// Whether more than the tail was written (the start was dropped).
    pub fn stderr_was_cut(&self) -> bool {
        self.tail.lock().map(|t| t.cut).unwrap_or(false)
    }

    /// `true` until the program has ended.
    pub fn is_running(&self) -> bool {
        matches!(*self.exit.borrow(), ExitState::Running)
    }

    /// Wait for the program to end and say how.
    pub async fn wait(&self) -> Result<ExitStatus, ProcessError> {
        let mut rx = self.exit.clone();
        loop {
            match *rx.borrow_and_update() {
                ExitState::Exited(s) => return Ok(s),
                ExitState::Unknown => {
                    return Err(ProcessError::Io(
                        "The system could not say how the program ended.".into(),
                    ))
                }
                ExitState::Running => {}
            }
            if rx.changed().await.is_err() {
                return Err(ProcessError::Io("The program was lost.".into()));
            }
        }
    }

    /// End the program and everything it started, at once, without asking.
    pub fn kill(&self) {
        self.shared.kill_everything();
    }

    /// Stop the program: close its input and give it `grace` to finish on its own; then ask
    /// the whole tree to stop (Unix: SIGTERM to the process group) and give it a couple of
    /// seconds; then kill the whole tree (Unix: SIGKILL to the group; Windows: the job
    /// object). Returns how it ended.
    pub async fn shutdown(&self, grace: Duration) -> Result<ExitStatus, ProcessError> {
        self.stdin.close().await;
        if let Ok(r) = tokio::time::timeout(grace, self.wait()).await {
            self.shared.tree.kill();
            return r;
        }
        if self.shared.tree.request_stop() {
            if let Ok(r) = tokio::time::timeout(TERM_GRACE, self.wait()).await {
                self.shared.tree.kill();
                return r;
            }
        }
        self.shared.kill_everything();
        match tokio::time::timeout(REAP_WAIT, self.wait()).await {
            Ok(r) => r,
            Err(_) => Err(ProcessError::TimedOut {
                what: "The program".into(),
                seconds: REAP_WAIT.as_secs(),
            }),
        }
    }
}

impl Drop for Child {
    fn drop(&mut self) {
        if !self.shared.exited.load(Ordering::SeqCst) {
            self.shared.kill_everything();
        }
    }
}

/// A short, human reason for a failed start.
fn spawn_reason(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => {
            "the program, or the folder it was to run in, was not found.".into()
        }
        std::io::ErrorKind::PermissionDenied => "the system did not allow it to run.".into(),
        _ => format!("{e}."),
    }
}

/// Environment names that would carry a secret are not ours to set.
fn refuse_credential_name(name: &str) -> Result<(), ProcessError> {
    let upper = name.to_ascii_uppercase();
    let secret = upper == "API_KEY"
        || ["_API_KEY", "_TOKEN", "_SECRET", "_PASSWORD"]
            .iter()
            .any(|s| upper.ends_with(s));
    if secret {
        return Err(ProcessError::BadArgument(format!(
            "The app never passes credentials to an agent program, so {name} was not set."
        )));
    }
    Ok(())
}

/// The last bytes of standard error.
#[derive(Default)]
pub(super) struct Tail {
    pub(super) bytes: Vec<u8>,
    pub(super) cut: bool,
}

impl Tail {
    pub(super) fn push(&mut self, data: &[u8]) {
        self.bytes.extend_from_slice(data);
        if self.bytes.len() > STDERR_TAIL_BYTES {
            let excess = self.bytes.len() - STDERR_TAIL_BYTES;
            self.bytes.drain(..excess);
            self.cut = true;
        }
    }
}

async fn drain_stderr<R: AsyncRead + Unpin>(mut stderr: R, tail: Arc<StdMutex<Tail>>) {
    let mut chunk = vec![0u8; 8192];
    loop {
        match stderr.read(&mut chunk).await {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                if let Ok(mut t) = tail.lock() {
                    t.push(&chunk[..n]);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tail_keeps_only_the_end() {
        let mut t = Tail::default();
        t.push(&vec![b'a'; STDERR_TAIL_BYTES]);
        assert!(!t.cut);
        t.push(b"END");
        assert!(t.cut);
        assert_eq!(t.bytes.len(), STDERR_TAIL_BYTES);
        assert!(t.bytes.ends_with(b"END"));
    }

    #[test]
    fn variables_are_removed_by_name_and_by_prefix() {
        let opts = SpawnOptions::new("x")
            .env_remove("CLAUDECODE")
            .env_remove_prefix("CLAUDE_CODE_HOST_");
        let inherited = [
            "CLAUDECODE",
            "CLAUDE_CODE_HOST_SESSION_ID",
            "CLAUDE_CODE_HOST_",
            "CLAUDE_CODE_HOSTILE",
            "CLAUDE_CONFIG_DIR",
            "ANTHROPIC_API_KEY",
            "PATH",
        ];
        let gone = opts.removed_from(inherited);
        assert_eq!(
            gone,
            [
                "CLAUDECODE",
                "CLAUDE_CODE_HOST_SESSION_ID",
                "CLAUDE_CODE_HOST_"
            ]
            .map(OsString::from)
        );
        // An empty prefix removes nothing (it would otherwise remove everything).
        let none = SpawnOptions::new("x").env_remove_prefix("");
        assert!(none.removed_from(["PATH", "HOME"]).is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn names_are_matched_without_case_on_windows() {
        let opts = SpawnOptions::new("x")
            .env_remove("ClaudeCode")
            .env_remove_prefix("claude_code_host_");
        let gone = opts.removed_from(["CLAUDECODE", "CLAUDE_CODE_HOST_X", "PATH"]);
        assert_eq!(gone.len(), 2);
    }

    #[test]
    fn names_that_look_like_secrets_are_refused() {
        for name in [
            "OPENAI_API_KEY",
            "anthropic_api_key",
            "GH_TOKEN",
            "API_KEY",
            "DB_PASSWORD",
        ] {
            assert!(refuse_credential_name(name).is_err(), "{name}");
        }
        for name in ["CODEX_HOME", "PATH", "NO_COLOR", "TOKENIZERS_PARALLELISM"] {
            assert!(refuse_credential_name(name).is_ok(), "{name}");
        }
    }
}
