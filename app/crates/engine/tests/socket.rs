//! The socket and the engine's simple areas, through a real connection.

mod common;

use std::collections::BTreeSet;

use common::*;
use pp_protocol::codes;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio_tungstenite::tungstenite::Error as WsError;

fn refused_with(r: Result<Client, Refusal>, status: u16) {
    match r {
        Err(WsError::Http(resp)) => assert_eq!(resp.status().as_u16(), status),
        Err(e) => panic!("refused, but not with {status}: {e}"),
        Ok(_) => panic!("let in; should have been refused with {status}"),
    }
}

#[tokio::test]
async fn refuses_a_wrong_token_and_a_foreign_page() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let base = format!("ws://127.0.0.1:{}/ws", running.port);

    refused_with(try_connect(&base, None).await, 401);
    refused_with(try_connect(&format!("{base}?token="), None).await, 401);
    refused_with(try_connect(&format!("{base}?token=wrong"), None).await, 401);
    refused_with(
        try_connect(&format!("{base}?token={TOKEN}x"), None).await,
        401,
    );
    refused_with(
        try_connect(&running.ws_url(), Some("http://evil.example")).await,
        403,
    );
    refused_with(
        try_connect(&running.ws_url(), Some("http://localhost.evil.example")).await,
        403,
    );

    for origin in [
        None,
        Some("http://localhost:5173"),
        Some("http://127.0.0.1:1420"),
        Some("tauri://localhost"),
        Some("http://tauri.localhost"),
    ] {
        let c = try_connect(&running.ws_url(), origin)
            .await
            .unwrap_or_else(|e| panic!("{origin:?} refused: {e}"));
        c.ok("app.info", json!({})).await;
    }
    running.stop().await;
}

#[tokio::test]
async fn answers_unknown_methods_and_bad_frames_with_errors() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;

    let e = c.call("nope.nothing", json!({})).await.unwrap_err();
    assert_eq!(e.code, codes::UNKNOWN_METHOD);

    let e = c
        .call("projects.remove", json!({"project_id": 7}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    // Not a request at all, but with an id: answered with an error.
    let r = c.raw_answer(9000, r#"{"id": 9000, "method": 5}"#).await;
    assert_eq!(r.error.unwrap().code, codes::INVALID);
    // Not JSON: ignored, and the connection carries on.
    c.send_text("this is not json");
    // `params` left out of a method that takes nothing.
    let r = c
        .raw_answer(9001, r#"{"id": 9001, "method": "app.info"}"#)
        .await;
    assert!(r.result.unwrap()["version"].is_string());

    let info = c.ok("app.info", json!({})).await;
    assert_eq!(info["platform"], std::env::consts::OS);
    assert!(info["data_dir"].as_str().unwrap().ends_with("data"));
    running.stop().await;
}

#[tokio::test]
async fn requests_on_one_connection_run_side_by_side() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let calls = (0..20).map(|_| c.call("settings.get", json!({})));
    for r in futures::future::join_all(calls).await {
        assert_eq!(r.unwrap()["theme"], "system");
    }
    running.stop().await;
}

#[tokio::test]
async fn every_method_has_a_handler() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let missing: BTreeSet<&str> = running.missing_methods().into_iter().collect();
    assert!(missing.is_empty(), "no handler for {missing:?}");
    running.stop().await;
}

/// A raw HTTP/1.1 request with this `Host` (none when `None`); answers the status line.
async fn status_for_host(port: u16, path: &str, host: Option<&str>) -> String {
    let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
        .await
        .unwrap();
    let host_line = host.map(|h| format!("Host: {h}\r\n")).unwrap_or_default();
    s.write_all(
        format!(
            "GET {path} HTTP/1.1\r\n{host_line}Connection: Upgrade\r\nUpgrade: websocket\r\n\
             Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"
        )
        .as_bytes(),
    )
    .await
    .unwrap();
    let mut buf = vec![0u8; 512];
    let n = tokio::time::timeout(WAIT, s.read(&mut buf))
        .await
        .unwrap()
        .unwrap();
    String::from_utf8_lossy(&buf[..n])
        .lines()
        .next()
        .unwrap_or("")
        .to_owned()
}

#[tokio::test]
async fn refuses_a_request_for_another_host() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let path = format!("/ws?token={TOKEN}");
    let port = running.port;
    // A page that reached this port through a name of its own (DNS rebinding).
    for bad in [
        Some("evil.example".to_owned()),
        Some(format!("evil.example:{port}")),
        Some(format!("localhost.evil.example:{port}")),
        None,
    ] {
        let line = status_for_host(port, &path, bad.as_deref()).await;
        assert!(line.contains(" 421 "), "{bad:?}: {line}");
    }
    for good in [format!("127.0.0.1:{port}"), format!("localhost:{port}")] {
        let line = status_for_host(port, &path, Some(&good)).await;
        assert!(line.contains(" 101 "), "{good}: {line}");
    }
    running.stop().await;
}

