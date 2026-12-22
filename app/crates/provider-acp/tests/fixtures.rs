//! Every transcript in `tests/fixtures/` run through the translator (no program started).
//!
//! A fixture is JSON lines:
//!
//! * `{"note": ".."}`: where the message shapes come from; ignored.
//! * `{"agent": <JSON-RPC message>}`: a message from the agent. Responses carry the id of
//!   what they answer: `"init"` (initialize), `"new"` (session/new), `"load"`
//!   (session/load), `"prompt"` (session/prompt).
//! * `{"client": "begin_turn"}`, `{"client": "interrupt"}`,
//!   `{"client": "approve", "request": "last" | "<id>", "decision": {..}}`,
//!   `{"client": "begin_load", "session": "<id>"}`: what the person (or the session) does.

use std::path::PathBuf;

use pp_protocol::common::ChangeKind;
use pp_protocol::timeline::{ApprovalDecision, ApprovalRequest, ItemKind, ItemStatus, TodoStatus};
use pp_provider::testing::{check_stream_turns, items_of, outcomes, text_of};
use pp_provider::{AgentEvent, ProviderError, TurnOutcome};
use pp_provider_acp::jsonrpc::{classify, CallError, Incoming};
use pp_provider_acp::translate::{setup_error, Action, Config, PromptEnd, Translator};
use pp_provider_acp::wire::{InitializeResponse, PromptResponse, SessionSetup};
use serde_json::{json, Value};

/// Everything a fixture produced.
struct Run {
    events: Vec<AgentEvent>,
    /// Answers sent to the agent: (id, result or error).
    replies: Vec<(Value, Result<Value, i64>)>,
    turns: usize,
    init: Option<InitializeResponse>,
    setup_error: Option<ProviderError>,
    tr: Translator,
}

fn cwd() -> PathBuf {
    PathBuf::from("/home/user/project")
}

