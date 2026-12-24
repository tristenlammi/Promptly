//! The real session code against a scripted ACP agent (`src/bin/pp-fake-acp.rs`) started as
//! a child process: process handling, request and answer matching, permissions, cancel,
//! death and shutdown, for real.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pp_protocol::api::providers::AuthStatus;
use pp_protocol::timeline::{ApprovalDecision, InputPart, ItemKind, ItemStatus};
use pp_protocol::{Access, Mode};
use pp_provider::testing::{
    check_stream_turns, collect_turn, collect_until, items_of, outcomes, text_of,
};
use pp_provider::{
    AgentEvent, AgentSession, Provider, ProviderError, SessionConfig, TurnInput, TurnOutcome,
};
use pp_provider_acp::{AcpAgent, AcpProvider};
use serde_json::{json, Value};
use tokio::sync::mpsc;

const WAIT: Duration = Duration::from_secs(20);

struct Fake {
    provider: AcpProvider,
    dir: tempfile::TempDir,
    log: PathBuf,
}

impl Fake {
    fn new(script: Value) -> Fake {
        Self::with(script, |a| a)
    }

    fn with(script: Value, change: impl FnOnce(AcpAgent) -> AcpAgent) -> Fake {
        let dir = tempfile::tempdir().unwrap();
        let script_path = dir.path().join("script.json");
        std::fs::write(&script_path, serde_json::to_string(&script).unwrap()).unwrap();
        let log = dir.path().join("received.jsonl");
        let leak = |p: &Path| -> &'static str {
            Box::leak(p.to_string_lossy().into_owned().into_boxed_str())
        };
        let args: &'static [&'static str] =
            Box::leak(vec![leak(&script_path), leak(&log)].into_boxed_slice());
        let agent = AcpAgent {
            sign_in_command: Some("fake-acp login"),
            ..AcpAgent::new(
                "fake-acp",
                "Fake ACP",
                env!("CARGO_BIN_EXE_pp-fake-acp"),
                args,
            )
        };
        Fake {
            provider: AcpProvider::new(change(agent)),
            dir,
            log,
        }
    }

    fn work(&self) -> PathBuf {
        let w = self.dir.path().join("work");
        std::fs::create_dir_all(&w).unwrap();
        w
    }

    fn config(&self) -> SessionConfig {
        SessionConfig {
            thread_id: "t1".into(),
            cwd: self.work(),
            model: None,
            effort: None,
            mode: Mode::Build,
            access: Access::AutoEdit,
            resume: None,
            fork: false,
            resume_at: None,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            talk_only: None,
            helper: None,
        }
    }

    /// Every message the client sent, in order.
    fn received(&self) -> Vec<Value> {
        std::fs::read_to_string(&self.log)
            .unwrap_or_default()
            .lines()
            .filter_map(|l| serde_json::from_str(l).ok())
            .collect()
    }

    fn sent(&self, method: &str) -> Vec<Value> {
        self.received()
            .into_iter()
            .filter(|m| m["method"] == method)
            .collect()
    }

    async fn start(&self) -> (Box<dyn AgentSession>, mpsc::UnboundedReceiver<AgentEvent>) {
        self.start_with(self.config()).await
    }

    async fn start_with(
        &self,
        config: SessionConfig,
    ) -> (Box<dyn AgentSession>, mpsc::UnboundedReceiver<AgentEvent>) {
        let (tx, rx) = mpsc::unbounded_channel();
        let s = self
            .provider
            .start_session(config, tx)
            .await
            .unwrap_or_else(|e| panic!("start_session failed: {e}"));
        (s, rx)
    }
}

fn init(caps: Value) -> Value {
    json!({"recv": "initialize", "reply": {
        "protocolVersion": 1, "agentCapabilities": caps,
        "agentInfo": {"name": "fake", "version": "1.0.0"}, "authMethods": []
    }})
}

fn new_session(result: Value) -> Value {
    json!({"recv": "session/new", "reply": result})
}

