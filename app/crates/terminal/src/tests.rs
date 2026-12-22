//! Tests with real ptys and real shells. Every test has a time limit so a stuck pty fails the
//! test instead of hanging the suite. On Windows they assume a PowerShell (`pwsh` or Windows
//! PowerShell) is the shell; on Unix any POSIX shell.

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::time::Duration;

use pp_protocol::api::terminal::{
    TerminalExitedEvent, TerminalListParams, TerminalOpenParams, TerminalOutputEvent,
    TerminalResizeParams, TerminalWriteParams,
};
use pp_protocol::{codes, EventFrame, WorkspaceRef};
use pp_rpc::{Ctx, Events, FixedWorkspaces, Router, Workspaces};
use tokio::sync::broadcast;

use super::*;

const LIMIT: Duration = Duration::from_secs(90);
const WAIT: Duration = Duration::from_secs(40);

/// Run a test body with a time limit.
async fn limited<T>(fut: impl Future<Output = T>) -> T {
    tokio::time::timeout(LIMIT, fut)
        .await
        .expect("the test took too long (a pty probably hung)")
}

#[cfg(windows)]
const MATH: (&str, &str, &str, &str) = (
    "Write-Output (1234+4321)",
    "5555",
    "Write-Output (2000+222)",
    "2222",
);
#[cfg(unix)]
const MATH: (&str, &str, &str, &str) =
    ("echo $((1234+4321))", "5555", "echo $((2000+222))", "2222");

struct Collector {
    rx: broadcast::Receiver<EventFrame>,
    text: HashMap<String, String>,
    exits: HashMap<String, Option<i32>>,
}

impl Collector {
    fn take(&mut self, frame: EventFrame) {
        match frame.event.as_str() {
            "terminal.output" => {
                let e: TerminalOutputEvent = serde_json::from_value(frame.data).unwrap();
                self.text
                    .entry(e.terminal_id)
                    .or_default()
                    .push_str(&e.data);
            }
            "terminal.exited" => {
                let e: TerminalExitedEvent = serde_json::from_value(frame.data).unwrap();
                self.exits.insert(e.terminal_id, e.exit_code);
            }
            _ => {}
        }
    }

    /// Collect events until `done` is true of the terminal's text so far.
    async fn wait_text(&mut self, id: &str, done: impl Fn(&str) -> bool) -> String {
        let end = tokio::time::Instant::now() + WAIT;
        loop {
            if let Some(t) = self.text.get(id) {
                if done(t) {
                    return t.clone();
                }
            }
            let left = end.saturating_duration_since(tokio::time::Instant::now());
            match tokio::time::timeout(left, self.rx.recv()).await {
                Ok(Ok(frame)) => self.take(frame),
                Ok(Err(_)) => {}
                Err(_) => panic!(
                    "gave up waiting; the terminal had printed: {:?}",
                    self.text.get(id)
                ),
            }
        }
    }

    async fn wait_exit(&mut self, id: &str) -> Option<i32> {
        let end = tokio::time::Instant::now() + WAIT;
        loop {
            if let Some(c) = self.exits.get(id) {
                return *c;
            }
            let left = end.saturating_duration_since(tokio::time::Instant::now());
            match tokio::time::timeout(left, self.rx.recv()).await {
                Ok(Ok(frame)) => self.take(frame),
                Ok(Err(_)) => {}
                Err(_) => panic!("gave up waiting for terminal.exited"),
            }
        }
    }
}

struct Setup {
    terminals: Terminals,
    ws: WorkspaceRef,
    out: Collector,
    _dir: tempfile::TempDir,
}

fn setup_with(max_live: usize, retention: Duration) -> Setup {
    let dir = tempfile::tempdir().unwrap();
    let (workspaces, ws) = FixedWorkspaces::project(dir.path());
    let events = Events::new();
    let ctx = Ctx {
        events: events.clone(),
        workspaces,
        data_dir: dir.path().join("data"),
    };
    Setup {
        terminals: Terminals::with_limits(&ctx, max_live, retention),
        ws,
        out: Collector {
            rx: events.subscribe(),
            text: HashMap::new(),
            exits: HashMap::new(),
        },
        _dir: dir,
    }
}