#[tokio::test]
async fn settings_take_a_merge_patch() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;

    let s = c
        .ok(
            "settings.update",
            json!({"patch": {"theme": "dark", "keybindings": {"send": "ctrl+enter"}, "ui": {"a": 1, "b": 2}}}),
        )
        .await;
    assert_eq!(s["theme"], "dark");
    assert_eq!(s["notifications"], true);
    c.event("settings.changed", |d| d["theme"] == "dark").await;

    // null puts a field back to its default; what is not named stays.
    let s = c
        .ok(
            "settings.update",
            json!({"patch": {"theme": null, "ui": {"a": null}}}),
        )
        .await;
    assert_eq!(s["theme"], "system");
    assert_eq!(s["keybindings"]["send"], "ctrl+enter");
    assert_eq!(s["ui"], json!({"b": 2}));

    let e = c
        .call("settings.update", json!({"patch": {"theme": 5}}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);
    let e = c
        .call(
            "settings.update",
            json!({"patch": {"default_mode": "sideways"}}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    running.stop().await;
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let s = c.ok("settings.get", json!({})).await;
    assert_eq!(
        s["keybindings"]["send"], "ctrl+enter",
        "kept across a restart"
    );
    running.stop().await;
}

#[tokio::test]
async fn projects_add_list_update_remove() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;

    let p = c.add_project(&dirs.project()).await;
    let id = p["id"].as_str().unwrap().to_owned();
    assert_eq!(p["name"], "project");
    assert_eq!(p["exists"], true);
    {
        let id = id.clone();
        c.event("projects.changed", move |d| {
            d["projects"]
                .as_array()
                .unwrap()
                .iter()
                .any(|p| p["id"] == id.as_str())
        })
        .await;
    }

    // The same folder spelled another way is the same project.
    let again = c
        .ok(
            "projects.add",
            json!({"path": format!("{}{}", dirs.project().display(), std::path::MAIN_SEPARATOR)}),
        )
        .await;
    assert_eq!(again["id"], id.as_str());
    let list = c.ok("projects.list", json!({})).await;
    assert_eq!(list["projects"].as_array().unwrap().len(), 1);

    for bad in [
        dirs.root.path().join("missing").display().to_string(),
        "relative/path".to_owned(),
    ] {
        let e = c
            .call("projects.add", json!({"path": bad}))
            .await
            .unwrap_err();
        assert_eq!(e.code, codes::INVALID, "{bad}");
    }
    let file = dirs.root.path().join("a-file.txt");
    std::fs::write(&file, "x").unwrap();
    let e = c
        .call("projects.add", json!({"path": file.display().to_string()}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    let u = c
        .ok(
            "projects.update",
            json!({"project_id": id, "name": "Renamed", "default_provider": "script",
                   "scripts": [{"name": "test", "command": "cargo test"}],
                   "setup_command": "npm install"}),
        )
        .await;
    assert_eq!(u["name"], "Renamed");
    assert_eq!(u["default_provider"], "script");
    assert_eq!(u["scripts"][0]["command"], "cargo test");
    // Left out: kept. null: cleared.
    let u = c
        .ok(
            "projects.update",
            json!({"project_id": id, "setup_command": null}),
        )
        .await;
    assert_eq!(u["setup_command"], json!(null));
    assert_eq!(u["default_provider"], "script");
    let e = c
        .call(
            "projects.update",
            json!({"project_id": id, "default_provider": "nobody"}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    let thread = c.new_thread(&id).await;
    c.ok("projects.remove", json!({"project_id": id})).await;
    c.event("projects.changed", |d| {
        d["projects"].as_array().unwrap().is_empty()
    })
    .await;
    {
        let thread = thread.clone();
        c.event("thread.deleted", move |d| d["thread_id"] == thread.as_str())
            .await;
    }
    assert!(
        dirs.project().is_dir(),
        "the folder itself is never touched"
    );
    let e = c
        .call("projects.remove", json!({"project_id": id}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    let e = c
        .call("threads.get", json!({"thread_id": thread}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    running.stop().await;
}

#[tokio::test]
async fn serves_the_ui_with_index_as_fallback() {
    let dirs = Dirs::new();
    let ui = dirs.root.path().join("ui");
    std::fs::create_dir_all(ui.join("assets")).unwrap();
    std::fs::write(ui.join("index.html"), "<html>index</html>").unwrap();
    std::fs::write(ui.join("assets").join("app.js"), "console.log(1)").unwrap();
    let running = start_with(&dirs.data(), &ScriptProvider::default(), tuning(), Some(ui)).await;

    async fn get(port: u16, path: &str) -> String {
        let mut s = tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .unwrap();
        s.write_all(format!("GET {path} HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n").as_bytes())
            .await
            .unwrap();
        let mut out = String::new();
        s.read_to_string(&mut out).await.unwrap();
        out
    }
    let js = get(running.port, "/assets/app.js").await;
    assert!(
        js.starts_with("HTTP/1.0 200") && js.contains("console.log(1)"),
        "{js}"
    );
    let deep = get(running.port, "/threads/123").await;
    assert!(
        deep.starts_with("HTTP/1.0 200") && deep.contains("index"),
        "{deep}"
    );
    running.stop().await;
}