fn update(u: Value) -> Value {
    json!({"send": {"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "sess-1", "update": u}}})
}

fn chunk(text: &str) -> Value {
    update(
        json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}),
    )
}

fn input(text: &str) -> TurnInput {
    TurnInput {
        parts: vec![InputPart::Text { text: text.into() }],
        model: None,
        effort: None,
        mode: Mode::Build,
        access: Access::AutoEdit,
        rules: Default::default(),
        hooks: Vec::new(),
    }
}

/// Modes that cover every setting, so no "no such mode" notice is in the way.
fn all_modes() -> Value {
    json!({"currentModeId": "autoEdit", "availableModes": [
        {"id": "default", "name": "Default"}, {"id": "autoEdit", "name": "Auto edit"},
        {"id": "yolo", "name": "YOLO"}, {"id": "plan", "name": "Plan"}]})
}

#[tokio::test]
async fn a_turn_streams_and_completes() {
    let fake = Fake::new(json!([
        init(json!({"promptCapabilities": {"image": false}})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        chunk("Hello "),
        chunk("there."),
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
    ]));
    let (session, mut rx) = fake.start().await;
    let first = collect_until(&mut rx, WAIT, |e| {
        matches!(e, AgentEvent::SessionStarted { .. })
    })
    .await
    .unwrap();
    assert_eq!(
        first.last(),
        Some(&AgentEvent::SessionStarted {
            resume: Some("sess-1".into()),
            model: None
        })
    );

    let image = fake.work().join("shot.png");
    std::fs::write(&image, b"png").unwrap();
    let mut turn = input("hi");
    turn.parts.push(InputPart::Mention {
        path: "src/main.rs".into(),
    });
    turn.parts.push(InputPart::Image {
        path: image.to_string_lossy().into_owned(),
        mime: "image/png".into(),
    });
    session.start_turn(turn).await.unwrap();
    let events = collect_turn(&mut rx, WAIT).await.unwrap();
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(text_of(&events), "Hello there.");
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);

    // What was sent: no file system, no terminal; the folder; no MCP servers; the prompt.
    let init = &fake.sent("initialize")[0];
    assert_eq!(
        init["params"]["clientCapabilities"]["fs"]["readTextFile"],
        false
    );
    assert_eq!(
        init["params"]["clientCapabilities"]["fs"]["writeTextFile"],
        false
    );
    assert_eq!(init["params"]["clientCapabilities"]["terminal"], false);
    let new = &fake.sent("session/new")[0];
    assert_eq!(new["params"]["cwd"], fake.work().to_string_lossy().as_ref());
    assert_eq!(new["params"]["mcpServers"], json!([]));
    let prompt = &fake.sent("session/prompt")[0]["params"];
    assert_eq!(prompt["sessionId"], "sess-1");
    assert_eq!(prompt["prompt"][0], json!({"type": "text", "text": "hi"}));
    assert_eq!(prompt["prompt"][1]["type"], "resource_link");
    assert!(prompt["prompt"][1]["uri"]
        .as_str()
        .unwrap()
        .starts_with("file:///"));
    assert!(prompt["prompt"][1]["uri"]
        .as_str()
        .unwrap()
        .ends_with("work/src/main.rs"));
    // This agent takes no pictures: a note instead of the image.
    assert_eq!(prompt["prompt"][2]["type"], "text");
    assert!(prompt["prompt"][2]["text"]
        .as_str()
        .unwrap()
        .contains("can't take pictures"));

    session.close().await;
    let rest = collect_until(&mut rx, WAIT, |_| false).await.unwrap();
    assert_eq!(rest, vec![AgentEvent::Closed { error: None }]);
}

#[tokio::test]
async fn approving_selects_the_matching_option() {
    let fake = Fake::new(json!([
        init(json!({})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        update(json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "Run ls", "kind": "execute", "status": "pending", "rawInput": {"command": "ls"}})),
        {"request": {"id": 7, "method": "session/request_permission", "params": {"sessionId": "sess-1", "toolCall": {"toolCallId": "c1"},
            "options": [{"optionId": "once", "name": "Allow", "kind": "allow_once"}, {"optionId": "always", "name": "Always", "kind": "allow_always"}, {"optionId": "no", "name": "No", "kind": "reject_once"}]}}},
        {"await_response": 7, "expect": "\"always\""},
        update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed",
            "content": [{"type": "content", "content": {"type": "text", "text": "a.txt\n"}}]})),
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("list")).await.unwrap();
    let mut events = collect_until(&mut rx, WAIT, |e| {
        matches!(e, AgentEvent::ApprovalRequested { .. })
    })
    .await
    .unwrap();
    let Some(AgentEvent::ApprovalRequested {
        request_id,
        request,
        ..
    }) = events.last().cloned()
    else {
        panic!("no approval: {events:?}");
    };
    assert!(
        matches!(request, pp_protocol::timeline::ApprovalRequest::Command { ref command, .. } if command == "ls")
    );
    assert!(session
        .approve("nope", ApprovalDecision::Approve)
        .await
        .is_err());
    session
        .approve(&request_id, ApprovalDecision::ApproveForThread)
        .await
        .unwrap();
    events.extend(collect_turn(&mut rx, WAIT).await.unwrap());
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
    let cmd = items_of(&events)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Completed);
    assert!(matches!(cmd.kind, ItemKind::Command { ref output, .. } if output == "a.txt\n"));
    session.close().await;
}

