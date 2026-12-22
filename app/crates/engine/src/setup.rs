//! Running a project's setup command (`npm install`, ...) in a new worktree, through the
//! platform's shell, with its output streamed and a time limit.
//!
//! The command is the person's own, typed in their project's settings; it runs exactly as
//! they wrote it. On Unix it is `sh -c` with standard error joined to standard output. On
//! Windows it is written to a batch file under the engine's data folder (`setup/<id>.cmd`)
//! and run with `cmd.exe /d /c`, so `npm` and other `.cmd` programs work as they do in a
//! terminal; standard error is added after the output there (a batch file cannot join the
//! two without breaking `.cmd` programs it starts). Standard input is closed at once, so a
//! command that asks a question gets no answer instead of waiting forever.
//!
//! The process and everything it starts end when the run is dropped (`pp_provider`'s
//! [`Child`]: a job object on Windows, a process group on Unix).

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pp_provider::process::{Child, Line, SpawnOptions};
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

/// The most output kept on the timeline; the rest is left out with a note.
pub const OUTPUT_CAP: usize = 256 * 1024;
/// After the shell ends, how long what it printed last may take to arrive.
const DRAIN: Duration = Duration::from_secs(2);

pub enum SetupEvent {
    Output(String),
    Done {
        exit_code: Option<i32>,
        duration_ms: u64,
        /// Why it did not run to the end, in words.
        problem: Option<String>,
    },
}

/// A setup command that is running. Dropping it stops the command and all it started.
pub struct SetupRun {
    pub events: mpsc::Receiver<SetupEvent>,
    task: JoinHandle<()>,
}

impl Drop for SetupRun {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Start `command` in `cwd`. `script_dir` is where the engine may write the batch file on
/// Windows (a folder of its own under its data folder); `name` names that file.
pub async fn start(
    cwd: &Path,
    command: &str,
    limit: Duration,
    script_dir: &Path,
    name: &str,
) -> Result<SetupRun, String> {
    let (options, script) = shell(cwd, command, script_dir, name).await?;
    let child = Child::spawn(options).map_err(|e| e.to_string())?;
    let (tx, events) = mpsc::channel(256);
    let task = tokio::spawn(run(child, tx, limit, script));
    Ok(SetupRun { events, task })
}

#[cfg(unix)]
async fn shell(
    cwd: &Path,
    command: &str,
    _script_dir: &Path,
    _name: &str,
) -> Result<(SpawnOptions, Option<PathBuf>), String> {
    let options = SpawnOptions::new("/bin/sh")
        .args(["-c".to_owned(), format!("exec 2>&1\n{command}\n")])
        .cwd(cwd);
    Ok((options, None))
}

#[cfg(windows)]
async fn shell(
    cwd: &Path,
    command: &str,
    script_dir: &Path,
    name: &str,
) -> Result<(SpawnOptions, Option<PathBuf>), String> {
    tokio::fs::create_dir_all(script_dir)
        .await
        .map_err(|e| format!("The setup command could not be prepared: {e}."))?;
    let script = script_dir.join(format!("{name}.cmd"));
    let body = format!("@echo off\r\n{}\r\n", command.replace('\n', "\r\n"));
    tokio::fs::write(&script, body)
        .await
        .map_err(|e| format!("The setup command could not be prepared: {e}."))?;
    let comspec = std::env::var_os("ComSpec")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("cmd.exe"));
    let options = SpawnOptions::new(comspec)
        .args([
            std::ffi::OsString::from("/d"),
            "/c".into(),
            script.clone().into_os_string(),
        ])
        .cwd(cwd);
    Ok((options, Some(script)))
}

/// Keeps what is sent under [`OUTPUT_CAP`].
struct Capped {
    sent: usize,
    cut: bool,
}

impl Capped {
    async fn send(&mut self, tx: &mpsc::Sender<SetupEvent>, text: String) {
        if self.cut {
            return;
        }
        if self.sent + text.len() > OUTPUT_CAP {
            self.cut = true;
            let note = "\n[The rest of the output is left out: it is longer than 256 KB.]\n";
            let _ = tx.send(SetupEvent::Output(note.to_owned())).await;
            return;
        }
        self.sent += text.len();
        let _ = tx.send(SetupEvent::Output(text)).await;
    }
}

