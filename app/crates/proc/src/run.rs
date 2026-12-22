//! Starting a command into its own tree, and running one to its end within a time limit.

use std::process::{ExitStatus, Stdio};
use std::time::Duration;

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::task::JoinHandle;

use crate::tree::TreeGuard;

/// After the program has ended, how long what it wrote may take to be read.
const DRAIN_WAIT: Duration = Duration::from_secs(2);
/// After a kill, how long to wait for the system to report the exit.
const REAP_WAIT: Duration = Duration::from_secs(5);

/// Make `cmd` ready to be started as a tree: killed when its handle is dropped, the leader
/// of its own process group on Unix (so the group can be signalled as a whole), and with no
/// console window on Windows. [`Tree::spawn`] and [`run`] call this; call it yourself only
/// when spawning some other way and attaching a [`TreeGuard`].
pub fn prepare(cmd: &mut Command) {
    cmd.kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    crate::die_with_parent(cmd);
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// A started child and everything it starts. Dropping it ends all of it (also after the
/// child itself has ended: what it left running goes too).
pub struct Tree {
    pub child: tokio::process::Child,
    guard: TreeGuard,
}

impl Tree {
    /// Start `cmd` (after [`prepare`]) and take hold of its tree. Standard streams are the
    /// caller's to set before.
    pub fn spawn(cmd: &mut Command) -> std::io::Result<Tree> {
        prepare(cmd);
        let child = cmd.spawn()?;
        let guard = TreeGuard::attach(&child);
        Ok(Tree { child, guard })
    }

    /// End the child and everything it started, now.
    pub fn kill(&mut self) {
        self.guard.kill();
        let _ = self.child.start_kill();
    }

    /// End what the child started and is still running, the child included if it is.
    pub fn kill_tree(&self) {
        self.guard.kill();
    }
}

impl Drop for Tree {
    fn drop(&mut self) {
        self.guard.kill();
    }
}

/// How long [`run`] lets a program take, and how much of its output it keeps.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub time: Duration,
    /// The most standard output kept; the rest is read and thrown away.
    pub stdout: usize,
    /// The most standard error kept; the rest is read and thrown away.
    pub stderr: usize,
}

/// What a finished program left.
#[derive(Debug, Clone)]
pub struct Output {
    pub status: ExitStatus,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    /// Standard output was longer than [`Limits::stdout`].
    pub stdout_cut: bool,
    /// Standard error was longer than [`Limits::stderr`].
    pub stderr_cut: bool,
}

/// Why [`run`] has no [`Output`].
#[derive(Debug)]
pub enum RunError {
    /// The system did not start it (`NotFound` when the program is not there).
    Spawn(std::io::Error),
    /// It ran past its time limit; it and everything it started were killed.
    TimedOut(Duration),
    /// The system could not say how it ended.
    Wait(std::io::Error),
}

/// Run `cmd` to its end. Standard input is `input` (then closed) or empty; standard output
/// and error are read as they come, each kept up to its limit. When `limits.time` passes, the
/// program and everything it started are killed and [`RunError::TimedOut`] is returned. When
/// the program ends by itself, whatever it left running is killed too. Dropping the future
/// kills everything as well.
pub async fn run(
    mut cmd: Command,
    input: Option<Vec<u8>>,
    limits: Limits,
) -> Result<Output, RunError> {
    cmd.stdin(if input.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    })
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    let mut tree = Tree::spawn(&mut cmd).map_err(RunError::Spawn)?;

    let stdin = tree.child.stdin.take();
    let feed: JoinHandle<()> = tokio::spawn(async move {
        if let (Some(mut pipe), Some(data)) = (stdin, input) {
            // A program that stops reading early is not an error here; its exit says.
            let _ = pipe.write_all(&data).await;
            let _ = pipe.shutdown().await;
        }
    });
    let out = tokio::spawn(read_bounded(tree.child.stdout.take(), limits.stdout));
    let err = tokio::spawn(read_bounded(tree.child.stderr.take(), limits.stderr));
    let abort_all = || {
        feed.abort();
        out.abort();
        err.abort();
    };

    let status = match tokio::time::timeout(limits.time, tree.child.wait()).await {
        Ok(Ok(status)) => status,
        Ok(Err(e)) => {
            tree.kill();
            abort_all();
            return Err(RunError::Wait(e));
        }
        Err(_) => {
            tree.kill();
            abort_all();
            let _ = tokio::time::timeout(REAP_WAIT, tree.child.wait()).await;
            return Err(RunError::TimedOut(limits.time));
        }
    };
    // Whatever it left running (and holding its output open) ends with it.
    tree.kill_tree();
    let (out, err) = tokio::join!(
        tokio::time::timeout(DRAIN_WAIT, out),
        tokio::time::timeout(DRAIN_WAIT, err)
    );
    feed.abort();
    let (stdout, stdout_cut) = out.ok().and_then(Result::ok).unwrap_or_default();
    let (stderr, stderr_cut) = err.ok().and_then(Result::ok).unwrap_or_default();
    Ok(Output {
        status,
        stdout,
        stderr,
        stdout_cut,
        stderr_cut,
    })
}

/// Reads everything, keeps at most `cap` bytes.
async fn read_bounded<R: AsyncRead + Unpin>(reader: Option<R>, cap: usize) -> (Vec<u8>, bool) {
    let Some(mut reader) = reader else {
        return (Vec::new(), false);
    };
    let mut buf = Vec::new();
    let mut cut = false;
    let mut chunk = vec![0u8; 16 * 1024];
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                let room = cap.saturating_sub(buf.len());
                let take = n.min(room);
                buf.extend_from_slice(&chunk[..take]);
                if take < n {
                    cut = true;
                }
            }
        }
    }
    (buf, cut)
}
