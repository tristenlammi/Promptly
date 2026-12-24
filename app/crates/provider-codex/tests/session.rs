//! The real session code (process, JSON-RPC, approvals, interrupt, shutdown) against
//! `pp-fake-codex`, a stand-in for `codex app-server` that replays a transcript from
//! `tests/fixtures/` and checks every message the session sends against it. A message that
//! does not match makes the stand-in exit with the difference on standard error, which the
//! session reports, so a test fails with the reason in its output.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pp_protocol::api::providers::AuthStatus;
use pp_protocol::timeline::{Answer, ApprovalDecision, InputPart, ItemKind, ItemStatus};
use pp_protocol::{Access, Effort, Mode};
use pp_provider::testing::{
    check_stream_turns, collect_all, collect_turn, collect_until, items_of, outcomes, text_of,
};
use pp_provider::{
    AgentEvent, AgentSession, Provider, ProviderError, SessionConfig, TurnInput, TurnOutcome,
};
use pp_provider_codex::CodexProvider;
use tokio::sync::mpsc::{self, UnboundedReceiver};

const WAIT: Duration = Duration::from_secs(20);

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join(name)
}

fn provider(script: &str, cwd: &Path) -> CodexProvider {
    CodexProvider::with_program(
        PathBuf::from(env!("CARGO_BIN_EXE_pp-fake-codex")),
        vec![
            (
                "PP_FAKE_CODEX_SCRIPT".into(),
                fixture(script).to_string_lossy().into_owned(),
            ),
            (
                "PP_FAKE_CODEX_CWD".into(),
                cwd.to_string_lossy().into_owned(),
            ),
        ],
    )
}

struct Run {
    _dir: tempfile::TempDir,
    session: Box<dyn AgentSession>,
    rx: UnboundedReceiver<AgentEvent>,
    all: Vec<AgentEvent>,
    turns: usize,
}

impl Run {
    async fn start(script: &str, access: Access, resume: Option<&str>) -> Run {
        let dir = tempfile::tempdir().unwrap();
        let cwd = dir.path().to_path_buf();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let config = SessionConfig {
            thread_id: "t1".into(),
            cwd: cwd.clone(),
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
        };
        let session = match provider(script, &cwd).start_session(config, tx).await {
            Ok(s) => s,
            Err(e) => panic!("{script}: the session did not start: {e}"),
        };
        let all = collect_all(&mut rx);
        Run {
            _dir: dir,
            session,
            rx,
            all,
            turns: 0,
        }
    }

    async fn turn(&mut self, text: &str, access: Access) {
        self.turn_with(TurnInput {
            parts: vec![InputPart::Text { text: text.into() }],
            model: None,
            effort: None,
            mode: Mode::Build,
            access,
            rules: Default::default(),
            hooks: Vec::new(),
        })
        .await;
    }

    async fn turn_with(&mut self, input: TurnInput) {
        self.session.start_turn(input).await.expect("start_turn");
        self.turns += 1;
    }

    async fn until(&mut self, stop: impl FnMut(&AgentEvent) -> bool) -> Vec<AgentEvent> {
        let got = collect_until(&mut self.rx, WAIT, stop)
            .await
            .unwrap_or_else(|e| panic!("{e}"));
        self.all.extend(got.clone());
        got
    }

    async fn rest_of_turn(&mut self) -> Vec<AgentEvent> {
        let got = collect_turn(&mut self.rx, WAIT)
            .await
            .unwrap_or_else(|e| panic!("{e}"));
        self.all.extend(got.clone());
        if let Some(AgentEvent::Closed { error }) = got.last() {
            panic!("the session closed during the turn: {error:?}");
        }
        got
    }

    /// Close, check the whole stream, and give it back.
    async fn finish(mut self) -> Vec<AgentEvent> {
        self.session.close().await;
        self.all.extend(collect_all(&mut self.rx));
        assert_eq!(
            self.all.last(),
            Some(&AgentEvent::Closed { error: None }),
            "{:#?}",
            self.all
        );
        if let Err(p) = check_stream_turns(&self.all, self.turns) {
            panic!("{}\n{:#?}", p.join("\n"), self.all);
        }
        self.all
    }
}