fn setup() -> Setup {
    setup_with(MAX_LIVE_TERMINALS, EXITED_RETENTION)
}

fn open_params(ws: &WorkspaceRef, command: Option<&str>) -> TerminalOpenParams {
    TerminalOpenParams {
        workspace: ws.clone(),
        cols: 80,
        rows: 24,
        title: None,
        command: command.map(str::to_owned),
    }
}

/// Open a terminal. ConPTY asks the terminal where its cursor is (`ESC [ 6 n`) and waits for an
/// answer before it lets the shell draw; in the app xterm.js answers, here the test does.
async fn open_term(
    t: &Terminals,
    ws: &WorkspaceRef,
    command: Option<&str>,
) -> pp_protocol::api::terminal::Terminal {
    let term = t.open(open_params(ws, command)).await.unwrap();
    #[cfg(windows)]
    t.write(TerminalWriteParams {
        terminal_id: term.id.clone(),
        data: "\x1b[1;1R".into(),
    })
    .await
    .unwrap();
    term
}

/// Wait until the shell is ready for typing: PowerShell throws away what is typed before its
/// prompt is up; a Unix tty queues it, so any output is enough there.
async fn ready(out: &mut Collector, id: &str) {
    #[cfg(windows)]
    out.wait_text(id, |x| x.contains("PS ")).await;
    #[cfg(unix)]
    out.wait_text(id, |x| !x.is_empty()).await;
}

async fn type_line(t: &Terminals, id: &str, line: &str) {
    t.write(TerminalWriteParams {
        terminal_id: id.to_owned(),
        data: format!("{line}\r"),
    })
    .await
    .unwrap();
}

