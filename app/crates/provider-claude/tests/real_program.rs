//! The real, installed `claude`, end to end through the `Provider` trait.
//!
//! IGNORED by default: they need Claude Code installed and signed in, they use the network,
//! and every turn draws a little on the person's plan (the cheapest model, one-line answers).
//! Each works in a temporary folder of its own. Run them with
//!
//! ```text
//! cargo test -p pp-provider-claude --test real_program -- --ignored --test-threads=1
//! ```
//!
//! from a normal terminal (not from inside a Claude Code session, whose environment
//! variables change how a nested `claude` behaves).

use std::time::Duration;

use pp_protocol::api::providers::AuthStatus;
use pp_protocol::timeline::{ApprovalDecision, ApprovalRequest, InputPart, ItemKind, ItemStatus};
use pp_protocol::{Access, Effort, Mode};
use pp_provider::testing::{
    check_stream_turns, collect_turn, collect_until, items_of, outcomes, text_of,
};
use pp_provider::{AgentEvent, AgentSession, Provider, SessionConfig, TurnInput, TurnOutcome};
use pp_provider_claude::{ClaudeProvider, RESUME_LOST};
use tokio::sync::mpsc;

const TURN: Duration = Duration::from_secs(180);
const MODEL: &str = "haiku";

fn config(dir: &std::path::Path, access: Access, resume: Option<String>) -> SessionConfig {
    SessionConfig {
        thread_id: "real-test".into(),
        cwd: dir.to_path_buf(),
        model: Some(MODEL.into()),
        effort: None,
        mode: Mode::Build,
        access,
        resume,
        fork: false,
        resume_at: None,
        rules: Default::default(),
        hooks: Vec::new(),
        mcp_config: None,
        talk_only: None,
        helper: None,
    }
}

fn turn(text: &str, access: Access) -> TurnInput {
    TurnInput {
        parts: vec![InputPart::Text { text: text.into() }],
        model: Some(MODEL.into()),
        effort: None,
        mode: Mode::Build,
        access,
        rules: Default::default(),
        hooks: Vec::new(),
    }
}