#[tokio::test]
async fn a_plain_answer_end_to_end() {
    let mut run = Run::start("synthetic-plain-answer.jsonl", Access::AutoEdit, None).await;
    assert_eq!(
        run.all,
        vec![AgentEvent::SessionStarted {
            resume: Some("thr_1".into()),
            model: Some("gpt-5.5-codex".into())
        }]
    );
    run.turn("Say hello", Access::AutoEdit).await;
    let turn = run.rest_of_turn().await;
    assert_eq!(text_of(&turn), "Hello!");
    assert_eq!(outcomes(&turn), vec![TurnOutcome::Completed]);
    run.finish().await;
}

#[tokio::test]
async fn reasoning_with_an_effort() {
    let mut run = Run::start("synthetic-reasoning.jsonl", Access::AutoEdit, None).await;
    run.turn_with(TurnInput {
        parts: vec![InputPart::Text {
            text: "Why is the sky blue?".into(),
        }],
        model: None,
        effort: Some(Effort::High),
        mode: Mode::Build,
        access: Access::AutoEdit,
        rules: Default::default(),
        hooks: Vec::new(),
    })
    .await;
    let turn = run.rest_of_turn().await;
    assert_eq!(text_of(&turn), "Because of Rayleigh scattering.");
    run.finish().await;
}

#[tokio::test]
async fn an_approval_is_answered_by_id() {
    let mut run = Run::start(
        "synthetic-approval-accepted.jsonl",
        Access::Supervised,
        None,
    )
    .await;
    run.turn("Install the deps", Access::Supervised).await;
    let got = run
        .until(|e| matches!(e, AgentEvent::ApprovalRequested { .. }))
        .await;
    let Some(AgentEvent::ApprovalRequested { request_id, .. }) = got.last() else {
        panic!("{got:#?}")
    };
    run.session
        .approve(request_id, ApprovalDecision::Approve)
        .await
        .unwrap();
    // A second answer to the same request is refused.
    assert!(run
        .session
        .approve(request_id, ApprovalDecision::Approve)
        .await
        .is_err());
    let turn = run.rest_of_turn().await;
    let items = items_of(&turn);
    assert!(items
        .iter()
        .any(|i| i.id == "1:call_9" && i.status == ItemStatus::Completed));
    run.finish().await;
}

#[tokio::test]
async fn a_denial_with_a_message_declines_then_steers() {
    let mut run = Run::start(
        "synthetic-approval-declined.jsonl",
        Access::Supervised,
        None,
    )
    .await;
    run.turn("Rename the config", Access::Supervised).await;
    let got = run
        .until(|e| matches!(e, AgentEvent::ApprovalRequested { .. }))
        .await;
    let Some(AgentEvent::ApprovalRequested { request_id, .. }) = got.last() else {
        panic!("{got:#?}")
    };
    run.session
        .approve(
            request_id,
            ApprovalDecision::Deny {
                message: Some("Keep the file, copy it instead.".into()),
            },
        )
        .await
        .unwrap();
    let turn = run.rest_of_turn().await;
    assert_eq!(text_of(&turn), "I'll copy it instead.");
    run.finish().await;
}

#[tokio::test]
async fn a_question_is_answered() {
    let mut run = Run::start("synthetic-question.jsonl", Access::AutoEdit, None).await;
    run.turn("Set up the database", Access::AutoEdit).await;
    let got = run
        .until(|e| matches!(e, AgentEvent::QuestionAsked { .. }))
        .await;
    let Some(AgentEvent::QuestionAsked { request_id, .. }) = got.last() else {
        panic!("{got:#?}")
    };
    run.session
        .answer(
            request_id,
            vec![
                Answer {
                    question_id: "db".into(),
                    values: vec!["SQLite".into()],
                },
                Answer {
                    question_id: "name".into(),
                    values: vec!["app.db".into()],
                },
            ],
        )
        .await
        .unwrap();
    let turn = run.rest_of_turn().await;
    assert_eq!(outcomes(&turn), vec![TurnOutcome::Completed]);
    run.finish().await;
}

