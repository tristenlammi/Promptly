//! Saved points with the real `pp-checkpoints` and the fake agent really writing files, all
//! through the socket.

mod common;

use common::*;
use pp_protocol::codes;
use serde_json::{json, Value};

const NOTES: &str = "first line\nsecond line\n";

/// A plain folder (not a repository) with `notes.txt`, a fake thread, and two turns: one
/// writes `hello.txt`, one edits `notes.txt`. Answers the client's view of both turns.
async fn two_turns(c: &Client, dirs: &Dirs) -> (String, Value, Value) {
    std::fs::write(dirs.project().join("notes.txt"), NOTES).unwrap();
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let id = thread["id"].as_str().unwrap().to_owned();
    let write = c.turn(&id, "write hello.txt").await;
    assert_eq!(write["status"], "completed", "{write:#}");
    let edit = c.turn(&id, "edit notes.txt").await;
    assert_eq!(edit["status"], "completed", "{edit:#}");
    (id, write, edit)
}

fn id_of(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not an id: {v}"))
        .to_owned()
}

async fn diff(c: &Client, thread: &str, from: Value, to: Value) -> Vec<Value> {
    c.ok(
        "checkpoints.diff",
        json!({"thread_id": thread, "from": from, "to": to}),
    )
    .await["files"]
        .as_array()
        .unwrap()
        .clone()
}

fn point(id: &str) -> Value {
    json!({"kind": "checkpoint", "id": id})
}