fn run(name: &str) -> Run {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
    let mut tr = Translator::new(Config {
        agent_name: "Test Agent".into(),
        cwd: cwd(),
        client_fs: false,
        not_signed_in: "Test Agent isn't signed in. Run `test-agent login` in a terminal and sign in, then try again.".into(),
    });
    let mut r = Run {
        events: Vec::new(),
        replies: Vec::new(),
        turns: 0,
        init: None,
        setup_error: None,
        tr: Translator::new(Config {
            agent_name: String::new(),
            cwd: cwd(),
            client_fs: false,
            not_signed_in: String::new(),
        }),
    };
    let mut generation = None;
    let mut last_request: Option<String> = None;
    let mut loading: Option<String> = None;
    let take = |actions: Vec<Action>, r: &mut Run, last: &mut Option<String>| {
        for a in actions {
            match a {
                Action::Emit(e) => {
                    if let AgentEvent::ApprovalRequested { request_id, .. } = &e {
                        *last = Some(request_id.clone());
                    }
                    r.events.push(e);
                }
                Action::Respond { id, result } => r.replies.push((id, result.map_err(|e| e.code))),
                Action::ServeFs { id, .. } => r.replies.push((id, Err(0))),
            }
        }
    };
    for (n, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let step: Value =
            serde_json::from_str(line).unwrap_or_else(|e| panic!("{name}:{}: {e}", n + 1));
        if let Some(msg) = step.get("agent") {
            match classify(msg.clone()).unwrap_or_else(|| panic!("{name}:{}: not JSON-RPC", n + 1))
            {
                Incoming::Notification { method, params } => {
                    let a = tr.handle_notification(&method, &params);
                    take(a, &mut r, &mut last_request);
                }
                Incoming::Request { id, method, params } => {
                    let a = tr.handle_request(id, &method, &params);
                    take(a, &mut r, &mut last_request);
                }
                Incoming::Response { id, result } => match id.as_str() {
                    Some("init") => {
                        r.init = Some(serde_json::from_value(result.expect("init ok")).unwrap());
                    }
                    Some("new") => match result {
                        Ok(v) => {
                            let s: SessionSetup = serde_json::from_value(v).unwrap();
                            let sid = s.session_id.clone().expect("session id");
                            let a = tr.session_ready(&sid, &s);
                            take(a, &mut r, &mut last_request);
                        }
                        Err(e) => {
                            r.setup_error = Some(setup_error(
                                "Test Agent",
                                "Test Agent isn't signed in. Run `test-agent login` in a terminal and sign in, then try again.",
                                &CallError::Rpc(e),
                            ));
                        }
                    },
                    Some("load") => {
                        tr.end_replay();
                        let s: SessionSetup =
                            serde_json::from_value(result.expect("load ok")).unwrap();
                        let sid = loading.take().expect("begin_load first");
                        let a = tr.session_ready(&sid, &s);
                        take(a, &mut r, &mut last_request);
                    }
                    Some("prompt") => {
                        let g = generation.take().expect("a turn is running");
                        let end = match result {
                            Ok(v) => PromptEnd::Stopped(
                                serde_json::from_value::<PromptResponse>(v)
                                    .unwrap()
                                    .stop_reason,
                            ),
                            Err(e) => PromptEnd::Error(CallError::Rpc(e)),
                        };
                        let a = tr.end_turn(g, end);
                        take(a, &mut r, &mut last_request);
                    }
                    other => panic!("{name}:{}: answer to an unknown request {other:?}", n + 1),
                },
            }
        } else if let Some(what) = step.get("client").and_then(Value::as_str) {
            match what {
                "begin_turn" => {
                    let (g, a) = tr.begin_turn();
                    generation = Some(g);
                    r.turns += 1;
                    take(a, &mut r, &mut last_request);
                }
                "interrupt" => {
                    let a = tr.interrupt();
                    take(a, &mut r, &mut last_request);
                }
                "approve" => {
                    let id = match step["request"].as_str() {
                        Some("last") | None => last_request.clone().expect("a request was made"),
                        Some(id) => id.to_owned(),
                    };
                    let decision: ApprovalDecision =
                        serde_json::from_value(step["decision"].clone()).unwrap();
                    let a = tr.approve(&id, &decision).expect("the request is waiting");
                    take(a, &mut r, &mut last_request);
                }
                "begin_load" => {
                    loading = step["session"].as_str().map(str::to_owned);
                    tr.begin_replay();
                }
                other => panic!("{name}:{}: unknown client step {other}", n + 1),
            }
        }
    }
    r.tr = tr;
    r
}

/// Run a fixture and check its stream against the provider rules.
fn checked(name: &str) -> Run {
    let r = run(name);
    if let Err(problems) = check_stream_turns(&r.events, r.turns) {
        panic!(
            "{name} breaks the rules:\n{}\n\nevents: {:#?}",
            problems.join("\n"),
            r.events
        );
    }
    r
}

fn reply_for(r: &Run, id: Value) -> &Result<Value, i64> {
    &r.replies
        .iter()
        .find(|(i, _)| *i == id)
        .unwrap_or_else(|| panic!("no reply for {id}: {:?}", r.replies))
        .1
}

#[test]
fn initialize_and_new_session() {
    let r = checked("synthetic-initialize-new-session.jsonl");
    let init = r.init.as_ref().unwrap();
    assert_eq!(init.protocol_version, Some(1));
    assert!(init.agent_capabilities.load_session);
    assert!(init.agent_capabilities.prompt_capabilities.image);
    assert_eq!(
        r.events,
        vec![AgentEvent::SessionStarted {
            resume: Some("sess_abc123def456".into()),
            model: Some("model-1".into())
        }]
    );
    // Config options win over the older modes field.
    assert_eq!(r.tr.options().mode_ids(), vec!["ask", "code"]);
    let models = r.tr.options().models(true);
    assert_eq!(models.len(), 2);
    assert!(models[0].is_default);
    let names: Vec<_> = r.tr.commands().iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, vec!["web", "test"]);
}

