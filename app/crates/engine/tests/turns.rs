//! Threads and turns through a real connection, with the scripted provider.

mod common;

use std::time::{Duration, Instant};

use common::*;
use pp_protocol::api::threads::{Thread, ThreadStatus, ThreadWorkspace, WorkspaceKind};
use pp_protocol::timeline::{Item, ItemKind, ItemStatus, Turn, TurnStatus};
use pp_protocol::{codes, Access, Mode};
use serde_json::{json, Value};

fn items(got: &Value) -> Vec<Value> {
    got["items"].as_array().unwrap().clone()
}

#[tokio::test]
async fn a_full_turn_streams_persists_and_survives_a_restart() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    c.thread_status(&thread, "idle").await; // made

    let r = c.send(&thread, "hello there\nsecond line").await;
    assert_eq!(r["queued"], false);
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "completed");
    assert_eq!(turn["usage"]["input_tokens"], 10);

    // The person's message, then the agent's: whole when started, in pieces, whole at the end.
    let user = c
        .event("thread.item", |d| {
            d["item"]["kind"]["type"] == "user_message"
        })
        .await;
    assert_eq!(user["item"]["seq"], 1);
    assert_eq!(user["item"]["turn_id"], turn_id.as_str());
    let done = c
        .event("thread.item", |d| {
            d["item"]["kind"]["type"] == "assistant_message" && d["item"]["status"] == "completed"
        })
        .await;
    assert_eq!(done["item"]["kind"]["text"], "Hello");
    assert_eq!(done["item"]["seq"], 2);
    let deltas: Vec<String> = c
        .seen("thread.item_delta")
        .iter()
        .map(|d| d["text"].as_str().unwrap().to_owned())
        .collect();
    assert_eq!(deltas.concat(), "Hello");

    let finished = c
        .event("thread.updated", |d| {
            d["unread"] == true && d["status"] == "idle"
        })
        .await;
    assert_eq!(
        finished["title"], "hello there",
        "the first line of the first message"
    );
    assert_eq!(finished["usage"]["output_tokens"], 2);
    assert_eq!(finished["preview"], "Hello");

    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(got["turns"].as_array().unwrap().len(), 1);
    let list = items(&got);
    assert_eq!(list.len(), 2);
    assert_eq!(list[1]["kind"]["text"], "Hello");
    running.stop().await;

    // Again, from the database only.
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let again = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(again["turns"], got["turns"]);
    assert_eq!(again["items"], got["items"]);
    assert_eq!(again["thread"]["title"], "hello there");

    // A new session picks the conversation up with the token the first one gave.
    let r = c.send(&thread, "hello again").await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(provider.resumes(), vec![None, Some("resume-1".into())]);
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let seqs: Vec<u64> = items(&got)
        .iter()
        .map(|i| i["seq"].as_u64().unwrap())
        .collect();
    assert_eq!(seqs, [1, 2, 3, 4]);
    assert_eq!(
        got["thread"]["title"], "hello there",
        "only the first message names it"
    );
    running.stop().await;
}

#[tokio::test]
async fn an_approval_round_trip() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "approve please").await;
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    c.thread_status(&thread, "needs_you").await;
    let asked = c
        .event("thread.item", |d| d["item"]["kind"]["type"] == "approval")
        .await;
    assert_eq!(asked["item"]["status"], "in_progress");
    assert_eq!(asked["item"]["kind"]["request"]["command"], "make install");

    let e = c
        .call(
            "turns.approve",
            json!({"thread_id": thread, "request_id": "nope", "decision": {"type": "approve"}}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::CONFLICT);
    let e = c
        .call(
            "turns.answer",
            json!({"thread_id": thread, "request_id": "req-1", "answers": []}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID, "an approval is not a question");

    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "approve"}}),
    )
    .await;
    let decided = c
        .event("thread.item", |d| {
            d["item"]["kind"]["type"] == "approval" && d["item"]["status"] == "completed"
        })
        .await;
    assert_eq!(decided["item"]["kind"]["decision"]["type"], "approve");
    c.thread_status(&thread, "running").await;
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "completed");
    let cmd = c
        .event("thread.item", |d| {
            d["item"]["kind"]["type"] == "command" && d["item"]["status"] == "completed"
        })
        .await;
    assert_eq!(cmd["item"]["kind"]["output"], "a.txt\n");

    let e = c
        .call(
            "turns.approve",
            json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "approve"}}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::CONFLICT, "answered already");
    running.stop().await;
}

