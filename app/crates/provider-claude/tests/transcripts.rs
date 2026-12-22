//! Every transcript in `tests/fixtures/` through the translator.
//!
//! The fixtures without `synthetic-` in their name were recorded from Claude Code 2.1.332 on
//! Windows (December 2026), then trimmed and anonymised. A line `{"__sent": ...}` is what the
//! app wrote to the program at that point (a message, an interrupt, an answer); the replay
//! tells the translator about it the way the session does.

use std::path::PathBuf;

use pp_protocol::common::ChangeKind;
use pp_protocol::timeline::{ApprovalRequest, ItemKind, ItemStatus, TodoStatus};
use pp_provider::testing::{check_stream_turns, items_of, outcomes, text_of};
use pp_provider::{AgentEvent, AgentItem, TurnOutcome};
use pp_provider_claude::translate::{is_unknown_conversation, Translator};
use serde_json::Value;

const CWD: &str = r"C:\work\project";

struct Replay {
    events: Vec<AgentEvent>,
    turns: usize,
    unknown_conversation: bool,
}

fn replay(name: &str) -> Replay {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{name}: {e}"));
    let mut tr = Translator::new(CWD);
    let mut events = Vec::new();
    let mut turns = 0;
    let mut unknown_conversation = false;
    for (n, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let v: Value = serde_json::from_str(line).unwrap_or_else(|e| panic!("{name}:{n}: {e}"));
        if let Some(sent) = v.get("__sent") {
            match sent.get("type").and_then(Value::as_str) {
                Some("user") => {
                    turns += 1;
                    events.extend(tr.begin_turn());
                }
                Some("control_request") => {
                    if sent.pointer("/request/subtype").and_then(Value::as_str) == Some("interrupt")
                    {
                        tr.interrupt_requested();
                    }
                }
                Some("control_response") => {
                    let id = sent
                        .pointer("/response/request_id")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    let deny = sent
                        .pointer("/response/response/behavior")
                        .and_then(Value::as_str)
                        == Some("deny");
                    if let Some(p) = tr.take_pending(id) {
                        if deny {
                            if let Some(t) = p.tool_use_id() {
                                tr.note_denied(t);
                            }
                        }
                    }
                }
                _ => {}
            }
            continue;
        }
        if v.get("type").and_then(Value::as_str) == Some("control_response") {
            continue;
        }
        if is_unknown_conversation(&v) {
            unknown_conversation = true;
            continue;
        }
        let step = tr.on_line(&v, n as u64 * 10);
        events.extend(step.events);
    }
    Replay {
        events,
        turns,
        unknown_conversation,
    }
}

fn checked(name: &str) -> Replay {
    let r = replay(name);
    if let Err(problems) = check_stream_turns(&r.events, r.turns) {
        panic!(
            "{name} breaks the rules:\n{}\n\nevents: {:#?}",
            problems.join("\n"),
            r.events
        );
    }
    r
}

fn items(r: &Replay) -> Vec<AgentItem> {
    items_of(&r.events)
}

fn find(items: &[AgentItem], pred: impl Fn(&ItemKind) -> bool) -> &AgentItem {
    items
        .iter()
        .find(|i| pred(&i.kind))
        .unwrap_or_else(|| panic!("no such item in {items:#?}"))
}

fn session_ids(r: &Replay) -> Vec<String> {
    r.events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::SessionStarted { resume, .. } => resume.clone(),
            _ => None,
        })
        .collect()
}

#[test]
fn every_fixture_follows_the_rules() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures");
    let mut n = 0;
    for entry in std::fs::read_dir(dir).unwrap() {
        let name = entry.unwrap().file_name().to_string_lossy().into_owned();
        if name.ends_with(".jsonl") {
            checked(&name);
            n += 1;
        }
    }
    assert!(n >= 15, "only {n} fixtures");
}

