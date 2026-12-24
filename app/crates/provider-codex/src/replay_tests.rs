//! Every transcript in `tests/fixtures/` played through the translator with no process: the
//! program's messages go in, the events that come out are checked against the rules of
//! `pp_provider` (`check_stream_turns`) and against what each transcript is about, and the
//! JSON the adapter would send (requests it builds, answers to approvals and questions) is
//! checked against the client lines of the transcript.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};

use pp_protocol::common::ChangeKind;
use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, InputPart, ItemKind, ItemStatus,
    TodoStatus,
};
use pp_protocol::{Access, Effort, Mode};
use pp_provider::testing::{check_stream_turns, items_of, outcomes, text_of};
use pp_provider::{AgentEvent, AgentItem, SessionConfig, TurnInput, TurnOutcome};
use serde_json::{json, Value};

use crate::policy;
use crate::rpc::{classify, Incoming};
use crate::translate::{thread_started, Out, Translator, RESUME_LOST_NOTICE};

pub(crate) fn fixture_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
}

/// The steps of a transcript, includes expanded (the same rules as `pp-fake-codex`).
pub(crate) fn load(name: &str) -> Vec<Value> {
    let path = fixture_dir().join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
    let mut steps = Vec::new();
    for (n, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let step: Value =
            serde_json::from_str(line).unwrap_or_else(|e| panic!("{name} line {}: {e}", n + 1));
        match step.get("include").and_then(Value::as_str) {
            Some(inc) => steps.extend(load(inc)),
            None => steps.push(step),
        }
    }
    steps
}

/// `expected` is found in `got`: every member given matches, `"$any"` matches anything.
pub(crate) fn subset(expected: &Value, got: &Value, at: &str) -> Result<(), String> {
    match (expected, got) {
        (Value::String(s), _) if s == "$any" => Ok(()),
        (Value::Object(e), Value::Object(g)) => {
            for (k, v) in e {
                match g.get(k) {
                    Some(gv) => subset(v, gv, &format!("{at}.{k}"))?,
                    None if v.is_null() => {}
                    None => return Err(format!("{at}.{k} is missing")),
                }
            }
            Ok(())
        }
        (Value::Array(e), Value::Array(g)) if e.len() == g.len() => {
            for (i, (a, b)) in e.iter().zip(g).enumerate() {
                subset(a, b, &format!("{at}[{i}]"))?;
            }
            Ok(())
        }
        (e, g) if e == g => Ok(()),
        (e, g) => Err(format!("{at} is {g}, the transcript says {e}")),
    }
}

fn with_cwd(v: &mut Value, cwd: &str) {
    match v {
        Value::String(s) if s.contains("$CWD") => *s = s.replace("$CWD", cwd),
        Value::Array(a) => a.iter_mut().for_each(|x| with_cwd(x, cwd)),
        Value::Object(o) => o.values_mut().for_each(|x| with_cwd(x, cwd)),
        _ => {}
    }
}

pub(crate) enum Reply {
    Approve(ApprovalDecision),
    Answer(Vec<Answer>),
}

pub(crate) struct Script {
    pub config: SessionConfig,
    pub inputs: VecDeque<TurnInput>,
    pub replies: VecDeque<Reply>,
}

pub(crate) struct Played {
    pub events: Vec<AgentEvent>,
    pub turns: usize,
}

fn cwd() -> PathBuf {
    if cfg!(windows) {
        PathBuf::from(r"C:\work\proj")
    } else {
        PathBuf::from("/work/proj")
    }
}

pub(crate) fn config(access: Access, resume: Option<&str>) -> SessionConfig {
    SessionConfig {
        thread_id: "t".into(),
        cwd: cwd(),
        model: None,
        effort: None,
        mode: Mode::Build,
        access,
        resume: resume.map(str::to_owned),
        fork: false,
        resume_at: None,
        rules: Default::default(),
        hooks: Vec::new(),
        mcp_config: None,
        talk_only: None,
        helper: None,
    }
}