async fn start(
    access: Access,
    dir: &std::path::Path,
    resume: Option<String>,
) -> (Box<dyn AgentSession>, mpsc::UnboundedReceiver<AgentEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let session = ClaudeProvider::new()
        .start_session(config(dir, access, resume), tx)
        .await
        .expect("the session should start");
    (session, rx)
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in"]
async fn probe_sees_the_installed_program() {
    let info = ClaudeProvider::new().probe().await;
    assert!(info.installed, "{info:?}");
    assert!(info.version.is_some());
    assert_eq!(info.auth.status, AuthStatus::SignedIn, "{info:?}");
    assert!(
        info.models.iter().any(|m| m.id == "haiku"),
        "{:?}",
        info.models
    );
    assert!(info.problem.is_none(), "{info:?}");
    println!(
        "version {:?}, plan {:?}, method {:?}, {} models, {} commands",
        info.version,
        info.auth.plan,
        info.auth.method,
        info.models.len(),
        info.capabilities.slash_commands.len()
    );
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in; spends one small turn"]
async fn a_one_word_answer() {
    let dir = tempfile::tempdir().unwrap();
    let (session, mut rx) = start(Access::AutoEdit, dir.path(), None).await;
    session
        .start_turn(turn("Reply with exactly one word: hello", Access::AutoEdit))
        .await
        .unwrap();
    let events = collect_turn(&mut rx, TURN).await.unwrap();
    assert_eq!(check_stream_turns(&events, 1), Ok(()), "{events:#?}");
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
    assert!(
        text_of(&events).to_lowercase().contains("hello"),
        "{events:#?}"
    );
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::SessionStarted {
            resume: Some(_),
            ..
        }
    )));
    assert!(events.iter().any(|e| matches!(e, AgentEvent::Usage(_))));
    session.close().await;
    let rest = collect_until(&mut rx, Duration::from_secs(10), |_| false)
        .await
        .unwrap();
    assert!(
        matches!(rest.last(), Some(AgentEvent::Closed { error: None })),
        "{rest:?}"
    );
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in; spends one small turn"]
async fn an_approval_round_trip() {
    let dir = tempfile::tempdir().unwrap();
    let (session, mut rx) = start(Access::Supervised, dir.path(), None).await;
    session
        .start_turn(turn(
            "Use the Write tool to create the file a.txt containing the single word x. Do nothing else, then reply 'done'.",
            Access::Supervised,
        ))
        .await
        .unwrap();
    let mut events = collect_until(&mut rx, TURN, |e| {
        matches!(
            e,
            AgentEvent::ApprovalRequested { .. } | AgentEvent::TurnCompleted { .. }
        )
    })
    .await
    .unwrap();
    let Some(AgentEvent::ApprovalRequested {
        request_id,
        request,
        ..
    }) = events.last().cloned()
    else {
        panic!("no approval was asked for: {events:#?}")
    };
    let ApprovalRequest::FileChange { changes, .. } = &request else {
        panic!("{request:?}")
    };
    assert_eq!(changes[0].path, "a.txt");
    session
        .approve(&request_id, ApprovalDecision::Approve)
        .await
        .unwrap();
    events.extend(collect_turn(&mut rx, TURN).await.unwrap());
    assert_eq!(check_stream_turns(&events, 1), Ok(()), "{events:#?}");
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
    let written = std::fs::read_to_string(dir.path().join("a.txt")).unwrap();
    assert_eq!(written.trim(), "x");
    let change = items_of(&events)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::FileChange { .. }))
        .unwrap();
    assert_eq!(change.status, ItemStatus::Completed);
    session.close().await;
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in; spends two small turns"]
async fn an_interrupt_then_another_turn() {
    let dir = tempfile::tempdir().unwrap();
    let (session, mut rx) = start(Access::FullAccess, dir.path(), None).await;
    let long = if cfg!(windows) {
        "ping -n 40 127.0.0.1"
    } else {
        "ping -c 40 127.0.0.1"
    };
    session
        .start_turn(turn(
            &format!("Run exactly this command with the Bash tool and nothing else: {long}"),
            Access::FullAccess,
        ))
        .await
        .unwrap();
    let mut events = collect_until(&mut rx, TURN, |e| {
        matches!(e, AgentEvent::ItemStarted { item } if matches!(item.kind, ItemKind::Command { .. }))
            || matches!(e, AgentEvent::TurnCompleted { .. })
    })
    .await
    .unwrap();
    assert!(
        matches!(events.last(), Some(AgentEvent::ItemStarted { .. })),
        "the command did not start: {events:#?}"
    );
    tokio::time::sleep(Duration::from_secs(3)).await;
    session.interrupt().await.unwrap();
    events.extend(
        collect_turn(&mut rx, Duration::from_secs(30))
            .await
            .unwrap(),
    );
    assert_eq!(
        outcomes(&events),
        vec![TurnOutcome::Interrupted],
        "{events:#?}"
    );

    session
        .start_turn(turn("Reply with exactly one word: ok", Access::FullAccess))
        .await
        .unwrap();
    events.extend(collect_turn(&mut rx, TURN).await.unwrap());
    assert_eq!(check_stream_turns(&events, 2), Ok(()), "{events:#?}");
    assert_eq!(
        outcomes(&events),
        vec![TurnOutcome::Interrupted, TurnOutcome::Completed]
    );
    let cmd = items_of(&events)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    session.close().await;
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in; spends three small turns"]
async fn resume_picks_the_conversation_up_and_a_lost_one_starts_fresh() {
    let dir = tempfile::tempdir().unwrap();
    let (session, mut rx) = start(Access::AutoEdit, dir.path(), None).await;
    session
        .start_turn(turn(
            "Remember the word PELICAN. Reply with exactly one word: ok",
            Access::AutoEdit,
        ))
        .await
        .unwrap();
    let events = collect_turn(&mut rx, TURN).await.unwrap();
    let resume = events
        .iter()
        .find_map(|e| match e {
            AgentEvent::SessionStarted { resume, .. } => resume.clone(),
            _ => None,
        })
        .expect("a resume id");
    session.close().await;
    drop(session);

    let (session, mut rx) = start(Access::AutoEdit, dir.path(), Some(resume.clone())).await;
    session
        .start_turn(turn(
            "Which word did I ask you to remember? Reply with that one word.",
            Access::AutoEdit,
        ))
        .await
        .unwrap();
    let events = collect_turn(&mut rx, TURN).await.unwrap();
    assert_eq!(check_stream_turns(&events, 1), Ok(()), "{events:#?}");
    assert!(
        text_of(&events).to_uppercase().contains("PELICAN"),
        "{events:#?}"
    );
    assert!(events.iter().any(|e| matches!(
        e,
        AgentEvent::SessionStarted { resume: Some(r), .. } if *r == resume
    )));
    session.close().await;
    drop(session);

    let lost = "0b4a1c52-1111-4222-8333-944445555666".to_owned();
    let (session, mut rx) = start(Access::AutoEdit, dir.path(), Some(lost)).await;
    session
        .start_turn(turn("Reply with exactly one word: ok", Access::AutoEdit))
        .await
        .unwrap();
    let events = collect_turn(&mut rx, TURN).await.unwrap();
    assert_eq!(check_stream_turns(&events, 1), Ok(()), "{events:#?}");
    assert!(items_of(&events)
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::Notice { text } if text == RESUME_LOST)));
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
    session.close().await;
}

#[tokio::test]
#[ignore = "needs Claude Code installed and signed in; spends two small turns"]
async fn settings_change_between_turns() {
    let dir = tempfile::tempdir().unwrap();
    let (session, mut rx) = start(Access::AutoEdit, dir.path(), None).await;
    session
        .start_turn(turn("Reply with exactly one word: one", Access::AutoEdit))
        .await
        .unwrap();
    let mut events = collect_turn(&mut rx, TURN).await.unwrap();

    // A new effort restarts the program on the same conversation; plan mode and the
    // supervised access go through control requests.
    let mut second = turn("Reply with exactly one word: two", Access::Supervised);
    second.effort = Some(Effort::Low);
    second.mode = Mode::Plan;
    session.start_turn(second).await.unwrap();
    events.extend(collect_turn(&mut rx, TURN).await.unwrap());
    assert_eq!(check_stream_turns(&events, 2), Ok(()), "{events:#?}");
    assert_eq!(
        outcomes(&events),
        vec![TurnOutcome::Completed, TurnOutcome::Completed]
    );
    let ids: Vec<_> = events
        .iter()
        .filter_map(|e| match e {
            AgentEvent::SessionStarted { resume, .. } => resume.clone(),
            _ => None,
        })
        .collect();
    assert_eq!(ids.len(), 1, "the conversation kept its id: {ids:?}");
    assert!(text_of(&events).to_lowercase().contains("two"));
    session.close().await;
}