#[test]
fn a_streamed_answer() {
    let r = checked("synthetic-streamed-answer.jsonl");
    assert_eq!(
        text_of(&r.events),
        "I'll analyze your code for potential issues. Done."
    );
    let items = items_of(&r.events);
    assert_eq!(
        items.len(),
        1,
        "one message despite the usage update in between"
    );
    assert_eq!(items[0].status, ItemStatus::Completed);
    let usage = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::Usage(u) => Some(u.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(usage.context_used, Some(53000));
    assert_eq!(usage.context_window, Some(200000));
    assert_eq!(usage.cost_usd, Some(0.045));
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Completed]);
}

#[test]
fn thoughts_and_messages_are_separate_items() {
    let r = checked("synthetic-thoughts.jsonl");
    let kinds: Vec<ItemKind> = items_of(&r.events).into_iter().map(|i| i.kind).collect();
    assert_eq!(
        kinds,
        vec![
            ItemKind::Reasoning {
                text: "The user wants a haiku.".into()
            },
            ItemKind::AssistantMessage {
                text: "Autumn moonlight".into()
            },
            ItemKind::Reasoning {
                text: "Second thought.".into()
            },
        ]
    );
}

#[test]
fn an_execute_call_streams_its_output() {
    let r = checked("synthetic-execute.jsonl");
    let items = items_of(&r.events);
    let commands: Vec<_> = items
        .iter()
        .filter(|i| matches!(i.kind, ItemKind::Command { .. }))
        .collect();
    assert_eq!(commands.len(), 2);
    match &commands[0].kind {
        ItemKind::Command {
            command,
            output,
            exit_code,
            ..
        } => {
            assert_eq!(command, "cargo test");
            assert_eq!(output, "running 3 tests\ntest result: ok. 3 passed\n");
            assert_eq!(*exit_code, Some(0));
        }
        _ => unreachable!(),
    }
    assert_eq!(commands[0].status, ItemStatus::Completed);
    assert_eq!(commands[1].status, ItemStatus::Failed);
    assert!(matches!(
        commands[1].kind,
        ItemKind::Command {
            exit_code: Some(1),
            ..
        }
    ));
    // The growing output went out as deltas, not as replacements.
    let deltas: Vec<&str> = r
        .events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ItemDelta { item_id, text, .. } if *item_id == commands[0].id => {
                Some(text.as_str())
            }
            _ => None,
        })
        .collect();
    assert_eq!(
        deltas,
        vec!["running 3 tests\n", "test result: ok. 3 passed\n"]
    );
}

#[test]
fn edits_are_diffs_and_new_files_are_added() {
    let r = checked("synthetic-edit-diff.jsonl");
    let changes: Vec<_> = items_of(&r.events)
        .into_iter()
        .flat_map(|i| match i.kind {
            ItemKind::FileChange { changes } => changes,
            _ => Vec::new(),
        })
        .collect();
    assert_eq!(changes.len(), 3);
    assert_eq!(changes[0].path, "src/config.json");
    assert_eq!(changes[0].change, ChangeKind::Modified);
    assert_eq!((changes[0].added, changes[0].removed), (1, 1));
    let patch = changes[0].patch.as_deref().unwrap();
    assert!(
        patch.contains("-  \"debug\": false\n+  \"debug\": true\n"),
        "{patch}"
    );
    assert_eq!(changes[1].path, "notes.md");
    assert_eq!(changes[1].change, ChangeKind::Added);
    assert_eq!((changes[1].added, changes[1].removed), (3, 0));
    assert_eq!(changes[2].path, "old.log");
    assert_eq!(changes[2].change, ChangeKind::Deleted);
}