pub(crate) fn text_input(text: &str, access: Access) -> TurnInput {
    TurnInput {
        parts: vec![InputPart::Text { text: text.into() }],
        model: None,
        effort: None,
        mode: Mode::Build,
        access,
        rules: Default::default(),
        hooks: Vec::new(),
    }
}

/// Play `name` as a session would.
pub(crate) fn play(name: &str, mut script: Script) -> Played {
    let cwd_text = script.config.cwd.to_string_lossy().into_owned();
    let mut tr = Translator::new(script.config.cwd.clone());
    let mut events: Vec<AgentEvent> = Vec::new();
    let mut turns = 0usize;
    let mut last_method = String::new();
    let mut last_request: Option<String> = None;
    let mut auto: VecDeque<Value> = VecDeque::new();
    let mut model: Option<String> = None;
    let mut thread = String::new();
    let mut note: Option<String> = None;
    let mut steer: Option<String> = None;

    let take = |outs: Vec<Out>,
                events: &mut Vec<AgentEvent>,
                auto: &mut VecDeque<Value>,
                last_request: &mut Option<String>| {
        for o in outs {
            match o {
                Out::Event(e) => {
                    if let AgentEvent::ApprovalRequested { request_id, .. }
                    | AgentEvent::QuestionAsked { request_id, .. } = &e
                    {
                        *last_request = Some(request_id.clone());
                    }
                    events.push(e);
                }
                Out::Reply { id, result } => auto.push_back(json!({"id": id, "result": result})),
                Out::ReplyError { id, code, message } => {
                    auto.push_back(json!({"id": id, "error": {"code": code, "message": message}}))
                }
            }
        }
    };

    for (n, step) in load(name).into_iter().enumerate() {
        let here = format!("{name} step {}", n + 1);
        let from = step.get("from").and_then(Value::as_str).unwrap_or("");
        if from == "client" {
            let msg = &step["msg"];
            if let Some(method) = msg.get("method").and_then(Value::as_str) {
                let built = match method {
                    "initialize" => Some(policy::initialize_params()),
                    "account/read" => Some(json!({"refreshToken": false})),
                    "thread/start" => Some(policy::thread_start_params(&script.config)),
                    "thread/resume" => Some(policy::thread_resume_params(
                        script.config.resume.as_deref().unwrap_or(""),
                        &script.config,
                    )),
                    "turn/start" => {
                        let input = script
                            .inputs
                            .pop_front()
                            .unwrap_or_else(|| panic!("{here}: no input left for turn/start"));
                        let p = policy::turn_start_params(
                            &thread,
                            &input,
                            &script.config.cwd,
                            model.as_deref(),
                            note.take().as_deref(),
                        );
                        tr.begin_turn();
                        turns += 1;
                        if input.model.is_some() {
                            model = input.model.clone();
                        }
                        Some(p)
                    }
                    "turn/steer" => {
                        let text = steer
                            .take()
                            .unwrap_or_else(|| panic!("{here}: nothing to steer with"));
                        Some(policy::turn_steer_params(
                            &thread,
                            tr.codex_turn_id().unwrap_or(""),
                            vec![json!({"type": "text", "text": text})],
                        ))
                    }
                    "turn/interrupt" => Some(policy::turn_interrupt_params(
                        &thread,
                        tr.codex_turn_id().unwrap_or(""),
                    )),
                    _ => None,
                };
                if let (Some(built), Some(expected)) = (built, msg.get("params")) {
                    subset(expected, &built, "params").unwrap_or_else(|e| panic!("{here}: {e}"));
                }
                last_method = method.to_owned();
            } else if let Some(reply) = auto.pop_front() {
                subset(msg, &reply, "msg").unwrap_or_else(|e| panic!("{here}: {e}"));
            } else {
                let request = last_request
                    .clone()
                    .unwrap_or_else(|| panic!("{here}: no request to answer"));
                let built = match script.replies.pop_front() {
                    Some(Reply::Approve(d)) => {
                        let r = tr
                            .approval_reply(&request, &d)
                            .unwrap_or_else(|e| panic!("{here}: {e}"));
                        if let Some(m) = r.steer {
                            steer = Some(policy::declined_text(&m));
                        }
                        json!({"id": r.rpc_id, "result": r.result})
                    }
                    Some(Reply::Answer(a)) => {
                        let (id, result) = tr
                            .answer_reply(&request, &a)
                            .unwrap_or_else(|e| panic!("{here}: {e}"));
                        json!({"id": id, "result": result})
                    }
                    None => panic!("{here}: the script has no reply left"),
                };
                subset(msg, &built, "msg").unwrap_or_else(|e| panic!("{here}: {e}"));
            }
            continue;
        }

        if let Some(code) = step.get("exit").and_then(Value::as_i64) {
            let said = step.get("stderr").and_then(Value::as_str).unwrap_or("");
            let message = format!("Codex stopped unexpectedly (exit code {code}). It said: {said}");
            events.extend(tr.process_died(&message));
            continue;
        }
        let mut msg = step["msg"].clone();
        with_cwd(&mut msg, &cwd_text);
        match classify(msg) {
            Incoming::Response { result, .. } => match (last_method.as_str(), result) {
                ("thread/start" | "thread/resume", Ok(r)) => {
                    let (id, m) = thread_started(&r).expect("a thread id");
                    tr.set_thread(&id);
                    thread = id.clone();
                    model = m.clone().or_else(|| script.config.model.clone());
                    events.push(AgentEvent::SessionStarted {
                        resume: Some(id),
                        model: model.clone(),
                    });
                }
                ("thread/resume", Err(_)) => {
                    let outs = tr.queue_notice(RESUME_LOST_NOTICE);
                    take(outs, &mut events, &mut auto, &mut last_request);
                }
                ("turn/start", Ok(r)) => {
                    let outs = tr.turn_accepted(&r);
                    take(outs, &mut events, &mut auto, &mut last_request);
                }
                ("turn/start", Err(_)) => {
                    tr.abort_turn();
                    turns -= 1;
                }
                ("turn/steer", Err(_)) => note = steer.take(),
                _ => {}
            },
            Incoming::Request { id, method, params } => {
                let outs = tr.on_request(id, &method, &params);
                take(outs, &mut events, &mut auto, &mut last_request);
            }
            Incoming::Notification { method, params } => {
                let outs = tr.on_notification(&method, &params);
                take(outs, &mut events, &mut auto, &mut last_request);
            }
            Incoming::Invalid(why) => panic!("{here}: {why}"),
        }
    }
    assert!(script.inputs.is_empty(), "{name}: inputs left over");
    assert!(script.replies.is_empty(), "{name}: replies left over");
    Played { events, turns }
}