#[tokio::test]
async fn a_question_round_trip() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "ask me").await;
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    c.thread_status(&thread, "needs_you").await;
    c.event("thread.item", |d| d["item"]["kind"]["type"] == "question")
        .await;
    c.ok(
        "turns.answer",
        json!({"thread_id": thread, "request_id": "q-1",
               "answers": [{"question_id": "color", "values": ["green"]}]}),
    )
    .await;
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "completed");
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let list = items(&got);
    let q = list
        .iter()
        .find(|i| i["kind"]["type"] == "question")
        .unwrap();
    assert_eq!(q["status"], "completed");
    assert_eq!(q["kind"]["answers"][0]["values"][0], "green");
    assert_eq!(list.last().unwrap()["kind"]["text"], "You said green");
    running.stop().await;
}

#[tokio::test]
async fn interrupt_stops_a_turn() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "hang on").await;
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;

    // Mid-stream, threads.get already has the text that was streamed.
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(items(&got).last().unwrap()["kind"]["text"], "Working");

    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "interrupted");
    // What the provider left unfinished is cancelled, with its text kept.
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let last = items(&got).last().unwrap().clone();
    assert_eq!(last["status"], "cancelled");
    assert_eq!(last["kind"]["text"], "Working");
    assert_eq!(got["thread"]["status"], "idle");

    // Nothing running: not an error.
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    running.stop().await;
}

#[tokio::test]
async fn interrupt_ends_the_turn_when_the_provider_never_answers() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "deaf").await;
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;
    let asked = Instant::now();
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "interrupted");
    // The agent never answers: that the turn ended at all is the engine's doing. Well under
    // the default provider limit (the saved point after the turn is in this time too).
    assert!(
        asked.elapsed() < Duration::from_secs(25),
        "took {:?}",
        asked.elapsed()
    );
    assert_eq!(running.live_sessions(), 0, "its session was closed");
    assert_eq!(provider.seen.lock().unwrap().closes, 1);

    // The next turn gets a new session.
    let r = c.send(&thread, "hello").await;
    assert_eq!(
        c.turn_ended(r["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );
    assert_eq!(provider.resumes().len(), 2);
    running.stop().await;
}

#[tokio::test]
async fn attachments_are_read_back_only_from_the_thread_and_go_with_it() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let id = thread_ready(&c, &dirs).await;
    let other = thread_ready(&c, &dirs).await;
    let a = c
        .ok(
            "turns.attach",
            json!({"thread_id": id, "name": "shot.png", "mime": "image/png", "data_base64": "aGVsbG8="}),
        )
        .await;
    let path = a["path"].as_str().unwrap().to_owned();
    let got = c
        .ok(
            "turns.read_attachment",
            json!({"thread_id": id, "path": path}),
        )
        .await;
    assert_eq!(got["data_base64"], "aGVsbG8=");
    assert_eq!(got["mime"], "image/png");

    // Anything else is refused: another thread's, an escape, a file of the workspace, the
    // database.
    let secret = dirs.project().join("secret.txt");
    std::fs::write(&secret, "no").unwrap();
    let escape = std::path::Path::new(&path)
        .parent()
        .unwrap()
        .join("..")
        .join("..")
        .join("pp.db");
    for (thread, p) in [
        (other.clone(), path.clone()),
        (id.clone(), escape.display().to_string()),
        (id.clone(), secret.display().to_string()),
        (id.clone(), dirs.data().display().to_string()),
        (id.clone(), "relative.png".to_owned()),
    ] {
        let e = c
            .call(
                "turns.read_attachment",
                json!({"thread_id": thread, "path": p}),
            )
            .await
            .unwrap_err();
        assert_eq!(e.code, codes::NOT_FOUND, "{p}: {e:?}");
    }

    // A message may name a picture of its own thread or its folder, nothing else.
    let outside = dirs.root.path().join("elsewhere.png");
    std::fs::write(&outside, "x").unwrap();
    let image = |p: &str| json!({"thread_id": id, "input": [{"type": "text", "text": "hello"}, {"type": "image", "path": p, "mime": "image/png"}]});
    let e = c
        .call("turns.start", image(&outside.display().to_string()))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID, "{e:?}");
    let e = c
        .call("turns.start", image(&escape.display().to_string()))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID, "{e:?}");
    let r = c.ok("turns.start", image(&path)).await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;

    // The same holds for an attached document: only one saved for this thread is sent.
    let doc = c
        .ok(
            "turns.attach",
            json!({"thread_id": id, "name": "spec.pdf", "mime": "application/pdf", "data_base64": "JVBERg=="}),
        )
        .await;
    let doc = doc["path"].as_str().unwrap().to_owned();
    let file = |p: &str| json!({"thread_id": id, "input": [{"type": "file", "path": p, "name": "spec.pdf"}]});
    for p in [outside.display().to_string(), escape.display().to_string()] {
        let e = c.call("turns.start", file(&p)).await.unwrap_err();
        assert_eq!(e.code, codes::INVALID, "{p}: {e:?}");
    }
    // A document on its own is a message: no words are needed with it.
    let r = c.ok("turns.start", file(&doc)).await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    let got = c.ok("threads.get", json!({"thread_id": id})).await;
    let sent = got["items"].as_array().unwrap().iter().any(|i| {
        i["kind"]["parts"][0]["type"] == "file" && i["kind"]["parts"][0]["name"] == "spec.pdf"
    });
    assert!(sent, "{got}");

    // Deleting the thread removes its attachments, and only them.
    let mine = std::path::Path::new(&path).parent().unwrap().to_path_buf();
    c.ok("threads.delete", json!({"thread_id": id})).await;
    assert!(!mine.exists());
    assert!(dirs.data().join("attachments").is_dir());
    assert!(secret.exists());
    running.stop().await;
}

