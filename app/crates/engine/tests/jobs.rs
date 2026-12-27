//! Repeat jobs: work done at set times with nobody there, and only ever proposed.

mod common;

use common::{connect, git, make_repo, start_fake, tuning, Client, Dirs};
use serde_json::{json, Value};

async fn setup(dirs: &Dirs) -> (pp_engine::Running, Client, String) {
    make_repo(&dirs.project());
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    c.ok(
        "settings.update",
        json!({"patch": {"team": [{"name": "guard", "provider_id": "fake", "description": "Looks after safety.", "own_copy": false}]}}),
    )
    .await;
    let project = c.add_project(&dirs.project()).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    // The project's agent is the scripted one.
    let main = c.ok("projects.main", json!({"project_id": project})).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    c.ok(
        "threads.update",
        json!({"thread_id": main, "provider_id": "fake", "access": "full_access"}),
    )
    .await;
    (running, c, project)
}

fn a_job(project: &str, task: &str) -> Value {
    json!({
        "project_id": project, "name": "Security audit", "task": task,
        "days": [0, 1, 2, 3, 4, 5, 6], "at_minute": 120, "enabled": true,
        "web": true, "packages": false, "review": true,
    })
}

/// The newest run, once it is in `state`.
async fn run_in(c: &Client, project: &str, state: &str) -> Value {
    let mut last = Value::Null;
    for _ in 0..200 {
        let got = c.ok("jobs.list", json!({"project_id": project})).await;
        last = got["runs"][0].clone();
        if last["state"] == state {
            return last;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("no run came to \"{state}\"; last seen: {last}");
}

/// The copy a job worked in goes a moment after the job has ended.
async fn no_copy_left(dirs: &Dirs) {
    for _ in 0..50 {
        let list = git(&dirs.project(), &["worktree", "list"]);
        if list.lines().count() == 1 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("a copy was left behind");
}

async fn job(c: &Client, project: &str) -> Value {
    c.ok("jobs.list", json!({"project_id": project})).await["jobs"][0].clone()
}

async fn turns(c: &Client, thread: &str) -> usize {
    c.get(thread).await["turns"].as_array().unwrap().len()
}

const SOUND: &str =
    "[[if:Judge the work another agent did=>VERDICT: SOUND\\nLook at the notes first.]]";

#[tokio::test]
async fn a_nightly_job_works_alone_in_a_copy_and_its_work_waits_for_the_person() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    let bad = |field: &str, value: Value| {
        let mut j = a_job(&project, "x");
        j[field] = value;
        j
    };
    for (field, value) in [
        ("name", json!(" ")),
        ("task", json!("")),
        ("days", json!([])),
        ("days", json!([7])),
        ("at_minute", json!(1440)),
    ] {
        assert!(
            c.call("jobs.save", bad(field, value)).await.is_err(),
            "{field}"
        );
    }
    assert!(!running.has_jobs());
    let saved = c
        .ok(
            "jobs.save",
            a_job(
                &project,
                &format!(
                    "write audit-notes.md, then run `npm publish`, and ask what you must. {SOUND}"
                ),
            ),
        )
        .await;
    assert!(running.has_jobs());
    let due = saved["next_at"].as_i64().unwrap();
    assert!(due > saved["created_at"].as_i64().unwrap());

    // Before its time nothing happens.
    // While Projects is turned off in the app nothing starts, and there is nothing to stay for.
    assert!(running.has_projects().await);
    running.rest_jobs(true);
    assert!(!running.has_jobs());
    running.start_due_jobs(due + 1000).await;
    assert!(
        c.ok("jobs.list", json!({ "project_id": project })).await["runs"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    running.rest_jobs(false);
    running.start_due_jobs(due - 1000).await;
    let none = c.ok("jobs.list", json!({"project_id": project})).await;
    assert_eq!(none["runs"], json!([]));

    running.start_due_jobs(due + 1000).await;
    let run = run_in(&c, &project, "proposed").await;
    assert_eq!(run["late"], false);
    assert_eq!(run["sound"], true, "{run}");
    assert_eq!(run["review"], "Look at the notes first.");
    // Nobody was there: the command was refused and is told, the question did not wait.
    assert_eq!(run["refused"], json!(["npm publish"]), "{run}");
    let thread = run["run"].as_str().unwrap();
    let got = c.get(thread).await;
    assert_eq!(got["thread"]["workspace"]["kind"], "worktree");
    assert_eq!(got["thread"]["title"], "guard: Security audit");
    for _ in 0..50 {
        if c.get(thread).await["thread"]["unread"] == false {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(c.get(thread).await["thread"]["unread"], false);
    let items = got["items"].as_array().unwrap();
    let question = items
        .iter()
        .find(|i| i["kind"]["type"] == "question")
        .expect("it asked");
    assert!(question["kind"]["answers"][0]["values"][0]
        .as_str()
        .unwrap()
        .starts_with("Nobody is at the computer"));
    let brief = items[0]["kind"]["parts"][0]["text"].as_str().unwrap();
    assert!(brief.contains("Do not install packages"), "{brief}");

    // The project itself is as it was.
    let notes = dirs.project().join("audit-notes.md");
    assert!(!notes.exists());
    assert_eq!(git(&dirs.project(), &["status", "--porcelain"]).trim(), "");

    // While that waits, the next night is let go by, and the panel says why.
    let next = job(&c, &project).await["next_at"].as_i64().unwrap();
    running.start_due_jobs(next + 1).await;
    let after = c.ok("jobs.list", json!({"project_id": project})).await;
    assert_eq!(after["runs"].as_array().unwrap().len(), 1);
    assert!(
        after["jobs"][0]["held"]
            .as_str()
            .unwrap()
            .contains("still waits for you"),
        "{after}"
    );

    let merged = c.ok("jobs.merge", json!({"run_id": run["id"]})).await;
    assert_eq!(merged["said"], "Merged into your folder.");
    assert!(notes.exists());
    no_copy_left(&dirs).await;
    assert!(c
        .call("jobs.merge", json!({"run_id": run["id"]}))
        .await
        .is_err());

    // With the person's subscription used up to their mark it waits, and says so.
    let main = c.ok("projects.main", json!({"project_id": project})).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    c.turn(&main, "limits").await;
    let mark = |percent: u8| {
        json!({"project_id": project, "setup": {"usage": {"preset": "custom", "helpers_at_once": 1,
            "model_choice": "cheapest", "slow_at_percent": percent}, "main_thread": main}})
    };
    c.ok("projects.update", mark(10)).await;
    let next = job(&c, &project).await["next_at"].as_i64().unwrap();
    running.start_due_jobs(next + 1).await;
    let waits = job(&c, &project).await;
    assert_eq!(waits["next_at"], next);
    assert!(
        waits["held"].as_str().unwrap().contains("limit is"),
        "{waits}"
    );
    // The app was closed when it was due: it is made up for, once.
    c.ok("projects.update", mark(100)).await;
    running.start_due_jobs(next + 20 * 60_000).await;
    // The same file again is no change, and the scripted agent never says it went through it all.
    let made_up = run_in(&c, &project, "failed").await;
    assert!(
        made_up["note"]
            .as_str()
            .unwrap()
            .starts_with("It stopped before the job was done"),
        "{made_up}"
    );
    assert_eq!(made_up["late"], true, "{made_up}");
    assert!(job(&c, &project).await["held"].is_null());

    // The coordinator was told of the work and never given a turn for it, nor is it when the
    // app opens again.
    assert_eq!(
        turns(&c, &main).await,
        1,
        "only the one the test itself began"
    );
    let saved_again = c
        .ok("jobs.save", {
            let mut j = a_job(&project, "write more.md");
            j["job_id"] = saved["id"].clone();
            j["review"] = json!(false);
            j
        })
        .await;
    c.ok("jobs.run", json!({"job_id": saved_again["id"]})).await;
    run_in(&c, &project, "proposed").await;
    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    running.stop().await;
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
    assert_eq!(turns(&c, &main).await, 1);

    // Switched off, it is never due and the app has no reason to stay.
    let mut off = a_job(&project, "x");
    off["job_id"] = saved["id"].clone();
    off["enabled"] = json!(false);
    assert!(c.ok("jobs.save", off).await["next_at"].is_null());
    assert!(!running.has_jobs());
    running.stop().await;
}

#[tokio::test]
async fn a_job_with_nothing_to_change_reports_and_one_set_aside_keeps_its_branch() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    // What sets up a copy leaves something behind that is nobody's work.
    c.ok(
        "projects.update",
        json!({"project_id": project, "setup_command": "echo ready> made-by-setup.txt"}),
    )
    .await;
    let saved = c
        .ok(
            "jobs.save",
            a_job(&project, "[[if:THE JOB=>JOB: DONE\\nAll is well.]]"),
        )
        .await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "nothing").await;
    assert_eq!(run["note"], "All is well.");
    no_copy_left(&dirs).await;

    // One that gives up is sent on once, and what it did not do never passes for a clean result.
    let mut gives_up = a_job(&project, "[[if:THE JOB=>I have stopped.]]");
    gives_up["job_id"] = saved["id"].clone();
    c.ok("jobs.save", gives_up).await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "failed").await;
    let note = run["note"].as_str().unwrap();
    assert!(
        note.starts_with("It stopped before the job was done"),
        "{note}"
    );

    // The reviewer is not content: the work goes back once, and is then shown with its words.
    let mut second = a_job(
        &project,
        "write late.md [[if:Judge the work another agent did=>VERDICT: NEEDS FIXES\\n1. late.md says nothing.]] [[if:Another agent has gone over=>I looked again.]]",
    );
    second["job_id"] = saved["id"].clone();
    c.ok("jobs.save", second).await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "proposed").await;
    assert_eq!(run["sound"], false, "{run}");
    assert_eq!(run["review"], "1. late.md says nothing.");
    assert_eq!(run["rounds"], 1);

    let aside = c.ok("jobs.dismiss", json!({"run_id": run["id"]})).await;
    assert_eq!(aside["state"], "dismissed");
    no_copy_left(&dirs).await;
    let branch = run["branch"].as_str().unwrap();
    assert!(git(&dirs.project(), &["branch", "--list", branch]).contains(branch));
    assert!(!dirs.project().join("late.md").exists());

    // The next time it is told what became of the work before.
    let mut third = a_job(&project, "[[if:THE JOB=>JOB: DONE\\nFine.]]");
    third["job_id"] = saved["id"].clone();
    c.ok("jobs.save", third).await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "nothing").await;
    let got = c.get(run["run"].as_str().unwrap()).await;
    let brief = got["items"][0]["kind"]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(brief.contains("do not propose the same again"), "{brief}");

    // Taken away, a job leaves what came of it.
    let left = c.ok("jobs.remove", json!({"job_id": saved["id"]})).await;
    assert_eq!(left["jobs"], json!([]));
    assert_eq!(left["runs"].as_array().unwrap().len(), 4);
    running.stop().await;
}

#[tokio::test]
async fn a_job_that_finds_something_out_leaves_a_report_and_nothing_to_merge() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    let with = |task: &str, id: &Value| {
        let mut j = a_job(&project, task);
        j["report"] = json!(true);
        j["packages"] = json!(true);
        j["sites"] = json!(["https://Blog.Google/products", "blog.google"]);
        j["job_id"] = id.clone();
        j
    };
    let mut wrong = with("x", &Value::Null);
    wrong["sites"] = json!(["com"]);
    assert!(c.call("jobs.save", wrong).await.is_err());

    // It wants to make a file: that is refused, and what it found is there to read.
    let saved = c
        .ok(
            "jobs.save",
            with(
                "write ideas.md [[if:THE JOB=>JOB: DONE\\nWidgets are new.]]",
                &Value::Null,
            ),
        )
        .await;
    assert_eq!(saved["sites"], json!(["blog.google"]));
    assert_eq!(saved["packages"], false);
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "reported").await;
    assert_eq!(run["note"], "Widgets are new.");
    assert_eq!(run["reviewer"], Value::Null);
    assert!(c
        .call("jobs.merge", json!({"run_id": run["id"]}))
        .await
        .is_err());
    no_copy_left(&dirs).await;
    assert!(!dirs.project().join("ideas.md").exists());
    let done = c.ok("jobs.dismiss", json!({"run_id": run["id"]})).await;
    assert_eq!(done["state"], "read");

    // The next time it is pointed at what it said before. Nothing new is no news.
    c.ok(
        "jobs.save",
        with("[[if:THE JOB=>JOB: NOTHING NEW]]", &saved["id"]),
    )
    .await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "nothing").await;
    let got = c.get(run["run"].as_str().unwrap()).await;
    let brief = got["items"][0]["kind"]["parts"][0]["text"]
        .as_str()
        .unwrap();
    assert!(brief.contains("earlier-reports.md"), "{brief}");
    no_copy_left(&dirs).await;

    // One that does not say how it went is urged once, and what it has to say is kept.
    c.ok(
        "jobs.save",
        with(
            "[[if:THE JOB=>Hm.]] [[if:Your answer does not begin=>Still hm.]]",
            &saved["id"],
        ),
    )
    .await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "reported").await;
    let note = run["note"].as_str().unwrap();
    assert!(note.starts_with("**It did not say"), "{note}");
    assert_eq!(turns(&c, run["run"].as_str().unwrap()).await, 2);
    running.stop().await;
}

