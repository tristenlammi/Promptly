//! The way in for a person who is not at the computer: what passes, what stays, and the news.

mod common;

use common::*;
use pp_engine::away::{News, NewsKind};
use serde_json::{json, Value};
use tokio::sync::mpsc;

/// Asks from away, and answers the whole frame that came back for it. `heard` keeps the
/// events that came meanwhile.
async fn ask(
    (to, from): &mut (mpsc::Sender<String>, mpsc::Receiver<String>),
    heard: &mut Vec<String>,
    method: &str,
    params: Value,
) -> Value {
    let frame = json!({ "id": 1, "method": method, "params": params });
    to.send(frame.to_string()).await.unwrap();
    loop {
        let said = tokio::time::timeout(WAIT, from.recv()).await;
        let said: Value = serde_json::from_str(&said.unwrap().unwrap()).unwrap();
        if said["id"] == 1 {
            return said;
        }
        heard.push(said["event"].as_str().unwrap().to_owned());
    }
}

async fn next(news: &mut mpsc::Receiver<News>) -> News {
    tokio::time::timeout(WAIT, news.recv())
        .await
        .expect("news comes")
        .expect("the engine is running")
}

#[tokio::test]
async fn from_away_work_goes_on_and_the_computer_stays_out_of_reach() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let here = connect(&running).await;
    let thread = thread_ready(&here, &dirs).await;
    let mut away = running.away().connect();
    let mut heard = Vec::new();

    let threads = ask(&mut away, &mut heard, "threads.list", json!({})).await;
    assert_eq!(threads["result"]["threads"][0]["id"], json!(thread));
    let input = json!([{ "type": "text", "text": "hello" }]);
    let turn = ask(
        &mut away,
        &mut heard,
        "turns.start",
        json!({ "thread_id": thread, "input": input }),
    )
    .await;
    here.turn_ended(turn["result"]["turn_id"].as_str().unwrap())
        .await;

    let workspace = json!({ "kind": "thread", "thread_id": thread });
    for (method, params) in [
        ("terminal.open", json!({ "workspace": workspace })),
        ("projects.add", json!({ "path": "/" })),
        ("settings.update", json!({ "patch": { "hooks": [] } })),
        ("mcp.add", json!({})),
        // Nobody would be asked any more, and what waits would be answered yes.
        (
            "threads.update",
            json!({ "thread_id": thread, "access": "full_access" }),
        ),
        (
            "settings.update",
            json!({ "patch": { "ui": { "composer": { "fullAccessConfirmed": true } } } }),
        ),
        (
            "settings.update",
            json!({ "patch": { "ui": { "preview": { "recent": [] } } } }),
        ),
        ("nothing.like_this", json!({})),
    ] {
        let said = ask(&mut away, &mut heard, method, params).await;
        assert_eq!(said["error"]["code"], "here_only", "{method}: {said}");
    }
    let looks = json!({ "patch": { "ui": { "projects": { "pins": ["a"] } } } });
    let said = ask(&mut away, &mut heard, "settings.update", looks).await;
    assert_eq!(said["result"]["ui"]["projects"]["pins"][0], "a");
    assert!(heard.iter().any(|e| e == "thread.turn"), "{heard:?}");

    running.stop().await;
    let end = async { while away.1.recv().await.is_some() {} };
    tokio::time::timeout(WAIT, end).await.expect("it ends");
}

#[tokio::test]
async fn news_is_told_once_things_settle_and_as_the_project_wants() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let here = connect(&running).await;
    let thread = thread_ready(&here, &dirs).await;
    let mut news = running.away().news();

    here.send(&thread, "hello").await;
    let first = next(&mut news).await;
    assert_eq!(
        (first.kind, &first.thread_id),
        (NewsKind::Finished, &thread)
    );

    // Answered at once, a question is no news; its turn's end is.
    here.send(&thread, "approve").await;
    let request = here.open_request(&thread, "approval").await;
    here.ok(
        "turns.approve",
        json!({ "thread_id": thread, "request_id": request, "decision": { "type": "approve" } }),
    )
    .await;
    assert_eq!(next(&mut news).await.kind, NewsKind::Finished);

    here.send(&thread, "approve").await;
    assert_eq!(next(&mut news).await.kind, NewsKind::NeedsYou);
    // It was told of, so its answer is too: the question can go from their other devices.
    let request = here.open_request(&thread, "approval").await;
    here.ok(
        "turns.approve",
        json!({ "thread_id": thread, "request_id": request, "decision": { "type": "approve" } }),
    )
    .await;
    let answered = next(&mut news).await;
    assert_eq!(
        (answered.kind, &answered.thread_id),
        (NewsKind::Answered, &thread)
    );
    assert!(answered.title.is_empty() && answered.project.is_empty());
    running.stop().await;
    while news.recv().await.is_some() {}
}
