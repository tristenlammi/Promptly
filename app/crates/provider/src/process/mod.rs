//! Starting a vendor's agent program safely, and talking to it in lines of JSON.
//!
//! Every adapter runs somebody else's program as a child process. This module is the one
//! place that knows how to do that well on Windows and Linux:
//!
//! * [`find_program`] looks for a program along `PATH` the way the system would (on Windows
//!   it honours `PATHEXT` and finds `.exe`, `.cmd` and `.bat`; on Unix it needs the
//!   executable bit).
//! * [`command_for`] builds a ready [`tokio::process::Command`] for a program that was found.
//!   On Windows a `.cmd` or `.bat` file (every npm-installed tool is one) cannot be started
//!   directly, so it is run as `cmd.exe /d /s /c ""<file>" "<arg>" ..."`. Every argument is
//!   wrapped in double quotes, a backslash run at the end of an argument is doubled so it
//!   cannot swallow the closing quote, and an argument that cannot be quoted safely for
//!   `cmd.exe` (it holds a double quote, a `%`, a line break or a NUL) is **refused** with
//!   [`ProcessError::BadArgument`] rather than passed on. Anything long or free-form, a
//!   prompt for instance, belongs on the child's standard input, not on its command line.
//!   The command is also given `CREATE_NO_WINDOW` so no console window flashes up.
//! * [`Child`] is a running program. It is spawned with a working directory, arguments and
//!   extra environment, with standard input and output piped and standard error kept as a
//!   bounded tail for error messages. It never outlives its owner: `kill_on_drop`, and on
//!   Windows a job object with kill-on-close, on Unix its own process group that is signalled
//!   as a whole, so the program's own children die with it.
//! * [`LineReader`], [`JsonLines`] and [`LineWriter`] are the line transport: one JSON value
//!   per line, a hard limit on how long a line may be, `\r\n` tolerated, blank lines skipped.
//! * [`run_capture`] answers quick questions (`--version`) with bounded output and a time
//!   limit.
//!
//! # Credentials
//!
//! Nothing here sets or reads a credential. The child gets the parent's environment, less
//! what the caller removes ([`SpawnOptions::env_remove`], [`SpawnOptions::env_remove_prefix`]),
//! plus what the caller adds, and the caller may not add a variable that looks like a secret
//! (`*_API_KEY`, `*_TOKEN`, `*_SECRET`, `*_PASSWORD`): that is refused.
//!
//! # What was only checked on one system
//!
//! The Windows half (job object) and the Unix half (process groups, signals) are both written
//! and both compiled against their own targets, but only the half of the system the tests ran
//! on has actually killed anything. See the tests in `tests/process.rs`.

mod capture;
mod child;
mod command;
mod find;
mod lines;
/// The process-tree part lives in `pp-proc`, shared with the workspace crates.
mod tree {
    pub(crate) use pp_proc::TreeGuard;
}

pub use capture::{run_capture, run_capture_with, run_capture_with_json, Captured, CAPTURE_LIMIT};
pub use child::{Child, SpawnOptions, STDERR_TAIL_BYTES};
pub use command::{command_for, quote_for_cmd};
pub use find::{find_program, find_program_in};
pub use lines::{JsonLine, JsonLines, Line, LineReader, LineWriter, MAX_LINE_BYTES};

/// Why a program could not be started, spoken to, or stopped. The text is a sentence that can
/// be shown to the person.
#[derive(Debug, Clone, thiserror::Error)]
pub enum ProcessError {
    /// The system refused to start it.
    #[error("Couldn't start {program}: {reason}")]
    Spawn { program: String, reason: String },
    /// An argument or an environment variable that is not allowed.
    #[error("{0}")]
    BadArgument(String),
    /// It did not finish, or did not accept a message, in time.
    #[error("{what} did not respond within {seconds} seconds.")]
    TimedOut { what: String, seconds: u64 },
    /// Reading from or writing to it failed.
    #[error("Lost contact with the program: {0}")]
    Io(String),
    /// The program has already ended (or its input was closed).
    #[error("The program has already stopped.")]
    Closed,
}

impl From<ProcessError> for crate::ProviderError {
    fn from(e: ProcessError) -> Self {
        crate::ProviderError::Failed(e.to_string())
    }
}