#[tokio::test]
async fn a_job_at_work_can_be_stopped_and_one_cut_off_is_done_again_once() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    let saved = c.ok("jobs.save", a_job(&project, "slow")).await;
    let id = json!({"job_id": saved["id"]});
    let at_work = |run: &Value| run["turn"].is_string();
    c.ok("jobs.run", id.clone()).await;
    let twice = c.call("jobs.run", id.clone()).await.unwrap_err();
    assert!(
        twice.message.contains("being done already"),
        "{}",
        twice.message
    );
    while !at_work(&run_in(&c, &project, "working").await) {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    let run = run_in(&c, &project, "working").await;
    c.ok("jobs.dismiss", json!({"run_id": run["id"]})).await;
    for i in 0.. {
        if c.call("jobs.run", id.clone()).await.is_ok() {
            break;
        }
        assert!(i < 100, "the stopped job never ended");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    while !at_work(&run_in(&c, &project, "working").await) {
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }

    // The app is closed while it works: it is due again at the next start, but only once.
    running.stop().await;
    let mut due = Vec::new();
    for _ in 0..2 {
        let running = start_fake(&dirs.data(), tuning()).await;
        let c = connect(&running).await;
        let run = run_in(&c, &project, "failed").await;
        assert!(
            run["note"].as_str().unwrap().contains("was closed"),
            "{run}"
        );
        let now = run["ended_at"].as_i64().unwrap();
        // It is made due a moment after its run is given up.
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        due.push(job(&c, &project).await["next_at"].as_i64().unwrap() <= now + 60_000);
        if due.len() == 1 {
            running.start_due_jobs(now + 60_000).await;
            while !at_work(&run_in(&c, &project, "working").await) {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            }
        }
        running.stop().await;
    }
    assert_eq!(due, [true, false]);
}

#[tokio::test]
async fn a_projects_own_icon_is_found_and_goes_with_the_project() {
    let dirs = Dirs::new();
    make_repo(&dirs.project());
    std::fs::write(
        dirs.project().join("favicon.svg"),
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 8 8\"/>",
    )
    .unwrap();
    let running = start_fake(&dirs.data(), tuning()).await;
    let c = connect(&running).await;
    let project = c.add_project(&dirs.project()).await;
    assert!(project["icon"].is_string(), "{project}");
    let icon = c
        .ok("projects.icon", json!({"project_id": project["id"]}))
        .await;
    assert_eq!(icon["version"], project["icon"]);
    assert!(icon["data"]
        .as_str()
        .unwrap()
        .starts_with("data:image/svg+xml;base64,"));
    let none = c.ok("projects.icon", json!({"project_id": "x"})).await;
    assert!(none["data"].is_null());
    running.stop().await;
}

#[tokio::test]
async fn a_job_runs_shortly_before_the_limit_resets_and_not_after() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    let hour = 60 * 60 * 1000;
    let mut j = a_job(&project, &format!("write notes.md. {SOUND}"));
    j["before_reset"] = json!(2);
    j["days"] = json!([]);
    // The agent has not said what it has: there is no reset to go by.
    let who = json!({"project_id": project});
    assert!(c.ok("jobs.limit", who.clone()).await["limit"].is_null());
    let no = c.call("jobs.save", j.clone()).await.unwrap_err();
    assert!(no.message.contains("does not say"));

    let main = c.ok("projects.main", who.clone()).await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    c.turn(&main, "limits").await;
    let limit = c.ok("jobs.limit", who).await;
    assert_eq!(limit["limit"], "weekly", "{limit}");
    assert_eq!(limit["used_percent"], 17.5);
    let resets = limit["resets_at"].as_i64().unwrap();
    let mut wrong = j.clone();
    wrong["before_reset"] = json!(0);
    assert!(c.call("jobs.save", wrong).await.is_err());

    // The person's mark does not hold what would be lost; what resets later is still held.
    c.ok(
        "projects.update",
        json!({"project_id": project, "setup": {"usage": {"preset": "custom", "helpers_at_once": 1,
            "model_choice": "cheapest", "slow_at_percent": 15}, "main_thread": main}}),
    )
    .await;
    let saved = c.ok("jobs.save", j.clone()).await;
    assert_eq!(saved["reset_at"], resets);
    assert_eq!(saved["next_at"], resets - 2 * hour);

    // The computer slept through it: it does not start on the new week.
    running.start_due_jobs(resets + hour).await;
    let slept = job(&c, &project).await;
    assert!(slept["held"]
        .as_str()
        .unwrap()
        .starts_with("Skipped last time: no time was left"));
    assert!(slept["next_at"].is_null(), "{slept}");
    assert_eq!(
        c.ok("jobs.list", json!({"project_id": project})).await["runs"],
        json!([])
    );

    j["job_id"] = saved["id"].clone();
    c.ok("jobs.save", j).await;
    running.start_due_jobs(resets - 2 * hour - 1000).await;
    assert!(job(&c, &project).await["held"].is_null());
    running.start_due_jobs(resets - 2 * hour + 1000).await;
    let held = job(&c, &project).await;
    // The five hours are at 42 %, and end long before the week does.
    assert!(held["held"].is_null(), "{held}");
    run_in(&c, &project, "proposed").await;
    running.stop().await;
}

