//! `pp_provider::process` against real child processes: the test program built from
//! `src/bin/pp-testchild.rs`, which exists on every system the tests run on.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use pp_provider::process::{
    run_capture, Child, JsonLine, Line, ProcessError, SpawnOptions, CAPTURE_LIMIT, MAX_LINE_BYTES,
    STDERR_TAIL_BYTES,
};
use serde_json::{json, Value};

fn testchild() -> PathBuf {
    PathBuf::from(env!("CARGO_BIN_EXE_pp-testchild"))
}

fn spawn(args: &[&str]) -> Child {
    Child::spawn(SpawnOptions::new(testchild()).args(args.iter().copied())).unwrap()
}

const WAIT: Duration = Duration::from_secs(20);

async fn read_ready(
    child: &Child,
    lines: &mut pp_provider::process::LineReader<tokio::process::ChildStdout>,
) {
    let first = tokio::time::timeout(WAIT, lines.next_line())
        .await
        .expect("the child did not say ready")
        .unwrap();
    assert_eq!(first, Some(Line::Text("ready".into())));
    assert!(child.is_running());
}

#[tokio::test]
async fn json_lines_round_trip_through_a_real_child() {
    let child = spawn(&["echo"]);
    let writer = child.writer();
    let mut lines = child.take_lines().unwrap();
    assert!(child.take_lines().is_none(), "output can be taken once");

    for n in 0..5 {
        writer
            .send_json(&json!({"n": n, "text": "héllo \"quoted\""}))
            .await
            .unwrap();
        let got = tokio::time::timeout(WAIT, lines.next_line())
            .await
            .unwrap()
            .unwrap();
        let Some(Line::Text(text)) = got else {
            panic!("no line: {got:?}")
        };
        let value: Value = serde_json::from_str(text.strip_prefix("echo:").unwrap()).unwrap();
        assert_eq!(value, json!({"n": n, "text": "héllo \"quoted\""}));
    }

    // Closing its input ends it by itself, well inside the grace period.
    let status = child.shutdown(WAIT).await.unwrap();
    assert!(status.success());
    assert!(!child.is_running());
    assert!(lines.next_line().await.unwrap().is_none());
}

#[tokio::test]
async fn crlf_blank_lines_and_bad_json_are_handled() {
    let child = spawn(&["crlf"]);
    let mut json = child.take_json_lines().unwrap();
    let mut seen = Vec::new();
    while let Some(l) = tokio::time::timeout(WAIT, json.next_line())
        .await
        .unwrap()
        .unwrap()
    {
        seen.push(l);
    }
    assert_eq!(seen.len(), 3, "{seen:?}");
    assert_eq!(seen[0], JsonLine::Value(json!({"a": 1})));
    assert!(matches!(&seen[1], JsonLine::Invalid { line, .. } if line == "not json"));
    assert_eq!(seen[2], JsonLine::Value(json!({"b": 2})));
}

#[tokio::test]
async fn a_line_over_the_limit_is_an_error_for_that_line_only() {
    let n = MAX_LINE_BYTES + 12_345;
    let child = spawn(&["long-line", &n.to_string()]);
    let mut lines = child.take_lines().unwrap();
    let first = tokio::time::timeout(WAIT, lines.next_line())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first, Some(Line::TooLong { bytes: n + 1 }));
    let second = tokio::time::timeout(WAIT, lines.next_line())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(second, Some(Line::Text("after".into())));
    assert!(lines.next_line().await.unwrap().is_none());
}

#[tokio::test]
async fn stderr_is_kept_as_a_bounded_tail() {
    let child = spawn(&["stderr", "300000"]);
    let status = tokio::time::timeout(WAIT, child.wait())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(status.code(), Some(3));
    child.settle_stderr(WAIT).await;
    let tail = child.stderr_tail();
    assert!(tail.len() <= STDERR_TAIL_BYTES);
    assert!(
        tail.len() > STDERR_TAIL_BYTES - 1000,
        "kept {} bytes",
        tail.len()
    );
    assert!(tail.trim_end().ends_with("END-OF-STDERR"));
    assert!(child.stderr_was_cut());

    let small = spawn(&["stderr", "0"]);
    tokio::time::timeout(WAIT, small.wait())
        .await
        .unwrap()
        .unwrap();
    small.settle_stderr(WAIT).await;
    assert_eq!(small.stderr_tail().trim_end(), "END-OF-STDERR");
    assert!(!small.stderr_was_cut());
}