#[test]
fn read_search_fetch_think_and_other() {
    let r = checked("synthetic-read-search-fetch.jsonl");
    let kinds: Vec<ItemKind> = items_of(&r.events).into_iter().map(|i| i.kind).collect();
    assert_eq!(
        kinds[0],
        ItemKind::FileRead {
            paths: vec!["src/main.py".into()]
        }
    );
    assert_eq!(
        kinds[1],
        ItemKind::Search {
            query: "TODO".into(),
            path: Some("src".into()),
            summary: Some("Found 3 matches".into())
        }
    );
    assert_eq!(
        kinds[2],
        ItemKind::Web {
            query: None,
            url: Some("https://agentclientprotocol.com".into()),
            summary: Some("Agent Client Protocol".into())
        }
    );
    assert_eq!(
        kinds[3],
        ItemKind::Reasoning {
            text: "Step one, step two".into()
        }
    );
    match &kinds[4] {
        ItemKind::Tool {
            name,
            title,
            input,
            output,
            ..
        } => {
            assert_eq!(name, "lint");
            assert_eq!(title.as_deref(), Some("Analyzing Python code"));
            assert_eq!(input, &json!({"file": "main.py"}));
            assert_eq!(output.as_deref(), Some("No syntax errors"));
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_plan_is_one_todo_list_updated_in_place() {
    let r = checked("synthetic-plan-updates.jsonl");
    let todos: Vec<_> = items_of(&r.events)
        .into_iter()
        .filter(|i| matches!(i.kind, ItemKind::Todos { .. }))
        .collect();
    assert_eq!(todos.len(), 1);
    let updates = r
        .events
        .iter()
        .filter(|e| matches!(e, AgentEvent::ItemUpdated { item } if item.id == todos[0].id))
        .count();
    assert_eq!(updates, 2);
    match &todos[0].kind {
        ItemKind::Todos { entries } => {
            assert_eq!(entries.len(), 3);
            assert!(entries.iter().all(|e| e.status == TodoStatus::Done));
        }
        _ => unreachable!(),
    }
    assert_eq!(todos[0].status, ItemStatus::Completed);
}

#[test]
fn permission_requests_and_each_decision() {
    let mut r = checked("synthetic-permission-decisions.jsonl");
    let requests: Vec<&ApprovalRequest> = r
        .events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ApprovalRequested { request, .. } => Some(request),
            _ => None,
        })
        .collect();
    assert_eq!(requests.len(), 3);
    assert_eq!(
        requests[0],
        &ApprovalRequest::Command {
            command: "npm test".into(),
            cwd: None,
            reason: None
        }
    );
    match requests[1] {
        ApprovalRequest::FileChange { changes, .. } => assert_eq!(changes[0].path, "src/a.rs"),
        other => panic!("{other:?}"),
    }
    assert!(matches!(requests[2], ApprovalRequest::Tool { .. }));

    // The JSON sent back: the option of the matching kind, by its id.
    assert_eq!(
        reply_for(&r, json!(5)),
        &Ok(json!({"outcome": {"outcome": "selected", "optionId": "allow-once"}}))
    );
    assert_eq!(
        reply_for(&r, json!(6)),
        &Ok(json!({"outcome": {"outcome": "selected", "optionId": "yes"}})),
        "approve for the thread falls back to allow_once when allow_always is not offered"
    );
    assert_eq!(
        reply_for(&r, json!("perm-7")),
        &Ok(json!({"outcome": {"outcome": "selected", "optionId": "nope"}})),
        "deny takes reject_once over reject_always"
    );
    // The reason for the denial waits for the next prompt (ACP cannot carry it). The
    // fixture's driver does not build prompts, so it is still here.
    let note = r.tr.take_deny_notes().unwrap();
    assert!(note.contains("Use the local docs instead."), "{note}");
    assert!(note.contains("Fetch https://example.com"), "{note}");
    assert_eq!(
        outcomes(&r.events),
        vec![TurnOutcome::Completed, TurnOutcome::Completed]
    );
}

#[test]
fn cancel_mid_turn_with_a_pending_permission() {
    let r = checked("synthetic-cancel-with-pending-permission.jsonl");
    assert_eq!(
        reply_for(&r, json!(3)),
        &Ok(json!({"outcome": {"outcome": "cancelled"}})),
        "the waiting request is answered cancelled when the turn is stopped"
    );
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Interrupted]);
    let items = items_of(&r.events);
    let command = items
        .iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(command.status, ItemStatus::Cancelled);
    // The late update after the cancel is still taken, in a new message after the command.
    assert!(text_of(&r.events).ends_with(" Stopping."));
    assert_eq!(r.tr.pending_permissions(), 0);
}