fn checked(name: &str, script: Script) -> Vec<AgentEvent> {
    let played = play(name, script);
    if let Err(problems) = check_stream_turns(&played.events, played.turns) {
        panic!(
            "{name} breaks the rules:\n{}\n{:#?}",
            problems.join("\n"),
            played.events
        );
    }
    played.events
}

fn one_turn(text: &str, access: Access) -> Script {
    Script {
        config: config(access, None),
        inputs: VecDeque::from([text_input(text, access)]),
        replies: VecDeque::new(),
    }
}

fn find<'a>(items: &'a [AgentItem], id: &str) -> &'a AgentItem {
    items
        .iter()
        .find(|i| i.id == id)
        .unwrap_or_else(|| panic!("no item {id} in {items:#?}"))
}

#[test]
fn initialize_and_thread_start() {
    let events = checked(
        "synthetic-initialize-thread-start.jsonl",
        Script {
            config: config(Access::AutoEdit, None),
            inputs: VecDeque::new(),
            replies: VecDeque::new(),
        },
    );
    assert_eq!(
        events,
        vec![AgentEvent::SessionStarted {
            resume: Some("thr_1".into()),
            model: Some("gpt-5.5-codex".into())
        }]
    );
}

#[test]
fn a_plain_streamed_answer() {
    let events = checked(
        "synthetic-plain-answer.jsonl",
        one_turn("Say hello", Access::AutoEdit),
    );
    assert_eq!(text_of(&events), "Hello!");
    let items = items_of(&events);
    // The person's own message is not repeated.
    assert_eq!(items.len(), 1, "{items:#?}");
    assert_eq!(
        items[0],
        AgentItem {
            id: "1:msg_1".into(),
            parent_id: None,
            status: ItemStatus::Completed,
            kind: ItemKind::AssistantMessage {
                text: "Hello!".into()
            }
        }
    );
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
}