#[tokio::test]
async fn working_directory_and_environment_are_passed() {
    let dir = tempfile::tempdir().unwrap();
    let want = dir.path().canonicalize().unwrap();

    let child = Child::spawn(SpawnOptions::new(testchild()).args(["cwd"]).cwd(dir.path())).unwrap();
    let mut lines = child.take_lines().unwrap();
    let Some(Line::Text(printed)) = lines.next_line().await.unwrap() else {
        panic!("no output")
    };
    let got = Path::new(&printed).canonicalize().unwrap();
    assert_eq!(got, want);

    let child = Child::spawn(
        SpawnOptions::new(testchild())
            .args(["env", "PP_TEST_VALUE"])
            .env("PP_TEST_VALUE", "from the caller"),
    )
    .unwrap();
    let mut lines = child.take_lines().unwrap();
    assert_eq!(
        lines.next_line().await.unwrap(),
        Some(Line::Text("from the caller".into()))
    );
}

#[tokio::test]
async fn inherited_variables_can_be_removed_by_name_and_by_prefix() {
    // Names no other test uses; set once in this process, read by the children.
    std::env::set_var("PP_TEST_REMOVE_EXACT", "inherited");
    std::env::set_var("PP_TEST_REMOVE_PREFIX_ONE", "inherited");
    std::env::set_var("PP_TEST_KEEP_ME", "inherited");
    let read = |name: &str, opts: SpawnOptions| {
        let name = name.to_owned();
        async move {
            let child = Child::spawn(opts.args(["env".to_owned(), name])).unwrap();
            let mut lines = child.take_lines().unwrap();
            match lines.next_line().await.unwrap() {
                Some(Line::Text(t)) => t,
                other => panic!("{other:?}"),
            }
        }
    };
    let opts = || {
        SpawnOptions::new(testchild())
            .env_remove("PP_TEST_REMOVE_EXACT")
            .env_remove_prefix("PP_TEST_REMOVE_PREFIX_")
    };
    assert_eq!(read("PP_TEST_REMOVE_EXACT", opts()).await, "unset");
    assert_eq!(read("PP_TEST_REMOVE_PREFIX_ONE", opts()).await, "unset");
    assert_eq!(read("PP_TEST_KEEP_ME", opts()).await, "inherited");
    // What the caller adds wins over what is removed.
    assert_eq!(
        read(
            "PP_TEST_REMOVE_EXACT",
            opts().env("PP_TEST_REMOVE_EXACT", "added")
        )
        .await,
        "added"
    );
}

#[tokio::test]
async fn credential_looking_variables_are_refused() {
    let err = Child::spawn(
        SpawnOptions::new(testchild())
            .args(["env", "X"])
            .env("OPENAI_API_KEY", "nope"),
    )
    .err()
    .expect("should be refused");
    assert!(matches!(err, ProcessError::BadArgument(_)));
}

#[tokio::test]
async fn a_program_that_is_not_there_gives_a_sentence() {
    let dir = tempfile::tempdir().unwrap();
    let err = Child::spawn(SpawnOptions::new(dir.path().join("no-such-program")))
        .err()
        .expect("should fail");
    let text = err.to_string();
    assert!(text.starts_with("Couldn't start no-such-program"), "{text}");
}

#[tokio::test]
async fn shutdown_kills_a_child_that_ignores_its_input_closing() {
    let child = spawn(&["stubborn"]);
    let mut lines = child.take_lines().unwrap();
    read_ready(&child, &mut lines).await;

    let started = Instant::now();
    let status = child.shutdown(Duration::from_millis(300)).await.unwrap();
    assert!(!status.success());
    assert!(!child.is_running());
    assert!(started.elapsed() < Duration::from_secs(15));
}

#[cfg(unix)]
#[tokio::test]
async fn shutdown_goes_on_to_kill_a_child_that_ignores_sigterm() {
    let child = spawn(&["ignore-term"]);
    let mut lines = child.take_lines().unwrap();
    read_ready(&child, &mut lines).await;
    let status = child.shutdown(Duration::from_millis(200)).await.unwrap();
    use std::os::unix::process::ExitStatusExt;
    assert_eq!(status.signal(), Some(libc::SIGKILL));
}