#[tokio::test]
async fn a_turn_that_writes_and_edits_files_has_saved_points_and_diffs() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let (thread, write, edit) = two_turns(&c, &dirs).await;

    // The files are really there.
    let hello = read_text(&dirs.project().join("hello.txt"));
    assert!(
        hello.starts_with("Written by the fake agent on turn 1."),
        "{hello}"
    );
    assert_eq!(
        read_text(&dirs.project().join("notes.txt")),
        "first line [edited]\nsecond line\nEdited by the fake agent on turn 2.\n"
    );

    // The items arrived, with the real change.
    let items = c.items_of(&thread, write["id"].as_str().unwrap()).await;
    let change = items
        .iter()
        .find(|i| i["kind"]["type"] == "file_change")
        .expect("a file change");
    assert_eq!(change["status"], "completed");
    assert_eq!(change["kind"]["changes"][0]["path"], "hello.txt");
    assert_eq!(change["kind"]["changes"][0]["change"], "added");
    assert!(items.iter().any(|i| i["kind"]["type"] == "user_message"));
    assert!(items
        .iter()
        .any(|i| i["kind"]["type"] == "assistant_message"));

    // Both turns have both saved points, and the list has them.
    let (w_before, w_after) = (
        id_of(&write["checkpoint_before"]),
        id_of(&write["checkpoint_after"]),
    );
    let (e_before, e_after) = (
        id_of(&edit["checkpoint_before"]),
        id_of(&edit["checkpoint_after"]),
    );
    assert_ne!(w_before, w_after);
    assert_ne!(e_before, e_after);
    let listed: Vec<String> = c.ok("checkpoints.list", json!({"thread_id": thread})).await
        ["checkpoints"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cp| id_of(&cp["id"]))
        .collect();
    for id in [&w_before, &w_after, &e_before, &e_after] {
        assert!(listed.contains(id), "{id} not in {listed:?}");
    }

    // Each turn's diff is exactly what it changed.
    let files = diff(&c, &thread, point(&w_before), point(&w_after)).await;
    assert_eq!(files.len(), 1, "{files:#?}");
    assert_eq!(files[0]["path"], "hello.txt");
    assert_eq!(files[0]["change"], "added");
    assert_eq!(files[0]["added"], 3);
    assert!(files[0]["patch"]
        .as_str()
        .unwrap()
        .contains("+Written by the fake agent on turn 1."));

    let files = diff(&c, &thread, point(&e_before), point(&e_after)).await;
    assert_eq!(files.len(), 1, "{files:#?}");
    assert_eq!(files[0]["path"], "notes.txt");
    assert_eq!(files[0]["change"], "modified");
    let patch = files[0]["patch"].as_str().unwrap().replace("\r\n", "\n");
    assert!(patch.contains("-first line\n"), "{patch}");
    assert!(patch.contains("+first line [edited]\n"), "{patch}");
    assert!(
        patch.contains("+Edited by the fake agent on turn 2.\n"),
        "{patch}"
    );
    assert_eq!(
        (files[0]["added"].as_u64(), files[0]["removed"].as_u64()),
        (Some(2), Some(1))
    );

    // Against the folder as it is now: both changes since the first saved point, nothing
    // since the last.
    let files = diff(&c, &thread, point(&w_before), json!({"kind": "working"})).await;
    let mut paths: Vec<&str> = files.iter().map(|f| f["path"].as_str().unwrap()).collect();
    paths.sort();
    assert_eq!(paths, ["hello.txt", "notes.txt"]);
    assert!(
        diff(&c, &thread, point(&e_after), json!({"kind": "working"}))
            .await
            .is_empty()
    );

    // A saved point of another thread is not this one's.
    let e = c
        .call(
            "checkpoints.diff",
            json!({"thread_id": thread, "from": point("0123456789abcdef0123456789abcdef01234567"), "to": {"kind": "working"}}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    running.stop().await;
}

#[tokio::test]
async fn restoring_puts_files_back_and_can_be_undone() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let (thread, _write, edit) = two_turns(&c, &dirs).await;
    let notes = dirs.project().join("notes.txt");
    let edited = read_text(&notes);

    let r = c
        .ok(
            "checkpoints.restore",
            json!({"thread_id": thread, "checkpoint_id": id_of(&edit["checkpoint_before"])}),
        )
        .await;
    assert_eq!(read_text(&notes), NOTES, "put back");
    assert!(
        dirs.project().join("hello.txt").is_file(),
        "the first turn's file stays"
    );
    assert_eq!(r["restored"], 1);
    assert_eq!(r["not_restored"], json!([]));
    // Its agent is told with the next message that this was the person's doing.
    {
        let store = pp_store::Store::open(&dirs.data()).await.unwrap();
        let mut told = store.told(&thread).await.unwrap();
        for _ in 0..50 {
            if !told.is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            told = store.told(&thread).await.unwrap();
        }
        assert_eq!(told.len(), 1, "{told:?}");
        assert!(
            told[0].contains("put 1 file in this folder back"),
            "{told:?}"
        );
        assert!(!told[0].contains("took this conversation back"), "{told:?}");
    }
    let undo = id_of(&r["undo_checkpoint_id"]);
    let listed = c.ok("checkpoints.list", json!({"thread_id": thread})).await;
    // Nothing changed since the turn ended, so the point taken before going back is that
    // turn's last one again: a real saved point of this thread either way.
    assert!(
        listed["checkpoints"]
            .as_array()
            .unwrap()
            .iter()
            .any(|cp| cp["id"] == undo.as_str()),
        "{listed:#}"
    );
    // Without rewinding, the conversation is untouched.
    assert_eq!(c.get(&thread).await["turns"].as_array().unwrap().len(), 2);

    // Undo: the edit is back.
    c.ok(
        "checkpoints.restore",
        json!({"thread_id": thread, "checkpoint_id": undo}),
    )
    .await;
    assert_eq!(read_text(&notes), edited);
    running.stop().await;
}