#[tokio::test]
async fn stopping_the_engine_takes_at_most_its_limit_even_with_a_deaf_agent() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    // Limits far past the engine's stop limit: only the overall bound can end the stop.
    let tuning = pp_engine::Tuning {
        interrupt_grace: Duration::from_secs(60),
        provider_call: Duration::from_secs(60),
        ..tuning()
    };
    let running = start_with(&dirs.data(), &provider, tuning, None).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    c.send(&thread, "deaf").await;
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;
    let asked = Instant::now();
    running.stop().await;
    assert!(
        asked.elapsed() < pp_engine::STOP_LIMIT + Duration::from_secs(2),
        "stopping took {:?}",
        asked.elapsed()
    );
}

#[tokio::test]
async fn a_message_waits_behind_a_running_turn() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let first = c.send(&thread, "hang").await;
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;
    let second = c.send(&thread, "hello").await;
    assert_eq!(second["queued"], true);
    let second_id = second["turn_id"].as_str().unwrap().to_owned();
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(got["turns"].as_array().unwrap().len(), 1, "not started yet");

    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    assert_eq!(
        c.turn_ended(first["turn_id"].as_str().unwrap()).await["status"],
        "interrupted"
    );
    assert_eq!(c.turn_ended(&second_id).await["status"], "completed");
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let turns = got["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2);
    assert_eq!(turns[1]["id"], second_id.as_str());
    running.stop().await;
}

