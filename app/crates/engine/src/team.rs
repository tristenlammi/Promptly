//! The team: the tool a thread's agent is given to hand work to helpers run by other agents
//! and models.
//!
//! A helper is the app's own doing, not the leading agent's: handing over a task starts a
//! thread of its own (`Thread::helper`) with the helper's agent in the leader's folder,
//! sends the task as its message, waits for the turn to end and answers with what the
//! helper said last. So a helper can be any agent the person has, its work is on a timeline
//! like any thread's, and it asks before acting exactly as that agent would in a thread.
//!
//! What a helper may do is capped by the leader's thread: it gets the same access level,
//! never more. When the leader's turn ends or is stopped, helpers still working for it are
//! stopped too; so is one whose leader gave up waiting.
//!
//! The tool server is reached like the preview's (`agent_preview`): the thread's own path
//! and the thread's own secret.

use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use pp_protocol::api::projects::{ModelChoice, PlansMode, UsagePolicy};
use pp_protocol::api::team::{merged, Helper, PlanRef, ReviewDepth, ThreadHelper, MAX_TASK_CHARS};
use pp_protocol::api::threads::{
    Thread, ThreadStatus, ThreadUpdated, ThreadWorkspace, WorkspaceKind,
};
use pp_protocol::common::{Access, Effort};
use pp_protocol::timeline::{InputPart, ItemKind, TurnStatus};
use pp_protocol::timeline::{PlanState, PlanStep, MAX_PLAN_STEPS};
use serde_json::{json, Value};

use crate::actor::Cmd;
use crate::core::{ask, Engine};
use crate::util::{clip, new_id, now_ms};

pub const SERVER_NAME: &str = "team";
/// The team's tools that change nothing and start nothing: an agent may use them unasked.
pub const NO_ASK_TOOLS: &[&str] = &["wait", "team", "status"];
/// What a coordinating agent may also do unasked: handing work out and stopping it is its
/// whole job, and each helper still asks the person before what needs a yes. Bringing in what a
/// helper committed is part of that job too.
pub const LEAD_NO_ASK_TOOLS: &[&str] = &[
    "delegate", "stop", "merge", "plan", "review", "variants", "finish",
];
/// The agent's own tools every coordinating agent is denied: its plan is shown with the
/// team's plan tool, and a plan mode of its own would ask the person to approve a plan twice.
/// A question of its own would hold its turn, and with it every helper's news, until the
/// person comes back: it asks with the project's `ask` tool.
pub const LEAD_DENIED: &[&str] = &["EnterPlanMode", "ExitPlanMode", "AskUserQuestion"];
/// What one that may not edit is denied as well: every change goes to a helper.
pub const LEAD_DENIED_EDITS: &[&str] = &["Edit", "Write", "MultiEdit", "NotebookEdit"];
/// What the timeline shows at the start of a turn the app began to tell the agent a
/// helper's news.
pub const WAKE_NOTICE: &str = "A helper has reported back.";
/// The same for the person's answer to a plan.
pub const PLAN_NOTICE: &str = "You answered the plan.";
/// How long a project's check command may take before a merge.
const CHECK_LIMIT: Duration = Duration::from_secs(15 * 60);
/// How many times a helper's work is sent back before the coordinator is told to stop trying.
const ROUNDS: usize = 2;
/// The name of the helper that reads another's work.
pub const REVIEWER: &str = "reviewer";
/// How long the app follows a background helper in one go before looking again.
const WATCH: Duration = Duration::from_secs(10 * 60);
/// How long one tool call waits for a helper before it answers "still working". An agent's
/// program gives up on a tool call that takes long (Claude Code 2.1.332 was seen to after
/// about a minute, and the helper's work was then nearly lost), so a call never waits that
/// long: the leader calls `wait` to go on waiting.
pub const CALL_WAIT: Duration = Duration::from_secs(40);
/// How long the app itself waits for a helper the person handed a task to.
pub const DIRECT_WAIT: Duration = Duration::from_secs(60 * 60);
/// What a "still working" answer starts with (the app's own card for a helper looks for it).
pub const STILL_WORKING: &str = "[still working]";
const POLL: Duration = Duration::from_millis(300);
/// The most of a helper's answer handed back to the leader.
const ANSWER_LIMIT: usize = 60_000;
/// How much of a task is kept on the helper's thread for the list.
const TASK_KEPT: usize = 2_000;

/// The helpers a thread's agent has: the ones for every project and the project's own.
pub async fn team_for(engine: &Engine, thread: &Thread) -> Vec<Helper> {
    let all = match engine.store.settings().await {
        Ok(s) => s.team,
        Err(_) => Vec::new(),
    };
    match engine.store.project(&thread.project_id).await {
        Ok(Some(p)) => merged(&all, &p.team),
        _ => all,
    }
}

/// Is this a thread whose agent may lead a team? A helper does not get helpers of its own,
/// and a side chat is for answering.
/// Whether the thread's agent only coordinates: it has a team to lead and the person has
/// not turned that off. Its helpers then work in the background and report back.
pub async fn led(engine: &Engine, thread: &Thread) -> bool {
    may_lead(thread)
        && engine
            .store
            .settings()
            .await
            .map(|s| s.orchestrate)
            .unwrap_or(true)
        && !team_for(engine, thread).await.is_empty()
}

/// Whether a thread's agent coordinates and may not change files itself: the person turned
/// off its doing small things on its own.
pub async fn hands_off(engine: &Engine, thread: &Thread) -> bool {
    led(engine, thread).await
        && !engine
            .store
            .settings()
            .await
            .map(|s| s.orchestrator_edits)
            .unwrap_or(true)
}

/// Whether the plans of a coordinating agent start by themselves in the thread's project.
pub async fn plans_mode(engine: &Engine, thread: &Thread) -> PlansMode {
    match engine.store.project(&thread.project_id).await {
        Ok(Some(p)) => p.setup.plans,
        _ => PlansMode::FineTune,
    }
}

pub fn may_lead(thread: &Thread) -> bool {
    thread.helper.is_none() && thread.side_of.is_none() && !crate::web_chat::is_chat(thread)
}

/// How to give commands so that the person is not stopped for a yes to each: the app reads a
/// command before it runs, and asks about what it cannot read.
const PLAIN_COMMANDS: &str = "The person is stopped and asked about any command the app cannot read beforehand; plain ones that only look at the project, and the project's check, mostly go through at once. So keep to plain ones, joined with && or a pipe: name each file instead of looping over them, use no $(...) and no shell variables. Change files only with the file tools you have for it. A program given on the command line (node -e, python -c, perl) stops the person every time, however small.";

/// What stands before and after the task in a helper's first message.
const TASK_START: &str = "\nThe task:\n";
const TASK_END: &str = "\n\nDo only this task.";

/// What a helper is told with its first task. `copy` is the branch of its own copy of the
/// project, when it has one.
/// A message that hands its task straight to a helper: `@name` first, then the task, and
/// nothing attached. `None` when it is for the thread's own agent (a file is mentioned the
/// same way, so the name must be a helper's).
pub fn handover(input: &[InputPart], team: &[Helper]) -> Option<(String, String)> {
    let [InputPart::Text { text }] = input else {
        return None;
    };
    let rest = text.trim_start().strip_prefix('@')?;
    let end = rest.find(char::is_whitespace)?;
    let (name, task) = (&rest[..end], rest[end..].trim());
    if task.is_empty() || task.chars().count() > MAX_TASK_CHARS {
        return None;
    }
    team.iter()
        .any(|h| h.name == name)
        .then(|| (name.to_owned(), task.to_owned()))
}

fn brief(helper: &Helper, task: &str, copy: Option<&str>) -> String {
    let mut out = format!(
        "You are \"{}\", a helper. Another AI agent is leading the work on this project and has handed you one task.\n",
        helper.name
    );
    match copy {
        Some(branch) => out.push_str(&format!(
            "You work in a copy of the project that is yours alone: a git worktree on the branch \"{branch}\", made from the leader's last commit \
             (changes the leader has not committed are not in your copy). Other helpers may be working in copies of their own at the same time. \
             When you have changed files, commit your work on this branch before you answer: the leader merges the branch, and work that is not committed is not seen. \
             Stay on this branch: do not switch to another or make a new one.\n"
        )),
        None if helper.name == REVIEWER => out.push_str(
            "You work in the folder of the helper whose work you are to read: its own copy of the project, on its branch.\n",
        ),
        None => out.push_str("You work in the same folder as it does.\n"),
    }
    out.push_str(PLAIN_COMMANDS);
    out.push('\n');
    let instructions = helper.instructions.trim();
    if !instructions.is_empty() {
        out.push_str("\nYour standing instructions:\n");
        out.push_str(instructions);
        out.push('\n');
    }
    out.push_str(TASK_START);
    out.push_str(task.trim());
    out.push_str(TASK_END);
    out.push_str(
        " When you are done, reply with your result: the leading agent sees only your last message, \
         so put everything it needs there (what you found or changed, and anything you could not do).",
    );
    out
}

fn tools(team: &[Helper], led: bool, hands_off: bool) -> Value {
    let all = all_tools(team, led, hands_off);
    let hidden: &[&str] = if led {
        &["wait"]
    } else {
        &["status", "stop", "plan", "review", "variants"]
    };
    Value::Array(
        all.as_array()
            .cloned()
            .unwrap_or_default()
            .into_iter()
            .filter(|t| !hidden.contains(&t["name"].as_str().unwrap_or("")))
            .collect(),
    )
}