#[tokio::test]
async fn rewinding_takes_the_conversation_back_and_the_next_turn_works() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let (thread, write, edit) = two_turns(&c, &dirs).await;
    let before = c.get(&thread).await;
    let edit_items = before["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["turn_id"] == edit["id"])
        .count();
    assert!(edit_items > 0);

    // Refused while a turn runs.
    let slow = c.send(&thread, "slow").await;
    c.item_in_progress(&thread, "command").await;
    let e = c
        .call(
            "checkpoints.restore",
            json!({"thread_id": thread, "checkpoint_id": id_of(&edit["checkpoint_before"]), "rewind_conversation": true}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::CONFLICT);
    c.ok("turns.interrupt", json!({"thread_id": thread})).await;
    let slow = c.turn_ended(slow["turn_id"].as_str().unwrap()).await;
    assert_eq!(slow["status"], "interrupted");

    // Back to before the edit: the edit and the slow turn go, the first turn stays.
    c.ok(
        "checkpoints.restore",
        json!({"thread_id": thread, "checkpoint_id": id_of(&edit["checkpoint_before"]), "rewind_conversation": true}),
    )
    .await;
    {
        let thread = thread.clone();
        c.event("thread.reset", move |d| d["thread_id"] == thread.as_str())
            .await;
    }
    assert_eq!(read_text(&dirs.project().join("notes.txt")), NOTES);
    let after = c.get(&thread).await;
    let turns = after["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 1, "{turns:#?}");
    assert_eq!(turns[0]["id"], write["id"]);
    let items = after["items"].as_array().unwrap();
    assert!(items.iter().all(|i| i["turn_id"] == write["id"]));
    let last = items.last().unwrap();
    assert_eq!(last["kind"]["type"], "notice");
    assert!(last["kind"]["text"]
        .as_str()
        .unwrap()
        .contains("taken back to an earlier point"));

    // The agent's memory of what was removed went with it, and no more: the next session
    // is picked up from the end of the one turn that is left.
    {
        let store = pp_store::Store::open(&dirs.data()).await.unwrap();
        assert!(store.resume_token(&thread).await.unwrap().is_some());
        assert!(store.resume_at(&thread).await.unwrap().is_some());
    }
    let next = c.turn(&thread, "hello again").await;
    assert_eq!(next["status"], "completed");
    let said = c.items_of(&thread, next["id"].as_str().unwrap()).await;
    let answer = said
        .iter()
        .find(|i| i["kind"]["type"] == "assistant_message")
        .unwrap();
    // The fake says how many turns it remembers: the one kept, not the two removed.
    assert!(
        answer["kind"]["text"]
            .as_str()
            .unwrap()
            .contains("I remember 1 earlier turn"),
        "{answer:#}"
    );
    {
        // Its own conversation from here on.
        let store = pp_store::Store::open(&dirs.data()).await.unwrap();
        assert_eq!(store.resume_at(&thread).await.unwrap(), None);
    }
    running.stop().await;
}

#[tokio::test]
async fn two_threads_in_one_folder_each_keep_the_saved_points_they_share() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();
    let a = c.fake_thread(pid, json!({})).await;
    let b = c.fake_thread(pid, json!({})).await;
    let (a, b) = (a["id"].as_str().unwrap(), b["id"].as_str().unwrap());
    let first = c.turn(a, "write shared.txt").await;
    // Nothing changes in the folder between A's last point and B's first: the same point.
    let second = c.turn(b, "hello").await;
    assert_eq!(second["checkpoint_before"], first["checkpoint_after"]);

    let listed = c.ok("checkpoints.list", json!({"thread_id": b})).await;
    let ids: Vec<&str> = listed["checkpoints"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cp| cp["id"].as_str().unwrap())
        .collect();
    assert!(
        ids.contains(&second["checkpoint_before"].as_str().unwrap()),
        "{listed:#}"
    );
    // B can go back to its own saved point, which A recorded first.
    c.ok(
        "checkpoints.restore",
        json!({"thread_id": b, "checkpoint_id": id_of(&second["checkpoint_before"]), "rewind_conversation": true}),
    )
    .await;
    // B's only turn changed nothing, so its points before and after are one: going back to
    // it means going back to before that turn. What is left is the notice's own turn.
    let got = c.get(b).await;
    let turns = got["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 1, "{got:#}");
    assert_ne!(turns[0]["id"], second["id"]);
    assert_eq!(got["items"][0]["kind"]["type"], "notice");
    assert_eq!(
        c.get(a).await["turns"].as_array().unwrap().len(),
        1,
        "A is untouched"
    );
    running.stop().await;
}

#[tokio::test]
async fn a_saved_point_that_leaves_a_file_out_says_so_once() {
    let dirs = Dirs::new();
    // Larger than saved points keep; sparse where the system allows, so it costs nothing.
    let big = std::fs::File::create(dirs.project().join("big.bin")).unwrap();
    big.set_len(pp_checkpoints::TOO_LARGE + 1).unwrap();
    drop(big);
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let id = thread["id"].as_str().unwrap();
    c.turn(id, "hello").await;
    c.turn(id, "hello again").await;

    let got = c.get(id).await;
    let notices: Vec<&Value> = got["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| {
            i["kind"]["type"] == "notice"
                && i["kind"]["text"]
                    .as_str()
                    .unwrap()
                    .contains("big.bin (larger than 50 MB)")
        })
        .collect();
    assert_eq!(notices.len(), 1, "{:#}", got["items"]);
    let listed = c.ok("checkpoints.list", json!({"thread_id": id})).await;
    for cp in listed["checkpoints"].as_array().unwrap() {
        assert_eq!(cp["too_large"], json!(["big.bin"]), "{cp:#}");
    }
    running.stop().await;
}

#[tokio::test]
async fn a_turn_without_a_saved_point_says_so_once() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    // A project folder that holds the app's own data: no saved point can be kept for it.
    let project = c.add_project(dirs.root.path()).await;
    let thread = c
        .fake_thread(project["id"].as_str().unwrap(), json!({}))
        .await;
    let id = thread["id"].as_str().unwrap();
    let first = c.turn(id, "hello").await;
    assert_eq!(first["status"], "completed");
    assert_eq!(first["checkpoint_before"], Value::Null);
    c.turn(id, "hello again").await;

    let got = c.get(id).await;
    let notices: Vec<&Value> = got["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| {
            i["kind"]["type"] == "notice"
                && i["kind"]["text"]
                    .as_str()
                    .unwrap()
                    .contains("No saved point could be taken before this turn")
        })
        .collect();
    assert_eq!(notices.len(), 1, "{:#}", got["items"]);
    assert_eq!(notices[0]["turn_id"], first["id"]);
    assert!(
        notices[0]["kind"]["text"]
            .as_str()
            .unwrap()
            .contains("app's own data"),
        "{:#}",
        notices[0]
    );
    running.stop().await;
}

#[tokio::test]
async fn a_turn_in_another_thread_of_the_folder_blocks_a_restore() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();
    let a = c.fake_thread(pid, json!({})).await;
    let b = c.fake_thread(pid, json!({})).await;
    let (a, b) = (a["id"].as_str().unwrap(), b["id"].as_str().unwrap());
    let first = c.turn(b, "write shared.txt").await;

    // A works in the same folder: B may not go back while it does.
    let slow = c.send(a, "slow").await;
    c.item_in_progress(a, "command").await;
    let e = c
        .call(
            "checkpoints.restore",
            json!({"thread_id": b, "checkpoint_id": id_of(&first["checkpoint_before"])}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::CONFLICT, "{e:?}");
    assert!(dirs.project().join("shared.txt").is_file());

    c.ok("turns.interrupt", json!({"thread_id": a})).await;
    c.turn_ended(slow["turn_id"].as_str().unwrap()).await;
    c.ok(
        "checkpoints.restore",
        json!({"thread_id": b, "checkpoint_id": id_of(&first["checkpoint_before"])}),
    )
    .await;
    assert!(!dirs.project().join("shared.txt").exists());
    running.stop().await;
}

#[tokio::test]
async fn rewinding_names_the_turn_to_go_back_before() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let (thread, write, edit) = two_turns(&c, &dirs).await;
    // The point after the edit would keep the edit; naming the turn removes it.
    let r = c
        .ok(
            "checkpoints.restore",
            json!({
                "thread_id": thread,
                "checkpoint_id": id_of(&edit["checkpoint_after"]),
                "rewind_conversation": true,
                "before_turn_id": edit["id"],
            }),
        )
        .await;
    assert_eq!(r["rewind_error"], Value::Null);
    let turns = c.get(&thread).await["turns"].as_array().unwrap().clone();
    assert_eq!(turns.len(), 1, "{turns:#?}");
    assert_eq!(turns[0]["id"], write["id"]);

    // A turn that is not this thread's is refused before anything is touched.
    let e = c
        .call(
            "checkpoints.restore",
            json!({
                "thread_id": thread,
                "checkpoint_id": id_of(&write["checkpoint_before"]),
                "rewind_conversation": true,
                "before_turn_id": "no-such-turn",
            }),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, "invalid");
    assert!(dirs.project().join("hello.txt").is_file());
    running.stop().await;
}