#[test]
fn plain_answer() {
    let r = checked("plain-answer.jsonl");
    assert_eq!(text_of(&r.events), "hello");
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Completed]);
    assert_eq!(
        session_ids(&r),
        vec!["00000000-0000-4000-8000-000000000001".to_owned()]
    );
    assert!(r.events.iter().any(|e| matches!(
        e,
        AgentEvent::SessionStarted { model: Some(m), .. } if m == "claude-haiku-5-5"
    )));
    let usage = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::Usage(u) => Some(u.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(usage.output_tokens, Some(4));
    assert_eq!(usage.context_window, Some(1_000_000));
    assert!(usage.cost_usd.unwrap() > 0.0);
    let limits = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::RateLimits(l) => Some(l.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(limits.windows[0].label, "week");
    assert!(limits.windows[0].used_percent.is_some());
}

#[test]
fn thinking_is_streamed_as_reasoning_and_a_command_is_approved_for_the_thread() {
    let r = checked("thinking-and-always-allow.jsonl");
    let items = items(&r);
    let reasoning = find(&items, |k| matches!(k, ItemKind::Reasoning { .. }));
    let ItemKind::Reasoning { text } = &reasoning.kind else {
        unreachable!()
    };
    assert!(
        text.starts_with("I'm going to make the subdirectory"),
        "{text}"
    );
    assert!(r.events.iter().any(|e| matches!(
        e,
        AgentEvent::ItemDelta { item_id, .. } if *item_id == reasoning.id
    )));
    let approval = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::ApprovalRequested { request, .. } => Some(request.clone()),
            _ => None,
        })
        .unwrap();
    assert!(
        matches!(approval, ApprovalRequest::Command { ref command, .. } if command == "mkdir sub")
    );
    let cmd = find(&items, |k| matches!(k, ItemKind::Command { .. }));
    let ItemKind::Command {
        command, exit_code, ..
    } = &cmd.kind
    else {
        unreachable!()
    };
    assert_eq!(command, "mkdir sub");
    assert_eq!(*exit_code, Some(0));
    let write = find(&items, |k| matches!(k, ItemKind::FileChange { .. }));
    let ItemKind::FileChange { changes } = &write.kind else {
        unreachable!()
    };
    assert_eq!(changes[0].path, "a.txt");
    assert_eq!(changes[0].change, ChangeKind::Added);
}

#[test]
fn commands_reads_searches_edits_and_new_files() {
    let r = checked("tools-approved.jsonl");
    let items = items(&r);

    let cmd = find(&items, |k| matches!(k, ItemKind::Command { .. }));
    let ItemKind::Command {
        command,
        output,
        exit_code,
        duration_ms,
        ..
    } = &cmd.kind
    else {
        unreachable!()
    };
    assert_eq!(command, "echo hi");
    assert_eq!(output, "hi");
    assert_eq!(*exit_code, Some(0));
    assert!(duration_ms.is_some());
    assert_eq!(cmd.status, ItemStatus::Completed);

    let read = find(&items, |k| matches!(k, ItemKind::FileRead { .. }));
    assert_eq!(
        read.kind,
        ItemKind::FileRead {
            paths: vec!["hello.txt".into()]
        }
    );

    let search = find(&items, |k| matches!(k, ItemKind::Search { .. }));
    let ItemKind::Search {
        query,
        path,
        summary,
    } = &search.kind
    else {
        unreachable!()
    };
    assert_eq!(query, "two");
    assert_eq!(path.as_deref(), Some("C:/work/project"));
    assert_eq!(summary.as_deref(), Some("hello.txt:2:two"));

    let changes: Vec<_> = items
        .iter()
        .filter_map(|i| match &i.kind {
            ItemKind::FileChange { changes } => Some(changes[0].clone()),
            _ => None,
        })
        .collect();
    assert_eq!(changes.len(), 2);
    assert_eq!(changes[0].path, "hello.txt");
    assert_eq!(changes[0].change, ChangeKind::Modified);
    assert_eq!((changes[0].added, changes[0].removed), (1, 1));
    assert_eq!(
        changes[0].patch.as_deref(),
        Some("--- a/hello.txt\n+++ b/hello.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n")
    );
    assert_eq!(changes[1].path, "new.txt");
    assert_eq!(changes[1].change, ChangeKind::Added);
    assert_eq!((changes[1].added, changes[1].removed), (1, 0));

    // Edit and Write were asked about; the read-only steps were not.
    let asked: Vec<_> = r
        .events
        .iter()
        .filter(|e| matches!(e, AgentEvent::ApprovalRequested { .. }))
        .collect();
    assert_eq!(asked.len(), 2);
    // ToolSearch is Claude Code looking up one of its own tools: not shown.
    assert!(!items
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::Tool { name, .. } if name == "ToolSearch")));
    assert!(text_of(&r.events).contains("todo"));
}

