//! The translator's behaviour on inputs the transcripts do not cover.

use super::*;
use pp_provider::testing::{check_stream, check_stream_turns, items_of};
use serde_json::json;

fn tr() -> Translator {
    let mut t = Translator::new(PathBuf::from(if cfg!(windows) { r"C:\w" } else { "/w" }));
    t.set_thread("main");
    t
}

fn evs(outs: Vec<Out>) -> Vec<AgentEvent> {
    outs.into_iter()
        .filter_map(|o| match o {
            Out::Event(e) => Some(e),
            _ => None,
        })
        .collect()
}

fn note(t: &mut Translator, method: &str, params: Value) -> Vec<AgentEvent> {
    evs(t.on_notification(method, &params))
}

#[test]
fn a_helper_agents_items_belong_to_it_and_other_threads_turns_are_ignored() {
    let mut t = tr();
    t.begin_turn();
    let mut all = Vec::new();
    all.extend(note(
        &mut t,
        "item/started",
        json!({"threadId": "main", "turnId": "u", "item": {
        "type": "collabAgentToolCall", "id": "spawn", "tool": "spawnAgent", "status": "inProgress",
        "senderThreadId": "main", "receiverThreadIds": ["kid"], "prompt": "look around",
        "agentsStates": {}}}),
    ));
    all.extend(note(
        &mut t,
        "item/started",
        json!({"threadId": "kid", "turnId": "k", "item": {
        "type": "commandExecution", "id": "c", "command": "ls", "cwd": "/w", "status": "inProgress",
        "commandActions": []}}),
    ));
    // The helper's own turn ending is not ours.
    all.extend(note(
        &mut t,
        "turn/completed",
        json!({"threadId": "kid", "turn": {"id": "k", "items": [], "status": "completed"}}),
    ));
    assert!(t.turn_open());
    all.extend(t.finish_turn(TurnOutcome::Completed));
    assert_eq!(check_stream_turns(&all, 1), Ok(()));
    let items = items_of(&all);
    let child = items.iter().find(|i| i.id == "1:kid:c").unwrap();
    assert_eq!(child.parent_id.as_deref(), Some("1:spawn"));
    assert!(matches!(items[0].kind, ItemKind::SubAgent { .. }));
}

#[test]
fn output_past_the_cap_is_cut_once_with_a_note() {
    let mut t = tr();
    t.begin_turn();
    let mut all = note(
        &mut t,
        "item/started",
        json!({"threadId": "main", "item": {
        "type": "commandExecution", "id": "c", "command": "yes", "cwd": "/w", "status": "inProgress",
        "commandActions": []}}),
    );
    let chunk = "y\n".repeat(300 * 1024);
    for _ in 0..3 {
        all.extend(note(
            &mut t,
            "item/commandExecution/outputDelta",
            json!({"threadId": "main", "itemId": "c", "delta": chunk}),
        ));
    }
    let streamed: usize = all
        .iter()
        .map(|e| match e {
            AgentEvent::ItemDelta { text, .. } => text.len(),
            _ => 0,
        })
        .sum();
    assert!(streamed <= OUTPUT_CAP + CUT_NOTE.len(), "{streamed}");
    let deltas: Vec<&String> = all
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ItemDelta { text, .. } => Some(text),
            _ => None,
        })
        .collect();
    assert_eq!(deltas.len(), 2);
    assert!(deltas[1].ends_with(CUT_NOTE));
    all.extend(t.finish_turn(TurnOutcome::Interrupted));
    assert_eq!(check_stream(&all), Ok(()));
}

#[test]
fn a_delta_before_its_item_starts_the_item() {
    let mut t = tr();
    t.begin_turn();
    let mut all = note(
        &mut t,
        "item/agentMessage/delta",
        json!({"threadId": "main", "itemId": "m", "delta": "hi"}),
    );
    all.extend(note(
        &mut t,
        "item/started",
        json!({"threadId": "main", "item": {"type": "agentMessage", "id": "m", "text": ""}}),
    ));
    all.extend(note(
        &mut t,
        "item/completed",
        json!({"threadId": "main", "item": {"type": "agentMessage", "id": "m", "text": ""}}),
    ));
    // A late delta for a finished item goes nowhere.
    all.extend(note(
        &mut t,
        "item/agentMessage/delta",
        json!({"threadId": "main", "itemId": "m", "delta": "late"}),
    ));
    all.extend(t.finish_turn(TurnOutcome::Completed));
    assert_eq!(check_stream_turns(&all, 1), Ok(()));
    let items = items_of(&all);
    assert_eq!(items.len(), 1);
    assert_eq!(
        items[0].kind,
        ItemKind::AssistantMessage { text: "hi".into() }
    );
}