#[test]
fn reasoning_streams_its_summary() {
    let mut script = one_turn("Why is the sky blue?", Access::AutoEdit);
    script.inputs[0].effort = Some(Effort::High);
    let events = checked("synthetic-reasoning.jsonl", script);
    let streamed: String = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ItemDelta {
                item_id,
                field: DeltaField::Text,
                text,
            } if item_id == "1:rs_1" => Some(text.as_str()),
            _ => None,
        })
        .collect();
    assert_eq!(streamed, "**Recalling physics**\n\nRayleigh scattering");
    let items = items_of(&events);
    assert_eq!(
        find(&items, "1:rs_1").kind,
        ItemKind::Reasoning {
            text: "**Recalling physics**\n\nRayleigh scattering".into()
        }
    );
    assert_eq!(text_of(&events), "Because of Rayleigh scattering.");
}

#[test]
fn commands_stream_output_and_end_with_their_exit_code() {
    let events = checked(
        "synthetic-command.jsonl",
        one_turn("Run the tests", Access::AutoEdit),
    );
    let items = items_of(&events);
    let ok = find(&items, "1:call_1");
    assert_eq!(ok.status, ItemStatus::Completed);
    match &ok.kind {
        ItemKind::Command {
            command,
            output,
            exit_code,
            duration_ms,
            ..
        } => {
            assert_eq!(command, "cargo test");
            assert_eq!(output, "running 2 tests\ntest result: ok\n");
            assert_eq!(*exit_code, Some(0));
            assert_eq!(*duration_ms, Some(1532));
        }
        other => panic!("{other:?}"),
    }
    let failed = find(&items, "1:call_2");
    assert_eq!(failed.status, ItemStatus::Failed);
    match &failed.kind {
        // No aggregated output in the completed item: what streamed is kept.
        ItemKind::Command {
            output, exit_code, ..
        } => {
            assert_eq!(output, "cat: missing.txt: No such file or directory\n");
            assert_eq!(*exit_code, Some(1));
        }
        other => panic!("{other:?}"),
    }
    let output_deltas = events
        .iter()
        .filter(|e| {
            matches!(
                e,
                AgentEvent::ItemDelta {
                    field: DeltaField::Output,
                    ..
                }
            )
        })
        .count();
    assert_eq!(output_deltas, 3);
}

#[test]
fn a_file_change_has_per_file_diffs_and_counts() {
    let events = checked(
        "synthetic-file-change.jsonl",
        one_turn("Uppercase two lines and add notes", Access::AutoEdit),
    );
    assert!(events
        .iter()
        .any(|e| matches!(e, AgentEvent::ItemUpdated { item } if item.id == "1:call_p1")));
    let items = items_of(&events);
    let change = find(&items, "1:call_p1");
    assert_eq!(change.status, ItemStatus::Completed);
    let ItemKind::FileChange { changes } = &change.kind else {
        panic!("{change:?}");
    };
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0].path, "notes.md");
    assert_eq!(changes[0].change, ChangeKind::Added);
    assert_eq!((changes[0].added, changes[0].removed), (2, 0));
    assert_eq!(changes[1].path, "src/a.txt");
    assert_eq!(changes[1].change, ChangeKind::Modified);
    assert_eq!((changes[1].added, changes[1].removed), (2, 2));
    assert!(changes[1]
        .patch
        .as_deref()
        .unwrap()
        .starts_with("--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1,4 +1,4 @@\n"));
}