#[test]
fn a_denied_write_is_cancelled_and_the_turn_goes_on() {
    let r = checked("approval-denied.jsonl");
    let items = items(&r);
    let write = find(&items, |k| matches!(k, ItemKind::FileChange { .. }));
    assert_eq!(write.status, ItemStatus::Cancelled);
    let commands: Vec<_> = items
        .iter()
        .filter(|i| matches!(i.kind, ItemKind::Command { .. }))
        .collect();
    assert_eq!(commands.len(), 2);
    assert!(commands.iter().all(|c| c.status == ItemStatus::Completed));
    // The second mkdir was not asked about: the first approval covered it for the session.
    let asked = r
        .events
        .iter()
        .filter(|e| matches!(e, AgentEvent::ApprovalRequested { .. }))
        .count();
    assert_eq!(asked, 2);
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Completed]);
    assert!(text_of(&r.events).contains("refused"));
}

#[test]
fn plan_mode_asks_to_approve_the_plan() {
    let r = checked("plan-mode.jsonl");
    let items = items(&r);
    let plan = find(&items, |k| matches!(k, ItemKind::Plan { .. }));
    assert_eq!(
        plan.kind,
        ItemKind::Plan {
            markdown: "Create plan.txt containing the word \"hi\" using Write.\n".into()
        }
    );
    assert_eq!(plan.status, ItemStatus::Completed);
    let plan_request = r.events.iter().find_map(|e| match e {
        AgentEvent::ApprovalRequested {
            request: ApprovalRequest::Plan { markdown },
            ..
        } => Some(markdown.clone()),
        _ => None,
    });
    assert!(plan_request.unwrap().contains("plan.txt"));
    // The plan file Claude Code writes for itself is its own notebook, not a change to the
    // project: it is not shown as one (the plan is the `Plan` item).
    assert!(!items
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::FileChange { changes }
        if changes[0].path.starts_with("C:/Users/person/.claude/plans/"))));
    assert!(items
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::FileChange { changes }
        if changes[0].path == "plan.txt")));
}

#[test]
fn a_question_is_asked_with_its_options() {
    let r = checked("question.jsonl");
    let q = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::QuestionAsked { questions, .. } => Some(questions.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(q.len(), 1);
    assert_eq!(q[0].id, "Tea or coffee?");
    assert_eq!(q[0].header.as_deref(), Some("Drink"));
    assert_eq!(
        q[0].options
            .iter()
            .map(|o| o.label.as_str())
            .collect::<Vec<_>>(),
        vec!["Tea", "Coffee"]
    );
    // The question is not also shown as a tool.
    assert!(!items(&r)
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::Tool { name, .. } if name == "AskUserQuestion")));
    assert_eq!(text_of(&r.events), "Tea");
}

#[test]
fn an_unknown_model_fails_the_turn_with_claude_codes_words() {
    let r = checked("error-unknown-model.jsonl");
    let outcome = outcomes(&r.events);
    let [TurnOutcome::Failed { message }] = outcome.as_slice() else {
        panic!("{outcome:?}")
    };
    assert!(message.contains("no-such-model-xyz"), "{message}");
}

