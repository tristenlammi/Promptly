//! Linux and Mac: the app dies, what it started goes with it (review item L4). Windows has the
//! job object's kill-on-close; this is the counterpart there (`pp_proc::die_with_parent`).
//!
//! The "app" here is `pp-proc-testchild engine`: it starts a tree (an agent that starts a
//! child) with `pp_proc::Tree`, and the test kills it with SIGKILL, so no destructor runs.
#![cfg(unix)]

use std::path::Path;
use std::time::{Duration, Instant};

/// Is `pid` a live process (a zombie is not)?
#[cfg(target_os = "macos")]
fn alive(pid: u32) -> bool {
    processes().iter().any(|(p, _)| *p == pid)
}

/// Every live process: its pid and its command line.
#[cfg(target_os = "macos")]
fn processes() -> Vec<(u32, String)> {
    let out = std::process::Command::new("ps")
        .args(["-axww", "-o", "pid=,stat=,command="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .filter_map(|l| {
            let (pid, rest) = l.trim_start().split_once(' ')?;
            let (stat, command) = rest.trim_start().split_once(' ')?;
            (!stat.starts_with('Z')).then_some((pid.parse().ok()?, command.to_owned()))
        })
        .collect()
}

#[cfg(target_os = "macos")]
fn pids_mentioning(needle: &str) -> Vec<u32> {
    let me = std::process::id();
    processes()
        .into_iter()
        .filter(|(pid, command)| *pid != me && command.contains(needle))
        .map(|(pid, _)| pid)
        .collect()
}

/// Is `pid` a live process (a zombie is not)?
#[cfg(target_os = "linux")]
fn alive(pid: u32) -> bool {
    std::fs::read_to_string(format!("/proc/{pid}/stat"))
        .map(|s| {
            !s.rsplit(')')
                .next()
                .unwrap_or("")
                .trim_start()
                .starts_with('Z')
        })
        .unwrap_or(false)
}

/// Pids of every live process whose command line mentions `needle` (but not this one).
#[cfg(target_os = "linux")]
fn pids_mentioning(needle: &str) -> Vec<u32> {
    let me = std::process::id();
    let mut found = Vec::new();
    for entry in std::fs::read_dir("/proc").unwrap().flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.parse::<u32>().ok())
        else {
            continue;
        };
        if pid == me {
            continue;
        }
        let Ok(cmdline) = std::fs::read(entry.path().join("cmdline")) else {
            continue;
        };
        if String::from_utf8_lossy(&cmdline).contains(needle) && alive(pid) {
            found.push(pid);
        }
    }
    found
}

/// Starts the fake engine and waits for its "ready".
fn start_fake_engine(file: &Path, extra: &[&str]) -> std::process::Child {
    use std::io::BufRead;
    let mut engine = std::process::Command::new(env!("CARGO_BIN_EXE_pp-proc-testchild"))
        .arg("engine")
        .arg(file)
        .args(extra)
        .stdout(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    let mut line = String::new();
    std::io::BufReader::new(engine.stdout.as_mut().unwrap())
        .read_line(&mut line)
        .unwrap();
    assert_eq!(
        line.trim(),
        "ready",
        "the fake engine did not start its tree"
    );
    engine
}

/// The pids among `pids` still alive after at most `wait`.
fn survivors_after(pids: &[u32], wait: Duration) -> Vec<u32> {
    let deadline = Instant::now() + wait;
    loop {
        let left: Vec<u32> = pids.iter().copied().filter(|p| alive(*p)).collect();
        if left.is_empty() || Instant::now() > deadline {
            return left;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// The engine is killed with SIGKILL. Its agent (the direct child), the agent's own child and
/// the watchdog all end.
#[test]
fn killing_the_app_kills_the_agent_and_what_it_started() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat-parent-death");
    let needle = file.to_string_lossy().into_owned();
    let mut engine = start_fake_engine(&file, &[]);
    let tree: Vec<u32> = pids_mentioning(&needle)
        .into_iter()
        .filter(|p| *p != engine.id())
        .collect();
    // leader, grandchild (heartbeat), watchdog (it carries a copy of the leader's arguments).
    assert!(
        tree.len() >= 3,
        "expected leader, grandchild and watchdog, found {tree:?}"
    );

    engine.kill().unwrap(); // SIGKILL
    let _ = engine.wait();
    let left = survivors_after(&tree, Duration::from_secs(10));
    assert!(
        left.is_empty(),
        "still running after the app was killed: {left:?}"
    );
}

/// The documented limit: a descendant that put itself in a session of its own is out of the
/// watchdog's reach (it is cleaned up here so the test leaves nothing behind).
#[test]
fn a_descendant_in_its_own_session_survives_the_app_being_killed_and_that_is_the_limit() {
    if std::process::Command::new("setsid")
        .arg("--version")
        .output()
        .is_err()
    {
        eprintln!("skipped: no setsid program on this machine");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("beat-limit");
    let sid_file = format!("{}.sid", file.to_string_lossy());
    let mut engine = start_fake_engine(&file, &["setsid"]);
    let started = Instant::now();
    while std::fs::metadata(&sid_file).is_err() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(50));
    }
    let sid_pids: Vec<u32> = pids_mentioning(&sid_file)
        .into_iter()
        .filter(|p| *p != engine.id())
        .collect();
    assert!(!sid_pids.is_empty(), "the setsid heartbeat did not start");

    engine.kill().unwrap();
    let _ = engine.wait();
    std::thread::sleep(Duration::from_secs(1));
    let left: Vec<u32> = sid_pids.iter().copied().filter(|p| alive(*p)).collect();
    for p in &sid_pids {
        // SAFETY: signalling a test helper this test started.
        unsafe { libc::kill(*p as i32, libc::SIGKILL) };
    }
    assert!(
        !left.is_empty(),
        "expected the session-leaving descendant to survive (the documented limit)"
    );
}