#[test]
fn refusal_fails_the_turn_and_max_tokens_says_why() {
    let r = checked("synthetic-refusal.jsonl");
    let o = outcomes(&r.events);
    assert!(matches!(&o[0], TurnOutcome::Failed { message } if message.contains("declined")));
    assert_eq!(o[1], TurnOutcome::Completed);
    let notices: Vec<String> = items_of(&r.events)
        .into_iter()
        .filter_map(|i| match i.kind {
            ItemKind::Notice { text } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(notices.len(), 1);
    assert!(notices[0].contains("length limit"), "{notices:?}");
}

#[test]
fn auth_required_is_not_signed_in_with_the_command() {
    let r = checked("synthetic-auth-required.jsonl");
    assert_eq!(r.init.as_ref().unwrap().auth_methods.len(), 1);
    match r.setup_error {
        Some(ProviderError::NotSignedIn(m)) => assert!(m.contains("`test-agent login`"), "{m}"),
        other => panic!("{other:?}"),
    }
    assert!(r.events.is_empty());
    // Nothing was sent back to the agent, in particular no `authenticate`.
    assert!(r.replies.is_empty());
}

#[test]
fn a_loaded_session_swallows_the_replay() {
    let r = checked("synthetic-session-load-replay.jsonl");
    assert_eq!(
        r.events[0],
        AgentEvent::SessionStarted {
            resume: Some("sess_789xyz".into()),
            model: None
        }
    );
    let items = items_of(&r.events);
    assert_eq!(items.len(), 1, "only the live turn's message: {items:?}");
    assert_eq!(text_of(&r.events), "And Germany's is Berlin.");
    assert_eq!(r.tr.options().current_mode().as_deref(), Some("code"));
}

#[test]
fn file_system_and_terminal_requests_are_refused() {
    let r = checked("synthetic-fs-request.jsonl");
    for id in [10, 11, 12] {
        assert_eq!(reply_for(&r, json!(id)), &Err(-32601), "request {id}");
    }
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Completed]);
    assert_eq!(text_of(&r.events), "I'll use my own tools.");
}

#[test]
fn unknown_update_kinds_are_skipped() {
    let r = checked("synthetic-unknown-updates.jsonl");
    assert_eq!(text_of(&r.events), "Still here.");
    assert_eq!(reply_for(&r, json!(99)), &Err(-32601));
    let items = items_of(&r.events);
    // The tool of an unknown kind is a generic tool; its unknown status keeps it open until
    // the turn ends.
    let tool = items
        .iter()
        .find(|i| matches!(i.kind, ItemKind::Tool { .. }))
        .unwrap();
    assert_eq!(tool.status, ItemStatus::Completed);
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Completed]);
}

#[test]
fn every_fixture_is_covered() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures");
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| n.ends_with(".jsonl"))
        .collect();
    names.sort();
    for n in &names {
        assert!(
            n.starts_with("synthetic-"),
            "{n}: fixtures written by hand are named synthetic-*"
        );
        // Every one passes the rules, whatever else its own test checks.
        checked(n);
    }
    assert_eq!(names.len(), 14);
}
