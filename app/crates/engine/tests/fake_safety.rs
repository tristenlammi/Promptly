//! What must hold when several things happen at once, or the app is closed in between: no
//! helper too many, no copy or chat taken away half, no news lost, no agent at work unseen.

mod common;

use common::*;
use serde_json::{json, Value};

async fn setup(dirs: &Dirs, extra: Value) -> (pp_engine::Running, Client, String) {
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let thread = c.fake_thread(project["id"].as_str().unwrap(), extra).await;
    let id = thread["id"].as_str().unwrap().to_owned();
    (running, c, id)
}

/// Look until `found` says so, for ten seconds.
async fn until<F>(c: &Client, what: &str, found: F) -> Value
where
    F: Fn(&[Value]) -> Option<Value>,
{
    for _ in 0..200 {
        let threads = c
            .ok("threads.list", json!({"include_archived": true}))
            .await;
        if let Some(v) = found(threads["threads"].as_array().unwrap()) {
            return v;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("not seen: {what}");
}

fn runs(threads: &[Value]) -> Vec<&Value> {
    threads.iter().filter(|t| !t["helper"].is_null()).collect()
}

async fn team_of_one(c: &Client, thread: &str, own_copy: bool, at_once: u32) {
    c.ok(
        "settings.update",
        json!({"patch": {"team": [{"name": "ada", "provider_id": "fake", "description": "Does things.", "own_copy": own_copy}]}}),
    )
    .await;
    let project = c.get(thread).await["thread"]["project_id"].clone();
    c.ok(
        "projects.update",
        json!({"project_id": project, "setup": {"done": true, "usage": {"preset": "custom", "helpers_at_once": at_once, "model_choice": "cheapest", "slow_at_percent": 100}}}),
    )
    .await;
}

#[tokio::test]
async fn tasks_handed_out_at_the_same_moment_keep_to_the_limit() {
    let dirs = Dirs::new();
    let (running, c, thread) = setup(&dirs, json!({"access": "full_access"})).await;
    team_of_one(&c, &thread, false, 2).await;
    c.turn(&thread, "hello").await;
    let door = team_door(&dirs, &thread);
    let give = || team_tool(&door, "delegate", json!({"helper": "ada", "task": "slow"}));
    let (a, b, d, e) = tokio::join!(give(), give(), give(), give());
    let refused = [&a, &b, &d, &e]
        .iter()
        .filter(|(failed, said)| *failed && said.contains("allows 2 at once"))
        .count();
    assert_eq!(refused, 2, "{a:?} {b:?} {d:?} {e:?}");
    running.stop().await;
}

#[tokio::test]
async fn a_copy_two_helpers_worked_in_goes_once_and_both_are_moved() {
    let dirs = Dirs::new();
    common::make_repo(&dirs.project());
    let (running, c, thread) = setup(&dirs, json!({"access": "full_access"})).await;
    team_of_one(&c, &thread, true, 3).await;
    c.turn(&thread, "hello").await;
    let door = team_door(&dirs, &thread);
    let done = |n: usize| {
        move |threads: &[Value]| {
            let all = runs(threads);
            (all.len() == n
                && all
                    .iter()
                    .all(|t| t["status"] == "idle" && !t["preview"].is_null()))
            .then(|| all[0].clone())
        }
    };
    let task = json!({"helper": "ada", "task": "Say hello."});
    let (failed, said) = team_tool(&door, "delegate", task).await;
    assert!(!failed, "{said}");
    let run = until(&c, "the first run done", done(1)).await;
    let copy = std::path::PathBuf::from(run["workspace"]["path"].as_str().unwrap());
    // The coordinator is woken by the news, and its turn's end tidies: the review is asked
    // for in between or after, and must find a place to work either way.
    let (failed, said) = team_tool(&door, "review", json!({"run": run["id"]})).await;
    if failed {
        assert!(said.contains("worked in your folder"), "{said}");
    } else {
        until(&c, "the review done", done(2)).await;
    }
    // The news of the review may be its turn just now: this one then waits for it.
    c.send(&thread, "hello").await;
    until(&c, "both moved out", |threads| {
        runs(threads)
            .iter()
            .all(|t| t["workspace"]["kind"] == "local")
            .then_some(Value::Null)
    })
    .await;
    assert!(!copy.exists());
    // Given more to do, it works where its leader does.
    let again = json!({"run": run["id"], "task": "Say hello."});
    let (failed, said) = team_tool(&door, "delegate", again).await;
    assert!(!failed, "{said}");
    running.stop().await;
}

#[tokio::test]
async fn a_chat_that_cannot_be_deleted_loses_nothing() {
    let dirs = Dirs::new();
    common::make_repo(&dirs.project());
    let (running, c, thread) = setup(
        &dirs,
        json!({"access": "full_access", "workspace": {"kind": "worktree"}}),
    )
    .await;
    team_of_one(&c, &thread, false, 3).await;
    c.turn(&thread, "write notes.txt").await;
    let door = team_door(&dirs, &thread);
    let task = json!({"helper": "ada", "task": "Say hello."});
    let (failed, said) = team_tool(&door, "delegate", task).await;
    assert!(!failed, "{said}");
    until(&c, "the helper done", |t| {
        runs(t)
            .iter()
            .any(|t| t["status"] == "idle" && !t["preview"].is_null())
            .then_some(Value::Null)
    })
    .await;
    let folder = c.get(&thread).await["thread"]["workspace"]["path"].clone();
    let folder = std::path::PathBuf::from(folder.as_str().unwrap());
    let no = c
        .call(
            "threads.delete",
            json!({"thread_id": thread, "remove_worktree": true}),
        )
        .await
        .unwrap_err();
    assert_eq!(no.code, "conflict", "{}", no.message);
    let threads = c.ok("threads.list", json!({})).await["threads"].clone();
    assert_eq!(runs(threads.as_array().unwrap()).len(), 1);
    assert!(folder.join("notes.txt").is_file());
    // Said twice, it goes, with everything that was its own.
    c.ok(
        "threads.delete",
        json!({"thread_id": thread, "remove_worktree": true, "force": true}),
    )
    .await;
    assert!(!folder.exists());
    let threads = c.ok("threads.list", json!({})).await["threads"].clone();
    assert!(threads.as_array().unwrap().is_empty(), "{threads}");
    running.stop().await;
}

#[tokio::test]
async fn work_an_agent_begins_by_itself_is_a_turn_that_can_be_seen() {
    let dirs = Dirs::new();
    let (running, c, thread) = setup(&dirs, json!({"access": "full_access"})).await;
    c.turn(&thread, "hello afterwards").await;
    let mut got = Value::Null;
    for _ in 0..200 {
        got = c.get(&thread).await;
        // The turn is there a moment before the thread says it is running.
        let begun = got["turns"].as_array().unwrap().len() == 2;
        if begun && got["turns"][1]["status"] != "running" && got["thread"]["status"] == "idle" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let turns = got["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2, "{got}");
    assert_eq!(turns[1]["status"], "completed");
    let said: Vec<&Value> = got["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["turn_id"] == turns[1]["id"])
        .map(|i| &i["kind"])
        .collect();
    assert_eq!(said[0]["type"], "notice", "{said:?}");
    assert_eq!(said[1]["text"], "The build has ended.", "{said:?}");
    // The next message is answered as ever.
    c.turn(&thread, "hello").await;
    running.stop().await;
}

#[tokio::test]
async fn news_that_came_as_the_app_closed_is_told_when_it_opens() {
    let dirs = Dirs::new();
    let (running, c, thread) = setup(&dirs, json!({"access": "full_access"})).await;
    team_of_one(&c, &thread, false, 3).await;
    c.turn(&thread, "hello").await;
    running.stop().await;
    {
        let store = pp_store::Store::open(&dirs.data()).await.unwrap();
        let note = "[This message is from the app, not from the person. Your helper has finished.]";
        store.set_told(&thread, &[note.to_owned()]).await.unwrap();
    }
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let mut told = false;
    for _ in 0..200 {
        told = c.get(&thread).await["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|i| {
                i["kind"]["type"] == "notice" && i["kind"]["text"] == "A helper has reported back."
            });
        if told {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(told);
    running.stop().await;
}

#[tokio::test]
async fn versions_can_be_chosen_after_the_app_was_closed_while_one_was_made() {
    let dirs = Dirs::new();
    common::make_repo(&dirs.project());
    let (running, c, thread) = setup(&dirs, json!({"access": "full_access"})).await;
    c.ok("settings.update", json!({"patch": {"resume_work": false}}))
        .await;
    team_of_one(&c, &thread, false, 4).await;
    c.turn(&thread, "hello").await;
    let door = team_door(&dirs, &thread);
    c.send(&thread, "slow").await;
    let args = json!({"brief": "A header.", "directions": ["plain", "slow"]});
    let (failed, said) = team_tool(&door, "variants", args).await;
    assert!(!failed, "{said}");
    let options = |got: &Value| {
        got["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|i| i["kind"]["type"] == "variants")
            .cloned()
            .unwrap()
    };
    let mut item = Value::Null;
    for _ in 0..200 {
        item = options(&c.get(&thread).await);
        if item["kind"]["options"][0]["state"] == "ready" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(item["kind"]["options"][1]["state"], "working", "{item}");
    running.stop().await;

    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    for _ in 0..100 {
        item = options(&c.get(&thread).await);
        if item["kind"]["options"][1]["state"] == "failed" {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(item["kind"]["options"][1]["state"], "failed", "{item}");
    // Two answers at once: one is taken, and what it chose is still there.
    let pick = |n: usize| {
        json!({"thread_id": thread, "item_id": item["id"],
            "answer": {"kind": "pick", "run": item["kind"]["options"][n]["run"]}})
    };
    let (a, b) = tokio::join!(
        c.call("team.variant_answer", pick(0)),
        c.call("team.variant_answer", pick(0))
    );
    assert!(a.is_ok() != b.is_ok(), "{a:?} {b:?}");
    let run = item["kind"]["options"][0]["run"].as_str().unwrap();
    let chosen = c.get(run).await["thread"].clone();
    assert_eq!(chosen["archived"], false);
    running.stop().await;
}
