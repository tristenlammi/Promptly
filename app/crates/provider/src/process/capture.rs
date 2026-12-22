//! Quick questions to a program: run it, read what it says, never hang.

use std::ffi::OsStr;
use std::path::Path;
use std::process::ExitStatus;
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt};

use super::child::{Child, SpawnOptions};
use super::ProcessError;

/// The most standard output [`run_capture`] keeps: 1 MB. The program is still read to its end
/// so it never blocks on a full pipe, but the rest is thrown away.
pub const CAPTURE_LIMIT: usize = 1024 * 1024;

/// How long to wait for the output pipes to close after the program itself has ended.
const DRAIN_WAIT: Duration = Duration::from_secs(2);

/// What a finished program said.
#[derive(Debug, Clone)]
pub struct Captured {
    pub status: ExitStatus,
    /// Up to [`CAPTURE_LIMIT`] bytes of standard output.
    pub stdout: String,
    /// The last 64 KB of standard error.
    pub stderr: String,
    /// Output was longer than what is kept here.
    pub truncated: bool,
}

impl Captured {
    pub fn success(&self) -> bool {
        self.status.success()
    }
}

/// Run `program` (a path from [`super::find_program`]) with `args`, standard input closed, and
/// collect its output. After `timeout` the program and everything it started are killed and
/// [`ProcessError::TimedOut`] is returned: this never hangs.
pub async fn run_capture<S: AsRef<OsStr>>(
    program: &Path,
    args: &[S],
    timeout: Duration,
) -> Result<Captured, ProcessError> {
    let opts = SpawnOptions::new(program).args(args.iter().map(|a| a.as_ref().to_owned()));
    run_capture_with(opts, timeout).await
}

/// [`run_capture`] for a program started with `opts` (a working directory, environment added
/// or removed).
pub async fn run_capture_with(
    opts: SpawnOptions,
    timeout: Duration,
) -> Result<Captured, ProcessError> {
    run_capture_given(opts, None, timeout).await
}

/// [`run_capture_with`], with one line of JSON written to the program's standard input
/// before it is closed: for what must not be put on a command line, where other programs
/// on the computer could read it.
pub async fn run_capture_with_json(
    opts: SpawnOptions,
    input: &serde_json::Value,
    timeout: Duration,
) -> Result<Captured, ProcessError> {
    run_capture_given(opts, Some(input), timeout).await
}

async fn run_capture_given(
    opts: SpawnOptions,
    input: Option<&serde_json::Value>,
    timeout: Duration,
) -> Result<Captured, ProcessError> {
    let program = opts.program.clone();
    let program = program.as_path();
    let child = Child::spawn(opts)?;
    if let Some(value) = input {
        child.writer().send_json(value).await?;
    }
    child.writer().close().await;
    let stdout = child
        .take_stdout_raw()
        .ok_or_else(|| ProcessError::Io("The program's output was not available.".into()))?;
    let reader = tokio::spawn(read_bounded(stdout, CAPTURE_LIMIT));

    let status = match tokio::time::timeout(timeout, child.wait()).await {
        Ok(r) => r?,
        Err(_) => {
            child.kill();
            reader.abort();
            return Err(ProcessError::TimedOut {
                what: program
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .unwrap_or_else(|| "The program".into()),
                seconds: timeout.as_secs().max(1),
            });
        }
    };
    let (bytes, cut) = match tokio::time::timeout(DRAIN_WAIT, reader).await {
        Ok(Ok(out)) => out,
        _ => (Vec::new(), false),
    };
    child.settle_stderr(DRAIN_WAIT).await;
    Ok(Captured {
        status,
        stdout: String::from_utf8_lossy(&bytes).into_owned(),
        stderr: child.stderr_tail(),
        truncated: cut || child.stderr_was_cut(),
    })
}

async fn read_bounded<R: AsyncRead + Unpin>(mut r: R, limit: usize) -> (Vec<u8>, bool) {
    let mut kept = Vec::new();
    let mut cut = false;
    let mut chunk = vec![0u8; 16 * 1024];
    loop {
        match r.read(&mut chunk).await {
            Ok(0) | Err(_) => return (kept, cut),
            Ok(n) => {
                let room = limit.saturating_sub(kept.len());
                if n > room {
                    cut = true;
                }
                kept.extend_from_slice(&chunk[..n.min(room)]);
            }
        }
    }
}
