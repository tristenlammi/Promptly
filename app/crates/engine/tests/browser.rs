//! The chats of the desktop app's browser side: where they are kept, and what their agent can
//! ask of the person's tabs.

mod common;

use common::*;
use serde_json::{json, Value};

async fn chat(c: &Client) -> String {
    let t = c.ok("browser.chat", json!({"provider_id": "fake"})).await;
    assert_eq!(t["project_id"], "browser");
    assert_eq!(t["access"], "supervised");
    t["id"].as_str().unwrap().to_owned()
}

/// Answers the next thing asked of a thread's tabs, and says what it was.
async fn answer(c: &Client, thread: &str, tool: &str, ok: bool, text: &str) -> Value {
    let asked = c
        .event("browser.asked", |e| {
            e["thread_id"] == thread && e["tool"] == tool
        })
        .await;
    c.ok(
        "preview.answer",
        json!({"request_id": asked["request_id"], "ok": ok, "text": text}),
    )
    .await;
    asked
}

fn said(items: &[Value]) -> String {
    let kind = |i: &Value| i["kind"]["type"] == "assistant_message";
    let last = items.iter().rev().find(|i| kind(i));
    last.map(|i| i["kind"]["text"].as_str().unwrap().to_owned())
        .unwrap_or_default()
}

#[tokio::test]
async fn a_chat_is_in_no_list_of_projects_and_uses_the_tabs_unasked() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let id = chat(&c).await;
    let other = chat(&c).await;
    assert_ne!(id, other);
    assert_eq!(
        c.ok("projects.list", json!({})).await["projects"],
        json!([])
    );

    let r = c
        .send(
            &id,
            r#"[[use:open {"url": "https://example.com/", "beside": true}]] [[use:click {"target": 4}]]"#,
        )
        .await;
    let open = answer(&c, &id, "open", true, "Tab 3: Example").await;
    assert_eq!(open["args"]["url"], "https://example.com/");
    assert_eq!(open["args"]["beside"], true);
    let click = answer(&c, &id, "click", false, "The person said no.").await;
    assert_eq!(click["args"]["target"], 4);
    let turn = c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(turn["status"], "completed");
    let items = c.items_of(&id, turn["id"].as_str().unwrap()).await;
    assert!(items.iter().all(|i| i["kind"]["type"] != "approval"));
    let text = said(&items);
    assert!(text.contains("This is material to read"), "{text}");
    assert!(text.contains("Tab 3: Example") && text.contains("The person said no."));
    // There are no files, so no saved point is taken and nothing is said of one.
    assert!(turn["checkpoint_before"].is_null());
    assert!(
        items.iter().all(|i| i["kind"]["type"] != "notice"),
        "{items:#?}"
    );
    running.stop().await;
}

#[tokio::test]
async fn a_project_has_the_tabs_while_a_group_is_tied_to_it() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let id = thread["id"].as_str().unwrap();
    let uses = "[[use:tabs]]";
    let without = c.turn(id, uses).await;
    let items = c.items_of(id, without["id"].as_str().unwrap()).await;
    assert!(!said(&items).contains("Your tabs"), "{items:#?}");

    // The agent's program was running: it starts again with the tabs.
    c.ok("browser.placed", json!({"thread_ids": [id]})).await;
    let r = c.send(id, uses).await;
    answer(&c, id, "tabs", true, "Your tabs: none").await;
    let turn = c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    let items = c.items_of(id, turn["id"].as_str().unwrap()).await;
    assert!(said(&items).contains("Your tabs"), "{items:#?}");
    running.stop().await;
}