#[test]
fn the_limits_are_the_documented_ones() {
    assert_eq!(MAX_LIVE_TERMINALS, 32);
    assert_eq!(MAX_WRITE_BYTES, 1024 * 1024);
    assert_eq!(EXITED_RETENTION, Duration::from_secs(600));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn open_write_and_read_the_output() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        assert_eq!(t.exit_code, None);
        assert_eq!((t.cols, t.rows), (80, 24));
        assert!(!t.title.is_empty());
        assert!(PathBuf::from(&t.cwd).is_dir());
        // The prompt (or anything) arrives by itself.
        ready(&mut s.out, &t.id).await;
        type_line(&s.terminals, &t.id, MATH.0).await;
        s.out.wait_text(&t.id, |x| x.contains(MATH.1)).await;
        s.terminals.close(&t.id).await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn unnamed_terminals_have_distinct_titles() {
    limited(async {
        let s = setup();
        let a = open_term(&s.terminals, &s.ws, None).await;
        let b = open_term(&s.terminals, &s.ws, None).await;
        assert_eq!(a.title, "Terminal");
        assert_eq!(b.title, "Terminal 2");
        s.terminals.close(&a.id).await.unwrap();
        // A closed one's name is free again.
        let c = open_term(&s.terminals, &s.ws, None).await;
        assert_eq!(c.title, "Terminal");
        for t in [b, c] {
            s.terminals.close(&t.id).await.unwrap();
        }
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_command_on_open_runs_and_the_terminal_stays_usable() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, Some(MATH.0)).await;
        assert_eq!(t.title, MATH.0);
        s.out.wait_text(&t.id, |x| x.contains(MATH.1)).await;
        assert!(s
            .terminals
            .attach(&t.id)
            .unwrap()
            .terminal
            .exit_code
            .is_none());
        type_line(&s.terminals, &t.id, MATH.2).await;
        s.out.wait_text(&t.id, |x| x.contains(MATH.3)).await;
        s.terminals.close(&t.id).await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_resize_is_seen_by_the_program() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        s.terminals
            .resize(TerminalResizeParams {
                terminal_id: t.id.clone(),
                cols: 100,
                rows: 30,
            })
            .await
            .unwrap();
        #[cfg(unix)]
        {
            type_line(&s.terminals, &t.id, "stty size").await;
            s.out.wait_text(&t.id, |x| x.contains("30 100")).await;
        }
        #[cfg(windows)]
        {
            type_line(
                &s.terminals,
                &t.id,
                r#""S" + $Host.UI.RawUI.WindowSize.Width + "x" + $Host.UI.RawUI.WindowSize.Height"#,
            )
            .await;
            s.out.wait_text(&t.id, |x| x.contains("S100x30")).await;
        }
        let info = s.terminals.attach(&t.id).unwrap().terminal;
        assert_eq!((info.cols, info.rows), (100, 30));
        // Silly sizes are clamped, not refused.
        s.terminals
            .resize(TerminalResizeParams {
                terminal_id: t.id.clone(),
                cols: 0,
                rows: 60000,
            })
            .await
            .unwrap();
        let info = s.terminals.attach(&t.id).unwrap().terminal;
        assert_eq!((info.cols, info.rows), (term::MIN_COLS, term::MAX_ROWS));
        s.terminals.close(&t.id).await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn attach_returns_what_was_printed() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        type_line(&s.terminals, &t.id, MATH.0).await;
        s.out.wait_text(&t.id, |x| x.contains(MATH.1)).await;
        let attached = s.terminals.attach(&t.id).unwrap();
        assert!(attached.scrollback.contains(MATH.1));
        assert_eq!(attached.terminal.id, t.id);
        let err = s.terminals.attach("no-such-terminal").unwrap_err();
        assert_eq!(err.code, codes::NOT_FOUND);
        s.terminals.close(&t.id).await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn non_ascii_output_arrives_whole() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        #[cfg(unix)]
        type_line(&s.terminals, &t.id, r"printf '\342\202\254\n'").await;
        #[cfg(windows)]
        type_line(&s.terminals, &t.id, "[string][char]0x20AC").await;
        let text = s.out.wait_text(&t.id, |x| x.contains('€')).await;
        assert!(!text.contains('\u{FFFD}'));
        s.terminals.close(&t.id).await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_exit_code_is_reported_and_the_terminal_stays_listed_until_closed() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        type_line(&s.terminals, &t.id, "exit 7").await;
        assert_eq!(s.out.wait_exit(&t.id).await, Some(7));
        let listed = s.terminals.list(TerminalListParams { workspace: None });
        assert_eq!(listed.terminals.len(), 1);
        assert_eq!(listed.terminals[0].exit_code, Some(7));
        // Its output can still be read, but it takes no more typing.
        assert!(!s.terminals.attach(&t.id).unwrap().scrollback.is_empty());
        let err = s
            .terminals
            .write(TerminalWriteParams {
                terminal_id: t.id.clone(),
                data: "x".into(),
            })
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::CONFLICT);
        s.terminals.close(&t.id).await.unwrap();
        assert!(s
            .terminals
            .list(TerminalListParams { workspace: None })
            .terminals
            .is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_exited_terminal_is_forgotten_after_the_retention_time() {
    limited(async {
        let mut s = setup_with(MAX_LIVE_TERMINALS, Duration::from_millis(400));
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        type_line(&s.terminals, &t.id, "exit 0").await;
        assert_eq!(s.out.wait_exit(&t.id).await, Some(0));
        let end = tokio::time::Instant::now() + Duration::from_secs(10);
        loop {
            if s.terminals
                .list(TerminalListParams { workspace: None })
                .terminals
                .is_empty()
            {
                break;
            }
            assert!(tokio::time::Instant::now() < end, "it was never forgotten");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await;
}

fn pids_after(text: &str, tag: &str) -> Option<u32> {
    let mut from = 0;
    while let Some(i) = text[from..].find(tag) {
        let start = from + i + tag.len();
        let digits: String = text[start..]
            .chars()
            .take_while(char::is_ascii_digit)
            .collect();
        if !digits.is_empty() {
            return digits.parse().ok();
        }
        from = start;
    }
    None
}

fn process_alive(pid: u32) -> bool {
    #[cfg(unix)]
    {
        std::process::Command::new("kill")
            .args(["-0", &pid.to_string()])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(windows)]
    {
        let out = std::process::Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output()
            .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
            .unwrap_or_default();
        out.split_whitespace().any(|w| w == pid.to_string())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn close_kills_a_long_running_child_and_its_own_child() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        // A child (a second shell) that starts a sleeper of its own, and says both ids.
        #[cfg(unix)]
        type_line(
            &s.terminals,
            &t.id,
            "sh -c 'sleep 301 & echo CHILD=$!; echo PARENT=$$; wait'",
        )
        .await;
        #[cfg(windows)]
        type_line(
            &s.terminals,
            &t.id,
            r#"$p = Start-Process -PassThru -WindowStyle Hidden cmd -ArgumentList '/c','ping -n 301 127.0.0.1 > nul'; Start-Sleep 2; "PARENT=" + $p.Id; "CHILD=" + (Get-CimInstance Win32_Process -Filter "ParentProcessId=$($p.Id)").ProcessId"#,
        )
        .await;
        let text = s
            .out
            .wait_text(&t.id, |x| {
                pids_after(x, "CHILD=").is_some() && pids_after(x, "PARENT=").is_some()
            })
            .await;
        let child = pids_after(&text, "CHILD=").unwrap();
        let parent = pids_after(&text, "PARENT=").unwrap();
        assert!(process_alive(child) && process_alive(parent));

        s.terminals.close(&t.id).await.unwrap();

        let end = tokio::time::Instant::now() + Duration::from_secs(15);
        while process_alive(child) || process_alive(parent) {
            assert!(
                tokio::time::Instant::now() < end,
                "a program the terminal started is still running"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await;
}

/// An interactive shell puts every background job in a process group of its own, so the
/// shell's group is not the whole tree. Close must end the job and ITS child anyway.
#[cfg(unix)]
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn close_kills_a_background_job_of_an_interactive_shell_and_its_child() {
    limited(async {
        let mut s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        ready(&mut s.out, &t.id).await;
        type_line(
            &s.terminals,
            &t.id,
            "sh -c 'sleep 303 & echo CHILD=$!; echo PARENT=$$; wait' & sleep 0.5",
        )
        .await;
        let text = s
            .out
            .wait_text(&t.id, |x| {
                pids_after(x, "CHILD=").is_some() && pids_after(x, "PARENT=").is_some()
            })
            .await;
        let child = pids_after(&text, "CHILD=").unwrap();
        let parent = pids_after(&text, "PARENT=").unwrap();
        assert!(process_alive(child) && process_alive(parent));

        s.terminals.close(&t.id).await.unwrap();

        let end = tokio::time::Instant::now() + Duration::from_secs(15);
        while process_alive(child) || process_alive(parent) {
            assert!(
                tokio::time::Instant::now() < end,
                "a background job of the shell is still running after close"
            );
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn close_all_ends_every_terminal() {
    limited(async {
        let mut s = setup();
        let a = open_term(&s.terminals, &s.ws, None).await;
        let b = open_term(&s.terminals, &s.ws, None).await;
        s.out.wait_text(&a.id, |x| !x.is_empty()).await;
        s.out.wait_text(&b.id, |x| !x.is_empty()).await;
        s.terminals.close_all().await;
        assert!(s
            .terminals
            .list(TerminalListParams { workspace: None })
            .terminals
            .is_empty());
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn there_is_a_limit_on_live_terminals() {
    limited(async {
        let s = setup_with(2, EXITED_RETENTION);
        let a = open_term(&s.terminals, &s.ws, None).await;
        let _b = open_term(&s.terminals, &s.ws, None).await;
        let err = s
            .terminals
            .open(open_params(&s.ws, None))
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::CONFLICT);
        assert!(err.message.contains("2 terminals"), "{}", err.message);
        // Closing one makes room.
        s.terminals.close(&a.id).await.unwrap();
        open_term(&s.terminals, &s.ws, None).await;
        s.terminals.close_all().await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn terminals_can_be_listed_by_workspace() {
    limited(async {
        let dir_a = tempfile::tempdir().unwrap();
        let dir_b = tempfile::tempdir().unwrap();
        let ws_a = WorkspaceRef::Project {
            project_id: "a".into(),
        };
        let ws_b = WorkspaceRef::Thread {
            thread_id: "b".into(),
        };
        let mut map = HashMap::new();
        map.insert(ws_a.clone(), dir_a.path().to_path_buf());
        map.insert(ws_b.clone(), dir_b.path().to_path_buf());
        let workspaces: Arc<dyn Workspaces> = Arc::new(FixedWorkspaces(map));
        let ctx = Ctx {
            events: Events::new(),
            workspaces,
            data_dir: dir_a.path().join("data"),
        };
        let terminals = Terminals::new(&ctx);
        let ta = open_term(&terminals, &ws_a, None).await;
        let tb = open_term(&terminals, &ws_b, None).await;
        let only_a = terminals.list(TerminalListParams {
            workspace: Some(ws_a.clone()),
        });
        assert_eq!(only_a.terminals.len(), 1);
        assert_eq!(only_a.terminals[0].id, ta.id);
        let all = terminals.list(TerminalListParams { workspace: None });
        assert_eq!(all.terminals.len(), 2);
        assert_eq!(all.terminals[1].id, tb.id);
        // An unknown workspace is a clear error.
        let err = terminals
            .open(open_params(
                &WorkspaceRef::Project {
                    project_id: "zzz".into(),
                },
                None,
            ))
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::NOT_FOUND);
        terminals.close_all().await;
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn closing_twice_is_not_an_error_and_big_writes_are_refused() {
    limited(async {
        let s = setup();
        let t = open_term(&s.terminals, &s.ws, None).await;
        let err = s
            .terminals
            .write(TerminalWriteParams {
                terminal_id: t.id.clone(),
                data: "a".repeat(MAX_WRITE_BYTES + 1),
            })
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::INVALID);
        s.terminals.close(&t.id).await.unwrap();
        s.terminals.close(&t.id).await.unwrap();
        s.terminals.close("never-existed").await.unwrap();
    })
    .await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn every_method_is_served_through_the_router() {
    limited(async {
        let dir = tempfile::tempdir().unwrap();
        let (workspaces, _) = FixedWorkspaces::project(dir.path());
        let ctx = Ctx {
            events: Events::new(),
            workspaces,
            data_dir: dir.path().join("data"),
        };
        let mut router = Router::new();
        let handle = register_with(&mut router, &ctx);
        let missing = router.missing();
        assert!(
            !missing.iter().any(|m| m.starts_with("terminal.")),
            "{missing:?}"
        );
        let open = router
            .dispatch(
                "terminal.open",
                serde_json::json!({"workspace": {"kind": "project", "project_id": "p"}, "cols": 90, "rows": 20}),
            )
            .await
            .unwrap();
        let id = open["id"].as_str().unwrap().to_owned();
        let list = router
            .dispatch("terminal.list", serde_json::json!({}))
            .await
            .unwrap();
        assert_eq!(list["terminals"].as_array().unwrap().len(), 1);
        router
            .dispatch("terminal.close", serde_json::json!({"terminal_id": id}))
            .await
            .unwrap();
        handle.close_all().await;
    })
    .await;
}