#[tokio::test]
async fn a_denial_s_message_goes_before_the_next_prompt() {
    let fake = Fake::new(json!([
        init(json!({})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        {"request": {"id": 9, "method": "session/request_permission", "params": {"sessionId": "sess-1",
            "toolCall": {"toolCallId": "c9", "title": "Push to main", "kind": "execute", "rawInput": {"command": "git push"}},
            "options": [{"optionId": "y", "name": "Yes", "kind": "allow_once"}, {"optionId": "n", "name": "No", "kind": "reject_once"}]}}},
        {"await_response": 9, "expect": "\"n\""},
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}},
        {"recv": "session/prompt"},
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("ship it")).await.unwrap();
    let events = collect_until(&mut rx, WAIT, |e| {
        matches!(e, AgentEvent::ApprovalRequested { .. })
    })
    .await
    .unwrap();
    let Some(AgentEvent::ApprovalRequested { request_id, .. }) = events.last().cloned() else {
        panic!("{events:?}");
    };
    session
        .approve(
            &request_id,
            ApprovalDecision::Deny {
                message: Some("Open a pull request instead.".into()),
            },
        )
        .await
        .unwrap();
    collect_turn(&mut rx, WAIT).await.unwrap();
    session.start_turn(input("ok")).await.unwrap();
    collect_turn(&mut rx, WAIT).await.unwrap();
    let prompts = fake.sent("session/prompt");
    let first_block = prompts[1]["params"]["prompt"][0]["text"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(
        first_block.contains("Open a pull request instead."),
        "{first_block}"
    );
    assert!(first_block.contains("Push to main"), "{first_block}");
    assert_eq!(prompts[1]["params"]["prompt"][1]["text"], "ok");
    // Only once.
    assert_eq!(prompts[0]["params"]["prompt"].as_array().unwrap().len(), 1);
    session.close().await;
}

#[tokio::test]
async fn interrupt_cancels_the_waiting_permission_and_ends_once() {
    let fake = Fake::new(json!([
        init(json!({})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        update(json!({"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "rm -rf build", "kind": "execute", "status": "pending"})),
        {"request": {"id": 8, "method": "session/request_permission", "params": {"sessionId": "sess-1", "toolCall": {"toolCallId": "c1"},
            "options": [{"optionId": "y", "name": "Yes", "kind": "allow_once"}, {"optionId": "n", "name": "No", "kind": "reject_once"}]}}},
        {"recv": "session/cancel"},
        {"await_response": 8, "expect": "\"cancelled\""},
        chunk("Stopped."),
        {"respond": "session/prompt", "result": {"stopReason": "cancelled"}}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("clean")).await.unwrap();
    let mut events = collect_until(&mut rx, WAIT, |e| {
        matches!(e, AgentEvent::ApprovalRequested { .. })
    })
    .await
    .unwrap();
    session.interrupt().await.unwrap();
    events.extend(collect_turn(&mut rx, WAIT).await.unwrap());
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(outcomes(&events), vec![TurnOutcome::Interrupted]);
    let cmd = items_of(&events)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    // The cancel named the session; the session is still usable afterwards.
    assert_eq!(
        fake.sent("session/cancel")[0]["params"]["sessionId"],
        "sess-1"
    );
    assert!(
        fake.sent("session/cancel")[0].get("id").is_none(),
        "a notification"
    );
    session.close().await;
    let rest = collect_until(&mut rx, WAIT, |_| false).await.unwrap();
    assert_eq!(rest, vec![AgentEvent::Closed { error: None }]);
}

#[tokio::test]
async fn an_agent_that_never_confirms_the_cancel_is_ended_here() {
    let fake = Fake::new(json!([
        init(json!({})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        chunk("Working"),
        {"recv": "session/cancel"}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("go")).await.unwrap();
    let mut events = collect_until(&mut rx, WAIT, |e| matches!(e, AgentEvent::ItemDelta { .. }))
        .await
        .unwrap();
    session.interrupt().await.unwrap();
    events.extend(collect_turn(&mut rx, WAIT).await.unwrap());
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(outcomes(&events), vec![TurnOutcome::Interrupted]);
    session.close().await;
}

#[tokio::test]
async fn the_program_dying_fails_the_turn_with_its_last_words() {
    let fake = Fake::new(json!([
        init(json!({})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        chunk("Thinking about"),
        {"stderr": "fatal: the model exploded"},
        {"exit": 3}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("go")).await.unwrap();
    let events = collect_until(&mut rx, WAIT, |e| matches!(e, AgentEvent::Closed { .. }))
        .await
        .unwrap();
    check_stream_turns(&events, 1).unwrap();
    match outcomes(&events).as_slice() {
        [TurnOutcome::Failed { message }] => {
            assert!(message.contains("exit code 3"), "{message}");
            assert!(message.contains("the model exploded"), "{message}");
        }
        other => panic!("{other:?}"),
    }
    assert!(matches!(
        events.last(),
        Some(AgentEvent::Closed { error: Some(_) })
    ));
    assert!(session.start_turn(input("again")).await.is_err());
    session.close().await;
    assert!(
        collect_until(&mut rx, Duration::from_millis(300), |_| false)
            .await
            .is_err_and(|e| e.contains("0 event"))
    );
}

#[tokio::test]
async fn authentication_required_is_not_signed_in() {
    let fake = Fake::new(json!([
        {"recv": "initialize", "reply": {"protocolVersion": 1, "agentCapabilities": {},
            "authMethods": [{"id": "agent-login", "name": "Agent login"}]}},
        {"recv": "session/new", "error": {"code": -32000, "message": "Authentication required"}}
    ]));
    let (tx, mut rx) = mpsc::unbounded_channel();
    let err = fake
        .provider
        .start_session(fake.config(), tx)
        .await
        .err()
        .unwrap();
    match err {
        ProviderError::NotSignedIn(m) => assert!(m.contains("`fake-acp login`"), "{m}"),
        other => panic!("{other:?}"),
    }
    assert!(
        fake.sent("authenticate").is_empty(),
        "the app never signs in itself"
    );
    assert!(
        rx.try_recv().is_err(),
        "nothing is sent for a session that never started"
    );
}

#[tokio::test]
async fn a_loaded_session_swallows_its_replay() {
    let fake = Fake::new(json!([
        init(json!({"loadSession": true})),
        {"recv": "session/load"},
        update(json!({"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "old question"}})),
        chunk("old answer"),
        update(json!({"sessionUpdate": "tool_call", "toolCallId": "old", "title": "Read", "kind": "read", "status": "completed"})),
        {"respond": "session/load", "result": {"modes": all_modes()}},
        {"recv": "session/prompt"},
        chunk("new answer"),
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
    ]));
    let mut config = fake.config();
    config.resume = Some("sess-1".into());
    let (session, mut rx) = fake.start_with(config).await;
    session.start_turn(input("next")).await.unwrap();
    let events = collect_turn(&mut rx, WAIT).await.unwrap();
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(
        events[0],
        AgentEvent::SessionStarted {
            resume: Some("sess-1".into()),
            model: None
        }
    );
    assert_eq!(text_of(&events), "new answer");
    assert_eq!(items_of(&events).len(), 1);
    let load = &fake.sent("session/load")[0]["params"];
    assert_eq!(load["sessionId"], "sess-1");
    assert_eq!(load["mcpServers"], json!([]));
    session.close().await;
}

#[tokio::test]
async fn a_failed_load_starts_a_new_session_with_a_notice() {
    let fake = Fake::new(json!([
        init(json!({"loadSession": true})),
        {"recv": "session/load", "error": {"code": -32002, "message": "Resource not found"}},
        new_session(json!({"sessionId": "sess-2", "modes": all_modes()})),
        {"recv": "session/prompt"},
        {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
    ]));
    let mut config = fake.config();
    config.resume = Some("gone".into());
    let (session, mut rx) = fake.start_with(config).await;
    session.start_turn(input("hello")).await.unwrap();
    let events = collect_turn(&mut rx, WAIT).await.unwrap();
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(
        events[0],
        AgentEvent::SessionStarted {
            resume: Some("sess-2".into()),
            model: None
        }
    );
    let notices: Vec<_> = items_of(&events)
        .into_iter()
        .filter(|i| matches!(i.kind, ItemKind::Notice { .. }))
        .collect();
    assert_eq!(notices.len(), 1, "{events:?}");
    session.close().await;
}

#[tokio::test]
async fn plan_mode_and_model_are_set_through_config_options() {
    let options = json!([
        {"id": "mode", "name": "Mode", "category": "mode", "type": "select", "currentValue": "build",
         "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]},
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "p/fast",
         "options": [{"value": "p/fast", "name": "Fast"}, {"value": "p/smart", "name": "Smart"}]}
    ]);
    let mut after_mode = options.clone();
    after_mode[0]["currentValue"] = json!("plan");
    let mut after_model = after_mode.clone();
    after_model[1]["currentValue"] = json!("p/smart");
    let fake = Fake::with(
        json!([
            init(json!({})),
            new_session(json!({"sessionId": "sess-1", "configOptions": options})),
            {"recv": "session/set_config_option", "reply": {"configOptions": after_mode}},
            {"recv": "session/set_config_option", "reply": {"configOptions": after_model}},
            {"recv": "session/prompt"},
            {"respond": "session/prompt", "result": {"stopReason": "end_turn"}}
        ]),
        |a| AcpAgent {
            modes: pp_provider_acp::ModeTable {
                plan: &["plan"],
                build: &["build"],
                supervised: &[],
                auto_edit: &[],
                full_access: &[],
            },
            ..a
        },
    );
    let (session, mut rx) = fake.start().await;
    let mut turn = input("make a plan");
    turn.mode = Mode::Plan;
    turn.model = Some("p/smart".into());
    session.start_turn(turn).await.unwrap();
    let events = collect_turn(&mut rx, WAIT).await.unwrap();
    check_stream_turns(&events, 1).unwrap();
    let sets = fake.sent("session/set_config_option");
    assert_eq!(
        sets[0]["params"],
        json!({"sessionId": "sess-1", "configId": "mode", "value": "plan"})
    );
    assert_eq!(
        sets[1]["params"],
        json!({"sessionId": "sess-1", "configId": "model", "value": "p/smart"})
    );
    // The model change is reported; in plan mode the access level does not matter, so
    // nothing is said about it.
    assert!(events.contains(&AgentEvent::SessionStarted {
        resume: Some("sess-1".into()),
        model: Some("p/smart".into())
    }));
    assert!(
        !items_of(&events)
            .iter()
            .any(|i| matches!(i.kind, ItemKind::Notice { .. })),
        "{events:?}"
    );
    // The models the session reported are what probe now lists.
    let info = fake.provider.probe().await;
    assert_eq!(info.models.len(), 2);
    session.close().await;
}

#[tokio::test]
async fn close_during_a_turn_interrupts_it_then_closes() {
    let fake = Fake::new(json!([
        init(json!({"sessionCapabilities": {"close": {}}})),
        new_session(json!({"sessionId": "sess-1", "modes": all_modes()})),
        {"recv": "session/prompt"},
        chunk("Long work"),
        {"recv": "session/cancel"},
        {"respond": "session/prompt", "result": {"stopReason": "cancelled"}},
        {"recv": "session/close", "reply": {}}
    ]));
    let (session, mut rx) = fake.start().await;
    session.start_turn(input("go")).await.unwrap();
    let mut events = collect_until(&mut rx, WAIT, |e| matches!(e, AgentEvent::ItemDelta { .. }))
        .await
        .unwrap();
    session.close().await;
    events.extend(collect_until(&mut rx, WAIT, |_| false).await.unwrap());
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(outcomes(&events), vec![TurnOutcome::Interrupted]);
    assert_eq!(events.last(), Some(&AgentEvent::Closed { error: None }));
    assert_eq!(fake.sent("session/close").len(), 1);
}

#[tokio::test]
async fn probe_reads_version_capabilities_and_auth_status() {
    let fake = Fake::new(json!([
        {"recv": "initialize", "reply": {"protocolVersion": 1,
            "agentCapabilities": {"loadSession": true, "promptCapabilities": {"image": true}, "auth": {"status": {}}},
            "agentInfo": {"name": "fake", "version": "1.0.0"}, "authMethods": []}},
        {"recv": "auth/status", "reply": {"state": "authenticated", "accounts": [{"label": "Pro", "active": true}]}}
    ]));
    let started = std::time::Instant::now();
    let info = fake.provider.probe().await;
    assert!(started.elapsed() < Duration::from_secs(8), "probe is quick");
    assert!(info.installed);
    assert_eq!(info.version.as_deref(), Some("pp-fake-acp 1.0.0"));
    assert_eq!(info.problem, None);
    assert_eq!(info.auth.status, AuthStatus::SignedIn);
    assert_eq!(info.auth.account.as_deref(), Some("Pro"));
    assert!(info.capabilities.images);
    assert!(info.capabilities.resume);
    assert!(info.models.is_empty(), "no session has run yet");
    // Nothing that could create state was sent.
    assert!(fake.sent("session/new").is_empty());
    assert_eq!(fake.sent("auth/status").len(), 1);
}

#[tokio::test]
async fn probe_of_a_program_that_is_not_acp_reports_a_problem() {
    // The fake exits at once (its script is empty and its input closes), like a program
    // that does not know the ACP arguments.
    let fake = Fake::new(json!([{"exit": 1}]));
    let info = fake.provider.probe().await;
    assert!(info.installed);
    assert!(
        info.problem.as_deref().unwrap_or("").contains("ACP mode"),
        "{:?}",
        info.problem
    );
    assert_eq!(info.auth.status, AuthStatus::Unknown);
}

#[tokio::test]
async fn probe_of_a_missing_program_says_how_to_install() {
    let provider = AcpProvider::new(AcpAgent {
        install_command: Some("npm install -g nothing-here"),
        ..AcpAgent::new(
            "none",
            "Nothing",
            "pp-acp-no-such-program-anywhere",
            &["--acp"],
        )
    });
    let info = provider.probe().await;
    assert!(!info.installed);
    assert_eq!(
        info.install_hint.unwrap().command.as_deref(),
        Some("npm install -g nothing-here")
    );
    let (tx, _rx) = mpsc::unbounded_channel();
    let err = provider
        .start_session(
            SessionConfig {
                thread_id: "t".into(),
                cwd: std::env::temp_dir(),
                model: None,
                effort: None,
                mode: Mode::Build,
                access: Access::AutoEdit,
                resume: None,
                fork: false,
                resume_at: None,
                rules: Default::default(),
                hooks: Vec::new(),
                mcp_config: None,
                talk_only: None,
                helper: None,
            },
            tx,
        )
        .await
        .err()
        .unwrap();
    assert!(matches!(err, ProviderError::NotInstalled(_)));
}
