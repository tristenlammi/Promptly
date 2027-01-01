//! Running the person's own `git` (and `gh`) as a child process, bounded in time and output.
//!
//! Nothing here ever waits for a person: prompts are switched off, standard input is empty,
//! and every command has a time limit after which it is killed together with everything it
//! started (hooks, `ssh`, credential helpers: `pp_proc`, a job object on Windows and a
//! process group on Unix).

use std::ffi::OsStr;
use std::path::Path;
use std::time::Duration;

use pp_protocol::ApiError;
use tokio::process::Command;

/// The most output of one stream kept; the rest is read and thrown away.
const OUT_CAP: usize = 32 * 1024 * 1024;
const ERR_CAP: usize = 1024 * 1024;
/// The longest explanation of a failure that is handed to a person.
const MESSAGE_CAP: usize = 4000;

/// What a command is expected to be: it decides the time limit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Looks at things: 30 seconds.
    Read,
    /// Changes the local repository: 60 seconds.
    Write,
    /// Talks to a remote, or runs the person's hooks: 120 seconds.
    Long,
}

impl Kind {
    fn limit(self) -> Duration {
        #[cfg(test)]
        if let Some(limit) = test_limit::get() {
            return limit;
        }
        match self {
            Kind::Read => Duration::from_secs(30),
            Kind::Write => Duration::from_secs(60),
            Kind::Long => Duration::from_secs(120),
        }
    }
}

/// Tests: a shorter time limit for every command run on this thread.
#[cfg(test)]
pub(crate) mod test_limit {
    use std::cell::Cell;
    use std::time::Duration;

    thread_local! {
        static LIMIT: Cell<Option<Duration>> = const { Cell::new(None) };
    }

    pub(crate) fn get() -> Option<Duration> {
        LIMIT.with(Cell::get)
    }

    pub(crate) fn set(limit: Option<Duration>) {
        LIMIT.with(|l| l.set(limit));
    }
}

/// What a finished command left.
#[derive(Debug, Clone)]
pub struct Output {
    /// `None` when the program was ended by a signal.
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Output was cut at the size limit.
    pub truncated: bool,
}

impl Output {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }

    pub fn out(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn err(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    /// Everything the program said, as one cleaned-up text that can be shown to a person.
    pub fn message(&self) -> String {
        let mut text = String::new();
        for stream in [self.out(), self.err()] {
            for line in stream.lines() {
                let line = line.trim_end();
                let line = line
                    .strip_prefix("fatal: ")
                    .or_else(|| line.strip_prefix("error: "))
                    .unwrap_or(line);
                if line.trim().is_empty() && text.is_empty() {
                    continue;
                }
                text.push_str(line);
                text.push('\n');
            }
        }
        let mut text = text.trim().to_owned();
        if text.len() > MESSAGE_CAP {
            let mut cut = MESSAGE_CAP;
            while !text.is_char_boundary(cut) {
                cut -= 1;
            }
            text.truncate(cut);
            text.push_str("...");
        }
        text
    }

    /// Turn a failed command into an error that says `what` went wrong and why.
    pub fn check(self, what: &str) -> Result<Output, ApiError> {
        if self.success() {
            return Ok(self);
        }
        let why = self.message();
        let why = if why.is_empty() {
            "Git gave no reason.".to_owned()
        } else {
            why
        };
        Err(ApiError::new("git_failed", format!("{what}: {why}")))
    }
}

/// Why a program could not be run at all (as opposed to running and failing).
#[derive(Debug)]
pub enum RunError {
    Missing,
    TimedOut(u64),
    Spawn(String),
}

pub const GIT_NOT_INSTALLED: &str = "git_not_installed";

impl RunError {
    pub fn into_git_error(self) -> ApiError {
        match self {
            RunError::Missing => ApiError::new(
                GIT_NOT_INSTALLED,
                if cfg!(target_os = "macos") {
                    "Git isn't installed on this Mac. Open Terminal, run `xcode-select --install` and try again."
                } else {
                    "Git isn't installed on this computer, or it can't be found. Install it from https://git-scm.com and try again."
                },
            ),
            RunError::TimedOut(secs) => ApiError::new(
                "git_timeout",
                format!("Git took longer than {secs} seconds and was stopped."),
            ),
            RunError::Spawn(why) => {
                ApiError::new("git_failed", format!("Git could not be started: {why}"))
            }
        }
    }
}

/// Variables that would point git somewhere else than the folder it is run in.
const INHERITED_GIT_VARS: &[&str] = &[
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
    "GIT_PREFIX",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
];

fn command(program: &str, dir: &Path) -> Command {
    let mut cmd = Command::new(program);
    cmd.current_dir(dir);
    cmd
}

/// Run `git` in `dir`.
pub async fn run_git<I, S>(dir: &Path, kind: Kind, args: I) -> Result<Output, RunError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    if !pp_proc::git_is_there() {
        return Err(RunError::Missing);
    }
    let mut cmd = command("git", dir);
    for var in INHERITED_GIT_VARS {
        cmd.env_remove(var);
    }
    cmd.args([
        "--no-pager",
        "-c",
        "core.quotepath=false",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        // A file-system monitor daemon started by git would be ended with git's process
        // tree after every command, only to be started again by the next.
        "-c",
        "core.fsmonitor=false",
    ])
    .args(args)
    .env("GIT_TERMINAL_PROMPT", "0")
    .env("GCM_INTERACTIVE", "never")
    .env("LC_ALL", "C")
    .env("GIT_LITERAL_PATHSPECS", "1")
    .env("GIT_EDITOR", "true")
    .env("GIT_MERGE_AUTOEDIT", "no");
    if kind == Kind::Read {
        cmd.env("GIT_OPTIONAL_LOCKS", "0");
    }
    execute(cmd, kind.limit(), None).await
}

/// Run `gh` in `dir`, with `input` on its standard input if given.
pub async fn run_gh<I, S>(
    dir: &Path,
    kind: Kind,
    args: I,
    input: Option<&[u8]>,
) -> Result<Output, RunError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut cmd = command("gh", dir);
    cmd.args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never");
    execute(cmd, kind.limit(), input).await
}

/// `git` for the handlers: failure to run becomes the sentence a person is shown. A command
/// that runs and exits non-zero is still `Ok`; look at [`Output::success`].
pub async fn git<I, S>(dir: &Path, kind: Kind, args: I) -> Result<Output, ApiError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    run_git(dir, kind, args)
        .await
        .map_err(RunError::into_git_error)
}

async fn execute(cmd: Command, limit: Duration, input: Option<&[u8]>) -> Result<Output, RunError> {
    let limits = pp_proc::Limits {
        time: limit,
        stdout: OUT_CAP,
        stderr: ERR_CAP,
    };
    match pp_proc::run(cmd, input.map(<[u8]>::to_vec), limits).await {
        Ok(out) => Ok(Output {
            code: out.status.code(),
            stdout: out.stdout,
            stderr: out.stderr,
            truncated: out.stdout_cut || out.stderr_cut,
        }),
        Err(pp_proc::RunError::Spawn(e)) if e.kind() == std::io::ErrorKind::NotFound => {
            Err(RunError::Missing)
        }
        Err(pp_proc::RunError::Spawn(e)) | Err(pp_proc::RunError::Wait(e)) => {
            Err(RunError::Spawn(e.to_string()))
        }
        Err(pp_proc::RunError::TimedOut(limit)) => Err(RunError::TimedOut(limit.as_secs())),
    }
}