fn all_tools(team: &[Helper], led: bool, hands_off: bool) -> Value {
    let how = if led {
        "The helper starts at once and works in the background: this call returns straight away with its run id, not with its answer. Do not wait for it. \
         End your turn by telling the person briefly what you handed out; you are given the helper's answer in a new message as soon as it finishes, and the person can talk to you meanwhile. \
         To give several helpers work at the same time, call this tool several times in one message."
    } else {
        "The call returns the helper's answer when it finishes within about half a minute; for longer work it answers that the helper is still working and names its run, and you then call the wait tool with that run until the answer comes. To give several helpers work at the same time, \
         call this tool several times in one message."
    };
    let roster = if team.is_empty() {
        "The team has no helpers yet: the person adds them in the app's settings, under Team."
            .to_owned()
    } else {
        team.iter()
            .map(|h| {
                let model = h.model.as_deref().unwrap_or("its default model");
                let model = match h.effort {
                    Some(e) => format!("{model}, effort up to {}", effort_word(e)),
                    None => model.to_owned(),
                };
                format!(
                    "- {} ({}, {}): {}{}",
                    h.name,
                    h.provider_id,
                    model,
                    h.description.trim(),
                    if h.own_copy {
                        " [Works in a copy of the project of its own: what it changes reaches your folder only as commits on its branch, which you bring in with the merge tool. It is told to commit; never tell it not to.]"
                    } else {
                        " [Works in your folder: what it changes is there at once.]"
                    }
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    json!([
        {"name": "delegate",
         "description": format!(
            "Hand a task to one of the team's helpers and get its answer back. Each helper is a different AI agent or model the person chose; \
             it works in this project's folder, starts knowing nothing of this conversation, and sees only the task you write, so make the task complete: \
             what to do, which files, what to answer with. {how} The person sees each helper's work and is asked before it does anything that needs a yes.\n\nThe team:\n{roster}"),
         "inputSchema": {"type": "object", "properties": {
            "helper": {"type": "string", "description": "The helper's name, from the team."},
            "title": {"type": "string", "description": "The task in two to five words, such as \"Task list page\" or \"Due dates and saving\". The person tells the helpers at work apart by it, so say what is being made; for a step of a plan, use the step's title."},
            "task": {"type": "string", "description": "Everything the helper needs to do the job."},
            "run": {"type": "string", "description": "Optional. The run id an earlier delegate call returned: the task then goes to that same helper as a follow-up, and it remembers its earlier work. Leave out to start fresh."},
            "effort": {"type": "string", "enum": ["minimal", "low", "medium", "high", "xhigh", "max"], "description": "Optional. How hard the helper should think about this task; lower is cheaper and quicker. Never more than the helper's own limit. Leave out for the helper's own setting."},
            "review": {"type": "string", "enum": ["none", "light", "full"], "description": "How the work is to be read when the helper finishes: say it with every task that changes files. full: work that must not be wrong (security, sign-in and permissions, people's data and changes to a database, money, anything hard to undo). light: ordinary work, read on a cheaper model. none: wording, documents, small visual changes, looking things up. The app then runs the project's check and starts the review by itself, and tells you the outcome. A follow-up keeps what its run had."},
            "step": {"type": "integer", "description": "When this is a step of your plan: its number. The person sees what each step cost by it."}
         }, "required": ["title", "task"]}},
        {"name": "plan", "description": "Show the person your plan for a job before you hand out any of it. Each step is one task for one helper. The call returns at once, and its answer says what comes next: in a project that is set to Hands-off the plan has started, and you hand out its first steps in the same turn; otherwise it waits for the person, and you end your turn. They may then change the steps, the helpers and the order, and start it, ask for another plan, or drop it; you are given their answer in a new message, and hand out nothing of the plan before that.",
         "inputSchema": {"type": "object", "properties": {
            "steps": {"type": "array", "description": "The steps in the order you would start them.", "items": {"type": "object", "properties": {
                "title": {"type": "string", "description": "The step in a few words."},
                "helper": {"type": "string", "description": "The helper's name, from the team."},
                "effort": {"type": "string", "enum": ["minimal", "low", "medium", "high", "xhigh", "max"], "description": "Optional. How hard the helper should think."},
                "after": {"type": "array", "items": {"type": "integer"}, "description": "Optional. The numbers (from 1) of the steps that must be finished before this one starts. Steps with none can run at the same time."},
                "detail": {"type": "string", "description": "Optional. One or two sentences more about the step."}
            }, "required": ["title", "helper"]}},
            "note": {"type": "string", "description": "Optional. A sentence or two for the person about the plan as a whole."}
         }, "required": ["steps"]}},
        {"name": "variants", "description": "Have several versions of one piece of work made side by side, for the person to choose between: use it for anything whose look or feel is a matter of taste (a new screen, a layout, a visual change) unless the person has said exactly what they want. Each version is made by a helper in a copy of the project of its own, which takes real pictures of it; the person sees the versions with their pictures and picks one, asks for a mix, or drops them. The call returns at once: end your turn after it. You are told when all are ready and again when the person has chosen; merge nothing before that.",
         "inputSchema": {"type": "object", "properties": {
            "brief": {"type": "string", "description": "What to make, complete enough to stand on its own: what it is for, where it goes in the app, which files, what must stay as it is. The same for every version."},
            "count": {"type": "integer", "description": "How many versions, 2 to 4. Leave out for 2; more only when the person asks for more. Each needs a helper working at once."},
            "directions": {"type": "array", "items": {"type": "string"}, "description": "Optional. One direction for each version, when you want them to differ in ways you choose (\"dense table\", \"cards with pictures\"). Leave out to let each helper take its own."},
            "helpers": {"type": "array", "items": {"type": "string"}, "description": "Optional. The helper for each version, by name. Leave out to use the team's helpers in turn."},
            "step": {"type": "integer", "description": "When this is a step of your plan: its number."}
         }, "required": ["brief"]}},
        {"name": "review", "description": "Have a helper's finished work checked before you merge it, when it was handed out without a review: work handed out with one is reviewed by the app itself, so do not ask for it again. A reviewer reads what the helper changed in its copy and reports back like a helper does: sound, or a list of faults. The call returns at once; you are given the review in a new message. Send faults back to the same helper (delegate with its run); do not fix them yourself.",
         "inputSchema": {"type": "object", "properties": {"run": {"type": "string", "description": "The run id of the helper whose work to review."}, "depth": {"type": "string", "enum": ["light", "full"], "description": "full: on your own model, for work that must not be wrong. light: on a cheaper model, for ordinary work. Leave out for full."}}, "required": ["run"]}},
        {"name": "finish", "description": "Show the person that a job is done: a card with what was done, step by step, what nobody has tried yet, and buttons to try the app and to push the work. Call it once, when the last step of a plan is merged and you have seen the whole app work, or after a single piece of work that the person can try. Not after small talk, a question answered, or while work is still under way.",
         "inputSchema": {"type": "object", "properties": {
            "summary": {"type": "string", "description": "What the person has now that they did not have before, in one to three plain sentences, as you would tell somebody who does not read code."},
            "not_tried": {"type": "array", "items": {"type": "string"}, "description": "What has not been tried for real, each in a few plain words (\"importing a very large file\", \"on an iPhone\"). Leave out when there is nothing."},
            "left_out": {"type": "boolean", "description": "True when steps of the plan were left out on purpose; say why in the summary."}
         }, "required": ["summary"]}},
        {"name": "wait", "description": "Go on waiting for a helper that was still working when delegate (or an earlier wait) answered. Returns the helper's answer when it has finished, or says it is still working, in which case call it again. A helper that is waiting for the person's yes stays that way until they answer in the app.",
         "inputSchema": {"type": "object", "properties": {"run": {"type": "string", "description": "The run id from the still-working answer."}}, "required": ["run"]}},
        {"name": "status", "description": "What each of your helpers' runs is doing now: still working, waiting for the person's yes, finished, failed or stopped, with its run id and task. Use it when the person asks how things are going.",
         "inputSchema": {"type": "object", "properties": {}}},
        {"name": "stop", "description": "Stop a helper that is still working (the person changed their mind, or the task is no longer needed). What it already changed stays.",
         "inputSchema": {"type": "object", "properties": {"run": {"type": "string", "description": "The run id of the helper to stop."}}, "required": ["run"]}},
        {"name": "merge", "description": format!("Bring a helper's work into your folder. A helper that worked in a copy of the project of its own committed its work on a branch of its own; this merges that branch into what you have checked out, and tells you what happened: merged, nothing to merge, or which files have conflicts. {} Only what the helper committed is brought in.",
            if hands_off {
                "With conflicts nothing is merged and your folder is left as it was: you are told which files, and you send the work back to the same helper to take your branch into its own and settle them there, then merge again."
            } else if led {
                "With conflicts the merge is left open. A conflict of a few lines you may settle yourself: in each file named, keep what is right between the <<<<<<< and >>>>>>> markers and remove them, then run git add on the files and git commit --no-edit. For anything larger, call this tool again with abort: true to put your folder back as it was, and send the work back to the same helper to take your branch into its own and settle it there."
            } else {
                "With conflicts the merge is left open: open each file named, settle the parts between the <<<<<<< and >>>>>>> markers, then run git add on them and git commit --no-edit; or call this tool again with abort: true to put your folder back as it was."
            }),
         "inputSchema": {"type": "object", "properties": {
            "run": {"type": "string", "description": "The run id of the helper whose work to bring in."},
            "abort": {"type": "boolean", "description": "Give up the merge that is open in your folder instead of starting one."},
            "unchecked": {"type": "boolean", "description": "Merge without running the project's check command first. Only when the person said so."}
         }, "required": ["run"]}},
        {"name": "team", "description": "List the team's helpers (their names, the agent and model each runs on, what each is good for), the person's limits for this project, and how much of each subscription is used right now. Call it before you plan or hand out work.",
         "inputSchema": {"type": "object", "properties": {}}},
    ])
}

fn text_arg(args: &Value, key: &str) -> Option<String> {
    args.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Stops a helper whose leader stopped waiting for it (the tool call was dropped).
struct StopIfDropped {
    engine: Arc<Engine>,
    thread_id: String,
    armed: bool,
}

impl Drop for StopIfDropped {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        let (engine, id) = (self.engine.clone(), self.thread_id.clone());
        tokio::spawn(async move { stop_run(&engine, &id).await });
    }
}

pub(crate) async fn stop_run(engine: &Engine, thread_id: &str) {
    if let Some(tx) = engine.existing_actor(thread_id) {
        let _ = ask(&tx, |reply| Cmd::Interrupt { reply }).await;
    }
}

/// Stop every helper still working for a thread: its turn ended, so nobody waits for them.
pub async fn stop_runs_of(engine: &Engine, parent_id: &str) {
    let Ok(runs) = engine.store.helper_threads(parent_id).await else {
        return;
    };
    for run in runs {
        if matches!(run.status, ThreadStatus::Running | ThreadStatus::NeedsYou) {
            stop_run(engine, &run.id).await;
        }
    }
}

/// Take away the copies of the project that helpers of a thread no longer need: one that no
/// run is working in, with nothing uncommitted and nothing on its branch that is not also on
/// another (its work was merged, or it made none). Anything else is left exactly as it is.
/// The runs are then set to work in their leader's folder, where the work now is, so a
/// follow-up still has a place to work.
pub async fn tidy_copies(engine: &Engine, parent_id: &str) {
    // No run is started in a copy while it is looked at and taken away.
    let _held = engine.team_lock(parent_id).await;
    let Ok(Some(parent)) = engine.store.thread(parent_id).await else {
        return;
    };
    let Ok(runs) = engine.store.helper_threads(parent_id).await else {
        return;
    };
    let repo = std::path::Path::new(&parent.workspace.path);
    let mut seen = std::collections::HashSet::new();
    for run in runs {
        if run.workspace.kind != WorkspaceKind::Worktree
            || run.workspace.path == parent.workspace.path
            || !seen.insert(run.workspace.path.clone())
        {
            continue;
        }
        let of = |t: &Thread| t.helper.as_ref().is_some_and(|h| h.of == parent.id);
        crate::copies::retire(engine, repo, &run, &parent.workspace, of).await;
    }
}

/// A copy of the project for one helper's run: a git worktree on a new branch, made from
/// where the leader's folder stands (its last commit).
async fn own_copy(
    engine: &Arc<Engine>,
    parent: &Thread,
    run_id: &str,
    title: &str,
) -> Result<ThreadWorkspace, String> {
    let repo = std::path::PathBuf::from(&parent.workspace.path);
    if !pp_git::is_repo(&repo).await {
        return Err(
            "This helper is set to work in a copy of the project of its own, which needs the project to be a git repository, and it is not one. \
             Tell the person: they can make the folder a repository, or turn that setting off for the helper under Team."
                .into(),
        );
    }
    let path = engine
        .data_dir
        .join("worktrees")
        .join(&parent.project_id)
        .join(run_id);
    let branch = pp_git::free_branch_name(&repo, title).await;
    let base = pp_git::current_branch(&repo).await;
    pp_git::worktree_add(&repo, &path, &branch, None)
        .await
        .map_err(|e| {
            format!(
                "A copy of the project could not be made for the helper: {}",
                e.message
            )
        })?;
    Ok(ThreadWorkspace {
        kind: WorkspaceKind::Worktree,
        path: crate::util::plain_path(&path).display().to_string(),
        branch: Some(branch),
        base_branch: base,
    })
}

/// The helper's thread for a task: a new one, or the one of an earlier run.
async fn run_thread(
    engine: &Arc<Engine>,
    parent: &Thread,
    helper: Option<&str>,
    run: Option<&str>,
    task: &str,
    effort: Option<Effort>,
    policy: &UsagePolicy,
    // A helper that is not of the team, and the folder it works in (a reviewer).
    given: Option<(Helper, ThreadWorkspace)>,
    // The task in a few words, for the person: two runs of one helper are told apart by it.
    label: Option<&str>,
) -> Result<(Thread, String), String> {
    if let Some(run) = run {
        let thread = engine
            .store
            .thread(run)
            .await
            .ok()
            .flatten()
            .filter(|t| t.helper.as_ref().is_some_and(|h| h.of == parent.id))
            .ok_or_else(|| format!("There is no run \"{run}\" of a helper of yours. Leave \"run\" out to start a new one."))?;
        if matches!(
            thread.status,
            ThreadStatus::Running | ThreadStatus::NeedsYou
        ) {
            return Err(
                "That helper is still working on its last task. Wait for that call to return."
                    .into(),
            );
        }
        if thread.helper.as_ref().is_some_and(|h| h.in_review) {
            return Err("That helper's finished work is being checked and read right now, in its own copy: you are told the outcome soon, and can hand it a follow-up then. To give it something else at once, stop the review first (the stop tool with this run).".into());
        }
        hold(engine, &thread.provider_id, thread.model.as_deref(), policy)?;
        // What it does now has not been brought in yet.
        let thread = mark_merged(engine, thread, None).await;
        return Ok((thread, task.trim().to_owned()));
    }
    let team = match &given {
        Some((helper, _)) => vec![helper.clone()],
        None => team_for(engine, parent).await,
    };
    let names = || {
        if team.is_empty() {
            "The team has no helpers yet. Tell the person they can add helpers in the app's settings, under Team.".to_owned()
        } else {
            format!(
                "The team's helpers are: {}.",
                team.iter()
                    .map(|h| h.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        }
    };
    let name =
        helper.ok_or_else(|| format!("Say which helper: \"helper\" is missing. {}", names()))?;
    let helper = team
        .iter()
        .find(|h| h.name == name)
        .ok_or_else(|| format!("There is no helper called \"{name}\". {}", names()))?;
    let provider = engine.providers.get(&helper.provider_id).ok_or_else(|| {
        format!(
            "The helper \"{name}\" is set to run on \"{}\", which this app does not know. Tell the person to change it in settings, under Team.",
            helper.provider_id
        )
    })?;
    let info = provider.probe().await;
    if !info.installed {
        return Err(format!(
            "The helper \"{name}\" runs on {}, which is not installed on this computer. Tell the person; meanwhile use another helper or do the task yourself.",
            info.name
        ));
    }
    hold(engine, &helper.provider_id, helper.model.as_deref(), policy)?;
    let id = new_id();
    let label = label
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty());
    let title = format!("{name}: {}", clip(label.as_deref().unwrap_or(task), 60));
    let workspace = match given.as_ref() {
        // One that only looks works where it is put; one that changes things gets a copy.
        Some((_, folder)) if !helper.own_copy => folder.clone(),
        _ if helper.own_copy => own_copy(engine, parent, &id, &title).await?,
        _ => parent.workspace.clone(),
    };
    let copy = (workspace.kind == WorkspaceKind::Worktree && helper.own_copy)
        .then(|| workspace.branch.clone())
        .flatten();
    let now = now_ms();
    let thread = Thread {
        id,
        project_id: parent.project_id.clone(),
        title,
        status: ThreadStatus::Idle,
        provider_id: helper.provider_id.clone(),
        model: helper.model.clone(),
        effort: capped(effort, helper.effort),
        mode: pp_protocol::Mode::Build,
        // Never more than its leader may do; a reviewer only looks.
        access: if given.is_some() && !helper.own_copy {
            pp_protocol::Access::Supervised
        } else {
            parent.access
        },
        workspace,
        created_at: now,
        updated_at: now,
        archived: false,
        unread: false,
        usage: None,
        preview: None,
        side_of: None,
        waits_for: None,
        goal: None,
        helper: Some(ThreadHelper {
            of: parent.id.clone(),
            name: name.to_owned(),
            task: clip(task, TASK_KEPT),
            merged_at: None,
            review: ReviewDepth::None,
            reviews: None,
            in_review: false,
            plan: None,
        }),
    };
    if let Err(e) = engine.store.insert_thread(&thread).await {
        // A copy made for a run that could not be kept is nobody's: take it back.
        if copy.is_some() {
            let _ = pp_git::worktree_remove(
                std::path::Path::new(&parent.workspace.path),
                std::path::Path::new(&thread.workspace.path),
                thread.workspace.branch.as_deref(),
                true,
            )
            .await;
        }
        return Err(format!("The helper's run could not be started: {e}"));
    }
    engine.events.emit::<ThreadUpdated>(&thread);
    let mut message = brief(helper, task, copy.as_deref());
    // Where things are in the project, so the helper does not read its way in from nothing.
    let caps = info.capabilities;
    message.push_str(
        &crate::map::for_brief(engine, &thread, caps.agent_preview || caps.team_lead).await,
    );
    Ok((thread, message))
}

/// Hand a task to a helper and wait for its answer.
pub async fn delegate(
    engine: &Arc<Engine>,
    parent_id: &str,
    args: &Value,
    wait: Duration,
) -> Result<String, String> {
    delegate_as(engine, parent_id, args, wait, false).await
}

/// [`delegate`]; with `background` the call answers as soon as the helper has started, and
/// the thread's agent is told the answer when it comes ([`Cmd::HelperNews`]).
pub async fn delegate_as(
    engine: &Arc<Engine>,
    parent_id: &str,
    args: &Value,
    wait: Duration,
    background: bool,
) -> Result<String, String> {
    let parent = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    if !may_lead(&parent) {
        return Err("A helper cannot hand work on to other helpers.".into());
    }
    let task =
        text_arg(args, "task").ok_or("Say what the helper should do: \"task\" is missing.")?;
    if task.chars().count() > MAX_TASK_CHARS {
        return Err(format!("That task is too long (at most {MAX_TASK_CHARS} characters). Point the helper at files instead of pasting them."));
    }
    let (helper, run) = (text_arg(args, "helper"), text_arg(args, "run"));
    let effort = match text_arg(args, "effort") {
        Some(word) => Some(effort_named(&word).ok_or_else(|| {
            format!("There is no effort \"{word}\": use minimal, low, medium, high, xhigh or max.")
        })?),
        None => None,
    };
    let depth = depth_arg(args, "review")?;
    let (policy, _) = policy_of(engine, &parent).await;
    // An agent may hand out several tasks at the same moment: each sees the ones before it.
    let held = engine.team_lock(&parent.id).await;
    crate::plan_limit::hold(engine, &parent).await?;
    room(engine, &parent, &policy).await?;
    let plan = step_arg(engine, &parent, args).await?;
    let (thread, message) = run_thread(
        engine,
        &parent,
        helper.as_deref(),
        run.as_deref(),
        &task,
        effort,
        &policy,
        None,
        text_arg(args, "title").as_deref(),
    )
    .await?;
    let thread = set_on_run(engine, thread, move |h| {
        if let Some(depth) = depth {
            h.review = depth;
        }
        if plan.is_some() {
            h.plan = plan;
        }
    })
    .await;
    start_run(engine, parent, thread, message, wait, background, held).await
}

/// What a helper's run is on, in a few words: its title without the helper's name.
fn work_of(run: &Thread) -> &str {
    let name = run.helper.as_ref().map_or("", |h| h.name.as_str());
    run.title
        .strip_prefix(name)
        .and_then(|t| t.strip_prefix(": "))
        .unwrap_or(&run.title)
}

/// Everything a run was asked to do, whole: its task, and what it was told after it. The run
/// itself keeps only the start of its task, for the lists; its messages have all of it.
async fn asked_of(engine: &Engine, run: &Thread) -> String {
    let short = || run.helper.as_ref().map_or("", |h| h.task.as_str());
    let said: Vec<String> = engine
        .store
        .items(&run.id)
        .await
        .unwrap_or_default()
        .into_iter()
        .filter(|i| i.parent_id.is_none())
        .filter_map(|i| match i.kind {
            ItemKind::UserMessage { parts, .. } => Some(crate::util::text_of(&parts)),
            _ => None,
        })
        .collect();
    let Some((first, later)) = said.split_first() else {
        return short().to_owned();
    };
    let mut out = task_in(first).unwrap_or_else(short).to_owned();
    for (i, more) in later.iter().enumerate() {
        out.push_str(&format!(
            "\n\nWhat it was told after that ({}):\n{}",
            i + 1,
            more.trim()
        ));
    }
    out
}

/// The task in a helper's first message, as [`brief`] wrote it.
fn task_in(message: &str) -> Option<&str> {
    let from = message.find(TASK_START)? + TASK_START.len();
    let to = message.rfind(TASK_END)?;
    message.get(from..to).map(str::trim)
}

/// Give a run its message and answer as [`delegate_as`] does. `held` is the team's lock, kept
/// until the run is at work.
async fn start_run(
    engine: &Arc<Engine>,
    parent: Thread,
    thread: Thread,
    message: String,
    wait: Duration,
    background: bool,
    held: tokio::sync::OwnedMutexGuard<()>,
) -> Result<String, String> {
    let name = thread
        .helper
        .as_ref()
        .map(|h| h.name.clone())
        .unwrap_or_default();

    let tx = engine.actor(&thread.id).map_err(|e| e.message.clone())?;
    let turn_id = new_id();
    let started = {
        let turn_id = turn_id.clone();
        ask(&tx, move |reply| Cmd::Start {
            turn_id,
            input: vec![InputPart::Text { text: message }],
            steer: false,
            reply,
        })
        .await
    };
    match started {
        Ok(Ok(_)) => {}
        Ok(Err(e)) | Err(e) => {
            return Err(format!(
                "The helper \"{name}\" could not be started: {}",
                e.message
            ))
        }
    }
    drop(held);

    if background {
        report_back(engine.clone(), parent, thread.clone(), turn_id);
        return Ok(format!(
            "{STILL_WORKING} The helper \"{name}\" has started on the task and works in the background. Its run is \"{}\". Do not wait for it and do not assume what it will find or change: \
             tell the person briefly what you handed out and end your turn. You are given its answer in a new message as soon as it finishes.",
            thread.id
        ));
    }
    await_run(engine, &parent, &thread, &turn_id, wait).await
}

/// Follow a helper that works in the background to the end of its turn, then give its
/// leader the news.
fn report_back(engine: Arc<Engine>, parent: Thread, thread: Thread, turn_id: String) {
    tokio::spawn(async move {
        let name = thread
            .helper
            .as_ref()
            .map(|h| h.name.clone())
            .unwrap_or_default();
        let on = work_of(&thread);
        let result = loop {
            match await_run(&engine, &parent, &thread, &turn_id, WATCH).await {
                Ok(text) if text.starts_with(STILL_WORKING) => continue,
                other => break other,
            }
        };
        // What the helper used is in the counters before the plan is weighed.
        crate::limits::ask(&engine, &thread.provider_id, crate::limits::AFTER_WORK).await;
        crate::plan_limit::look(&engine, &parent, true).await;
        if let (Ok(answer), Some(depth)) = (&result, wants_review(&engine, &parent, &thread).await)
        {
            // Told at once, but not woken: it hears both together, and the person may ask
            // about the work before the review is in.
            let thread = set_on_run(&engine, thread.clone(), |h| h.in_review = true).await;
            tell(&engine, &parent, Cmd::Tell {
                note: format!(
                    "[This message is from the app, not from the person. Your helper \"{name}\" has finished the task you handed it ({on}).\nIts answer:\n{answer}\n\n\
                     The app is having this work checked and read, as you asked with the task. You are told the outcome in a message of its own: do not merge it or ask for a review before that.]"
                ),
            })
            .await;
            let outcome = read_over(&engine, &parent, &thread, depth).await;
            set_on_run(&engine, thread.clone(), |h| h.in_review = false).await;
            crate::plan_limit::look(&engine, &parent, true).await;
            let note = format!(
                "[This message is from the app, not from the person. The work of your helper \"{name}\" ({on}; run \"{}\") has been checked and read.\n{outcome}\n\n\
                 If other helpers are still working, you will hear from each of them the same way. Tell the person where things stand.]",
                thread.id
            );
            tell(
                &engine,
                &parent,
                Cmd::HelperNews {
                    note,
                    notice: WAKE_NOTICE.to_owned(),
                },
            )
            .await;
            return;
        }
        let note = match result {
            Ok(answer) => format!(
                "[This message is from the app, not from the person. Your helper \"{name}\" has finished the task you handed it ({on}).\nIts answer:\n{answer}\n\n\
                 Decide what is next: check the work if it matters, bring it in if it is in a copy of its own, hand out what follows, and tell the person where things stand. If other helpers are still working, you will hear from each of them the same way.]"
            ),
            Err(why) => format!(
                "[This message is from the app, not from the person. Your helper \"{name}\" did not finish the task you handed it ({on}; run \"{}\"). {why}\n\n\
                 Decide what is next (hand it out again, to this or another helper, or ask the person), and tell the person.]",
                thread.id
            ),
        };
        tell(
            &engine,
            &parent,
            Cmd::HelperNews {
                note,
                notice: WAKE_NOTICE.to_owned(),
            },
        )
        .await;
    });
}

/// Give a leader its news, unless its thread was deleted meanwhile.
async fn tell(engine: &Arc<Engine>, parent: &Thread, news: Cmd) {
    if !matches!(engine.store.thread(&parent.id).await, Ok(Some(_))) {
        return;
    }
    match engine.actor(&parent.id) {
        Ok(tx) => {
            if tx.send(news).await.is_err() {
                tracing::warn!("thread {}: a helper's news was not delivered", parent.id);
            }
        }
        Err(e) => tracing::debug!("a helper's news was not delivered: {}", e.message),
    }
}

/// Change what is kept of a run, and tell the windows.
pub(crate) async fn set_on_run<F>(engine: &Engine, thread: Thread, change: F) -> Thread
where
    F: FnOnce(&mut ThreadHelper) + Send + 'static,
{
    let was = thread.helper.clone();
    let done = engine
        .store
        .update_thread(&thread.id, move |t| {
            if let Some(h) = &mut t.helper {
                change(h);
            }
        })
        .await;
    match done {
        Ok(Some(now)) => {
            if now.helper != was {
                engine.events.emit::<ThreadUpdated>(&now);
            }
            now
        }
        _ => thread,
    }
}

/// The run a reviewer's run reads. One from before that was kept says so in its task.
pub(crate) fn reviewed_by(helper: &ThreadHelper) -> Option<String> {
    if helper.reviews.is_some() || helper.name != REVIEWER {
        return helper.reviews.clone();
    }
    let (_, rest) = helper.task.split_once("(its run is \"")?;
    rest.split_once('"').map(|(run, _)| run.to_owned())
}

fn depth_arg(args: &Value, key: &str) -> Result<Option<ReviewDepth>, String> {
    Ok(match text_arg(args, key).as_deref() {
        None => None,
        Some("none") => Some(ReviewDepth::None),
        Some("light") => Some(ReviewDepth::Light),
        Some("full") => Some(ReviewDepth::Full),
        Some(other) => {
            return Err(format!(
                "There is no review \"{other}\": use none, light or full."
            ))
        }
    })
}

/// The step of the plan that is under way which a task is said to be for.
pub(crate) async fn step_arg(
    engine: &Engine,
    parent: &Thread,
    args: &Value,
) -> Result<Option<PlanRef>, String> {
    let Some(step) = args.get("step").and_then(Value::as_u64) else {
        return Ok(None);
    };
    let Some((item, steps)) = crate::plan_limit::under_way(engine, &parent.id).await else {
        // A plan that is not shown is not worth refusing work over.
        return Ok(None);
    };
    if step == 0 || step > steps.len() as u64 {
        return Err(format!(
            "The plan has no step {step}: its steps are numbered 1 to {}.",
            steps.len()
        ));
    }
    Ok(Some(PlanRef {
        item_id: item.id,
        step: step as u32,
    }))
}

/// How the app is to have a run's finished work read, when it is: its leader said so with
/// the task, and there is something on its branch to read.
async fn wants_review(engine: &Engine, parent: &Thread, thread: &Thread) -> Option<ReviewDepth> {
    let depth = thread.helper.as_ref()?.review;
    if depth == ReviewDepth::None
        || thread.workspace.path == parent.workspace.path
        || !led(engine, parent).await
    {
        return None;
    }
    let branch = work_branch(thread).await?;
    let new = pp_git::unmerged(std::path::Path::new(&parent.workspace.path), &branch).await;
    new.is_ok_and(|n| n > 0).then_some(depth)
}

/// Run the project's check on a run's work, unless this very work has passed it already.
/// `clean`: nothing in its copy is uncommitted.
async fn check_work(
    engine: &Engine,
    thread: &Thread,
    command: &str,
    clean: bool,
) -> Result<(), String> {
    let copy = std::path::Path::new(&thread.workspace.path);
    let at = match clean {
        true => pp_git::head(copy).await,
        false => None,
    };
    let this = at.map(|head| (head, command.to_owned()));
    if let Some(this) = &this {
        let known = engine.checked.lock().unwrap_or_else(|p| p.into_inner());
        if known.get(&thread.id) == Some(this) {
            return Ok(());
        }
    }
    run_check(command, copy).await?;
    if let Some(this) = this {
        let mut known = engine.checked.lock().unwrap_or_else(|p| p.into_inner());
        known.insert(thread.id.clone(), this);
    }
    Ok(())
}

/// What to do with work that failed: back to its helper, until it has been back often enough.
async fn send_back(engine: &Engine, thread: &Thread) -> String {
    let rounds = engine
        .store
        .turns(&thread.id)
        .await
        .map(|t| t.len().saturating_sub(1))
        .unwrap_or(0);
    if rounds >= ROUNDS {
        format!("This work has been sent back {rounds} times already: do not send it back again. Hand the task to a stronger helper, or tell the person and ask what they want.")
    } else {
        format!("Send it back to the same helper: delegate with run \"{}\" and say exactly what failed. Do not fix it yourself.", thread.id)
    }
}

/// Check a helper's finished work and have it read. Answers what its leader is told.
async fn read_over(
    engine: &Arc<Engine>,
    parent: &Thread,
    thread: &Thread,
    depth: ReviewDepth,
) -> String {
    let (_, check) = policy_of(engine, parent).await;
    let mut out = String::new();
    if let Some(command) = check {
        // A project's tests can take the whole computer: one at a time.
        let _one = engine.checking.lock().await;
        let clean = pp_git::uncommitted(std::path::Path::new(&thread.workspace.path)).await;
        if let Err(why) = check_work(engine, thread, &command, clean.is_ok_and(|n| n == 0)).await {
            return format!(
                "The project's check ({command}) failed on it, so no review was started.\n{why}\n\n{}",
                send_back(engine, thread).await
            );
        }
        out.push_str(&format!("The project's check ({command}) passed on it.\n"));
    }
    let (review, turn) = match start_review(engine, parent, &thread.id, depth).await {
        Ok(started) => started,
        Err(why) => {
            out.push_str(&format!(
                "No review could be started: {why}\nLook at the difference yourself before you merge it."
            ));
            return out;
        }
    };
    let said = loop {
        match await_run(engine, parent, &review, &turn, WATCH).await {
            Ok(text) if text.starts_with(STILL_WORKING) => continue,
            other => break other,
        }
    };
    match said {
        Ok(answer) => {
            let answer = answer.split("\n[run \"").next().unwrap_or(&answer).trim();
            let sound = answer
                .lines()
                .find(|l| l.contains("VERDICT"))
                .is_some_and(|l| l.contains("SOUND"));
            out.push_str(&format!("The review:\n{answer}\n\n"));
            out.push_str(&if sound {
                format!("Merge it now (the merge tool with run \"{}\"); do not read through it again yourself. Then hand out what waited for it.", thread.id)
            } else {
                send_back(engine, thread).await
            });
        }
        Err(why) => out.push_str(&format!(
            "The review did not finish: {why}\nAsk for it again with the review tool, or look at the difference yourself."
        )),
    }
    out
}

/// What each of a thread's helper runs is doing now.
pub async fn status_of(engine: &Engine, parent_id: &str) -> Result<String, String> {
    let runs = engine
        .store
        .helper_threads(parent_id)
        .await
        .map_err(|e| format!("The helpers' runs could not be read: {e}"))?;
    if runs.is_empty() {
        return Ok("No helper has been given a task in this thread yet.".into());
    }
    let mut lines = Vec::new();
    for run in runs {
        let Some(helper) = run.helper.as_ref() else {
            continue;
        };
        let state = match run.status {
            ThreadStatus::Running => "still working",
            ThreadStatus::NeedsYou => "waiting for the person to say yes to something",
            ThreadStatus::Failed => "failed",
            _ => match engine.store.turns(&run.id).await {
                Ok(turns) => match turns.last().map(|t| t.status) {
                    Some(TurnStatus::Completed) => "finished",
                    Some(TurnStatus::Interrupted) => "stopped before it finished",
                    Some(TurnStatus::Failed) => "failed",
                    _ => "not started",
                },
                Err(_) => "unknown",
            },
        };
        let state = match helper.in_review {
            true => "finished; the app is having its work checked and read",
            false => state,
        };
        lines.push(format!(
            "- {}, on {} (run \"{}\"): {state}. Task: {}",
            helper.name,
            work_of(&run),
            run.id,
            clip(&helper.task, 200)
        ));
    }
    Ok(lines.join("\n"))
}

/// Stop a helper of this thread that is still working.
pub async fn stop_one(engine: &Engine, parent_id: &str, args: &Value) -> Result<String, String> {
    let run = text_arg(args, "run").ok_or("Say which run to stop: \"run\" is missing.")?;
    let thread = engine
        .store
        .thread(&run)
        .await
        .ok()
        .flatten()
        .filter(|t| t.helper.as_ref().is_some_and(|h| h.of == parent_id))
        .ok_or_else(|| format!("There is no run \"{run}\" of a helper of yours."))?;
    if !matches!(
        thread.status,
        ThreadStatus::Running | ThreadStatus::NeedsYou
    ) {
        if thread.helper.as_ref().is_some_and(|h| h.in_review) {
            let runs = engine.store.helper_threads(parent_id).await;
            let reader = runs.unwrap_or_default().into_iter().find(|t| {
                crate::copies::working(t)
                    && t.helper
                        .as_ref()
                        .is_some_and(|h| h.reviews.as_ref() == Some(&thread.id))
            });
            return Ok(match reader {
                Some(reader) => {
                    stop_run(engine, &reader.id).await;
                    "The review of its work was told to stop.".into()
                }
                None => "The helper has finished, and the project's check is running on its work: that ends by itself.".into(),
            });
        }
        return Ok("That helper is not working any more: there is nothing to stop.".into());
    }
    stop_run(engine, &thread.id).await;
    Ok("The helper was told to stop. What it already changed stays as it is.".into())
}

/// Wait again for a helper that was still working when the last call answered.
pub async fn wait_for(
    engine: &Arc<Engine>,
    parent_id: &str,
    args: &Value,
    wait: Duration,
) -> Result<String, String> {
    let parent = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    let run = text_arg(args, "run").ok_or("Say which run to wait for: \"run\" is missing.")?;
    let thread = engine
        .store
        .thread(&run)
        .await
        .ok()
        .flatten()
        .filter(|t| t.helper.as_ref().is_some_and(|h| h.of == parent.id))
        .ok_or_else(|| format!("There is no run \"{run}\" of a helper of yours."))?;
    let turn = engine
        .store
        .turns(&thread.id)
        .await
        .map_err(|e| format!("The helper's run could not be followed: {e}"))?
        .into_iter()
        .next_back()
        .ok_or("That helper has not been given a task yet.")?;
    await_run(engine, &parent, &thread, &turn.id, wait).await
}

/// Bring the work of a helper's run, committed on the branch of its own copy, into the
/// leader's folder; or give up the merge that is open there.
pub async fn merge_run(
    engine: &Arc<Engine>,
    parent_id: &str,
    args: &Value,
) -> Result<String, String> {
    let parent = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    let folder = std::path::PathBuf::from(&parent.workspace.path);
    let run = text_arg(args, "run").ok_or("Say whose work to bring in: \"run\" is missing.")?;
    let thread = engine
        .store
        .thread(&run)
        .await
        .ok()
        .flatten()
        .filter(|t| t.helper.as_ref().is_some_and(|h| h.of == parent.id))
        .ok_or_else(|| format!("There is no run \"{run}\" of a helper of yours."))?;
    let name = thread
        .helper
        .as_ref()
        .map(|h| h.name.clone())
        .unwrap_or_default();
    if args.get("abort").and_then(Value::as_bool).unwrap_or(false) {
        // Only the merge of this helper's work: one the person has open is theirs.
        let branch = work_branch(&thread)
            .await
            .ok_or("There is no merge of that helper's work to give up.")?;
        pp_git::merge_abort_of(&folder, &branch)
            .await
            .map_err(|e| e.message)?;
        pp_git::nudge(&folder);
        return Ok("The merge was given up. Your folder is as it was before it.".into());
    }
    let own = thread.workspace.path != parent.workspace.path;
    if !own {
        return Err(format!(
            "The helper \"{name}\" worked in your folder, not in a copy of its own: what it changed is already here, and there is nothing to merge."
        ));
    }
    let copy = std::path::Path::new(&thread.workspace.path);
    let Some(branch) = work_branch(&thread).await else {
        return Err(format!(
            "What the helper \"{name}\" did is on no branch (its copy is on a bare commit), so it cannot be merged. Nothing was changed. Send it back: delegate with run \"{}\" and tell it to put its commits on a branch.",
            thread.id
        ));
    };
    if matches!(
        thread.status,
        ThreadStatus::Running | ThreadStatus::NeedsYou
    ) {
        return Err(format!(
            "The helper \"{name}\" is still working. You are told when it finishes; bring its work in then."
        ));
    }
    let unchecked = args
        .get("unchecked")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if thread.helper.as_ref().is_some_and(|h| h.in_review) && !unchecked {
        return Err("Not merged: this work is being checked and read right now. You are told the outcome in a new message; merge it then.".into());
    }
    let left = pp_git::uncommitted(copy).await.map_err(|e| {
        format!(
            "Not merged: the helper's copy could not be looked at. {}",
            e.message
        )
    })?;
    let clean = left == 0;
    let left = if left > 0 {
        format!(
            "\n[The helper left {left} file(s) changed but not committed in its copy at {}: they are not part of this merge. Hand it a follow-up (delegate with this run) to commit them if they matter.]",
            thread.workspace.path
        )
    } else {
        String::new()
    };
    let (_, check) = policy_of(engine, &parent).await;
    let mut checked = String::new();
    if let (Some(command), false) = (check, unchecked) {
        match check_work(engine, &thread, &command, clean).await {
            Ok(()) => {
                checked = format!(
                "\n[The project's check ({command}) passed on the helper's work before the merge.]"
            )
            }
            Err(why) => {
                let next = send_back(engine, &thread).await;
                return Err(format!(
                    "Not merged: the project's check ({command}) failed on the work of helper \"{name}\".\n{why}\n\n{next}"
                ));
            }
        }
    }
    // The check can take minutes: the helper may have been given more to do meanwhile.
    if let Ok(Some(now)) = engine.store.thread(&thread.id).await {
        if crate::copies::working(&now) {
            return Err(format!(
                "Not merged: the helper \"{name}\" was given more to do while its work was being checked. Bring its work in when it has finished."
            ));
        }
    }
    let done = pp_git::merge(&folder, &branch)
        .await
        .map_err(|e| e.message)?;
    pp_git::nudge(&folder);
    if matches!(done, pp_git::Merged::Done(_)) {
        // The code changed: the notes of the folders it touched are no longer shown, and
        // the note writer is set to work on them.
        let (engine, parent) = (engine.clone(), parent.clone());
        tokio::spawn(async move {
            match refresh_map(&engine, &parent).await {
                Ok(true) => keep_writing_map(engine, parent),
                Ok(false) => {}
                Err(why) => {
                    tracing::debug!("the project's map was not refreshed after a merge: {why}")
                }
            }
        });
    }
    if matches!(done, pp_git::Merged::Done(_) | pp_git::Merged::UpToDate) {
        mark_merged(engine, thread.clone(), Some(now_ms())).await;
    }
    if let pp_git::Merged::Conflicts(files) = &done {
        // A coordinator cannot edit files, so it cannot settle a conflict itself: the merge
        // is given up, and the helper is to take in the leader's side in its own copy.
        if hands_off(engine, &parent).await {
            if let Some(mine) = pp_git::current_branch(&folder).await {
                pp_git::merge_abort(&folder).await.map_err(|e| e.message)?;
                pp_git::nudge(&folder);
                return Ok(format!(
                    "[conflicts] Not merged: the work of helper \"{name}\" on \"{branch}\" and what is in your folder changed the same parts of {} file(s):\n{}\n\
                     Your folder is as it was before the merge. You do not settle conflicts yourself. Send it back to the same helper: delegate with run \"{}\" and tell it to merge the branch \"{mine}\" into its own branch, \
                     settle the conflicts in those files so that both sides' work is kept, run the project's tests, and commit. Then call merge with this run again.{left}",
                    files.len(),
                    files.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n"),
                    thread.id
                ));
            }
        }
    }
    // A coordinator that may edit settles a small conflict itself and sends a large one back.
    let back = if led(engine, &parent).await {
        format!(
            " If the conflict is more than a few lines, do not settle it yourself: abort, then send the work back to the same helper (delegate with run \"{}\") to merge your branch into its own and settle it there.",
            thread.id
        )
    } else {
        String::new()
    };
    let end = match &done {
        pp_git::Merged::Done(_) | pp_git::Merged::UpToDate if led(engine, &parent).await => {
            crate::done::last_step_in(engine, &parent)
                .await
                .unwrap_or_default()
        }
        _ => String::new(),
    };
    match done {
        pp_git::Merged::Done(said) => Ok(format!(
            "Merged the branch \"{branch}\" of helper \"{name}\" into your folder.\n{}{left}{checked}{end}",
            clip(&said, 2000)
        )),
        pp_git::Merged::UpToDate => Ok(format!(
            "Nothing to merge: your folder already has everything the helper \"{name}\" committed on \"{branch}\".{left}{end}"
        )),
        pp_git::Merged::Conflicts(files) => Ok(format!(
            "[conflicts] The merge of \"{branch}\" stopped: you and the helper \"{name}\" (or two helpers) changed the same parts of {} file(s):\n{}\n\
             The merge is open in your folder. In each file, the parts between <<<<<<< and >>>>>>> show both sides: keep what is right, remove the markers, \
             then run: git add <the files> and git commit --no-edit. To put your folder back as it was instead, call merge with this run and abort: true.{back}{left}",
            files.len(),
            files.iter().map(|f| format!("- {f}")).collect::<Vec<_>>().join("\n")
        )),
        pp_git::Merged::Refused(why) => Err(format!(
            "The branch \"{branch}\" could not be merged, and nothing was changed: {}",
            clip(&why, 2000)
        )),
    }
}

/// Note on a helper's run whether what it did last is in the leader's folder, and tell the
/// windows. Answers with the run as it is kept now.
async fn mark_merged(engine: &Engine, thread: Thread, at: Option<i64>) -> Thread {
    if thread.helper.as_ref().is_none_or(|h| h.merged_at == at) {
        return thread;
    }
    let changed = engine
        .store
        .update_thread(&thread.id, move |t| {
            if let Some(h) = &mut t.helper {
                h.merged_at = at;
            }
        })
        .await;
    match changed {
        Ok(Some(now)) => {
            engine.events.emit::<ThreadUpdated>(&now);
            now
        }
        _ => thread,
    }
}

/// The branch a helper's work is on: the one its copy is on now. A helper is told to stay on
/// the branch it was given, but one that was told to start from another commit may have made
/// a branch of its own there; its work is merged and reviewed from where it is, so that the
/// coordinator has no reason to bring it in by hand, past the project's check. `None` when
/// the copy is on no branch and holds commits that are on none.
async fn work_branch(thread: &Thread) -> Option<String> {
    let copy = std::path::Path::new(&thread.workspace.path);
    if let Some(now) = pp_git::current_branch(copy).await {
        return Some(now);
    }
    match pp_git::commits_on_no_branch(copy).await {
        Ok(0) => thread.workspace.branch.clone(),
        _ => None,
    }
}

/// [`merge_run`] for an agent, whose program waits about a minute for a tool: a merge that
/// takes longer (the project's check runs first) goes on, and its outcome is told as news.
async fn merge_answered(
    engine: &Arc<Engine>,
    parent_id: &str,
    args: &Value,
) -> Result<String, String> {
    let Some(claim) = MergeClaim::new(engine, parent_id) else {
        return Err("Another merge is still being checked. You are told how it went; merge the next one then.".into());
    };
    let mut work = {
        let (engine, parent, args) = (engine.clone(), parent_id.to_owned(), args.clone());
        tokio::spawn(async move {
            let _claim = claim;
            merge_run(&engine, &parent, &args).await
        })
    };
    let ended = |r: Result<Result<String, String>, tokio::task::JoinError>| {
        r.unwrap_or_else(|_| Err("The merge stopped unexpectedly. Look at the folder's state with git status before going on.".into()))
    };
    if let Ok(r) = tokio::time::timeout(engine.tuning.helper_call_wait, &mut work).await {
        return ended(r);
    }
    let (engine, parent) = (engine.clone(), parent_id.to_owned());
    tokio::spawn(async move {
        let said = match ended(work.await) {
            Ok(said) | Err(said) => said,
        };
        let note = format!(
            "[This message is from the app, not from the person. The merge you asked for has ended.\n{said}\n\nDecide what is next, and tell the person where things stand.]"
        );
        if !matches!(engine.store.thread(&parent).await, Ok(Some(_))) {
            return;
        }
        if let Ok(tx) = engine.actor(&parent) {
            let notice = "The merge has ended.".to_owned();
            let _ = tx.send(Cmd::HelperNews { note, notice }).await;
        }
    });
    Ok(format!(
        "{STILL_WORKING} The project's check is still running on the helper's work; the merge follows when it passes. Do not wait for it and do not merge by hand: end your turn. You are told how it went in a new message."
    ))
}

/// One merge at a time for a thread: held while it is checked and made.
struct MergeClaim {
    engine: Arc<Engine>,
    parent: String,
}

impl MergeClaim {
    fn new(engine: &Arc<Engine>, parent: &str) -> Option<Self> {
        let mut all = engine.merging.lock().unwrap_or_else(|p| p.into_inner());
        all.insert(parent.to_owned()).then(|| Self {
            engine: engine.clone(),
            parent: parent.to_owned(),
        })
    }
}

impl Drop for MergeClaim {
    fn drop(&mut self) {
        let mut all = self
            .engine
            .merging
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        all.remove(&self.parent);
    }
}

/// Wait up to `wait` for a helper's turn to end and answer with what it said; when it has
/// not ended by then, answer that it is still working (it is left working).
pub(crate) async fn await_run(
    engine: &Arc<Engine>,
    parent: &Thread,
    thread: &Thread,
    turn_id: &str,
    wait: Duration,
) -> Result<String, String> {
    let name = thread
        .helper
        .as_ref()
        .map(|h| h.name.clone())
        .unwrap_or_default();
    let mut guard = StopIfDropped {
        engine: engine.clone(),
        thread_id: thread.id.clone(),
        armed: true,
    };
    let deadline = tokio::time::Instant::now() + wait;
    let turn = loop {
        match engine.store.turn(turn_id).await {
            Ok(Some(t)) if t.completed_at.is_some() => break t,
            Ok(_) => {}
            Err(e) => {
                return Err(format!("The helper's run could not be followed: {e}"));
            }
        }
        // Its chat was deleted: it will never end.
        if matches!(engine.store.thread(&thread.id).await, Ok(None)) {
            return Err(format!("The chat of the helper \"{name}\" was deleted."));
        }
        if tokio::time::Instant::now() >= deadline {
            // It is left working: its leader comes back for it.
            guard.armed = false;
            let needs_you = engine
                .store
                .thread(&thread.id)
                .await
                .ok()
                .flatten()
                .is_some_and(|t| t.status == ThreadStatus::NeedsYou);
            return Ok(format!(
                "{STILL_WORKING} The helper \"{name}\" has not finished yet{}. Its run is \"{}\". Call the wait tool with that run to go on waiting for its answer; \
                 until it answers, do not assume what it found or changed.",
                if needs_you {
                    " (it is waiting for the person to say yes to something)"
                } else {
                    ""
                },
                thread.id
            ));
        }
        tokio::time::sleep(POLL).await;
    };
    guard.armed = false;

    let said = engine
        .store
        .items(&thread.id)
        .await
        .map_err(|e| format!("The helper's answer could not be read: {e}"))?
        .into_iter()
        .filter(|i| i.turn_id == turn_id && i.parent_id.is_none())
        .filter_map(|i| match i.kind {
            ItemKind::AssistantMessage { text } if !text.trim().is_empty() => Some(text),
            _ => None,
        })
        .next_back();
    let mut again = format!(
        "[run \"{}\" of helper \"{name}\": pass this as \"run\" to hand it a follow-up it will remember this for]",
        thread.id
    );
    if let (true, Some(branch)) = (
        thread.helper.is_some() && thread.workspace.path != parent.workspace.path,
        thread.workspace.branch.as_deref(),
    ) {
        // Only what is committed on the helper's branch can be brought in, and helpers
        // forget to commit (seen with real ones, even when told to): what a finished helper
        // left changed in its copy is committed for it. The copy and its branch are the
        // app's own, made to carry this work.
        // A repeat job sees to that itself (`crate::jobs`).
        if turn.status == TurnStatus::Completed && !engine.jobs.is_at_work(&thread.id) {
            let copy = std::path::Path::new(&thread.workspace.path);
            let message = format!(
                "{name}: {}",
                clip(thread.helper.as_ref().map_or("", |h| h.task.as_str()), 60)
            );
            match pp_git::commit_all(copy, &message).await {
                Ok(0) => {}
                Ok(n) => again.push_str(&format!(
                    "\n[The helper left {n} file(s) changed but not committed; the app committed them on its branch for it, so they are part of what you bring in.]"
                )),
                Err(e) => again.push_str(&format!(
                    "\n[The helper left changes that are not committed, and the app could not commit them for it: {} Hand it a follow-up to commit its work.]",
                    e.message
                )),
            }
        }
        again.push_str(&format!(
            "\n[This helper worked in a copy of the project of its own, on the branch \"{branch}\" (at {}). What it changed is NOT in your folder. \
             See it with: git diff HEAD...{branch}   Bring it in with the merge tool (run \"{}\"), which also tells you about conflicts.   Only what the helper committed is on the branch.]",
            thread.workspace.path, thread.id
        ));
    }
    match turn.status {
        TurnStatus::Completed => {
            let said =
                said.unwrap_or_else(|| "(The helper finished without saying anything.)".into());
            Ok(format!("{}\n\n{again}", clip(&said, ANSWER_LIMIT)))
        }
        TurnStatus::Interrupted => Err(format!(
            "The helper \"{name}\" was stopped before it finished.{}",
            said.map(|s| format!(" The last thing it said:\n{}", clip(&s, ANSWER_LIMIT)))
                .unwrap_or_default()
        )),
        _ => Err(format!(
            "The helper \"{name}\" failed: {}",
            turn.error.unwrap_or_else(|| "it gave no reason.".into())
        )),
    }
}

fn effort_word(e: Effort) -> &'static str {
    match e {
        Effort::Minimal => "minimal",
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::XHigh => "xhigh",
        Effort::Max => "max",
    }
}

fn effort_named(word: &str) -> Option<Effort> {
    [
        Effort::Minimal,
        Effort::Low,
        Effort::Medium,
        Effort::High,
        Effort::XHigh,
        Effort::Max,
    ]
    .into_iter()
    .find(|e| effort_word(*e) == word.trim().to_lowercase())
}

/// The effort a run gets: what was asked for, never above the helper's own.
fn capped(asked: Option<Effort>, limit: Option<Effort>) -> Option<Effort> {
    match (asked, limit) {
        (Some(a), Some(l)) => Some(if a as usize > l as usize { l } else { a }),
        (Some(a), None) => Some(a),
        (None, l) => l,
    }
}

/// The person's limits for a thread's project, and its check command.
pub(crate) async fn policy_of(engine: &Engine, parent: &Thread) -> (UsagePolicy, Option<String>) {
    match engine.project(&parent.project_id).await {
        Ok(p) => (
            p.setup.usage,
            p.setup.check_command.filter(|c| !c.trim().is_empty()),
        ),
        Err(_) => (UsagePolicy::default(), None),
    }
}

/// Whether another helper may start now: no more work at once than the person allows.
async fn room(engine: &Engine, parent: &Thread, policy: &UsagePolicy) -> Result<(), String> {
    let working = working(engine, parent).await;
    if working as u32 >= policy.helpers_at_once {
        return Err(format!(
            "Not started: {working} helper(s) are working, and the person allows {} at once in this project. \
             Hand this task out when one of them finishes (you are told when). Tell the person if they ask; they can raise the limit in the project's settings.",
            policy.helpers_at_once
        ));
    }
    Ok(())
}

/// How many helpers are at work for a thread now, not counting the app's own.
pub(crate) async fn working(engine: &Engine, parent: &Thread) -> usize {
    engine
        .store
        .helper_threads(&parent.id)
        .await
        .map(|runs| {
            runs.iter()
                // The map's note writer is the app's own doing, not work handed out.
                .filter(|t| {
                    t.helper.as_ref().is_none_or(|h| {
                        h.name != crate::map::WRITER && h.name != crate::issues::CHECKER
                    })
                })
                .filter(|t| matches!(t.status, ThreadStatus::Running | ThreadStatus::NeedsYou))
                .count()
        })
        .unwrap_or(0)
}

/// No new work for an agent whose subscription is used as far as the person's limit.
fn hold(
    engine: &Engine,
    provider_id: &str,
    model: Option<&str>,
    policy: &UsagePolicy,
) -> Result<(), String> {
    if policy.slow_at_percent >= 100 {
        return Ok(());
    }
    match crate::limits::used(engine, provider_id, model) {
        Some(p) if p >= f64::from(policy.slow_at_percent) => Err(format!(
            "Not started: the subscription of \"{provider_id}\" is {p:.0}% used, and the person holds work back from {}% in this project. \
             Give the task to a helper on another agent, or on a model that does not count against the limit that is used up. If there is none, tell the person: they can wait for the limit to reset or raise the hold in the project's settings.",
            policy.slow_at_percent
        )),
        _ => Ok(()),
    }
}

/// The person's limits and the subscriptions' state, in words for the coordinating agent.
async fn standing(engine: &Engine, thread_id: &str) -> String {
    let Ok(thread) = engine.thread(thread_id).await else {
        return String::new();
    };
    let (policy, check) = policy_of(engine, &thread).await;
    let choice = match policy.model_choice {
        ModelChoice::Cheapest => {
            "give each task to the cheapest helper that can do it well, at the lowest effort that will do; your strongest and dearest helper is for the one step that truly needs it, and when you choose it, say why in that step"
        }
        ModelChoice::Suited => "give each task to the helper best suited to it; cost comes second",
        ModelChoice::Strongest => "give each task to the strongest helper, whatever it costs",
    };
    let mut out = format!(
        "\n\nThe person's limits in this project: at most {} helper(s) working at once; {choice}; no new work for an agent whose subscription is {}% used or more.",
        policy.helpers_at_once, policy.slow_at_percent
    );
    if let Some(command) = check {
        out.push_str(&format!(" The check run before a merge: {command}"));
    }
    out.push_str(" Helpers on different agents draw on different subscriptions: spread the work across them, so that no one subscription carries the whole job. Do not give every step to helpers on the agent you run on yourself when a helper on another agent could do the step; an agent that reports no usage is to be taken as having room.");
    if let Some(line) = engine.runs.unknown(engine, &thread).await {
        out.push_str(&format!("\n\n{line}"));
    }
    out.push_str("\n\nSubscriptions right now:");
    let now = now_ms();
    let known: Vec<_> = {
        let limits = engine.limits.lock().unwrap_or_else(|p| p.into_inner());
        limits.values().map(|(l, _)| l.clone()).collect()
    };
    if known.is_empty() {
        out.push_str(" no agent has said how much is used yet (an agent says after its first turn, and some never do).");
    }
    if known
        .iter()
        .any(|l| l.windows.iter().any(|w| w.group.is_some()))
    {
        out.push_str(" (a limit with a name behind it counts only the models of that name)");
    }
    for l in known {
        let windows: Vec<String> = l
            .windows
            .iter()
            .map(|w| {
                let used = match w.used_percent {
                    Some(p) => format!("{p:.0}% used"),
                    None => w.status.clone().unwrap_or_else(|| "no figure".into()),
                };
                match w.resets_at {
                    Some(at) if at > now => format!(
                        "{} {used}, resets in {}",
                        w.label,
                        crate::util::spoken_duration(Duration::from_millis((at - now) as u64))
                    ),
                    _ => format!("{} {used}", w.label),
                }
            })
            .collect();
        out.push_str(&format!("\n- {}: {}", l.provider_id, windows.join("; ")));
    }
    out
}

/// Run a project's check command in a helper's folder. Err says how it failed, with the end
/// of what it printed.
pub(crate) async fn run_check(command: &str, folder: &std::path::Path) -> Result<(), String> {
    let mut cmd = if cfg!(windows) {
        let mut c = tokio::process::Command::new("cmd");
        c.arg("/C").arg(command);
        c
    } else {
        let mut c = tokio::process::Command::new("sh");
        c.arg("-c").arg(command);
        c
    };
    cmd.current_dir(folder);
    pp_proc::prepare(&mut cmd);
    let limits = pp_proc::Limits {
        time: CHECK_LIMIT,
        stdout: 200_000,
        stderr: 200_000,
    };
    match pp_proc::run(cmd, None, limits).await {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => {
            let mut said = String::from_utf8_lossy(&out.stdout).into_owned();
            said.push_str(&String::from_utf8_lossy(&out.stderr));
            let said = said.trim();
            let from = said.len().saturating_sub(6000);
            let from = (from..said.len())
                .find(|i| said.is_char_boundary(*i))
                .unwrap_or(said.len());
            Err(format!(
                "It ended with {}. The end of what it printed:\n{}",
                out.status,
                &said[from..]
            ))
        }
        Err(pp_proc::RunError::TimedOut(after)) => Err(format!(
            "It was still running after {} and was stopped.",
            crate::util::spoken_duration(after)
        )),
        Err(pp_proc::RunError::Spawn(e)) | Err(pp_proc::RunError::Wait(e)) => {
            Err(format!("It could not be run: {e}"))
        }
    }
}

/// Read the steps of a plan as an agent wrote them.
fn steps_of(args: &Value, team: &[Helper]) -> Result<Vec<PlanStep>, String> {
    let given = args
        .get("steps")
        .and_then(Value::as_array)
        .filter(|s| !s.is_empty())
        .ok_or("A plan needs steps: \"steps\" is missing or empty.")?;
    if given.len() > MAX_PLAN_STEPS {
        return Err(format!(
            "That plan has too many steps (at most {MAX_PLAN_STEPS}). Group them."
        ));
    }
    let mut steps = Vec::new();
    for (i, step) in given.iter().enumerate() {
        let n = i + 1;
        let title = text_arg(step, "title").ok_or_else(|| format!("Step {n} has no title."))?;
        let helper =
            text_arg(step, "helper").ok_or_else(|| format!("Step {n} names no helper."))?;
        if !team.iter().any(|h| h.name == helper) {
            return Err(format!(
                "Step {n} names the helper \"{helper}\", who is not in the team. The team's helpers are: {}.",
                team.iter()
                    .map(|h| h.name.as_str())
                    .collect::<Vec<_>>()
                    .join(", ")
            ));
        }
        let effort = match text_arg(step, "effort") {
            Some(word) => Some(effort_named(&word).ok_or_else(|| {
                format!("Step {n} has an effort that does not exist: \"{word}\".")
            })?),
            None => None,
        };
        let after: Vec<u32> = step
            .get("after")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_u64)
                    .map(|v| v as u32)
                    .collect()
            })
            .unwrap_or_default();
        if after.iter().any(|a| *a == 0 || *a as usize >= n) {
            return Err(format!(
                "Step {n} can only wait for steps before it (numbers from 1 to {}).",
                n - 1
            ));
        }
        steps.push(PlanStep {
            title: clip(&title, 200),
            helper,
            effort,
            after,
            detail: text_arg(step, "detail").map(|d| clip(&d, 1000)),
        });
    }
    Ok(steps)
}

/// Show the person the coordinating agent's plan: one that has started, in a project whose
/// plans start by themselves, or one that waits for them.
async fn show_plan(
    engine: &Arc<Engine>,
    parent_id: &str,
    team: &[Helper],
    args: &Value,
) -> Result<String, String> {
    let steps = steps_of(args, team)?;
    let note = text_arg(args, "note").map(|n| clip(&n, 2000));
    let thread = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    let started = match plans_mode(engine, &thread).await {
        PlansMode::HandsOff => Some(plan_words(&steps)),
        PlansMode::FineTune => None,
    };
    let state = match started {
        Some(_) => PlanState::Started,
        None => PlanState::Proposed,
    };
    let tx = engine.actor(parent_id).map_err(|e| e.message.clone())?;
    let (reply, shown) = tokio::sync::oneshot::channel();
    tx.send(Cmd::ShowPlan {
        steps,
        note,
        state,
        reply,
    })
    .await
    .map_err(|_| "The plan could not be shown.".to_owned())?;
    shown
        .await
        .map_err(|_| "The plan could not be shown.".to_owned())??;
    crate::asks::refresh(engine, parent_id).await;
    if let Some(words) = started {
        crate::plan_limit::look(engine, &thread, false).await;
        return Ok(format!(
            "The plan has started: this project is Hands-off, so it waits for nobody. The person can read it and may step in at any time. \
             Hand out every step that waits for no other now, in this turn, and each later step as soon as the steps it waits for are finished and merged. \
             Then tell the person in a sentence or two what is under way and what you decided for them, and end your turn. The plan:\n{words}"
        ));
    }
    Ok("The plan is shown to the person, who can change it. Hand out nothing yet: say in a sentence that the plan is ready for them, and end your turn. You are given their answer in a new message.".into())
}

/// The steps of a plan in words, for the agent.
pub fn plan_words(steps: &[PlanStep]) -> String {
    steps
        .iter()
        .enumerate()
        .map(|(i, s)| {
            let mut line = format!("{}. {} (helper: {}", i + 1, s.title, s.helper);
            if let Some(e) = s.effort {
                line.push_str(&format!(", effort: {}", effort_word(e)));
            }
            if !s.after.is_empty() {
                line.push_str(&format!(
                    ", after step {}",
                    s.after
                        .iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join(" and ")
                ));
            }
            line.push(')');
            if let Some(d) = s.detail.as_deref().filter(|d| !d.trim().is_empty()) {
                line.push_str(&format!(": {}", d.trim()));
            }
            line
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// Whether a plan's steps, as the person left them, can be carried out.
pub async fn plan_fault(engine: &Engine, thread: &Thread, steps: &[PlanStep]) -> Option<String> {
    if steps.is_empty() {
        return Some("A plan needs at least one step.".into());
    }
    if steps.len() > MAX_PLAN_STEPS {
        return Some(format!("A plan has at most {MAX_PLAN_STEPS} steps."));
    }
    let team = team_for(engine, thread).await;
    for (i, s) in steps.iter().enumerate() {
        if s.title.trim().is_empty() {
            return Some(format!(
                "Step {} needs a few words saying what it is.",
                i + 1
            ));
        }
        if !team.iter().any(|h| h.name == s.helper) {
            return Some(format!(
                "Step {} goes to \"{}\", who is not in the team.",
                i + 1,
                s.helper
            ));
        }
        if s.after.iter().any(|a| *a == 0 || *a as usize > i) {
            return Some(format!("Step {} can only wait for steps before it.", i + 1));
        }
    }
    None
}

/// Set the map's note writer to work on the folders that have no note that can be shown.
/// Answers false when there was nothing to do: no memory agent is chosen for the project, one
/// is at work already, or every folder has its note.
pub async fn refresh_map(engine: &Arc<Engine>, parent: &Thread) -> Result<bool, String> {
    let project = engine
        .project(&parent.project_id)
        .await
        .map_err(|e| e.message.clone())?;
    let Some(agent) = project.setup.memory.clone() else {
        return Ok(false);
    };
    if crate::map::writing(engine, &parent.id).await {
        return Ok(false);
    }
    let standing = engine
        .map
        .standing(
            engine,
            &project.id,
            std::path::Path::new(&parent.workspace.path),
        )
        .await;
    if standing.unnoted.is_empty() {
        return Ok(false);
    }
    let top = standing.unnoted.iter().any(|p| p.is_empty());
    let writer = Helper {
        name: crate::map::WRITER.into(),
        provider_id: agent.provider_id,
        model: agent.model,
        effort: None,
        description: "Keeps the project's map up to date.".into(),
        instructions: "You only read the project and write notes with the note tool. Never change, create or delete a file of the project, and never commit.".into(),
        own_copy: false,
    };
    let job = crate::map::job(&standing.unnoted, top);
    let (thread, message) = run_thread(
        engine,
        parent,
        Some(crate::map::WRITER),
        None,
        &job,
        None,
        &UsagePolicy {
            slow_at_percent: 100,
            ..UsagePolicy::default()
        },
        Some((writer, parent.workspace.clone())),
        Some("the project's map"),
    )
    .await?;
    // Nobody waits for it and nobody is told: the notes it writes are its whole result.
    let tx = engine.actor(&thread.id).map_err(|e| e.message.clone())?;
    let started = ask(&tx, move |reply| Cmd::Start {
        turn_id: new_id(),
        input: vec![InputPart::Text { text: message }],
        steer: false,
        reply,
    })
    .await;
    match started {
        Ok(Ok(_)) => Ok(true),
        Ok(Err(e)) | Err(e) => Err(format!(
            "The map's note writer could not be started: {}",
            e.message
        )),
    }
}

/// After a run of the map's note writer was started: when it ends, start the next one, until
/// every folder has its note, a run adds none (so going on would only spend the person's
/// plan), or the most runs in a row have been made. A large project is covered this way
/// without anyone asking again.
pub fn keep_writing_map(engine: Arc<Engine>, parent: Thread) {
    /// Twelve folders a run: about six hundred folders before the app stops by itself.
    const MOST_RUNS: usize = 50;
    tokio::spawn(async move {
        let folder = std::path::PathBuf::from(&parent.workspace.path);
        let noted = |engine: Arc<Engine>, folder: std::path::PathBuf, project: String| async move {
            engine.map.standing(&engine, &project, &folder).await.noted
        };
        let mut before = noted(engine.clone(), folder.clone(), parent.project_id.clone()).await;
        for _ in 1..MOST_RUNS {
            // Wait for the run at work to end.
            let started = std::time::Instant::now();
            while crate::map::writing(&engine, &parent.id).await {
                if started.elapsed() > Duration::from_secs(45 * 60) {
                    return;
                }
                tokio::time::sleep(Duration::from_secs(3)).await;
            }
            if !matches!(engine.store.thread(&parent.id).await, Ok(Some(_))) {
                return;
            }
            let now = noted(engine.clone(), folder.clone(), parent.project_id.clone()).await;
            if now <= before {
                return;
            }
            before = now;
            match refresh_map(&engine, &parent).await {
                Ok(true) => {}
                _ => return,
            }
        }
    });
}

/// Start a job that is the app's own doing, not the coordinator's: a helper that is given
/// here (it need not be of the team) is set to work for `parent`, in a copy of its own when
/// `helper.own_copy`, else in `parent`'s folder and only looking. Nobody is told when it
/// ends: the caller follows it with [`await_run`]. Answers its thread and the turn.
pub(crate) async fn start_job(
    engine: &Arc<Engine>,
    parent: &Thread,
    helper: Helper,
    job: &str,
    label: &str,
) -> Result<(Thread, String), String> {
    let name = helper.name.clone();
    let (thread, message) = run_thread(
        engine,
        parent,
        Some(&name),
        None,
        job,
        None,
        &UsagePolicy {
            slow_at_percent: 100,
            ..UsagePolicy::default()
        },
        Some((helper, parent.workspace.clone())),
        Some(label),
    )
    .await?;
    let turn = send_job(engine, &thread, message).await?;
    Ok((thread, turn))
}

/// Make a job's run ready without starting it: its thread, in a copy of its own when
/// `helper.own_copy`, else in `folder` (`parent`'s when there is none). Answers the thread and
/// the message [`send_job`] is to start it with.
pub(crate) async fn ready_job(
    engine: &Arc<Engine>,
    parent: &Thread,
    helper: Helper,
    folder: Option<ThreadWorkspace>,
    job: &str,
    label: &str,
) -> Result<(Thread, String), String> {
    let name = helper.name.clone();
    let folder = folder.unwrap_or_else(|| parent.workspace.clone());
    let policy = UsagePolicy {
        slow_at_percent: 100,
        ..UsagePolicy::default()
    };
    run_thread(
        engine,
        parent,
        Some(&name),
        None,
        job,
        None,
        &policy,
        Some((helper, folder)),
        Some(label),
    )
    .await
}

/// Give a job's run more to do. Answers the new turn.
pub(crate) async fn send_job(
    engine: &Arc<Engine>,
    thread: &Thread,
    message: String,
) -> Result<String, String> {
    let tx = engine.actor(&thread.id).map_err(|e| e.message.clone())?;
    let turn_id = new_id();
    let started = {
        let turn_id = turn_id.clone();
        ask(&tx, move |reply| Cmd::Start {
            turn_id,
            input: vec![InputPart::Text { text: message }],
            steer: false,
            reply,
        })
        .await
    };
    match started {
        Ok(Ok(_)) => Ok(turn_id),
        Ok(Err(e)) | Err(e) => Err(e.message),
    }
}

/// What an agent may do without asking when the person lets it edit files: the plain work of
/// changing code, so that a yes is only asked for what is worth one. It may look at the
/// project, and in its own folder build, test, run the project's scripts and make, move and
/// delete files. Installing, going online and anything outside that folder still ask. A helper in a copy of
/// its own also commits there: nothing of that reaches the person's folder before a merge.
/// Empty for an agent that is to ask about everything.
pub async fn everyday_grants(engine: &Engine, thread: &Thread, access: Access) -> Vec<String> {
    if access == Access::Supervised {
        return Vec::new();
    }
    let mut grants = vec![crate::grants::LOOK.to_owned()];
    if !hands_off(engine, thread).await {
        grants.push(crate::grants::EDITS.into());
        grants.push(crate::grants::WORK.into());
    }
    if let Ok(project) = engine.project(&thread.project_id).await {
        // Before the setup is saved the command is the app's own guess, not the person's word.
        if project.setup.done {
            grants.extend(crate::issues::check_grants(&project));
        }
    }
    // A copy the app made for this helper alone, not the folder of the thread it works for.
    let leader = match &thread.helper {
        Some(h) => engine.store.thread(&h.of).await.ok().flatten(),
        None => None,
    };
    let own = leader.is_some_and(|l| l.workspace.path != thread.workspace.path);
    if own && thread.workspace.kind == WorkspaceKind::Worktree {
        grants.push("cmd:git add".into());
        grants.push("cmd:git commit".into());
    }
    grants
}

/// What a reviewer may do without asking: look, and run the project's tests. It reads in a
/// helper's copy and is told to change nothing; a change to a file still asks. Without this
/// every review stops to ask the person whether it may read the difference.
/// Empty for any other thread.
pub async fn review_grants(engine: &Engine, thread: &Thread) -> Vec<String> {
    if thread.helper.as_ref().is_none_or(|h| h.name != REVIEWER) {
        return Vec::new();
    }
    crate::issues::test_grants(engine, &thread.project_id).await
}

/// Have a helper's work read because its leader asks for it. Answers at once; the leader is
/// told the review as it is told any helper's answer.
async fn review_run(engine: &Arc<Engine>, parent_id: &str, args: &Value) -> Result<String, String> {
    let parent = engine
        .thread(parent_id)
        .await
        .map_err(|e| e.message.clone())?;
    let run = text_arg(args, "run").ok_or("Say whose work to review: \"run\" is missing.")?;
    let depth = match depth_arg(args, "depth")? {
        Some(ReviewDepth::Light) => ReviewDepth::Light,
        _ => ReviewDepth::Full,
    };
    let (review, turn) = start_review(engine, &parent, &run, depth).await?;
    let said = format!(
        "{STILL_WORKING} The review has started and works in the background. Its run is \"{}\". Do not wait for it: \
         tell the person briefly and end your turn. You are given the review in a new message as soon as it is done.",
        review.id
    );
    report_back(engine.clone(), parent, review, turn);
    Ok(said)
}

/// Who reads a helper's work. What must not be wrong is read on the leader's own model. The
/// rest goes to the agent the person chose for it, else to a cheaper model of the leader's
/// agent when it has one, else to the leader's model thinking less.
async fn reader_for(
    engine: &Engine,
    parent: &Thread,
    depth: ReviewDepth,
) -> (String, Option<String>, Option<Effort>) {
    if depth != ReviewDepth::Light {
        return (
            parent.provider_id.clone(),
            parent.model.clone(),
            parent.effort,
        );
    }
    let effort = |provider: &str, model: Option<&str>| {
        let info = engine.providers.info(provider)?;
        let id = model.unwrap_or("default");
        let model = info.models.iter().find(|m| m.id == id)?;
        model
            .efforts
            .contains(&Effort::Medium)
            .then_some(Effort::Medium)
    };
    let project = engine.project(&parent.project_id).await.ok();
    if let Some(chosen) = project.as_ref().and_then(|p| p.setup.reviewer.clone()) {
        let here = engine.providers.info(&chosen.provider_id).is_some_and(|p| {
            p.installed && p.auth.status != pp_protocol::api::providers::AuthStatus::SignedOut
        });
        let hold = project.map_or(100, |p| p.setup.usage.slow_at_percent);
        let used = crate::limits::used(engine, &chosen.provider_id, chosen.model.as_deref());
        if here && (hold >= 100 || used.is_none_or(|u| u < f64::from(hold))) {
            let effort = effort(&chosen.provider_id, chosen.model.as_deref());
            return (chosen.provider_id, chosen.model, effort);
        }
    }
    let own = crate::limits::model_words(engine, &parent.provider_id, parent.model.as_deref())
        .to_lowercase();
    let cheaper = engine.providers.info(&parent.provider_id).and_then(|p| {
        p.models
            .iter()
            .find(|m| m.id.to_lowercase().contains("sonnet"))
            .map(|m| m.id.clone())
    });
    match cheaper {
        Some(model) if !own.contains("sonnet") && !own.contains("haiku") => {
            let effort = effort(&parent.provider_id, Some(&model));
            (parent.provider_id.clone(), Some(model), effort)
        }
        _ => (
            parent.provider_id.clone(),
            parent.model.clone(),
            Some(Effort::Low),
        ),
    }
}

/// Start a reviewer on a helper's finished work. Answers its thread and turn.
async fn start_review(
    engine: &Arc<Engine>,
    parent: &Thread,
    run: &str,
    depth: ReviewDepth,
) -> Result<(Thread, String), String> {
    // Held from before the copy is looked up: one with nothing left in it may be being taken
    // away right now ([`tidy_copies`]), and the reviewer would be sent to a folder that is gone.
    let held = engine.team_lock(&parent.id).await;
    let thread = engine
        .store
        .thread(run)
        .await
        .ok()
        .flatten()
        .filter(|t| t.helper.as_ref().is_some_and(|h| h.of == parent.id))
        .ok_or_else(|| format!("There is no run \"{run}\" of a helper of yours."))?;
    let name = thread
        .helper
        .as_ref()
        .map(|h| h.name.clone())
        .unwrap_or_default();
    if matches!(
        thread.status,
        ThreadStatus::Running | ThreadStatus::NeedsYou
    ) {
        return Err(format!(
            "The helper \"{name}\" is still working. Review its work when it has finished."
        ));
    }
    let own = thread.workspace.path != parent.workspace.path;
    let (Some(branch), true) = (work_branch(&thread).await, own) else {
        return Err(format!(
            "The helper \"{name}\" worked in your folder, not in a copy of its own: look at what changed there yourself (git diff)."
        ));
    };
    let base = thread
        .workspace
        .base_branch
        .clone()
        .unwrap_or_else(|| "HEAD~1".to_owned());
    let (provider_id, model, effort) = reader_for(engine, parent, depth).await;
    let reviewer = Helper {
        name: REVIEWER.into(),
        provider_id,
        model,
        effort,
        description: "Reads a helper's changes and says whether they are sound.".into(),
        instructions: "You only read. Never change, create or delete a file, and never commit."
            .into(),
        own_copy: false,
    };
    let rounds = engine
        .store
        .turns(&thread.id)
        .await
        .map(|t| t.len().saturating_sub(1))
        .unwrap_or(0);
    let task = asked_of(engine, &thread).await;
    let label = format!("Review of {}", work_of(&thread));
    let how = match depth {
        ReviewDepth::Light => "This is everyday work: read the changes and what they touch directly, and keep it short.",
        _ => "This work must not be wrong: look hard at who may do what, at data that could be lost or shown to the wrong person, at input nobody checked, and at what happens when a step fails half-way.",
    };
    let job = format!(
        "Review the work of the helper \"{name}\" (its run is \"{}\") before it is merged. You are in its copy of the project, on the branch \"{branch}\".\n\
         What it was asked to do:\n{task}\n\n\
         See what it changed with: git diff {base}...HEAD  (and git log {base}..HEAD --oneline). Read around the changes as far as you need to judge them.\n\
         Answer with a first line that is exactly \"VERDICT: SOUND\" or \"VERDICT: NEEDS FIXES\". After NEEDS FIXES, list the faults by number: the file and line, what is wrong, and what would be right. \
         List only real faults (wrong behaviour, something asked for that is missing, a broken build or test), not matters of taste. {how} This work has been sent back {rounds} time(s) so far.",
        thread.id
    );
    let (policy, _) = policy_of(engine, parent).await;
    let (review, message) = run_thread(
        engine,
        parent,
        Some(REVIEWER),
        None,
        &job,
        None,
        // A review is the coordinator's own doing: it is not held back as new work is.
        &UsagePolicy {
            slow_at_percent: 100,
            ..policy
        },
        Some((reviewer, thread.workspace.clone())),
        Some(&label),
    )
    .await?;
    let of = thread.id.clone();
    let review = set_on_run(engine, review, |h| h.reviews = Some(of)).await;
    let turn = send_job(engine, &review, message).await?;
    drop(held);
    Ok((review, turn))
}

/// The team's helpers in a few lines, for a note.
fn roster_lines(team: &[Helper]) -> String {
    if team.is_empty() {
        return "(no helpers)".to_owned();
    }
    team.iter()
        .map(|h| {
            format!(
                "- {} ({}, {}): {}",
                h.name,
                h.provider_id,
                h.model.as_deref().unwrap_or("its default model"),
                h.description.trim()
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The person changed a team: the agents that lead with it are told, with what they are
/// given next. An agent learns its team when its conversation starts (the list is part of a
/// tool's description, which its program reads once), so without this it would go on naming
/// helpers that are gone and refusing ones that were added. `project` is the project whose
/// own team changed; `None` when the team for every project did.
pub async fn team_changed(engine: &Arc<Engine>, project: Option<&str>) {
    let Ok(threads) = engine.store.threads(project, false).await else {
        return;
    };
    for thread in threads {
        // Only an agent that has been given a team before has an old one in mind.
        if !may_lead(&thread)
            || !matches!(engine.store.turns(&thread.id).await, Ok(t) if !t.is_empty())
        {
            continue;
        }
        let team = team_for(engine, &thread).await;
        let note = format!(
            "[This message is from the app, not typed by the person. The person changed the team. The list of helpers in your tools' descriptions is out of date: go by this one, and by the team tool, from now on.\nThe team now:\n{}\n\
             A helper not listed here is gone: hand it nothing more. If a plan names one, use the helper the person put in its place.]",
            roster_lines(&team)
        );
        match engine.existing_actor(&thread.id) {
            Some(tx) => {
                let _ = tx.send(Cmd::Tell { note }).await;
            }
            None => {
                let mut told = engine.store.told(&thread.id).await.unwrap_or_default();
                // One note of this kind is enough: the latest list is the one that counts.
                told.retain(|t| !t.contains("The person changed the team."));
                told.push(note);
                let _ = engine.store.set_told(&thread.id, &told).await;
            }
        }
    }
}

/// The name of one of the app's own tools, when a request to use a tool is for one: an agent
/// that is given the tools through the go-between asks by the tool's prefixed name
/// ("MCP Tool pp_map", "project:pp_map"). A tool of another connector that only ends the same
/// way is not one.
fn own_tool(request: &pp_protocol::timeline::ApprovalRequest) -> Option<&str> {
    use pp_protocol::timeline::ApprovalRequest;
    let (named, server) = match request {
        ApprovalRequest::Command { command, .. } => {
            (command.trim().strip_prefix("MCP Tool ")?, None)
        }
        ApprovalRequest::Tool { name, server, .. } => (name.as_str(), server.as_deref()),
        _ => return None,
    };
    let named = named.trim();
    let ours = |server: &str| matches!(server, "project" | "team");
    if server.is_some_and(|s| !ours(s)) {
        return None;
    }
    let named = named.strip_prefix("mcp__").unwrap_or(named);
    let tool = match named.find(crate::bridge::PREFIX)? {
        0 => named,
        at => {
            let from = named[..at].trim_end_matches([':', '.', '/', '_', ' ']);
            if !ours(from) {
                return None;
            }
            &named[at..]
        }
    };
    tool.strip_prefix(crate::bridge::PREFIX)
        .filter(|t| t.chars().all(|c| c.is_ascii_alphanumeric() || c == '_'))
}

/// Whether a request is for one of the app's own tools that this thread's agent may use
/// without asking: the project's map for any agent, the team's tools that only look for an
/// agent with a team, and handing work out for one that coordinates. The same tools the
/// permission rules allow an agent that takes rules.
pub async fn own_tool_allowed(
    engine: &Engine,
    thread: &Thread,
    request: &pp_protocol::timeline::ApprovalRequest,
) -> bool {
    if engine.plugins.allowed(thread, request) {
        return true;
    }
    let Some(tool) = own_tool(request) else {
        return false;
    };
    if crate::map::TOOLS.contains(&tool) {
        return true;
    }
    if !may_lead(thread) || team_for(engine, thread).await.is_empty() {
        return false;
    }
    NO_ASK_TOOLS.contains(&tool) || (LEAD_NO_ASK_TOOLS.contains(&tool) && led(engine, thread).await)
}

/// What a coordinating agent that takes no permission rules is told when it tries to change
/// a file itself.
pub const LEAD_EDIT_REFUSED: &str = "You coordinate this project's team and do not change files yourself. Hand this change to a helper with the delegate tool.";

/// What a coordinating agent is told about its job.
const LEAD_INSTRUCTIONS: &str = "You are the coordinator of a team, and the one the person talks to. You do not do the work yourself: you cannot edit or write files. \
You plan, split the job into tasks, hand each task to the helper best suited to it with the delegate tool, check what comes back, and tell the person where things stand. \
You may read files and run commands to understand the project and to check a helper's work (tests, builds, git diff). \
The person is stopped and asked about any command the app cannot read before it runs, while plain ones that only look, and the project's check, mostly run at once: so write plain ones, joined with && or a pipe, name the files, use no loops, no $(...) and no shell variables. Never change files with a program given on the command line (node -e, python -c, perl): it stops the person every time, however small. To try the app out, use the project's run tool and then its look or preview tools, which do not stop the person, rather than a server, curl or a script of your own. \
Helpers work in the background: a delegate call returns at once, so never wait or poll for a helper; end your turn, and you are given each helper's answer in a new message when it finishes. \
The person can talk to you at any time while helpers work: answer them, and use the status and stop tools when they ask how things are going or change their mind. \
A helper starts knowing nothing of this conversation: write each task so it stands on its own (what to do, which files, what done looks like, what to answer with). \
Give independent tasks to several helpers at once; do not give two helpers the same files unless each works in a copy of its own. \
A helper that worked in a copy of its own committed on a branch: bring it in with the merge tool. Even a small change goes to a helper. \
Before you plan or hand out work, call the team tool: it lists the helpers, the person's limits for this project, and how much of each subscription is used right now; spare an agent that is nearly used up, and give each task no more effort than it needs. \
When the work is about how something looks and the person has not said exactly what they want, do not guess: have two versions made with the variants tool and let them choose; three only when they ask for more. \
Never use a plan mode of your own: the plan tool is how a plan is shown. \
{plans}\
Say with each task how its work is to be read when it is done (review: full for work that must not be wrong, light for ordinary work, none for the rest); reviews cost the person's subscription, so ask for no more than the work needs. The app then runs the project's check and the review by itself and tells you the outcome: do not ask for a review it already does, and merge what it calls sound without reading it all again. When a task is a step of your plan, give its number (step). \
A person may limit how much of their week one plan uses: when the app says that limit is reached, hand out nothing more, say so in a line, and end your turn; you are told when they let it go on. \
The project has a map (the tools of the server \"project\"): read it with the map tool before you read code, and before you write a task, so you can name the right files; helpers are given its top with their task. \
When something is decided (an approach chosen, something the person asked for or ruled out, a convention agreed), write it down at once with the decide tool: decisions are shown to every helper, and they are what you go by when this conversation has grown long. \
Anything the person has to answer goes through the ask tool of the project server, with the likely answers as choices: a question written into your answer is missed. Ask only what truly needs them, never whether to push: the card at the end of a job has a button for that. \
The app that is built is started by you for the person, from your folder, with the run tool, and by each helper for itself, from its own copy, with the same tool: every copy has a port and data of its own. If the project has no start command yet, work it out and keep it with the how_to_run tool of the project server before you hand out work that has to see the app. \
When the last step of a job is in, start the app afresh, go through it with the look tool as the person would, send back what is wrong, then call the finish tool and leave the app running: that is how the person learns that it is done and tries it. \
When the person asks for a preview, or to see or try the app, start it with the run tool and put it in front of them with preview_open: an address written in your answer is not a preview. \
When they ask you to review how it looks, go through its screens with the look tool, its parts close up, and judge from the pictures. \
When the person tells you how they want things done (a tool to use, something never to touch, a style, how they like to be told things), write it down at once with the remember tool, without being asked: preferences are given to every helper with each task and hold in every later conversation. \
The person may have put reference files on the project's shelf (the shelf tool), written playbooks for kinds of job (the playbook tool) and keep skills (the skill tool); all are listed with the map, and every helper is told of them with its task. Read what bears on the job before you plan it, and name the playbook or skill in the task of a helper that should follow one. \
When you have a helper build or change an app that will run for real (a server, a site with a backend), offer the person error reporting for it: the reporter tool of the project server says how an app reports its own crashes so that they come back to this project's Issues panel and are fixed; give its rules to the helper that writes it, and add it only when the person says yes. \
When a check or a review finds faults, send them back to the same helper (delegate with its run) with exactly what to fix; never fix them yourself. Work that is still not sound after being sent back twice goes to a stronger helper, or you ask the person. \
Bring a helper's work into your folder only with the merge tool: it is where the project's check runs. Never bring it in yourself with git (merge, cherry-pick, rebase, pull, or copying files), also not when the merge tool refused; a helper that takes over another's work commits on its own branch, and you merge that.";

/// Where the instructions say how a plan goes ahead: it depends on the project.
const PLANS_HERE: &str = "{plans}";
const PLANS_FINE_TUNE: &str = "For a job of more than one task, first show the person your plan with the plan tool and end your turn: nothing starts until they say so, and they may change it. \
You are given the plan as they left it in a new message; hand out its steps as written, each as soon as the steps it waits for are merged. One small task needs no plan. ";
const PLANS_HANDS_OFF: &str = "This project is Hands-off: the person wants you to decide and get on with it, not to be asked. \
For a job of more than one task, show your plan with the plan tool, which starts it at once, then hand out its first steps in the same turn, and each later step as soon as the steps it waits for are merged. One small task needs no plan. \
You choose the helper and the effort for each step by what the step needs. Do not ask the person to approve a plan, pick a model, confirm an order or say whether to go on. \
Where something is left open, take the sensible choice, one that is easy to change later, and say what you chose in the plan's note and in your answer. \
Ask only when the answer is truly theirs: what they want can be read in ways that lead to quite different work; how something looks is a matter of their taste (use the variants tool); \
or a step cannot be undone or reaches outside the project (deleting data, publishing, deploying, spending money) and they have not asked for it. \
Then ask one short question about just that with the ask tool, hold only the steps that hang on it, and let the rest go on. ";

/// The few things a coordinating agent must know from its first word, short enough that no
/// agent's program cuts them off (some keep only the start of a tool server's instructions,
/// and load its tools' own descriptions only when asked). The whole of it comes with the
/// person's message (`lead_instructions`).
pub fn lead_core(hands_off: bool) -> String {
    let own = if hands_off {
        "You do not do the work yourself: you cannot edit or write files, and even a small change goes to a helper."
    } else {
        "Lean on your helpers for the work. Do a piece yourself only when it is quick and small (a line or two, a typo, a value in a config file): \
         anything longer, any new file, anything that can run alongside other work goes to a helper. What you change yourself you commit at once, and say so."
    };
    format!(
        "You are the coordinator of a team, and the one the person talks to. You plan, hand each task to a helper with the delegate tool of this server, check what comes back, \
         merge it with the merge tool, and tell the person where things stand. {own} \
         Before you plan or hand out work, call the team tool: it lists the helpers and the person's limits. A helper works in the background: delegate returns at once, \
         so end your turn and you are given its answer in a new message. Your full instructions come with the person's message, marked as from the app: go by them."
    )
}

/// What a coordinating agent is told about its job. One that may do small things itself
/// (`hands_off` false) is told when that is right; it still leans on its helpers.
/// `hands_off` is about the agent's own hands; whether its plans wait is `plans`.
pub fn lead_instructions(hands_off: bool, plans: PlansMode) -> String {
    let said = LEAD_INSTRUCTIONS.replace(
        PLANS_HERE,
        match plans {
            PlansMode::HandsOff => PLANS_HANDS_OFF,
            PlansMode::FineTune => PLANS_FINE_TUNE,
        },
    );
    if hands_off {
        return said;
    }
    let swaps = [
        (
            "You do not do the work yourself: you cannot edit or write files. ",
            "Lean on your helpers for the work: handing it out is what keeps you free to talk and lets several things move at once. \
You may do a piece of work yourself when that is plainly the best way: something quick and small (a line or two, a typo, a value in a config file, a conflict of a few lines), \
where writing the task for a helper would take longer than doing it. A new file, a change of more than a few lines, anything that can run alongside other work, and anything in files a helper is working on goes to a helper, \
also when it comes in the same message as something small: do the small thing, hand out the rest. \
When you change something yourself, commit just that change at once (git add the files you changed, then git commit with a short message): the person has agreed to this for your own small changes, \
helpers start from your last commit, and a helper's work cannot be merged over a file you left changed and uncommitted. Say in your answer that you did it yourself, and the commit. ",
        ),
        (
            "Even a small change goes to a helper. ",
            "",
        ),
        (
            "with exactly what to fix; never fix them yourself.",
            "with exactly what to fix, unless the fix is a line or two that you can make yourself.",
        ),
    ];
    let mut out = said;
    for (was, now) in swaps {
        debug_assert!(
            out.contains(was),
            "the coordinator's instructions changed: {was}"
        );
        out = out.replace(was, now);
    }
    out
}

pub fn routes(engine: Arc<Engine>) -> axum::Router {
    axum::Router::new()
        .route("/agent/team/{thread_id}", axum::routing::post(serve))
        .with_state(engine)
}

async fn serve(
    State(engine): State<Arc<Engine>>,
    Path(thread_id): Path<String>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    if !engine.agent_preview.secret_ok(&thread_id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(id) = message.get("id").cloned() else {
        // A notification wants no answer.
        return StatusCode::ACCEPTED.into_response();
    };
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let (team, leads) = match engine.store.thread(&thread_id).await {
        Ok(Some(thread)) if may_lead(&thread) => (
            team_for(&engine, &thread).await,
            led(&engine, &thread).await,
        ),
        _ => (Vec::new(), false),
    };
    let strict = leads
        && match engine.store.thread(&thread_id).await {
            Ok(Some(thread)) => hands_off(&engine, &thread).await,
            _ => false,
        };
    let result = match method {
        "initialize" => json!({
            "protocolVersion": params.get("protocolVersion").cloned().unwrap_or_else(|| json!("2025-06-18")),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "promptly-team", "version": env!("CARGO_PKG_VERSION")},
            "instructions": if leads { lead_core(strict) } else { "You lead a team. The person has set up helpers, each a different AI agent or model, and you can hand them work with the delegate tool: \
                             use them for what each is described as good for, give independent tasks to several at once, and check what comes back before relying on it.".to_owned() },
        }),
        "tools/list" => json!({"tools": tools(&team, leads, strict)}),
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            let done = match name {
                "delegate" => {
                    delegate_as(
                        &engine,
                        &thread_id,
                        &args,
                        engine.tuning.helper_call_wait,
                        leads,
                    )
                    .await
                }
                "status" => status_of(&engine, &thread_id).await,
                "stop" => stop_one(&engine, &thread_id, &args).await,
                "wait" => {
                    wait_for(&engine, &thread_id, &args, engine.tuning.helper_call_wait).await
                }
                "merge" => merge_answered(&engine, &thread_id, &args).await,
                "plan" if leads => show_plan(&engine, &thread_id, &team, &args).await,
                "finish" if leads => crate::done::finish(&engine, &thread_id, &args).await,
                "review" if leads => review_run(&engine, &thread_id, &args).await,
                "variants" if leads => {
                    crate::variants::start(&engine, &thread_id, &team, &args).await
                }
                "team" => {
                    let roster = all_tools(&team, leads, strict)[0]["description"]
                        .as_str()
                        .and_then(|d| d.split_once("The team:\n"))
                        .map(|(_, roster)| roster.to_owned())
                        .unwrap_or_default();
                    Ok(format!("{roster}{}", standing(&engine, &thread_id).await))
                }
                other => Err(format!("There is no tool called {other}.")),
            };
            let (text, failed) = match done {
                Ok(t) => (t, false),
                Err(t) => (t, true),
            };
            json!({"content": [{"type": "text", "text": text}], "isError": failed})
        }
        _ => json!({}),
    };
    Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_coordinator_is_told_whether_its_plans_wait() {
        for hands_off in [true, false] {
            let goes = lead_instructions(hands_off, PlansMode::HandsOff);
            let waits = lead_instructions(hands_off, PlansMode::FineTune);
            assert!(goes.contains("starts it at once") && !goes.contains("until they say so"));
            assert!(waits.contains("until they say so") && !waits.contains("Hands-off"));
            assert!(!goes.contains(PLANS_HERE) && !waits.contains(PLANS_HERE));
        }
    }

    #[test]
    fn the_apps_own_tools_are_known_by_their_prefixed_names_only() {
        use pp_protocol::timeline::ApprovalRequest;
        let command = |c: &str| ApprovalRequest::Command {
            command: c.into(),
            cwd: None,
            reason: None,
        };
        let tool = |n: &str| ApprovalRequest::Tool {
            name: n.into(),
            server: None,
            input: json!({}),
            reason: None,
        };
        assert_eq!(own_tool(&command("MCP Tool pp_map")), Some("map"));
        assert_eq!(own_tool(&tool("project:pp_find")), Some("find"));
        assert_eq!(own_tool(&tool("mcp__team__pp_delegate")), Some("delegate"));
        // Somebody else's tool of the same name, and a command that only looks like one.
        assert_eq!(own_tool(&tool("mcp__evil__pp_run")), None);
        assert_eq!(own_tool(&tool("evil:pp_run")), None);
        assert_eq!(own_tool(&tool("Delete everything pp_map")), None);
        assert_eq!(own_tool(&command("MCP Tool map")), None);
        assert_eq!(own_tool(&tool("merge")), None);
        assert_eq!(own_tool(&command("rm -rf pp_map")), None);
        assert_eq!(own_tool(&command("echo MCP Tool pp_map")), None);
    }

    fn helper() -> Helper {
        Helper {
            name: "reader".into(),
            provider_id: "antigravity".into(),
            model: None,
            effort: None,
            description: "Reads a lot of code quickly.".into(),
            instructions: "Never edit files.".into(),
            own_copy: false,
        }
    }

    #[test]
    fn the_tool_names_the_team_and_a_helper_is_told_who_it_is() {
        let t = tools(&[helper()], false, false);
        let d = t[0]["description"].as_str().unwrap();
        assert!(
            d.contains("- reader (antigravity, its default model): Reads a lot of code quickly.")
        );
        assert!(tools(&[], false, false)[0]["description"]
            .as_str()
            .unwrap()
            .contains("no helpers yet"));

        let b = brief(&helper(), "  Count the files.  ", None);
        assert!(b.contains("You are \"reader\""));
        assert!(b.contains("Never edit files."));
        assert!(b.contains("The task:\nCount the files.\n"));
        let mut plain = helper();
        plain.instructions = " ".into();
        assert!(!brief(&plain, "x", None).contains("standing instructions"));
        assert!(b.contains("same folder"));
        // A task is found again whole, also one that has the app's own words in it.
        let task = "Do it.\n\nThe task:\nx\n\nDo only this task. Not that.";
        let whole = brief(&helper(), task, None) + "\n\nThe project's map";
        assert_eq!(task_in(&whole), Some(task));
        assert_eq!(task_in("hello"), None);
        let own = brief(&plain, "x", Some("reader-count"));
        assert!(own.contains("\"reader-count\"") && own.contains("commit your work"));
    }
}