/// Claude Code started with `--resume <id it does not know>` prints this `result` and exits
/// (the process ended with code 1 and "No conversation found ..." on standard error). The
/// session sees it while starting, before any message is sent, and starts a new
/// conversation instead (see `real_program.rs`, `resume_*`).
#[test]
fn a_conversation_that_is_gone_is_recognised() {
    let r = replay("resume-unknown.jsonl");
    assert!(r.unknown_conversation);
    assert!(r.events.is_empty());
    assert_eq!(r.turns, 0);
}

#[test]
fn a_sub_agent_and_its_children() {
    let r = checked("subagent.jsonl");
    let items = items(&r);
    let sub = find(&items, |k| matches!(k, ItemKind::SubAgent { .. }));
    let ItemKind::SubAgent {
        name,
        prompt,
        summary,
        model,
    } = &sub.kind
    else {
        unreachable!()
    };
    assert_eq!(name.as_deref(), Some("Explore"));
    assert!(prompt.starts_with("Make exactly one Glob call"));
    assert!(
        summary.as_deref().unwrap().contains("2 matches"),
        "{summary:?}"
    );
    assert_eq!(model.as_deref(), Some("claude-haiku-5-5"));
    let glob = find(&items, |k| matches!(k, ItemKind::Search { .. }));
    assert_eq!(glob.parent_id.as_deref(), Some(sub.id.as_str()));
    let ItemKind::Search { query, summary, .. } = &glob.kind else {
        unreachable!()
    };
    assert_eq!(query, "*.txt");
    assert_eq!(summary.as_deref(), Some("a.txt\nb.txt"));
}

#[test]
fn an_interrupted_command_is_cancelled_and_the_next_turn_works() {
    let r = checked("interrupt.jsonl");
    assert_eq!(
        outcomes(&r.events),
        vec![TurnOutcome::Interrupted, TurnOutcome::Completed]
    );
    let items = items(&r);
    let cmd = find(&items, |k| matches!(k, ItemKind::Command { .. }));
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    assert!(text_of(&r.events).ends_with("ok"));
    assert_eq!(
        session_ids(&r).len(),
        1,
        "the id did not change between turns"
    );
}

#[test]
fn a_resumed_conversation_keeps_its_id() {
    let r = checked("resume-with-image.jsonl");
    assert_eq!(
        session_ids(&r),
        vec!["00000000-0000-4000-8000-000000000001".to_owned()]
    );
    assert!(text_of(&r.events).contains("hello.txt"));
}

#[test]
fn todos_are_one_item_updated_in_place() {
    let r = checked("synthetic-todos.jsonl");
    let todo_events: Vec<_> = r
        .events
        .iter()
        .filter(|e| match e {
            AgentEvent::ItemStarted { item }
            | AgentEvent::ItemUpdated { item }
            | AgentEvent::ItemCompleted { item } => matches!(item.kind, ItemKind::Todos { .. }),
            _ => false,
        })
        .collect();
    assert_eq!(todo_events.len(), 4, "start, two updates, completion");
    let items = items(&r);
    let todos = find(&items, |k| matches!(k, ItemKind::Todos { .. }));
    let ItemKind::Todos { entries } = &todos.kind else {
        unreachable!()
    };
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().all(|e| e.status == TodoStatus::Done));
    assert_eq!(todos.status, ItemStatus::Completed);
}