/// The heartbeat file's content, once it exists and has changed at least once.
async fn wait_for_heartbeat(file: &Path) -> String {
    let deadline = Instant::now() + WAIT;
    let mut first: Option<String> = None;
    while Instant::now() < deadline {
        if let Ok(text) = std::fs::read_to_string(file) {
            if !text.is_empty() {
                match &first {
                    None => first = Some(text),
                    Some(f) if *f != text => return text,
                    _ => {}
                }
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the grandchild never started writing its heartbeat");
}

/// The heartbeat must stop: the same content for a good while.
async fn assert_heartbeat_stopped(file: &Path) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        // Let any final write land, then look twice with a gap longer than a beat.
        tokio::time::sleep(Duration::from_millis(300)).await;
        let a = std::fs::read_to_string(file).unwrap_or_default();
        tokio::time::sleep(Duration::from_millis(400)).await;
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

async fn child_with_grandchild(file: &Path) -> Child {
    let child = spawn(&["with-grandchild", file.to_str().unwrap()]);
    let mut lines = child.take_lines().unwrap();
    read_ready(&child, &mut lines).await;
    wait_for_heartbeat(file).await;
    child
}

#[tokio::test]
async fn a_grandchild_dies_when_the_child_is_killed() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let child = child_with_grandchild(&file).await;
    child.kill();
    tokio::time::timeout(WAIT, child.wait())
        .await
        .unwrap()
        .unwrap();
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn a_grandchild_dies_when_the_child_is_shut_down() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let child = child_with_grandchild(&file).await;
    child.shutdown(Duration::from_millis(200)).await.unwrap();
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn a_grandchild_dies_when_the_child_is_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat");
    let child = child_with_grandchild(&file).await;
    drop(child);
    assert_heartbeat_stopped(&file).await;
}

#[tokio::test]
async fn run_capture_collects_both_streams_and_the_exit_code() {
    let out = run_capture(&testchild(), &["say", "x", "7"], WAIT)
        .await
        .unwrap();
    assert_eq!(out.status.code(), Some(7));
    assert!(!out.success());
    assert_eq!(out.stdout.trim_end(), "hello out");
    assert_eq!(out.stderr.trim_end(), "hello err");
    assert!(!out.truncated);
}

#[tokio::test]
async fn run_capture_bounds_its_output() {
    let kb = CAPTURE_LIMIT / 1024 * 3;
    let out = run_capture(&testchild(), &["flood", &kb.to_string()], WAIT)
        .await
        .unwrap();
    assert_eq!(out.stdout.len(), CAPTURE_LIMIT);
    assert!(out.truncated);
}

#[tokio::test]
async fn run_capture_times_out_and_does_not_hang() {
    let started = Instant::now();
    let err = run_capture(&testchild(), &["stubborn"], Duration::from_millis(400))
        .await
        .unwrap_err();
    assert!(matches!(err, ProcessError::TimedOut { .. }), "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(err.to_string().contains("did not respond"));
}

#[cfg(windows)]
mod windows_shims {
    use super::*;
    use pp_provider::process::{command_for, find_program_in};

    fn make_shim(dir: &Path, name: &str) -> PathBuf {
        let path = dir.join(name);
        let body = format!("@echo off\r\n\"{}\" %*\r\n", testchild().display());
        std::fs::write(&path, body).unwrap();
        path
    }

    #[tokio::test]
    async fn a_cmd_shim_is_run_through_cmd_with_its_arguments_intact() {
        let dir = tempfile::tempdir().unwrap();
        let shim = make_shim(dir.path(), "agent shim.cmd");
        let tricky = ["two words", "a&b|c<>^(x)", r"C:\some dir\", "plain"];
        let mut args = vec!["args"];
        args.extend(tricky);
        let child = Child::spawn(SpawnOptions::new(&shim).args(args.iter().copied())).unwrap();
        let mut lines = child.take_lines().unwrap();
        let mut got = Vec::new();
        while let Some(Line::Text(t)) = tokio::time::timeout(WAIT, lines.next_line())
            .await
            .unwrap()
            .unwrap()
        {
            got.push(t);
        }
        let want: Vec<String> = tricky.iter().map(|a| format!("arg:{a}")).collect();
        assert_eq!(got, want);
    }

    #[tokio::test]
    async fn unquotable_arguments_are_refused_before_anything_runs() {
        let dir = tempfile::tempdir().unwrap();
        let shim = make_shim(dir.path(), "shim.cmd");
        for bad in ["%PATH%", "say \"hi\"", "a\nb"] {
            let err = command_for(&shim, &[bad]).expect_err("should refuse");
            assert!(matches!(err, ProcessError::BadArgument(_)), "{bad:?}");
        }
    }

    #[tokio::test]
    async fn run_capture_runs_a_shim_found_on_the_path() {
        let dir = tempfile::tempdir().unwrap();
        make_shim(dir.path(), "pp-fake-agent.cmd");
        let path = std::env::join_paths([dir.path()]).unwrap();
        let found = find_program_in("pp-fake-agent", Some(&path)).unwrap();
        let out = run_capture(&found, &["say", "x", "0"], WAIT).await.unwrap();
        assert_eq!(out.stdout.trim_end(), "hello out");
    }

    #[tokio::test]
    async fn a_grandchild_of_a_cmd_shim_dies_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let shim = make_shim(dir.path(), "shim.cmd");
        let file = dir.path().join("beat");
        let child = Child::spawn(
            SpawnOptions::new(&shim).args(["with-grandchild", file.to_str().unwrap()]),
        )
        .unwrap();
        let mut lines = child.take_lines().unwrap();
        read_ready(&child, &mut lines).await;
        wait_for_heartbeat(&file).await;
        drop(lines);
        drop(child);
        assert_heartbeat_stopped(&file).await;
    }
}
