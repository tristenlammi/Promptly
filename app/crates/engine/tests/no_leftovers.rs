//! Stopping the engine while a terminal runs a program and a turn is running leaves no
//! process of its own behind. In a binary of its own, so no other test's processes count.

mod common;

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use common::*;
use serde_json::json;

/// Every process on the system: pid to (parent pid, name). `helper` is the pid of whatever
/// was started to find out, if anything, so it can be left out.
fn processes() -> (HashMap<u32, (u32, String)>, Option<u32>) {
    #[cfg(windows)]
    {
        let out = std::process::Command::new("powershell.exe")
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "$PID; Get-CimInstance Win32_Process | ForEach-Object { \"$($_.ProcessId) $($_.ParentProcessId) $($_.Name)\" }",
            ])
            .output()
            .expect("powershell runs");
        let text = String::from_utf8_lossy(&out.stdout);
        let mut lines = text.lines();
        let helper = lines.next().and_then(|l| l.trim().parse().ok());
        let mut map = HashMap::new();
        for line in lines {
            let mut parts = line.trim().splitn(3, ' ');
            if let (Some(pid), Some(ppid), name) = (parts.next(), parts.next(), parts.next()) {
                if let (Ok(pid), Ok(ppid)) = (pid.parse(), ppid.parse()) {
                    map.insert(pid, (ppid, name.unwrap_or("").to_owned()));
                }
            }
        }
        (map, helper)
    }
    #[cfg(target_os = "macos")]
    {
        let ps = std::process::Command::new("ps")
            .args(["-axo", "pid=,ppid=,comm="])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .expect("ps runs");
        let helper = ps.id();
        let out = ps.wait_with_output().expect("ps ends");
        let mut map = HashMap::new();
        for line in String::from_utf8_lossy(&out.stdout).lines() {
            let mut parts = line.split_whitespace();
            let mut number = || parts.next().and_then(|p| p.parse::<u32>().ok());
            if let (Some(pid), Some(ppid)) = (number(), number()) {
                // The program as it was started, which may be with its whole path.
                let path = parts.collect::<Vec<_>>().join(" ");
                let name = path.rsplit('/').next().unwrap_or_default().to_owned();
                map.insert(pid, (ppid, name));
            }
        }
        (map, Some(helper))
    }
    #[cfg(target_os = "linux")]
    {
        let mut map = HashMap::new();
        for entry in std::fs::read_dir("/proc").unwrap().flatten() {
            let Ok(pid) = entry.file_name().to_string_lossy().parse::<u32>() else {
                continue;
            };
            let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
                continue;
            };
            // `pid (name) state ppid ...`; the name may hold spaces and brackets.
            let (Some(open), Some(close)) = (stat.find('('), stat.rfind(')')) else {
                continue;
            };
            let name = stat[open + 1..close].to_owned();
            let ppid = stat[close + 1..]
                .split_whitespace()
                .nth(1)
                .and_then(|p| p.parse().ok())
                .unwrap_or(0);
            map.insert(pid, (ppid, name));
        }
        (map, None)
    }
}

/// This test's descendants: pid to name.
fn descendants() -> HashMap<u32, String> {
    let (all, helper) = processes();
    let me = std::process::id();
    let mut found: HashMap<u32, String> = HashMap::new();
    let mut frontier = vec![me];
    while let Some(parent) = frontier.pop() {
        for (pid, (ppid, name)) in &all {
            if *ppid == parent && Some(*pid) != helper && *pid != me && !found.contains_key(pid) {
                found.insert(*pid, name.clone());
                frontier.push(*pid);
            }
        }
    }
    // The helper's own children (a console host) are not ours either.
    if let Some(h) = helper {
        found.retain(|pid, _| all.get(pid).map(|(pp, _)| *pp) != Some(h));
    }
    found
}

fn still_alive(pids: &HashSet<u32>) -> Vec<(u32, String)> {
    let (all, _) = processes();
    pids.iter()
        .filter_map(|p| all.get(p).map(|(_, name)| (*p, name.clone())))
        .collect()
}

#[tokio::test]
async fn stopping_the_engine_leaves_no_process_behind() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(
            project["id"].as_str().unwrap(),
            json!({"access": "full_access"}),
        )
        .await;
    let id = thread["id"].as_str().unwrap().to_owned();

    // A terminal running a long program.
    let long = if cfg!(windows) {
        "ping -n 120 127.0.0.1"
    } else {
        "sleep 120"
    };
    let term = c
        .ok(
            "terminal.open",
            json!({"workspace": {"kind": "thread", "thread_id": id}, "cols": 80, "rows": 24, "command": long}),
        )
        .await;
    let term_id = term["id"].as_str().unwrap().to_owned();
    {
        let term_id = term_id.clone();
        c.event("terminal.output", move |d| {
            d["terminal_id"] == term_id.as_str()
        })
        .await;
    }
    if cfg!(windows) {
        // ConPTY waits to be told where the cursor is.
        c.ok(
            "terminal.write",
            json!({"terminal_id": term_id, "data": "\u{1b}[1;1R"}),
        )
        .await;
    }
    // A turn running.
    let r = c.send(&id, "slow").await;
    c.item_in_progress(&id, "command").await;

    // Wait for the long program to be running under the shell.
    let program = if cfg!(windows) { "PING.EXE" } else { "sleep" };
    let deadline = Instant::now() + WAIT;
    let before = loop {
        let now = descendants();
        if now.values().any(|n| n.eq_ignore_ascii_case(program)) {
            break now;
        }
        assert!(
            Instant::now() < deadline,
            "{program} never started; the test's processes: {now:?}"
        );
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    let pids: HashSet<u32> = before.keys().copied().collect();

    running.stop().await;

    let store = pp_store::Store::open(&dirs.data()).await.unwrap();
    let turn = store
        .turn(r["turn_id"].as_str().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(turn.status, pp_protocol::timeline::TurnStatus::Interrupted);

    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let left = still_alive(&pids);
        if left.is_empty() {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "still running after the engine stopped: {left:?} (of {before:?})"
        );
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
}
