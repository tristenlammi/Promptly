//! Threads in their own git worktree, with the real `pp-git` and the fake agent, through the
//! socket; and the project's setup command.

mod common;

use std::path::{Path, PathBuf};

use common::*;
use pp_protocol::codes;
use serde_json::{json, Value};

/// The saved-point stores the engine has made (one per workspace).
fn stores(data: &Path) -> usize {
    std::fs::read_dir(data.join("checkpoints"))
        .map(|d| {
            d.filter_map(Result::ok)
                .filter(|e| e.path().is_dir())
                .count()
        })
        .unwrap_or(0)
}

fn workspace(thread: &Value) -> PathBuf {
    PathBuf::from(thread["workspace"]["path"].as_str().unwrap())
}

#[tokio::test]
async fn a_worktree_thread_keeps_its_changes_to_itself() {
    let dirs = Dirs::new();
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    assert_eq!(project["is_git"], true);
    let pid = project["id"].as_str().unwrap();

    let thread = c
        .fake_thread(
            pid,
            json!({"title": "Feature X", "workspace": {"kind": "worktree", "branch": "feature-x"}}),
        )
        .await;
    let id = thread["id"].as_str().unwrap().to_owned();
    assert_eq!(thread["workspace"]["kind"], "worktree");
    assert_eq!(thread["workspace"]["branch"], "feature-x");
    assert_eq!(thread["workspace"]["base_branch"], "main");
    let tree = workspace(&thread);
    assert!(
        tree.join("README.md").is_file(),
        "the worktree has the project's files"
    );
    assert!(
        tree.starts_with(dirs.data()),
        "{tree:?} is under the data folder"
    );
    let branches = git(&dirs.project(), &["branch", "--list", "feature-x"]);
    assert!(branches.contains("feature-x"), "{branches}");

    // A turn's changes land in the worktree, not in the project's folder.
    let turn = c.turn(&id, "write hello.txt").await;
    assert_eq!(turn["status"], "completed");
    assert!(tree.join("hello.txt").is_file());
    assert!(!dirs.project().join("hello.txt").exists());

    let ws = json!({"kind": "thread", "thread_id": id});
    let status = c.ok("git.status", json!({"workspace": ws})).await;
    assert_eq!(status["branch"], "feature-x");
    let files = status["files"].as_array().unwrap();
    assert!(
        files
            .iter()
            .any(|f| f["path"] == "hello.txt" && f["untracked"] == true),
        "{status:#}"
    );
    let project_status = c
        .ok(
            "git.status",
            json!({"workspace": {"kind": "project", "project_id": pid}}),
        )
        .await;
    assert_eq!(
        project_status["files"],
        json!([]),
        "the project's folder is clean"
    );
    let diff = c
        .ok(
            "git.diff",
            json!({"workspace": ws, "against": {"kind": "head"}}),
        )
        .await;
    let changed: Vec<&str> = diff["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["path"].as_str().unwrap())
        .collect();
    assert_eq!(changed, ["hello.txt"], "{diff:#}");

    // Deleting it with its worktree: refused while there is work in no commit.
    let had = stores(&dirs.data());
    assert!(had >= 1);
    let e = c
        .call(
            "threads.delete",
            json!({"thread_id": id, "remove_worktree": true}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::CONFLICT, "{e:?}");
    assert!(e.message.contains("aren't committed"), "{}", e.message);
    assert!(tree.is_dir(), "nothing was removed");

    // With force: the worktree, its branch and its saved points go; the thread too.
    c.ok(
        "threads.delete",
        json!({"thread_id": id, "remove_worktree": true, "force": true}),
    )
    .await;
    assert!(!tree.exists(), "the worktree is gone");
    let branches = git(&dirs.project(), &["branch", "--list", "feature-x"]);
    assert!(branches.trim().is_empty(), "the branch is gone: {branches}");
    assert_eq!(
        stores(&dirs.data()),
        had - 1,
        "its saved points are forgotten"
    );
    assert!(dirs.project().join("README.md").is_file());
    let e = c
        .call("threads.get", json!({"thread_id": id}))
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::NOT_FOUND);
    running.stop().await;
}

#[tokio::test]
async fn a_folder_that_is_not_a_repository_refuses_a_worktree_thread() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();
    let e = c
        .call(
            "threads.create",
            json!({"project_id": pid, "provider_id": "fake", "workspace": {"kind": "worktree"}}),
        )
        .await
        .unwrap_err();
    assert_eq!(e.code, codes::INVALID);
    assert!(
        e.message.contains("isn't a git repository"),
        "{}",
        e.message
    );
    let list = c.ok("threads.list", json!({"project_id": pid})).await;
    assert_eq!(list["threads"], json!([]), "no thread was made");
    running.stop().await;
}