#[tokio::test]
async fn a_provider_that_dies_mid_turn_fails_the_turn() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "die").await;
    let turn = c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(turn["status"], "failed");
    assert_eq!(turn["error"], "The agent crashed.");
    c.thread_status(&thread, "failed").await;
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let list = items(&got);
    assert!(list
        .iter()
        .any(|i| i["kind"]["type"] == "error" && i["kind"]["message"] == "The agent crashed."));
    assert!(list.iter().all(|i| i["status"] != "in_progress"));
    assert_eq!(running.live_sessions(), 0);

    // The next turn starts a new session that picks up where the dead one was.
    let r = c.send(&thread, "hello").await;
    assert_eq!(
        c.turn_ended(r["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );
    assert_eq!(provider.resumes(), vec![None, Some("resume-die".into())]);
    running.stop().await;
}

#[tokio::test]
async fn a_refused_message_fails_the_turn_in_words() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    let r = c.send(&thread, "refuse").await;
    let turn = c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(turn["status"], "failed");
    assert_eq!(turn["error"], "No credit left.");

    let e = c
        .call(
            "turns.start",
            json!({"thread_id": thread, "input": [{"type": "text", "text": "   "}]}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);
    let e = c
        .call(
            "turns.start",
            json!({"thread_id": "nope", "input": [{"type": "text", "text": "hi"}]}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    running.stop().await;
}

#[tokio::test]
async fn the_startup_sweep_puts_leftovers_to_rest() {
    let dirs = Dirs::new();
    {
        let store = pp_store::Store::open(&dirs.data()).await.unwrap();
        store
            .insert_project(&pp_protocol::api::projects::Project {
                id: "p".into(),
                name: "p".into(),
                path: dirs.project().display().to_string(),
                exists: true,
                is_git: false,
                created_at: 1,
                last_opened_at: 1,
                default_provider: None,
                default_model: None,
                scripts: vec![],
                setup_command: None,
                permission_rules: Default::default(),
                team: Vec::new(),
                hooks: Vec::new(),
                setup: Default::default(),
                icon: None,
            })
            .await
            .unwrap();
        store
            .insert_thread(&Thread {
                id: "t".into(),
                project_id: "p".into(),
                title: "Left running".into(),
                status: ThreadStatus::Running,
                provider_id: "script".into(),
                model: None,
                effort: None,
                mode: Mode::Build,
                access: Access::AutoEdit,
                workspace: ThreadWorkspace {
                    kind: WorkspaceKind::Local,
                    path: dirs.project().display().to_string(),
                    branch: None,
                    base_branch: None,
                },
                created_at: 1,
                updated_at: 1,
                archived: false,
                unread: false,
                usage: None,
                preview: None,
                side_of: None,
                waits_for: None,
                goal: None,
                helper: None,
            })
            .await
            .unwrap();
        store
            .insert_turn(&Turn {
                id: "u".into(),
                thread_id: "t".into(),
                status: TurnStatus::Running,
                started_at: 1,
                completed_at: None,
                checkpoint_before: None,
                checkpoint_after: None,
                usage: None,
                error: None,
            })
            .await
            .unwrap();
        store
            .insert_item(&Item {
                id: "i".into(),
                thread_id: "t".into(),
                turn_id: "u".into(),
                seq: 0,
                status: ItemStatus::InProgress,
                created_at: 1,
                completed_at: None,
                parent_id: None,
                kind: ItemKind::AssistantMessage {
                    text: "half".into(),
                },
            })
            .await
            .unwrap();
    }
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let got = c.ok("threads.get", json!({"thread_id": "t"})).await;
    assert_eq!(got["thread"]["status"], "idle");
    assert_eq!(got["turns"][0]["status"], "interrupted");
    assert!(got["turns"][0]["completed_at"].is_number());
    assert_eq!(got["items"][0]["status"], "cancelled");
    assert_eq!(got["items"][0]["kind"]["text"], "half");

    // And the thread carries on.
    let r = c.send("t", "hello").await;
    assert_eq!(
        c.turn_ended(r["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );
    running.stop().await;
}

#[tokio::test]
async fn threads_create_update_list_delete() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();

    // No agent named anywhere: the first one installed.
    c.ok(
        "settings.update",
        json!({"patch": {"default_mode": "plan", "default_access": "full_access", "default_effort": "high"}}),
    )
    .await;
    let t = c.ok("threads.create", json!({"project_id": pid})).await;
    assert_eq!(t["provider_id"], "script");
    assert_eq!(t["title"], "New thread");
    assert_eq!(t["mode"], "plan");
    assert_eq!(t["access"], "full_access");
    assert_eq!(t["effort"], "high");
    assert_eq!(t["workspace"]["kind"], "local");
    let id = t["id"].as_str().unwrap().to_owned();

    let e = c
        .call(
            "threads.create",
            json!({"project_id": pid, "provider_id": "nobody"}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);
    // A worktree of a folder that is not a repository: the git error comes back as it is,
    // and no thread is made.
    let e = c
        .call(
            "threads.create",
            json!({"project_id": pid, "workspace": {"kind": "worktree"}}),
        )
        .await
        .unwrap_err();
    assert!(!e.message.is_empty());
    let list = c.ok("threads.list", json!({"project_id": pid})).await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 1);

    let u = c
        .ok(
            "threads.update",
            json!({"thread_id": id, "title": "Mine", "archived": true, "mode": "build"}),
        )
        .await;
    assert_eq!(u["title"], "Mine");
    assert_eq!(u["mode"], "build");
    let list = c.ok("threads.list", json!({})).await;
    assert!(
        list["threads"].as_array().unwrap().is_empty(),
        "archived is hidden"
    );
    let list = c
        .ok("threads.list", json!({"include_archived": true}))
        .await;
    assert_eq!(list["threads"].as_array().unwrap().len(), 1);
    let e = c
        .call("threads.update", json!({"thread_id": id, "title": " "}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    // A named thread keeps its name when the first message comes.
    let r = c.send(&id, "hello").await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    let got = c.ok("threads.get", json!({"thread_id": id})).await;
    assert_eq!(got["thread"]["title"], "Mine");

    // A picture for the next message.
    let a = c
        .ok(
            "turns.attach",
            json!({"thread_id": id, "name": "../../shot 1.png", "mime": "image/png", "data_base64": "aGVsbG8="}),
        )
        .await;
    let path = std::path::PathBuf::from(a["path"].as_str().unwrap());
    assert!(
        path.starts_with(dirs.data().join("attachments").join(&id)),
        "{path:?}"
    );
    assert!(path
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .ends_with("shot_1.png"));
    assert_eq!(std::fs::read(&path).unwrap(), b"hello");
    let e = c
        .call(
            "turns.attach",
            json!({"thread_id": id, "name": "x.png", "mime": "image/png", "data_base64": "%%%"}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);

    // Saved points: none can be named that the thread does not have.
    let cps = c.ok("checkpoints.list", json!({"thread_id": id})).await;
    assert!(cps["checkpoints"].is_array());
    let e = c
        .call(
            "checkpoints.restore",
            json!({"thread_id": id, "checkpoint_id": "nope"}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);

    c.ok(
        "threads.delete",
        json!({"thread_id": id, "remove_worktree": true}),
    )
    .await;
    {
        let id = id.clone();
        c.event("thread.deleted", move |d| d["thread_id"] == id.as_str())
            .await;
    }
    assert!(
        dirs.project().is_dir(),
        "a local thread's folder is never removed"
    );
    assert!(!dirs.data().join("attachments").join(&id).exists());
    let e = c
        .call("threads.get", json!({"thread_id": id}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    running.stop().await;
}

#[tokio::test]
async fn idle_sessions_beyond_the_limit_are_closed() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let tuning = pp_engine::Tuning {
        max_live_sessions: 2,
        ..tuning()
    };
    let running = start_with(&dirs.data(), &provider, tuning, None).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();
    for _ in 0..3 {
        let t = c.new_thread(pid).await;
        let r = c.send(&t, "hello").await;
        c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    }
    let deadline = Instant::now() + WAIT;
    while running.live_sessions() > 2 && Instant::now() < deadline {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(running.live_sessions(), 2);
    assert_eq!(provider.seen.lock().unwrap().closes, 1);
    running.stop().await;
}

#[tokio::test]
async fn stop_ends_running_turns_and_closes_sessions() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    let r = c.send(&thread, "hang").await;
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;
    running.stop().await;
    assert_eq!(provider.seen.lock().unwrap().closes, 1);

    let store = pp_store::Store::open(&dirs.data()).await.unwrap();
    let turn = store
        .turn(r["turn_id"].as_str().unwrap())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(turn.status, TurnStatus::Interrupted);
    assert_eq!(
        store.thread(&thread).await.unwrap().unwrap().status,
        ThreadStatus::Idle
    );
}

#[tokio::test]
async fn a_message_steers_the_running_turn_when_the_agent_can_take_it() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let first = c.send(&thread, "hang").await;
    let turn_id = first["turn_id"].as_str().unwrap().to_owned();
    c.event("thread.item_delta", |d| d["text"] == "Working")
        .await;
    let r = c
        .ok(
            "turns.start",
            json!({"thread_id": thread, "input": [{"type": "text", "text": "also this"}], "steer": true}),
        )
        .await;
    assert_eq!(r["steered"], true);
    assert_eq!(r["queued"], false);
    assert_eq!(
        r["turn_id"],
        turn_id.as_str(),
        "it belongs to the running turn"
    );
    assert_eq!(provider.seen.lock().unwrap().steered, ["also this"]);
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    let said: Vec<Value> = items(&got)
        .into_iter()
        .filter(|i| i["kind"]["type"] == "user_message")
        .collect();
    assert_eq!(said.len(), 2, "{said:#?}");
    assert_eq!(said[1]["turn_id"], turn_id.as_str());
    assert_eq!(said[1]["kind"]["parts"][0]["text"], "also this");
    c.event("thread.item", |d| {
        d["item"]["kind"]["text"] == "Steered: also this" && d["item"]["status"] == "completed"
    })
    .await;

    // Without `steer` it waits as before.
    let r = c.send(&thread, "hello").await;
    assert_eq!(r["queued"], true);
    assert_eq!(r["steered"], false);
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    c.turn_ended(&turn_id).await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;

    // An agent that can't take it now (waiting for an approval): the message waits.
    let r = c.send(&thread, "approve").await;
    c.thread_status(&thread, "needs_you").await;
    let s = c
        .ok(
            "turns.start",
            json!({"thread_id": thread, "input": [{"type": "text", "text": "hello"}], "steer": true}),
        )
        .await;
    assert_eq!(s["steered"], false);
    assert_eq!(s["queued"], true);
    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "approve"}}),
    )
    .await;
    c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(
        c.turn_ended(s["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );
    running.stop().await;
}

#[tokio::test]
async fn a_turn_that_goes_silent_is_ended_but_one_waiting_on_the_person_is_not() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    let tuning = pp_engine::Tuning {
        silent_turn: Duration::from_millis(600),
        ..tuning()
    };
    let running = start_with(&dirs.data(), &provider, tuning, None).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    // Waiting for an approval is not silence.
    let r = c.send(&thread, "approve").await;
    c.thread_status(&thread, "needs_you").await;
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(got["thread"]["status"], "needs_you");
    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "approve"}}),
    )
    .await;
    assert_eq!(
        c.turn_ended(r["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );

    // A turn that sends nothing more is ended as failed, in words, and its session closed.
    let r = c.send(&thread, "hang").await;
    let turn = c.turn_ended(r["turn_id"].as_str().unwrap()).await;
    assert_eq!(turn["status"], "failed");
    assert!(
        turn["error"]
            .as_str()
            .unwrap()
            .starts_with("The agent sent nothing for 1 second"),
        "{turn:#}"
    );
    assert_eq!(running.live_sessions(), 0);
    assert_eq!(provider.seen.lock().unwrap().closes, 1);
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert!(items(&got).iter().all(|i| i["status"] != "in_progress"));
    // And the thread carries on.
    let r = c.send(&thread, "hello").await;
    assert_eq!(
        c.turn_ended(r["turn_id"].as_str().unwrap()).await["status"],
        "completed"
    );
    running.stop().await;
}

#[tokio::test]
async fn an_interrupt_while_the_agent_is_starting_does_not_wait_for_it() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    provider
        .slow_start
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let tuning = pp_engine::Tuning {
        session_start: Duration::from_secs(60),
        ..tuning()
    };
    let running = start_with(&dirs.data(), &provider, tuning, None).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    let r = c.send(&thread, "hello").await;
    let turn_id = r["turn_id"].as_str().unwrap().to_owned();
    c.thread_status(&thread, "running").await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    // threads.get is answered while the agent starts.
    let got = c.ok("threads.get", json!({"thread_id": thread})).await;
    assert_eq!(got["turns"][0]["status"], "running");

    let asked = Instant::now();
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    let turn = c.turn_ended(&turn_id).await;
    assert_eq!(turn["status"], "interrupted");
    // The agent takes 60 s to start: ending well before is not waiting for it.
    assert!(
        asked.elapsed() < Duration::from_secs(30),
        "{:?}",
        asked.elapsed()
    );
    assert_eq!(running.live_sessions(), 0);

    // Stopping the engine while an agent starts is quick too.
    let r = c.send(&thread, "hello").await;
    assert_eq!(r["queued"], false);
    tokio::time::sleep(Duration::from_millis(200)).await;
    let asked = Instant::now();
    running.stop().await;
    assert!(
        asked.elapsed() < Duration::from_secs(30),
        "{:?}",
        asked.elapsed()
    );
}

#[tokio::test]
async fn a_threads_model_and_effort_can_be_cleared() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;
    let t = c
        .ok(
            "threads.update",
            json!({"thread_id": thread, "model": "big", "effort": "high"}),
        )
        .await;
    assert_eq!(
        (t["model"].as_str(), t["effort"].as_str()),
        (Some("big"), Some("high"))
    );
    let t = c
        .ok(
            "threads.update",
            json!({"thread_id": thread, "clear": ["model"]}),
        )
        .await;
    assert_eq!(t["model"], Value::Null);
    assert_eq!(t["effort"], "high", "only what is named is cleared");
    let t = c
        .ok(
            "threads.update",
            json!({"thread_id": thread, "clear": ["effort"], "title": "Kept"}),
        )
        .await;
    assert_eq!(t["effort"], Value::Null);
    assert_eq!(t["title"], "Kept");
    let e = c
        .call(
            "threads.update",
            json!({"thread_id": thread, "clear": ["title"]}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);
    running.stop().await;
}

/// A note typed with a denial reaches an agent that only trusts messages as the person's
/// next message: it waits behind the turn and then runs as a turn of its own.
#[tokio::test]
async fn a_denial_note_is_sent_as_the_persons_next_message() {
    let dirs = Dirs::new();
    let provider = ScriptProvider::default();
    provider
        .notes_as_messages
        .store(true, std::sync::atomic::Ordering::SeqCst);
    let running = start(&dirs.data(), &provider).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "approve please").await;
    let first = r["turn_id"].as_str().unwrap().to_owned();
    c.thread_status(&thread, "needs_you").await;
    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "deny", "message": "hello instead"}}),
    )
    .await;
    assert_eq!(c.turn_ended(&first).await["status"], "completed");

    // The note runs next, as a message the person sent.
    let note = c
        .event("thread.item", |d| {
            d["item"]["kind"]["type"] == "user_message"
                && d["item"]["kind"]["parts"][0]["text"] == "hello instead"
        })
        .await;
    let second = note["item"]["turn_id"].as_str().unwrap().to_owned();
    assert_ne!(second, first);
    assert_eq!(c.turn_ended(&second).await["status"], "completed");
    running.stop().await;
}

/// An agent that carries the note itself gets no second message.
#[tokio::test]
async fn a_denial_note_is_left_to_an_adapter_that_carries_it() {
    let dirs = Dirs::new();
    let running = start(&dirs.data(), &ScriptProvider::default()).await;
    let c = connect(&running).await;
    let thread = thread_ready(&c, &dirs).await;

    let r = c.send(&thread, "approve please").await;
    let first = r["turn_id"].as_str().unwrap().to_owned();
    c.thread_status(&thread, "needs_you").await;
    c.ok(
        "turns.approve",
        json!({"thread_id": thread, "request_id": "req-1", "decision": {"type": "deny", "message": "hello instead"}}),
    )
    .await;
    c.turn_ended(&first).await;
    c.thread_status(&thread, "idle").await;
    let got = c.get(&thread).await;
    assert_eq!(got["turns"].as_array().unwrap().len(), 1, "{got}");
    running.stop().await;
}
