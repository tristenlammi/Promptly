//! The binary as the shell uses it: one ready line, then it stops when standard input closes.

use std::io::{BufRead, BufReader};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[test]
fn prints_ready_and_stops_when_stdin_closes() {
    let dir = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_pp-engine"))
        .arg("--data-dir")
        .arg(dir.path().join("data"))
        .args(["--port", "0", "--token", "tok"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let ready: serde_json::Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(ready["token"], "tok");
    let port = ready["port"].as_u64().unwrap() as u16;
    assert!(port > 0);
    std::net::TcpStream::connect(("127.0.0.1", port)).expect("it listens");
    assert!(dir.path().join("data").join("app.db").is_file());

    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success(), "{status}");
            break;
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            panic!("did not stop when its standard input closed");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn refuses_unknown_arguments() {
    let out = Command::new(env!("CARGO_BIN_EXE_pp-engine"))
        .arg("--nope")
        .stdin(Stdio::null())
        .output()
        .unwrap();
    assert!(!out.status.success());
    assert!(String::from_utf8_lossy(&out.stderr).contains("unknown argument"));
}
