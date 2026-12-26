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
async fn the_persons_apps_are_for_the_chat_and_not_for_a_project() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let uses = r#"[[use:apps {"tool": "use_item", "with": {"action": "log_foods"}}]]"#;
    let id = chat(&c).await;
    let r = c.send(&id, uses).await;
    let asked = answer(&c, &id, "apps", true, "Logged Corn").await;
    assert_eq!(asked["args"]["tool"], "use_item");
    assert_eq!(asked["args"]["with"]["action"], "log_foods");
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;

    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let id = thread["id"].as_str().unwrap();
    c.ok("browser.placed", json!({"thread_ids": [id]})).await;
    let turn = c.turn(id, uses).await;
    let items = c.items_of(id, turn["id"].as_str().unwrap()).await;
    assert!(!said(&items).contains("Logged"), "{items:#?}");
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

#[tokio::test]
async fn a_piece_of_a_page_is_kept_where_a_projects_agents_can_read_it() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.ok("projects.add", json!({"path": dirs.project()})).await;
    let id = project["id"].as_str().unwrap();
    let clip = |title: &str, text: &str, url: &str| json!({"project_id": id, "title": title, "text": text, "url": url});

    let first = c
        .ok(
            "brief.clip",
            clip("Kettles: a/b?", "| A | B |", "https://shop.example/x"),
        )
        .await;
    let name = first["name"].as_str().unwrap();
    assert!(name.ends_with(" Kettles a b.md"), "{name}");
    let said = std::fs::read_to_string(first["path"].as_str().unwrap()).unwrap();
    assert!(
        said.starts_with("# Kettles: a/b?\n\nFrom https://shop.example/x, saved "),
        "{said}"
    );
    assert!(said.ends_with("| A | B |\n"), "{said}");

    // One with the same name does not take its place, and an odd address is left out.
    let second = c
        .ok(
            "brief.clip",
            clip("Kettles: a/b?", "more", "javascript:alert(1)"),
        )
        .await;
    assert_ne!(first["path"], second["path"]);
    let said = std::fs::read_to_string(second["path"].as_str().unwrap()).unwrap();
    assert!(!said.contains("javascript"), "{said}");
    let odd = c.ok("brief.clip", clip("../../x", "y", "")).await;
    let folder = std::path::Path::new(first["path"].as_str().unwrap()).parent();
    assert_eq!(
        std::path::Path::new(odd["path"].as_str().unwrap()).parent(),
        folder
    );

    // One folder on the shelf, however many clips.
    let brief = c.ok("brief.get", json!({"project_id": id})).await;
    let shelf = brief["shelf"].as_array().unwrap();
    assert_eq!(shelf.len(), 1, "{shelf:#?}");
    assert_eq!(shelf[0]["is_dir"], true);

    for bad in [
        clip("t", "  ", ""),
        json!({"project_id": "none", "title": "t", "text": "x"}),
    ] {
        assert!(c.call("brief.clip", bad).await.is_err());
    }
    running.stop().await;
}