async fn run(child: Child, tx: mpsc::Sender<SetupEvent>, limit: Duration, script: Option<PathBuf>) {
    let started = Instant::now();
    child.writer().close().await;
    let mut capped = Capped {
        sent: 0,
        cut: false,
    };
    let finished = tokio::time::timeout(limit, stream(&child, &tx, &mut capped)).await;
    let (exit_code, problem) = match finished {
        Ok(Ok(code)) => (code, None),
        Ok(Err(why)) => (None, Some(why)),
        Err(_) => {
            child.kill();
            (
                None,
                Some(format!(
                    "The setup command was stopped: it ran longer than {}.",
                    crate::util::spoken_duration(limit)
                )),
            )
        }
    };
    child.settle_stderr(DRAIN).await;
    let tail = child.stderr_tail();
    if !tail.trim().is_empty() {
        capped.send(&tx, tail).await;
    }
    if let Some(script) = script {
        if let Err(e) = tokio::fs::remove_file(&script).await {
            tracing::debug!("setup script {} not removed: {e}", script.display());
        }
    }
    let _ = tx
        .send(SetupEvent::Done {
            exit_code,
            duration_ms: started.elapsed().as_millis() as u64,
            problem,
        })
        .await;
}

/// Send the output line by line until the shell has ended and its output is read.
async fn stream(
    child: &Child,
    tx: &mpsc::Sender<SetupEvent>,
    capped: &mut Capped,
) -> Result<Option<i32>, String> {
    let mut lines = child
        .take_lines()
        .ok_or_else(|| "The setup command's output could not be read.".to_owned())?;
    let mut exit: Option<Option<i32>> = None;
    let mut drain_until = None;
    loop {
        tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(Line::Text(t))) => capped.send(tx, format!("{t}\n")).await,
                Ok(Some(Line::TooLong { bytes })) => {
                    capped.send(tx, format!("[a line of {bytes} bytes was left out]\n")).await
                }
                Ok(None) | Err(_) => break,
            },
            status = child.wait(), if exit.is_none() => {
                exit = Some(status.ok().and_then(|s| s.code()));
                drain_until = Some(tokio::time::Instant::now() + DRAIN);
            }
            _ = sleep_until(drain_until) => break,
        }
    }
    match exit {
        Some(code) => Ok(code),
        None => Ok(child.wait().await.ok().and_then(|s| s.code())),
    }
}

async fn sleep_until(at: Option<tokio::time::Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn collect(mut run: SetupRun) -> (String, Option<i32>, Option<String>) {
        let mut out = String::new();
        while let Some(e) = run.events.recv().await {
            match e {
                SetupEvent::Output(t) => out.push_str(&t),
                SetupEvent::Done {
                    exit_code, problem, ..
                } => return (out, exit_code, problem),
            }
        }
        panic!("no end");
    }

    #[tokio::test]
    async fn runs_streams_and_reports_the_exit_code() {
        let dir = tempfile::tempdir().unwrap();
        let scripts = dir.path().join("scripts");
        let run = start(
            dir.path(),
            "echo hello from setup&& echo second line&& exit 3",
            Duration::from_secs(30),
            &scripts,
            "t1",
        )
        .await
        .unwrap();
        let (out, code, problem) = collect(run).await;
        assert!(out.contains("hello from setup"), "{out}");
        assert!(out.contains("second line"), "{out}");
        assert_eq!(code, Some(3));
        assert_eq!(problem, None);
        assert!(
            !scripts.join("t1.cmd").exists(),
            "the batch file is removed"
        );
    }

    #[tokio::test]
    async fn a_command_past_its_limit_is_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let sleep = if cfg!(windows) {
            "ping -n 30 127.0.0.1 > NUL"
        } else {
            "sleep 30"
        };
        let started = Instant::now();
        let run = start(
            dir.path(),
            sleep,
            Duration::from_millis(500),
            &dir.path().join("s"),
            "t2",
        )
        .await
        .unwrap();
        let (_, code, problem) = collect(run).await;
        assert_eq!(code, None);
        assert!(problem.unwrap().contains("ran longer than"));
        assert!(started.elapsed() < Duration::from_secs(10));
    }
}
