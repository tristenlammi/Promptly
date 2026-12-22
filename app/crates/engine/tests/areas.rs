//! The other areas' methods served by the engine against a thread's workspace: one happy path
//! each (their own crates test the rest).

mod common;

use std::time::{Duration, Instant};

use common::*;
use serde_json::json;

#[tokio::test]
async fn files_work_in_a_threads_workspace() {
    let dirs = Dirs::new();
    std::fs::write(dirs.project().join("notes.txt"), "a needle here\n").unwrap();
    std::fs::create_dir_all(dirs.project().join("src")).unwrap();
    std::fs::write(dirs.project().join("src").join("main.rs"), "fn main() {}\n").unwrap();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let ws = json!({"kind": "thread", "thread_id": thread["id"]});

    let list = c
        .ok("files.list", json!({"workspace": ws, "path": ""}))
        .await;
    let names: Vec<&str> = list["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["src", "notes.txt"], "folders first");

    let read = c
        .ok("files.read", json!({"workspace": ws, "path": "notes.txt"}))
        .await;
    assert_eq!(
        read["text"].as_str().unwrap().replace("\r\n", "\n"),
        "a needle here\n"
    );

    c.ok(
        "files.write",
        json!({"workspace": ws, "path": "src/new.rs", "text": "// new\n"}),
    )
    .await;
    assert_eq!(
        read_text(&dirs.project().join("src").join("new.rs")),
        "// new\n"
    );

    let found = c
        .ok("files.search", json!({"workspace": ws, "query": "main"}))
        .await;
    assert!(found["entries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["path"] == "src/main.rs"));
    let grep = c
        .ok("files.grep", json!({"workspace": ws, "query": "needle"}))
        .await;
    assert_eq!(grep["matches"][0]["path"], "notes.txt");

    let e = c
        .call(
            "files.read",
            json!({"workspace": ws, "path": "../outside.txt"}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, pp_protocol::codes::INVALID);
    running.stop().await;
}

#[tokio::test]
async fn a_terminal_opens_in_a_threads_workspace() {
    let dirs = Dirs::new();
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(
            project["id"].as_str().unwrap(),
            json!({"workspace": {"kind": "worktree"}}),
        )
        .await;
    let tree = std::path::PathBuf::from(thread["workspace"]["path"].as_str().unwrap());
    let ws = json!({"kind": "thread", "thread_id": thread["id"]});

    let term = c
        .ok(
            "terminal.open",
            json!({"workspace": ws, "cols": 100, "rows": 30, "title": "test",
                   "command": "echo made > term-made.txt"}),
        )
        .await;
    let id = term["id"].as_str().unwrap().to_owned();
    {
        let id = id.clone();
        c.event("terminal.output", move |d| d["terminal_id"] == id.as_str())
            .await;
    }
    // ConPTY asks where the cursor is and waits for the answer a real terminal (xterm.js in
    // the UI) gives by itself.
    if cfg!(windows) {
        c.ok(
            "terminal.write",
            json!({"terminal_id": id, "data": "\u{1b}[1;1R"}),
        )
        .await;
    }
    // It runs in the thread's worktree, not in the project's folder.
    let deadline = Instant::now() + WAIT;
    while !tree.join("term-made.txt").exists() && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    if !tree.join("term-made.txt").exists() {
        let attached = c.ok("terminal.attach", json!({"terminal_id": id})).await;
        panic!(
            "the command did not run in {}; the terminal shows:\n{}",
            tree.display(),
            attached["scrollback"].as_str().unwrap_or_default()
        );
    }
    assert!(!dirs.project().join("term-made.txt").exists());

    c.ok(
        "terminal.write",
        json!({"terminal_id": id, "data": "echo again\r"}),
    )
    .await;
    let list = c.ok("terminal.list", json!({"workspace": ws})).await;
    assert_eq!(list["terminals"][0]["id"], id.as_str());
    let attached = c.ok("terminal.attach", json!({"terminal_id": id})).await;
    assert!(attached["scrollback"].is_string());
    c.ok("terminal.close", json!({"terminal_id": id})).await;
    let list = c.ok("terminal.list", json!({})).await;
    assert_eq!(list["terminals"], json!([]));
    running.stop().await;
}

#[tokio::test]
async fn providers_list_has_the_fake_and_threads_default_to_it() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let list = c.ok("providers.list", json!({})).await;
    let fake = &list["providers"][0];
    assert_eq!(fake["id"], "fake");
    assert_eq!(fake["installed"], true);
    assert_eq!(fake["auth"]["status"], "signed_in");
    assert!(!fake["models"].as_array().unwrap().is_empty());

    // No agent named anywhere: the first one installed, from the registry's last look.
    let project = c.add_project(&dirs.project()).await;
    let t = c
        .ok("threads.create", json!({"project_id": project["id"]}))
        .await;
    assert_eq!(t["provider_id"], "fake");
    running.stop().await;
}