#[test]
fn an_approved_command() {
    let mut script = one_turn("Install the deps", Access::Supervised);
    script
        .replies
        .push_back(Reply::Approve(ApprovalDecision::Approve));
    let events = checked("synthetic-approval-accepted.jsonl", script);
    let asked = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::ApprovalRequested {
                request_id,
                parent_id,
                request,
            } => Some((request_id.clone(), parent_id.clone(), request.clone())),
            _ => None,
        })
        .expect("an approval request");
    assert_eq!(asked.1, None);
    assert_eq!(
        asked.2,
        ApprovalRequest::Command {
            command: "npm install".into(),
            cwd: Some("/w".into()),
            reason: Some("npm install needs network access".into())
        }
    );
    let items = items_of(&events);
    assert_eq!(find(&items, "1:call_9").status, ItemStatus::Completed);
}

#[test]
fn approve_for_thread_is_accept_for_session() {
    let mut script = one_turn("Install the deps", Access::Supervised);
    script
        .replies
        .push_back(Reply::Approve(ApprovalDecision::ApproveForThread));
    // The transcript expects "accept"; this must differ, so the play must fail.
    let result = std::panic::catch_unwind(|| play("synthetic-approval-accepted.jsonl", script));
    let message = result
        .err()
        .and_then(|p| p.downcast_ref::<String>().cloned())
        .unwrap_or_default();
    assert!(message.contains("acceptForSession"), "{message}");
}

#[test]
fn a_declined_file_change_with_a_message_is_steered() {
    let mut script = one_turn("Rename the config", Access::Supervised);
    script
        .replies
        .push_back(Reply::Approve(ApprovalDecision::Deny {
            message: Some("Keep the file, copy it instead.".into()),
        }));
    let events = checked("synthetic-approval-declined.jsonl", script);
    let request = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::ApprovalRequested { request, .. } => Some(request.clone()),
            _ => None,
        })
        .expect("an approval request");
    let ApprovalRequest::FileChange { changes, reason } = request else {
        panic!("{request:?}");
    };
    assert_eq!(reason, None);
    assert_eq!(changes.len(), 1);
    assert_eq!(changes[0].path, "config.toml");
    assert_eq!(changes[0].change, ChangeKind::Deleted);
    let items = items_of(&events);
    assert_eq!(find(&items, "1:call_f1").status, ItemStatus::Cancelled);
    assert_eq!(text_of(&events), "I'll copy it instead.");
}

#[test]
fn web_searches_and_page_visits() {
    let events = checked(
        "synthetic-web-search.jsonl",
        one_turn("What's new in Rust?", Access::AutoEdit),
    );
    let items = items_of(&events);
    assert_eq!(
        find(&items, "1:ws_1").kind,
        ItemKind::Web {
            query: Some("rust release notes".into()),
            url: None,
            summary: None
        }
    );
    // Completed without having been started: started and completed at once.
    assert_eq!(
        find(&items, "1:ws_2").kind,
        ItemKind::Web {
            query: None,
            url: Some("https://blog.rust-lang.org/".into()),
            summary: None
        }
    );
    // A message that only completes, with no deltas, still has its text.
    assert_eq!(
        find(&items, "1:msg_1").kind,
        ItemKind::AssistantMessage {
            text: "A new edition is out.".into()
        }
    );
}

#[test]
fn mcp_calls_are_tools_with_their_server() {
    let events = checked(
        "synthetic-mcp-call.jsonl",
        one_turn("Search the docs", Access::AutoEdit),
    );
    let items = items_of(&events);
    let ok = find(&items, "1:mcp_1");
    assert_eq!(ok.status, ItemStatus::Completed);
    assert_eq!(
        ok.kind,
        ItemKind::Tool {
            name: "search".into(),
            server: Some("docs".into()),
            title: None,
            input: json!({"query": "sessions"}),
            output: Some("Found 2 pages about sessions.".into())
        }
    );
    assert!(events.iter().any(|e| matches!(e,
        AgentEvent::ItemDelta { item_id, field: DeltaField::Output, text }
            if item_id == "1:mcp_1" && text == "Searching 3 sources\n")));
    let failed = find(&items, "1:mcp_2");
    assert_eq!(failed.status, ItemStatus::Failed);
    let ItemKind::Tool { output, .. } = &failed.kind else {
        panic!()
    };
    assert_eq!(output.as_deref(), Some("page 9 does not exist"));
}