#[test]
fn unknown_notifications_and_bad_params_produce_nothing() {
    let mut t = tr();
    t.begin_turn();
    for (m, p) in [
        ("brand/new", json!({"x": 1})),
        ("brand/new", json!(null)),
        ("item/started", json!({"item": 5})),
        ("item/completed", json!(null)),
        ("item/agentMessage/delta", json!({"delta": 3})),
        ("turn/plan/updated", json!({"plan": "x"})),
        ("thread/tokenUsage/updated", json!({"tokenUsage": null})),
        ("account/rateLimits/updated", json!([])),
        ("turn/diff/updated", json!({})),
    ] {
        let out = t.on_notification(m, &p);
        // Only a plan with no steps may show (an empty to-do list); nothing panics.
        assert!(out.len() <= 2, "{m}: {out:?}");
    }
    assert!(t.turn_open());
}

#[test]
fn an_unknown_item_type_is_a_tool() {
    let mut t = tr();
    t.begin_turn();
    let mut all = note(
        &mut t,
        "item/completed",
        json!({"threadId": "main", "item": {"type": "teleport", "id": "z", "where": "mars"}}),
    );
    all.extend(t.finish_turn(TurnOutcome::Completed));
    assert_eq!(check_stream_turns(&all, 1), Ok(()));
    let items = items_of(&all);
    assert!(matches!(&items[0].kind, ItemKind::Tool { name, .. } if name == "teleport"));
}

#[test]
fn requests_it_does_not_serve_are_refused_so_codex_never_waits() {
    let mut t = tr();
    let out = t.on_request(json!(5), "account/chatgptAuthTokens/refresh", &json!({}));
    assert!(matches!(
        &out[..],
        [Out::ReplyError {
            code: METHOD_NOT_FOUND,
            ..
        }]
    ));
    let out = t.on_request(json!(6), "item/tool/call", &json!({"tool": "x"}));
    assert_eq!(
        out,
        vec![Out::Reply {
            id: json!(6),
            result: json!({"success": false, "errorMessage": "This app does not provide that tool."})
        }]
    );
    t.begin_turn();
    let out = t.on_request(
        json!(7),
        "mcpServer/elicitation/request",
        &json!({"threadId": "main"}),
    );
    assert_eq!(
        out[0],
        Out::Reply {
            id: json!(7),
            result: json!({"action": "decline"})
        }
    );
    assert!(
        matches!(&out[1], Out::Event(AgentEvent::ItemStarted { item }) if matches!(item.kind, ItemKind::Notice { .. }))
    );
}

#[test]
fn permission_requests_grant_what_was_asked_or_nothing() {
    let mut t = tr();
    t.begin_turn();
    let asked = json!({"network": {"enabled": true}, "fileSystem": null});
    let out = evs(t.on_request(
        json!(1),
        "item/permissions/requestApproval",
        &json!({
        "threadId": "main", "turnId": "u", "itemId": "i", "startedAtMs": 0, "cwd": "/w",
        "reason": "Needs the network", "permissions": asked}),
    ));
    let AgentEvent::ApprovalRequested {
        request_id,
        request,
        ..
    } = &out[0]
    else {
        panic!("{out:?}")
    };
    assert!(matches!(request, ApprovalRequest::Tool { name, .. } if name == "request_permissions"));
    let r = t
        .approval_reply(request_id, &ApprovalDecision::ApproveForThread)
        .unwrap();
    assert_eq!(
        r.result,
        json!({"permissions": {"network": {"enabled": true}}, "scope": "session"})
    );

    let out = evs(t.on_request(
        json!(2),
        "item/permissions/requestApproval",
        &json!({
        "threadId": "main", "permissions": asked}),
    ));
    let AgentEvent::ApprovalRequested { request_id, .. } = &out[0] else {
        panic!()
    };
    let r = t
        .approval_reply(request_id, &ApprovalDecision::Deny { message: None })
        .unwrap();
    assert_eq!(r.result, json!({"permissions": {}, "scope": "turn"}));
    assert_eq!(r.steer, None);
}