/// A project with a setup command; answers the project id.
async fn project_with_setup(c: &Client, dirs: &Dirs, command: &str) -> String {
    make_repo(&dirs.project());
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap().to_owned();
    c.ok(
        "projects.update",
        json!({"project_id": pid, "setup_command": command}),
    )
    .await;
    pid
}

#[tokio::test]
async fn the_setup_command_runs_in_a_new_worktree_before_the_first_turn() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let pid = project_with_setup(
        &c,
        &dirs,
        "echo hello-from-setup&& echo made> made-by-setup.txt",
    )
    .await;
    let thread = c
        .fake_thread(&pid, json!({"workspace": {"kind": "worktree"}}))
        .await;
    let id = thread["id"].as_str().unwrap().to_owned();
    let tree = workspace(&thread);

    // A message sent at once waits for the setup to end.
    let r = c.send(&id, "write first.txt").await;
    let first_turn = r["turn_id"].as_str().unwrap().to_owned();
    c.turn_ended(&first_turn).await;

    let got = c.get(&id).await;
    let turns = got["turns"].as_array().unwrap();
    assert_eq!(turns.len(), 2, "{got:#}");
    assert_eq!(
        turns[1]["id"],
        first_turn.as_str(),
        "the setup turn came first"
    );
    assert_eq!(turns[0]["status"], "completed");
    let setup: Vec<&Value> = got["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["turn_id"] == turns[0]["id"])
        .collect();
    assert_eq!(setup.len(), 1, "{setup:#?}");
    let cmd = &setup[0]["kind"];
    assert_eq!(cmd["type"], "command");
    assert_eq!(setup[0]["status"], "completed");
    assert_eq!(cmd["exit_code"], 0);
    assert!(
        cmd["output"].as_str().unwrap().contains("hello-from-setup"),
        "{cmd:#}"
    );
    assert!(
        tree.join("made-by-setup.txt").is_file(),
        "it ran in the worktree"
    );
    assert!(!dirs.project().join("made-by-setup.txt").exists());
    assert!(tree.join("first.txt").is_file());

    // A local thread of the same project runs no setup.
    let local = c.fake_thread(&pid, json!({})).await;
    let got = c.get(local["id"].as_str().unwrap()).await;
    assert_eq!(got["turns"], json!([]));
    running.stop().await;
}

#[tokio::test]
async fn a_failing_setup_command_is_shown_and_the_thread_still_works() {
    let dirs = Dirs::new();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let pid = project_with_setup(&c, &dirs, "echo trying&& exit 3").await;
    let thread = c
        .fake_thread(&pid, json!({"workspace": {"kind": "worktree"}}))
        .await;
    let id = thread["id"].as_str().unwrap().to_owned();
    let setup_turn = c
        .event("thread.turn", |d| d["turn"]["status"] == "completed")
        .await["turn"]
        .clone();
    let items = c.items_of(&id, setup_turn["id"].as_str().unwrap()).await;
    assert_eq!(items[0]["status"], "failed");
    assert_eq!(items[0]["kind"]["exit_code"], 3);
    assert!(items[1]["kind"]["text"]
        .as_str()
        .unwrap()
        .contains("setup command failed (exit code 3)"));
    let got = c.get(&id).await;
    assert_eq!(got["thread"]["status"], "idle");
    assert_eq!(c.turn(&id, "hello").await["status"], "completed");
    running.stop().await;
}

/// A project with two worktree threads: one clean, one with a file the agent wrote and
/// nobody committed. Answers (running engine, client, project id, clean, dirty).
async fn two_worktrees(dirs: &Dirs) -> (pp_engine::Running, Client, String, Value, Value) {
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap().to_owned();
    let clean = c
        .fake_thread(
            &pid,
            json!({"title": "Clean", "workspace": {"kind": "worktree", "branch": "clean"}}),
        )
        .await;
    let dirty = c
        .fake_thread(
            &pid,
            json!({"title": "Dirty", "workspace": {"kind": "worktree", "branch": "dirty"}}),
        )
        .await;
    let turn = c
        .turn(dirty["id"].as_str().unwrap(), "write hello.txt")
        .await;
    assert_eq!(turn["status"], "completed");
    (running, c, pid, clean, dirty)
}