#[test]
fn plan_mode_with_todos_and_a_plan() {
    let mut script = one_turn("Plan the refactor", Access::AutoEdit);
    script.inputs[0].mode = Mode::Plan;
    let events = checked("synthetic-plan-update.jsonl", script);
    let items = items_of(&events);
    let todos = find(&items, "1:todos");
    assert_eq!(todos.status, ItemStatus::Completed);
    let ItemKind::Todos { entries } = &todos.kind else {
        panic!("{todos:?}")
    };
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|e| e.status == TodoStatus::Done));
    let updates = events
        .iter()
        .filter(|e| matches!(e, AgentEvent::ItemUpdated { item } if item.id == "1:todos"))
        .count();
    assert_eq!(updates, 2);
    assert!(events.iter().any(|e| matches!(e,
        AgentEvent::ItemUpdated { item: AgentItem { kind: ItemKind::Todos { entries }, .. } }
            if entries[0].status == TodoStatus::Done && entries[1].status == TodoStatus::InProgress)));
    assert_eq!(
        find(&items, "1:plan_1").kind,
        ItemKind::Plan {
            markdown: "1. Split the module\n2. Move the tests\n".into()
        }
    );
}

#[test]
fn usage_and_rate_limits() {
    let mut script = one_turn("Count to three", Access::AutoEdit);
    script
        .inputs
        .push_back(text_input("Again", Access::AutoEdit));
    let events = checked("synthetic-usage-rate-limits.jsonl", script);
    let usages: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::Usage(u) => Some(u.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(usages.len(), 2);
    // First turn: everything before the last call (nothing) is the base.
    assert_eq!(usages[0].input_tokens, Some(8000));
    assert_eq!(usages[0].output_tokens, Some(120));
    assert_eq!(usages[0].cached_input_tokens, Some(3000));
    assert_eq!(usages[0].context_used, Some(8120));
    assert_eq!(usages[0].context_window, Some(272000));
    // Second turn: the total minus the first turn's.
    assert_eq!(usages[1].input_tokens, Some(8300));
    assert_eq!(usages[1].output_tokens, Some(110));
    assert_eq!(usages[1].context_used, Some(8410));
    let limits: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::RateLimits(r) => Some(r.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(limits.len(), 2);
    assert_eq!(limits[0].windows.len(), 2);
    assert_eq!(limits[0].windows[0].label, "5 hours");
    assert_eq!(limits[0].windows[0].used_percent, Some(12.0));
    assert_eq!(limits[0].windows[0].resets_at, Some(1_765_410_000_000));
    assert_eq!(limits[0].windows[1].label, "week");
    assert_eq!(limits[1].windows.len(), 1);
    // The same Codex item id in the next turn is a different item.
    let items = items_of(&events);
    assert!(items.iter().any(|i| i.id == "1:msg_1"));
    assert!(items.iter().any(|i| i.id == "2:msg_1"));
}

#[test]
fn an_interrupt_cancels_what_is_running() {
    let events = checked(
        "synthetic-interrupt.jsonl",
        one_turn("Watch the logs", Access::AutoEdit),
    );
    let items = items_of(&events);
    let cmd = find(&items, "1:call_t");
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    let ItemKind::Command { output, .. } = &cmd.kind else {
        panic!()
    };
    assert_eq!(output, "GET / 200\n");
    assert_eq!(outcomes(&events), vec![TurnOutcome::Interrupted]);
}

#[test]
fn a_failed_turn_says_why() {
    let events = checked(
        "synthetic-failed-turn.jsonl",
        one_turn("Explain the code", Access::AutoEdit),
    );
    assert_eq!(
        outcomes(&events),
        vec![TurnOutcome::Failed {
            message: "exceeded retry limit, last status: 503 Service Unavailable.".into()
        }]
    );
    let items = items_of(&events);
    assert_eq!(find(&items, "1:msg_1").status, ItemStatus::Failed);
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::Notice { text } if text == "stream disconnected before completion. Codex is trying again.")));
}