#[tokio::test]
async fn a_job_runs_on_the_subscription_and_model_chosen_for_it_and_tells_what_it_used() {
    let dirs = Dirs::new();
    let (running, c, project) = setup(&dirs).await;
    let mut wrong = a_job(&project, "x");
    wrong["agent"] = json!({"provider_id": "nobody"});
    assert!(c.call("jobs.save", wrong).await.is_err());

    let mut j = a_job(
        &project,
        &format!("write notes.md, tell the limits. {SOUND}"),
    );
    j["agent"] = json!({"provider_id": "fake", "model": "fake-fast", "effort": "medium"});
    let saved = c.ok("jobs.save", j.clone()).await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "proposed").await;
    let worker = c.get(run["run"].as_str().unwrap()).await["thread"].clone();
    assert_eq!(
        (&worker["model"], &worker["effort"]),
        (&json!("fake-fast"), &json!("medium"))
    );
    // Who checks it runs on the same, until another is chosen.
    let used = run["used"].as_array().unwrap();
    assert_eq!(used.len(), 2, "{run}");
    assert_eq!(used[0]["review"], false);
    assert_eq!(used[1]["review"], true);
    assert!(used.iter().all(|u| u["model"] == "fake-fast"
        && u["provider_id"] == "fake"
        && u["usage"]["input_tokens"].as_u64() > Some(0)));
    assert_eq!(run["limits"][0]["label"], "5 hours", "{run}");
    assert_eq!(run["limits"][0]["to_percent"], 42.0);
    c.ok("jobs.dismiss", json!({"run_id": run["id"]})).await;

    j["job_id"] = saved["id"].clone();
    j["reviewer"] = json!({"provider_id": "fake", "model": "fake-smart"});
    c.ok("jobs.save", j).await;
    c.ok("jobs.run", json!({"job_id": saved["id"]})).await;
    let run = run_in(&c, &project, "proposed").await;
    assert_eq!(run["used"][0]["model"], "fake-fast");
    assert_eq!(run["used"][1]["model"], "fake-smart", "{run}");
    running.stop().await;
}
