//! `run` and `Tree` against a real child that starts a grandchild of its own.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pp_proc::{run, Limits, RunError, Tree};
use tokio::process::Command;

fn testchild() -> Command {
    Command::new(PathBuf::from(env!("CARGO_BIN_EXE_pp-proc-testchild")))
}

fn limits(time: Duration) -> Limits {
    Limits {
        time,
        stdout: 1024 * 1024,
        stderr: 64 * 1024,
    }
}

/// Waits until the heartbeat file has changed at least once (the grandchild is alive).
async fn wait_for_heartbeat(file: &Path) {
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut first: Option<String> = None;
    while Instant::now() < deadline {
        if let Ok(text) = std::fs::read_to_string(file) {
            if !text.is_empty() {
                match &first {
                    None => first = Some(text),
                    Some(f) if *f != text => return,
                    _ => {}
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the grandchild never started writing its heartbeat");
}

/// The heartbeat must stop: the same content across a gap far longer than a beat.
async fn assert_heartbeat_stopped(file: &Path) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let a = std::fs::read_to_string(file).unwrap_or_default();
        tokio::time::sleep(Duration::from_millis(500)).await;
        let b = std::fs::read_to_string(file).unwrap_or_default();
        if a == b {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "the grandchild is still alive (heartbeat {a} then {b})"
        );
    }
}

#[tokio::test]
async fn output_input_and_exit_code_come_back() {
    let mut cmd = testchild();
    cmd.args(["cat", "7"]);
    let out = run(
        cmd,
        Some(b"hello\n".to_vec()),
        limits(Duration::from_secs(30)),
    )
    .await
    .unwrap();
    assert_eq!(out.status.code(), Some(7));
    assert_eq!(out.stdout, b"hello\n");
    assert_eq!(String::from_utf8_lossy(&out.stderr).trim(), "done");
    assert!(!out.stdout_cut && !out.stderr_cut);
}

#[tokio::test]
async fn output_past_the_limit_is_cut_and_read_to_its_end() {
    let mut cmd = testchild();
    cmd.args(["flood", "4096"]);
    let mut l = limits(Duration::from_secs(30));
    l.stdout = 1000;
    let out = run(cmd, None, l).await.unwrap();
    assert!(out.status.success());
    assert_eq!(out.stdout.len(), 1000);
    assert!(out.stdout_cut);
}

#[tokio::test]
async fn a_program_that_is_not_there_is_a_spawn_error() {
    let cmd = Command::new("pp-proc-there-is-no-such-program");
    match run(cmd, None, limits(Duration::from_secs(5))).await {
        Err(RunError::Spawn(e)) => assert_eq!(e.kind(), std::io::ErrorKind::NotFound),
        other => panic!("{other:?}"),
    }
}

#[tokio::test]
async fn past_its_time_limit_the_program_and_its_children_are_killed() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let mut cmd = testchild();
    cmd.args(["with-grandchild".as_ref(), file.as_os_str()]);
    let started = Instant::now();
    let res = run(cmd, None, limits(Duration::from_secs(3))).await;
    assert!(matches!(res, Err(RunError::TimedOut(_))), "{res:?}");
    assert!(started.elapsed() < Duration::from_secs(15));
    assert!(file.exists(), "the grandchild never started");
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn what_a_finished_program_left_running_is_ended_and_does_not_hold_the_output() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let mut cmd = testchild();
    cmd.args(["leave-grandchild".as_ref(), file.as_os_str()]);
    let started = Instant::now();
    let out = run(cmd, None, limits(Duration::from_secs(60)))
        .await
        .unwrap();
    assert!(out.status.success());
    assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "bye");
    // The grandchild held standard output open; reading did not wait for it.
    assert!(started.elapsed() < Duration::from_secs(20));
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn dropping_a_tree_ends_the_grandchild() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let mut cmd = testchild();
    cmd.args(["with-grandchild".as_ref(), file.as_os_str()])
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let tree = Tree::spawn(&mut cmd).unwrap();
    wait_for_heartbeat(&file).await;
    drop(tree);
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn dropping_the_run_ends_everything() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let mut cmd = testchild();
    cmd.args(["with-grandchild".as_ref(), file.as_os_str()]);
    let running = tokio::spawn(run(cmd, None, limits(Duration::from_secs(120))));
    wait_for_heartbeat(&file).await;
    running.abort();
    let _ = running.await;
    assert_heartbeat_stopped(&file).await;
}
