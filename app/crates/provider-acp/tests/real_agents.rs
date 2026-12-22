//! The real programs, when they are installed and signed in. Ignored by default: they need
//! the person's own agent and spend a little of their plan. Run one with
//! `cargo test -p pp-provider-acp --test real_agents -- --ignored gemini`.
//!
//! Only `antigravity` has been run (2026-12-13, Antigravity CLI 1.5.30: it passed). None of
//! the others was installed and signed in where this adapter was written.

use std::time::Duration;

use pp_protocol::timeline::InputPart;
use pp_protocol::{Access, Mode};
use pp_provider::process::find_program;
use pp_provider::testing::{check_stream_turns, collect_turn, collect_until, outcomes, text_of};
use pp_provider::{AgentEvent, Provider, SessionConfig, TurnInput, TurnOutcome};
use pp_provider_acp::{known_agents, AcpProvider};
use tokio::sync::mpsc;

async fn try_agent(id: &str) {
    let agent = known_agents()
        .into_iter()
        .find(|a| a.id == id)
        .unwrap_or_else(|| panic!("no known agent {id}"));
    if find_program(agent.program).is_none() {
        eprintln!("{} is not installed here; nothing to test.", agent.name);
        return;
    }
    let provider = AcpProvider::new(agent.clone());
    let info = provider.probe().await;
    eprintln!("probe: {info:#?}");
    assert!(info.installed);
    assert_eq!(
        info.problem, None,
        "{} does not answer in ACP mode",
        agent.name
    );

    let dir = tempfile::tempdir().unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let session = provider
        .start_session(
            SessionConfig {
                thread_id: "real".into(),
                cwd: dir.path().to_path_buf(),
                model: None,
                effort: None,
                mode: Mode::Build,
                access: Access::Supervised,
                resume: None,
                fork: false,
                resume_at: None,
                rules: Default::default(),
                hooks: Vec::new(),
                mcp_config: None,
                talk_only: None,
            },
            tx,
        )
        .await
        .unwrap_or_else(|e| panic!("{}: {e}", agent.name));
    let mut events = collect_until(&mut rx, Duration::from_secs(30), |e| {
        matches!(e, AgentEvent::SessionStarted { .. })
    })
    .await
    .unwrap();
    session
        .start_turn(TurnInput {
            parts: vec![InputPart::Text {
                text: "Reply with the single word: pong. Do not use any tools.".into(),
            }],
            model: None,
            effort: None,
            mode: Mode::Build,
            access: Access::Supervised,
            rules: Default::default(),
            hooks: Vec::new(),
        })
        .await
        .unwrap();
    events.extend(
        collect_turn(&mut rx, Duration::from_secs(180))
            .await
            .unwrap(),
    );
    eprintln!("events: {events:#?}");
    check_stream_turns(&events, 1).unwrap();
    assert_eq!(outcomes(&events), vec![TurnOutcome::Completed]);
    assert!(text_of(&events).to_lowercase().contains("pong"));
    session.close().await;
    let after = provider.probe().await;
    eprintln!("models after a session: {:#?}", after.models);
}

#[tokio::test]
#[ignore = "needs Gemini CLI installed and signed in"]
async fn gemini() {
    try_agent("gemini").await;
}

#[tokio::test]
#[ignore = "needs OpenCode installed and signed in"]
async fn opencode() {
    try_agent("opencode").await;
}

#[tokio::test]
#[ignore = "needs GitHub Copilot CLI installed and signed in"]
async fn copilot() {
    try_agent("copilot").await;
}

#[tokio::test]
#[ignore = "needs Qwen Code installed and signed in"]
async fn qwen() {
    try_agent("qwen").await;
}

#[tokio::test]
#[ignore = "needs Goose installed and configured"]
async fn goose() {
    try_agent("goose").await;
}

#[tokio::test]
#[ignore = "needs Antigravity CLI installed and signed in"]
async fn antigravity() {
    try_agent("antigravity").await;
}