#[test]
fn resuming_an_unknown_thread_starts_a_new_one_with_a_notice() {
    let events = checked(
        "synthetic-resume-unknown.jsonl",
        Script {
            config: config(Access::AutoEdit, Some("thr_gone")),
            inputs: VecDeque::from([text_input("Where were we?", Access::AutoEdit)]),
            replies: VecDeque::new(),
        },
    );
    assert_eq!(
        events[0],
        AgentEvent::SessionStarted {
            resume: Some("thr_2".into()),
            model: Some("gpt-5.5-codex".into())
        }
    );
    let items = items_of(&events);
    assert_eq!(
        items[0].kind,
        ItemKind::Notice {
            text: RESUME_LOST_NOTICE.into()
        }
    );
    assert_eq!(text_of(&events), "");
    assert_eq!(
        find(&items, "1:msg_1").kind,
        ItemKind::AssistantMessage {
            text: "This is a fresh start.".into()
        }
    );
}

#[test]
fn a_question_and_its_answers() {
    let mut script = one_turn("Set up the database", Access::AutoEdit);
    script.replies.push_back(Reply::Answer(vec![
        Answer {
            question_id: "db".into(),
            values: vec!["SQLite".into()],
        },
        Answer {
            question_id: "name".into(),
            values: vec!["app.db".into()],
        },
    ]));
    let events = checked("synthetic-question.jsonl", script);
    let questions = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::QuestionAsked { questions, .. } => Some(questions.clone()),
            _ => None,
        })
        .expect("a question");
    assert_eq!(questions.len(), 2);
    assert_eq!(questions[0].id, "db");
    assert_eq!(questions[0].text, "Which database should I use?");
    assert_eq!(questions[0].header.as_deref(), Some("Database"));
    assert_eq!(questions[0].options.len(), 2);
    assert_eq!(questions[0].options[0].label, "SQLite");
    assert!(questions[1].options.is_empty());
}

#[test]
fn the_program_dying_fails_the_turn_and_closes() {
    let events = checked(
        "synthetic-process-death.jsonl",
        one_turn("Keep going", Access::AutoEdit),
    );
    let last = events.last().unwrap();
    match last {
        AgentEvent::Closed { error: Some(e) } => assert!(e.contains("401 Unauthorized"), "{e}"),
        other => panic!("{other:?}"),
    }
    match &outcomes(&events)[..] {
        [TurnOutcome::Failed { message }] => assert!(message.contains("exit code 1")),
        other => panic!("{other:?}"),
    }
    let items = items_of(&events);
    let msg = find(&items, "1:msg_1");
    assert_eq!(msg.status, ItemStatus::Failed);
    assert_eq!(
        msg.kind,
        ItemKind::AssistantMessage {
            text: "Working on".into()
        }
    );
}

#[test]
fn every_fixture_is_played_by_a_test() {
    let mut names: Vec<String> = std::fs::read_dir(fixture_dir())
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".jsonl"))
        .collect();
    names.sort();
    for n in &names {
        assert!(n.starts_with("synthetic-"), "{n} is not named synthetic-*");
        let text = std::fs::read_to_string(fixture_dir().join(n)).unwrap();
        assert!(
            text.contains("036ccb7cae52076bf9fe145fe8d46e2784d38445")
                || n.contains("process-death"),
            "{n} does not say which commit its shapes came from"
        );
    }
    assert_eq!(names.len(), 17, "{names:?}");
}