#[test]
fn answering_the_wrong_kind_or_twice_is_an_error_and_keeps_the_request() {
    let mut t = tr();
    t.begin_turn();
    let out = evs(t.on_request(json!(1), "item/tool/requestUserInput", &json!({
        "threadId": "main", "itemId": "q", "questions": [{"id": "a", "header": "", "question": "?", "options": null}]})));
    let AgentEvent::QuestionAsked { request_id, .. } = &out[0] else {
        panic!()
    };
    assert!(t
        .approval_reply(request_id, &ApprovalDecision::Approve)
        .is_err());
    let (id, result) = t.answer_reply(request_id, &[]).unwrap();
    assert_eq!(id, json!(1));
    assert_eq!(result, json!({"answers": {"a": {"answers": []}}}));
    assert!(t.answer_reply(request_id, &[]).is_err());
}

#[test]
fn a_resolved_request_can_no_longer_be_answered() {
    let mut t = tr();
    t.begin_turn();
    let out = evs(t.on_request(
        json!(3),
        "item/commandExecution/requestApproval",
        &json!({
        "threadId": "main", "itemId": "c", "command": "rm -rf build"}),
    ));
    let AgentEvent::ApprovalRequested { request_id, .. } = &out[0] else {
        panic!()
    };
    t.on_notification(
        "serverRequest/resolved",
        &json!({"threadId": "main", "requestId": 3}),
    );
    assert!(t
        .approval_reply(request_id, &ApprovalDecision::Approve)
        .is_err());
}

#[test]
fn closing_mid_turn_interrupts_it_then_closes() {
    let mut t = tr();
    t.begin_turn();
    let mut all = note(
        &mut t,
        "item/started",
        json!({"threadId": "main", "item": {"type": "reasoning", "id": "r"}}),
    );
    all.extend(t.close_events());
    assert_eq!(check_stream_turns(&all, 1), Ok(()));
    assert_eq!(
        all[all.len() - 2],
        AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Interrupted
        }
    );
    assert_eq!(all.last(), Some(&AgentEvent::Closed { error: None }));
    // Nothing more happens after the turn is gone.
    assert!(t.finish_turn(TurnOutcome::Completed).is_empty());
}

#[test]
fn notices_wait_for_a_turn() {
    let mut t = tr();
    assert!(note(&mut t, "warning", json!({"message": "Config is old"})).is_empty());
    t.begin_turn();
    let shown = evs(t.turn_accepted(&json!({"turn": {"id": "u1"}})));
    assert_eq!(shown.len(), 2);
    assert!(
        matches!(&shown[0], AgentEvent::ItemStarted { item } if item.kind == ItemKind::Notice { text: "Config is old.".into() })
    );
    assert_eq!(t.codex_turn_id(), Some("u1"));
}

#[test]
fn a_failed_turn_without_an_error_uses_the_last_error_notification() {
    let mut t = tr();
    t.begin_turn();
    note(
        &mut t,
        "error",
        json!({"threadId": "main", "willRetry": false, "error": {"message": "usage limit reached", "additionalDetails": "Try again at 5pm."}}),
    );
    let out = note(
        &mut t,
        "turn/completed",
        json!({"threadId": "main", "turn": {"id": "u", "status": "failed", "error": null}}),
    );
    assert_eq!(
        out,
        vec![AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Failed {
                message: "usage limit reached. Try again at 5pm.".into()
            }
        }]
    );
}

#[test]
fn thread_started_reads_the_answer() {
    assert_eq!(
        thread_started(&json!({"thread": {"id": "t1"}, "model": "m"})),
        Some(("t1".into(), Some("m".into())))
    );
    assert_eq!(thread_started(&json!({"thread": {}})), None);
}