#[tokio::test]
async fn removing_a_project_lists_the_worktrees_it_leaves() {
    let dirs = Dirs::new();
    let (running, c, pid, clean, dirty) = two_worktrees(&dirs).await;
    let r = c.ok("projects.remove", json!({"project_id": pid})).await;
    let left = r["worktrees_left"].as_array().unwrap();
    assert_eq!(left.len(), 2, "{r:#}");
    for t in [&clean, &dirty] {
        let entry = left.iter().find(|l| l["thread_id"] == t["id"]).unwrap();
        assert_eq!(entry["reason"], Value::Null);
        assert!(workspace(t).is_dir());
    }
    assert!(dirs.project().join("README.md").is_file());
    running.stop().await;
}

#[tokio::test]
async fn removing_a_project_with_its_worktrees_keeps_uncommitted_work() {
    let dirs = Dirs::new();
    let (running, c, pid, clean, dirty) = two_worktrees(&dirs).await;
    let r = c
        .ok(
            "projects.remove",
            json!({"project_id": pid, "remove_worktrees": true}),
        )
        .await;
    let left = r["worktrees_left"].as_array().unwrap();
    assert_eq!(left.len(), 1, "{r:#}");
    assert_eq!(left[0]["thread_id"], dirty["id"]);
    assert!(left[0]["reason"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(
        workspace(&dirty).join("hello.txt").is_file(),
        "the work stays"
    );
    assert!(!workspace(&clean).exists(), "the clean worktree is removed");
    let branches = git(&dirs.project(), &["branch", "--list", "clean"]);
    assert!(branches.trim().is_empty(), "{branches}");
    assert!(dirs.project().join("README.md").is_file());
    running.stop().await;
}

#[tokio::test]
async fn an_old_archived_threads_worktree_goes_by_itself_only_when_nothing_is_lost() {
    let dirs = Dirs::new();
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    let pid = project["id"].as_str().unwrap();
    let new = |title: &'static str, branch: &'static str| {
        let c = &c;
        async move {
            c.fake_thread(
                pid,
                json!({"title": title, "workspace": {"kind": "worktree", "branch": branch}}),
            )
            .await
        }
    };
    let merged = new("Merged", "merged-work").await;
    let unsaved = new("Unsaved", "unsaved-work").await;
    let open = new("Open", "open-work").await;
    let id = |t: &Value| t["id"].as_str().unwrap().to_owned();

    // One has its work committed and merged, one has a file in no commit, one is not
    // archived.
    std::fs::write(workspace(&merged).join("done.txt"), "done\n").unwrap();
    git(&workspace(&merged), &["add", "done.txt"]);
    git(&workspace(&merged), &["commit", "-q", "-m", "done"]);
    git(&dirs.project(), &["merge", "-q", "merged-work"]);
    std::fs::write(workspace(&unsaved).join("draft.txt"), "draft\n").unwrap();
    for t in [&merged, &unsaved] {
        c.ok(
            "threads.update",
            json!({"thread_id": id(t), "archived": true}),
        )
        .await;
    }

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    let day = 24 * 60 * 60 * 1000;
    // Not old enough yet: nothing goes.
    assert_eq!(running.tidy_worktrees(now + 13 * day).await, 0);
    assert!(workspace(&merged).is_dir());

    // Old enough: only the one with nothing to lose goes, with its branch.
    assert_eq!(running.tidy_worktrees(now + 15 * day).await, 1);
    assert!(!workspace(&merged).exists());
    assert!(workspace(&unsaved).join("draft.txt").is_file());
    assert!(workspace(&open).is_dir());
    assert!(!git(&dirs.project(), &["branch", "--list"]).contains("merged-work"));
    assert!(dirs.project().join("done.txt").is_file());
    // The thread is still there, and works in the project's folder from now on.
    let got = c.get(&id(&merged)).await;
    assert_eq!(got["thread"]["workspace"]["kind"], "local");
    assert_eq!(
        PathBuf::from(got["thread"]["workspace"]["path"].as_str().unwrap()),
        dirs.project()
    );

    // Turned off: nothing goes, however old.
    c.ok(
        "threads.update",
        json!({"thread_id": id(&open), "archived": true}),
    )
    .await;
    c.ok(
        "settings.update",
        json!({"patch": {"worktree_cleanup_days": 0}}),
    )
    .await;
    assert_eq!(running.tidy_worktrees(now + 400 * day).await, 0);
    assert!(workspace(&open).is_dir());
    running.stop().await;
}