#[test]
fn web_mcp_notebook_multi_edit_and_a_failed_command() {
    let r = checked("synthetic-web-mcp-and-edits.jsonl");
    let items = items(&r);
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::Web { query: Some(q), url: None, summary: Some(_) } if q == "rust unified diff crate")));
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::Web { url: Some(u), .. } if u == "https://example.com/docs")));
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::Tool { name, server: Some(s), output: Some(o), .. }
            if name == "search_issues" && s == "github" && o == "2 issues found")));
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::FileChange { changes } if changes[0].path == "analysis.ipynb")));
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::FileChange { changes }
            if changes[0].path == "src/lib.rs" && changes[0].added == 2 && changes[0].removed == 2)));
    let failed = find(&items, |k| matches!(k, ItemKind::Command { .. }));
    assert_eq!(failed.status, ItemStatus::Failed);
    let ItemKind::Command { exit_code, .. } = &failed.kind else {
        unreachable!()
    };
    assert_eq!(*exit_code, Some(101));
    assert!(items.iter().any(|i| matches!(&i.kind,
        ItemKind::Tool { name, server: None, title: Some(t), .. } if name == "Skill" && t == "Review the change")));
}

#[test]
fn notices_limits_and_a_changed_session_id() {
    let r = checked("synthetic-notices.jsonl");
    let notices: Vec<_> = items(&r)
        .into_iter()
        .filter_map(|i| match i.kind {
            ItemKind::Notice { text } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(notices.len(), 2, "{notices:?}");
    assert!(notices[0].contains("overloaded") && notices[0].contains("attempt 1 of 10"));
    assert!(notices[1].contains("compacted"));
    let limits = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::RateLimits(l) => Some(l.clone()),
            _ => None,
        })
        .unwrap();
    let five = limits
        .windows
        .iter()
        .find(|w| w.label == "5 hours")
        .unwrap();
    assert_eq!(five.used_percent, Some(91.0));
    assert_eq!(five.status.as_deref(), Some("allowed_warning"));
    assert_eq!(session_ids(&r).len(), 2, "a new id is announced again");
    let usage = r
        .events
        .iter()
        .find_map(|e| match e {
            AgentEvent::Usage(u) => Some(u.clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(usage.context_used, Some(20_107));
    assert_eq!(text_of(&r.events), "Still here.");
}

#[test]
fn an_interrupt_while_an_approval_waits() {
    let r = checked("synthetic-interrupt-during-approval.jsonl");
    assert_eq!(outcomes(&r.events), vec![TurnOutcome::Interrupted]);
    let items = items(&r);
    let cmd = find(&items, |k| matches!(k, ItemKind::Command { .. }));
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    let msg = find(&items, |k| matches!(k, ItemKind::AssistantMessage { .. }));
    assert_eq!(
        msg.kind,
        ItemKind::AssistantMessage {
            text: "I'll remove it.".into()
        }
    );
}

fn line(tr: &mut Translator, v: Value) -> Vec<AgentEvent> {
    tr.on_line(&v, 0).events
}

fn says(text: &str) -> Value {
    serde_json::json!({"type": "assistant", "message": {"id": format!("m-{text}"), "role": "assistant",
        "content": [{"type": "text", "text": text}]}})
}

fn ends() -> Value {
    serde_json::json!({"type": "result", "subtype": "success", "is_error": false, "result": "ok"})
}

/// A command left running has ended and Claude Code goes on without a message.
#[test]
fn work_begun_without_a_message_is_a_turn_of_its_own() {
    let mut tr = Translator::new(CWD);
    tr.begin_turn();
    line(&mut tr, says("first"));
    line(&mut tr, ends());
    assert!(!tr.is_turn_active());

    let events = line(&mut tr, says("the build has ended"));
    assert!(matches!(events[0], AgentEvent::TurnStarted), "{events:?}");
    assert!(events.len() > 1 && tr.is_own_turn());
    let events = line(&mut tr, ends());
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Completed
        }
    )));
    assert!(!tr.is_turn_active());
}

/// What still comes of a turn that was stopped and given up on is not new work.
#[test]
fn the_rest_of_a_turn_that_was_cut_short_starts_nothing() {
    let mut tr = Translator::new(CWD);
    tr.begin_turn();
    tr.end_turn(TurnOutcome::Interrupted);
    assert!(line(&mut tr, says("late")).is_empty());
    assert!(line(&mut tr, ends()).is_empty());
    assert!(!line(&mut tr, says("by itself")).is_empty());
}