#[tokio::test]
async fn interrupt_stops_the_turn() {
    let mut run = Run::start("synthetic-interrupt.jsonl", Access::AutoEdit, None).await;
    run.turn("Watch the logs", Access::AutoEdit).await;
    run.until(|e| matches!(e, AgentEvent::ItemDelta { .. }))
        .await;
    run.session.interrupt().await.unwrap();
    let turn = run.rest_of_turn().await;
    assert_eq!(outcomes(&turn), vec![TurnOutcome::Interrupted]);
    let items = items_of(&run.all);
    assert!(items
        .iter()
        .any(|i| i.id == "1:call_t" && i.status == ItemStatus::Cancelled));
    // Nothing is running now: interrupting again is not an error.
    run.session.interrupt().await.unwrap();
    run.finish().await;
}

#[tokio::test]
async fn closing_during_a_turn_ends_it_and_the_program() {
    let mut run = Run::start("synthetic-interrupt.jsonl", Access::AutoEdit, None).await;
    run.turn("Watch the logs", Access::AutoEdit).await;
    run.until(|e| matches!(e, AgentEvent::ItemDelta { .. }))
        .await;
    let all = run.finish().await;
    assert_eq!(outcomes(&all), vec![TurnOutcome::Interrupted]);
}

#[tokio::test]
async fn usage_limits_and_two_turns() {
    let mut run = Run::start("synthetic-usage-rate-limits.jsonl", Access::AutoEdit, None).await;
    run.turn("Count to three", Access::AutoEdit).await;
    run.rest_of_turn().await;
    run.turn("Again", Access::AutoEdit).await;
    run.rest_of_turn().await;
    let all = run.finish().await;
    assert_eq!(
        all.iter()
            .filter(|e| matches!(e, AgentEvent::Usage(_)))
            .count(),
        2
    );
    assert!(all.iter().any(|e| matches!(e, AgentEvent::RateLimits(_))));
}

#[tokio::test]
async fn plan_mode_end_to_end() {
    let mut run = Run::start("synthetic-plan-update.jsonl", Access::AutoEdit, None).await;
    run.turn_with(TurnInput {
        parts: vec![InputPart::Text {
            text: "Plan the refactor".into(),
        }],
        model: None,
        effort: None,
        mode: Mode::Plan,
        access: Access::AutoEdit,
        rules: Default::default(),
        hooks: Vec::new(),
    })
    .await;
    let turn = run.rest_of_turn().await;
    assert!(items_of(&turn)
        .iter()
        .any(|i| matches!(i.kind, ItemKind::Plan { .. })));
    run.finish().await;
}

#[tokio::test]
async fn an_unknown_thread_starts_fresh_with_a_notice() {
    let mut run = Run::start(
        "synthetic-resume-unknown.jsonl",
        Access::AutoEdit,
        Some("thr_gone"),
    )
    .await;
    assert_eq!(
        run.all,
        vec![AgentEvent::SessionStarted {
            resume: Some("thr_2".into()),
            model: Some("gpt-5.5-codex".into())
        }]
    );
    run.turn("Where were we?", Access::AutoEdit).await;
    let turn = run.rest_of_turn().await;
    assert!(items_of(&turn)
        .iter()
        .any(|i| matches!(&i.kind, ItemKind::Notice { text } if text.contains("new one"))));
    run.finish().await;
}

#[tokio::test]
async fn the_program_dying_fails_the_turn_with_what_it_said() {
    let mut run = Run::start("synthetic-process-death.jsonl", Access::AutoEdit, None).await;
    run.turn("Keep going", Access::AutoEdit).await;
    let got = run.until(|e| matches!(e, AgentEvent::Closed { .. })).await;
    match &outcomes(&got)[..] {
        [TurnOutcome::Failed { message }] => {
            assert!(message.contains("exit code 1"), "{message}");
            assert!(message.contains("401 Unauthorized"), "{message}");
        }
        other => panic!("{other:?}\n{got:#?}"),
    }
    assert!(matches!(
        got.last(),
        Some(AgentEvent::Closed { error: Some(_) })
    ));
    if let Err(p) = check_stream_turns(&run.all, run.turns) {
        panic!("{}", p.join("\n"));
    }
    let err = run
        .session
        .start_turn(TurnInput {
            parts: vec![InputPart::Text { text: "hi".into() }],
            model: None,
            effort: None,
            mode: Mode::Build,
            access: Access::AutoEdit,
            rules: Default::default(),
            hooks: Vec::new(),
        })
        .await
        .unwrap_err();
    assert!(matches!(err, ProviderError::Failed(_)));
    // Closing after the program died sends nothing more.
    run.session.close().await;
    assert!(collect_all(&mut run.rx).is_empty());
}

#[tokio::test]
async fn a_message_the_transcript_does_not_expect_is_caught() {
    // The transcript expects a Supervised session; an AutoEdit one sends "on-request".
    let dir = tempfile::tempdir().unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let config = SessionConfig {
        thread_id: "t".into(),
        cwd: dir.path().to_path_buf(),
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
    };
    let err = provider("synthetic-approval-accepted.jsonl", dir.path())
        .start_session(config, tx)
        .await
        .err()
        .expect("the start should fail");
    let text = err.to_string();
    assert!(text.contains("approvalPolicy"), "{text}");
}

#[tokio::test]
async fn a_folder_that_is_not_there_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let config = SessionConfig {
        thread_id: "t".into(),
        cwd: dir.path().join("missing"),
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
    };
    let err = provider("synthetic-plain-answer.jsonl", dir.path())
        .start_session(config, tx)
        .await
        .err()
        .expect("refused");
    assert!(err.to_string().contains("isn't there"));
}

#[tokio::test]
async fn probe_reads_version_account_and_models() {
    let dir = tempfile::tempdir().unwrap();
    let info = provider("synthetic-probe.jsonl", dir.path()).probe().await;
    assert!(info.installed);
    assert_eq!(info.version.as_deref(), Some("0.0.0-fake"));
    assert_eq!(info.problem, None);
    assert_eq!(info.auth.status, AuthStatus::SignedIn);
    assert_eq!(info.auth.account.as_deref(), Some("user@example.com"));
    assert_eq!(info.auth.plan.as_deref(), Some("Pro"));
    assert_eq!(info.auth.method.as_deref(), Some("subscription"));
    let ids: Vec<&str> = info.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["gpt-5.5-codex", "gpt-5.5-mini"]);
    assert_eq!(
        info.models[0].efforts,
        vec![Effort::Low, Effort::Medium, Effort::High, Effort::XHigh]
    );
    assert!(info.capabilities.approvals && info.capabilities.resume);
    assert_eq!(
        info.sign_in_hint.and_then(|h| h.command).as_deref(),
        Some("codex login")
    );
}

#[tokio::test]
async fn probe_never_fails_when_the_program_does() {
    let dir = tempfile::tempdir().unwrap();
    // No transcript: the stand-in's app server exits at once (its --version still works).
    let info = provider("no-such-transcript.jsonl", dir.path())
        .probe()
        .await;
    assert!(info.installed);
    assert_eq!(info.version.as_deref(), Some("0.0.0-fake"));
    assert_eq!(info.auth.status, AuthStatus::Unknown);
    assert!(info.models.is_empty());
    let problem = info.problem.expect("a problem is reported");
    assert!(problem.contains("didn't answer"), "{problem}");
}

/// Runs the real `codex` on the PATH: a probe, and one short turn in a temporary folder.
/// Ignored: it needs Codex installed and signed in, and the turn spends from the person's
/// plan. Codex was not installed where this adapter was written, so this has never run.
#[tokio::test]
#[ignore]
async fn real_codex_if_installed() {
    let provider = CodexProvider::new();
    let info = provider.probe().await;
    eprintln!("{info:#?}");
    if !info.installed {
        eprintln!("codex is not on the PATH; nothing to run");
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let config = SessionConfig {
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
        helper: None,
    };
    let session = provider.start_session(config, tx).await.unwrap();
    session
        .start_turn(TurnInput {
            parts: vec![InputPart::Text {
                text: "Reply with the single word: ready".into(),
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
    let mut all = collect_all(&mut rx);
    all.extend(
        collect_turn(&mut rx, Duration::from_secs(120))
            .await
            .unwrap(),
    );
    session.close().await;
    all.extend(collect_all(&mut rx));
    eprintln!("{all:#?}");
    assert_eq!(check_stream_turns(&all, 1), Ok(()));
    assert!(text_of(&all).to_lowercase().contains("ready"));
}
