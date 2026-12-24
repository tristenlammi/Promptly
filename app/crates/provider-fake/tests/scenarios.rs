//! Every scenario of the fake agent, played through the `Provider` and `AgentSession`
//! traits the way the engine uses them, and every stream checked against the rules of
//! `pp_provider` with `check_stream_turns`.

use std::path::{Path, PathBuf};
use std::time::Duration;

use pp_protocol::api::providers::AuthStatus;
use pp_protocol::common::ChangeKind;
use pp_protocol::timeline::{
    Answer, ApprovalDecision, ApprovalRequest, DeltaField, InputPart, ItemKind, ItemStatus,
    TodoStatus,
};
use pp_protocol::{Access, Mode};
use pp_provider::testing::{
    check_stream_turns, collect_all, collect_until, items_of, outcomes, text_of,
};
use pp_provider::{
    AgentEvent, AgentItem, AgentSession, Provider, ProviderError, SessionConfig, TurnInput,
    TurnOutcome,
};
use pp_provider_fake::FakeProvider;
use tokio::sync::mpsc::{self, UnboundedReceiver};

const WAIT: Duration = Duration::from_secs(20);

struct Harness {
    /// Holds the project folder: `outer/work`, so anything written beside it would show.
    outer: tempfile::TempDir,
    cwd: PathBuf,
    session: Box<dyn AgentSession>,
    rx: UnboundedReceiver<AgentEvent>,
    all: Vec<AgentEvent>,
    turns: usize,
}

impl Harness {
    async fn start() -> Harness {
        Self::start_with(FakeProvider::instant(), |_| {}).await
    }

    async fn start_with(provider: FakeProvider, tweak: impl FnOnce(&mut SessionConfig)) -> Harness {
        let outer = tempfile::tempdir().unwrap();
        let cwd = outer.path().join("work");
        std::fs::create_dir(&cwd).unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let mut config = SessionConfig {
            thread_id: "t1".into(),
            cwd: cwd.clone(),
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
        tweak(&mut config);
        let session = provider.start_session(config, tx).await.unwrap();
        Harness {
            outer,
            cwd,
            session,
            rx,
            all: Vec::new(),
            turns: 0,
        }
    }

    fn input(text: &str, mode: Mode, access: Access) -> TurnInput {
        TurnInput {
            parts: vec![InputPart::Text { text: text.into() }],
            model: None,
            effort: None,
            mode,
            access,
            rules: Default::default(),
            hooks: Vec::new(),
        }
    }

    async fn send_as(&mut self, text: &str, mode: Mode, access: Access) {
        self.session
            .start_turn(Self::input(text, mode, access))
            .await
            .unwrap();
        self.turns += 1;
    }

    async fn send(&mut self, text: &str, access: Access) {
        self.send_as(text, Mode::Build, access).await;
    }

    /// Read until `stop`, keeping everything for the final check.
    async fn until(&mut self, stop: impl FnMut(&AgentEvent) -> bool) -> Vec<AgentEvent> {
        let got = collect_until(&mut self.rx, WAIT, stop)
            .await
            .unwrap_or_else(|e| panic!("{e}"));
        self.all.extend(got.iter().cloned());
        got
    }

    async fn turn(&mut self) -> Vec<AgentEvent> {
        self.until(|e| matches!(e, AgentEvent::TurnCompleted { .. }))
            .await
    }

    /// Read until a request for the person arrives; returns its id.
    async fn request(&mut self) -> (String, AgentEvent) {
        let got = self
            .until(|e| {
                matches!(
                    e,
                    AgentEvent::ApprovalRequested { .. } | AgentEvent::QuestionAsked { .. }
                )
            })
            .await;
        let last = got.last().cloned().expect("no events");
        match &last {
            AgentEvent::ApprovalRequested { request_id, .. }
            | AgentEvent::QuestionAsked { request_id, .. } => (request_id.clone(), last),
            other => panic!("expected a request, the stream went on to {other:?}"),
        }
    }

    /// Send a message, say yes to everything and pick the first option of every question, and
    /// return all the events of the turn.
    async fn run(&mut self, text: &str, mode: Mode, access: Access) -> Vec<AgentEvent> {
        self.send_as(text, mode, access).await;
        let mut events = Vec::new();
        loop {
            let got = self
                .until(|e| {
                    matches!(
                        e,
                        AgentEvent::TurnCompleted { .. }
                            | AgentEvent::ApprovalRequested { .. }
                            | AgentEvent::QuestionAsked { .. }
                    )
                })
                .await;
            let last = got.last().cloned();
            events.extend(got);
            match last {
                Some(AgentEvent::ApprovalRequested { request_id, .. }) => {
                    self.session
                        .approve(&request_id, ApprovalDecision::Approve)
                        .await
                        .unwrap();
                }
                Some(AgentEvent::QuestionAsked {
                    request_id,
                    questions,
                    ..
                }) => {
                    let answers = questions
                        .iter()
                        .map(|q| Answer {
                            question_id: q.id.clone(),
                            values: q
                                .options
                                .first()
                                .map(|o| vec![o.label.clone()])
                                .unwrap_or_default(),
                        })
                        .collect();
                    self.session.answer(&request_id, answers).await.unwrap();
                }
                _ => return events,
            }
        }
    }

    async fn run_build(&mut self, text: &str) -> Vec<AgentEvent> {
        self.run(text, Mode::Build, Access::FullAccess).await
    }

    /// The rules hold for everything seen so far.
    fn check(&self) {
        if let Err(problems) = check_stream_turns(&self.all, self.turns) {
            panic!("the stream breaks the rules:\n{}", problems.join("\n"));
        }
    }

    fn file(&self, rel: &str) -> PathBuf {
        self.cwd.join(rel)
    }

    /// Nothing exists beside the project folder.
    fn assert_nothing_outside(&self) {
        let names: Vec<_> = std::fs::read_dir(self.outer.path())
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            names,
            vec!["work".to_owned()],
            "something was written outside the folder"
        );
    }
}

fn kinds(events: &[AgentEvent]) -> Vec<AgentItem> {
    items_of(events)
}

fn has_kind(events: &[AgentEvent], f: impl Fn(&ItemKind) -> bool) -> bool {
    items_of(events).iter().any(|i| f(&i.kind))
}

fn the_outcome(events: &[AgentEvent]) -> TurnOutcome {
    outcomes(events).pop().expect("no TurnCompleted")
}

fn dir_names(dir: &Path) -> Vec<String> {
    let mut v: Vec<_> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    v.sort();
    v
}

#[tokio::test]
async fn the_probe_says_everything_works() {
    let info = FakeProvider::instant().probe().await;
    assert_eq!(info.id, "fake");
    assert!(info.installed);
    assert_eq!(info.auth.status, AuthStatus::SignedIn);
    assert_eq!(info.auth.account.as_deref(), Some("Fake account"));
    let ids: Vec<_> = info.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, ["fake-fast", "fake-smart"]);
    assert!(info.models.iter().all(|m| !m.efforts.is_empty()));
    assert_eq!(info.models.iter().filter(|m| m.is_default).count(), 1);
    let c = &info.capabilities;
    assert!(c.plan_mode && c.approvals && c.questions && c.images && c.resume && c.interrupt);
    assert!(c.mcp && c.sub_agents && !c.slash_commands.is_empty());
    assert_eq!(FakeProvider::instant().id(), "fake");
}

#[tokio::test]
async fn a_session_in_a_missing_folder_is_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (tx, _rx) = mpsc::unbounded_channel();
    let config = SessionConfig {
        thread_id: "t".into(),
        cwd: dir.path().join("nope"),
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
    let err = FakeProvider::instant()
        .start_session(config, tx)
        .await
        .err()
        .unwrap();
    assert!(matches!(err, ProviderError::Failed(_)));
}

#[tokio::test]
async fn the_default_turn_reasons_streams_markdown_and_reports_usage() {
    let mut h = Harness::start().await;
    let ev = h.run_build("hello there").await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    let items = kinds(&ev);
    assert!(matches!(items[0].kind, ItemKind::Reasoning { .. }));
    let ItemKind::AssistantMessage { text } = &items[1].kind else {
        panic!("second item is {:?}", items[1].kind)
    };
    assert!(text.contains("```rust"));
    assert_eq!(
        &text_of(&ev),
        text,
        "the deltas add up to the finished message"
    );
    assert!(
        ev.iter()
            .filter(|e| matches!(e, AgentEvent::ItemDelta { .. }))
            .count()
            > 5
    );
    assert!(ev.iter().any(|e| matches!(e, AgentEvent::Usage(u) if u.output_tokens.is_some() && u.context_window.is_some())));
    h.check();
}

#[tokio::test]
async fn the_session_announces_itself_with_a_resume_token() {
    let mut h = Harness::start().await;
    let got = collect_all(&mut h.rx);
    assert!(matches!(
        got.first(),
        Some(AgentEvent::SessionStarted { resume: Some(_), model: Some(m) }) if m == "fake-smart"
    ));
}

#[tokio::test]
async fn simple_item_scenarios_each_make_their_item() {
    type Wanted = fn(&ItemKind) -> bool;
    let cases: [(&str, Wanted); 5] = [
        (
            "read it",
            |k| matches!(k, ItemKind::FileRead { paths } if !paths.is_empty()),
        ),
        ("search please", |k| {
            matches!(
                k,
                ItemKind::Search {
                    summary: Some(_),
                    ..
                }
            )
        }),
        ("web", |k| {
            matches!(
                k,
                ItemKind::Web {
                    query: Some(_),
                    url: Some(_),
                    summary: Some(_)
                }
            )
        }),
        (
            "tool",
            |k| matches!(k, ItemKind::Tool { server: None, output: Some(o), .. } if !o.is_empty()),
        ),
        (
            "mcp",
            |k| matches!(k, ItemKind::Tool { server: Some(s), .. } if s == "fake-docs"),
        ),
    ];
    for (text, wanted) in cases {
        let mut h = Harness::start().await;
        let ev = h.run_build(text).await;
        assert_eq!(the_outcome(&ev), TurnOutcome::Completed, "{text}");
        assert!(has_kind(&ev, wanted), "{text}: {:#?}", kinds(&ev));
        h.check();
    }
}

#[tokio::test]
async fn read_uses_mentions_and_the_search_term_is_the_quoted_word() {
    let mut h = Harness::start().await;
    h.session
        .start_turn(TurnInput {
            parts: vec![
                InputPart::Mention {
                    path: "src/lib.rs".into(),
                },
                InputPart::Text {
                    text: "read and search \"needle\"".into(),
                },
            ],
            model: None,
            effort: None,
            mode: Mode::Build,
            access: Access::FullAccess,
            rules: Default::default(),
            hooks: Vec::new(),
        })
        .await
        .unwrap();
    h.turns += 1;
    let ev = h.turn().await;
    assert!(has_kind(
        &ev,
        |k| matches!(k, ItemKind::FileRead { paths } if paths == &vec!["src/lib.rs".to_owned()])
    ));
    assert!(has_kind(
        &ev,
        |k| matches!(k, ItemKind::Search { query, .. } if query == "needle")
    ));
    h.check();
}

#[tokio::test]
async fn todos_update_step_by_step() {
    let mut h = Harness::start().await;
    let ev = h.run_build("todos").await;
    let updates: Vec<_> = ev
        .iter()
        .filter_map(|e| match e {
            AgentEvent::ItemUpdated { item } => Some(item.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(updates.len(), 8);
    let ItemKind::Todos { entries } = &updates[0].kind else {
        panic!()
    };
    assert_eq!(entries[0].status, TodoStatus::InProgress);
    let last = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Todos { .. }))
        .unwrap();
    let ItemKind::Todos { entries } = last.kind else {
        panic!()
    };
    assert!(entries.iter().all(|e| e.status == TodoStatus::Done));
    assert_eq!(last.status, ItemStatus::Completed);
    h.check();
}

#[tokio::test]
async fn a_sub_agent_has_child_items() {
    let mut h = Harness::start().await;
    let ev = h.run_build("subagent").await;
    let items = items_of(&ev);
    let sub = items
        .iter()
        .find(|i| matches!(i.kind, ItemKind::SubAgent { .. }))
        .unwrap();
    assert!(matches!(
        &sub.kind,
        ItemKind::SubAgent {
            summary: Some(_),
            ..
        }
    ));
    let children: Vec<_> = items
        .iter()
        .filter(|i| i.parent_id.as_deref() == Some(&sub.id))
        .collect();
    assert!(children.len() >= 3);
    assert!(children.iter().all(|c| c.status == ItemStatus::Completed));
    h.check();
}

#[tokio::test]
async fn limits_are_sent_when_asked_for() {
    let mut h = Harness::start().await;
    let ev = h.run_build("limits").await;
    assert!(ev.iter().any(|e| matches!(e, AgentEvent::RateLimits(l) if l.provider_id == "fake" && l.windows.len() == 2)));
    let ev = h.run_build("nothing special").await;
    assert!(!ev.iter().any(|e| matches!(e, AgentEvent::RateLimits(_))));
    h.check();
}

#[tokio::test]
async fn long_is_very_long_and_still_follows_the_rules() {
    let mut h = Harness::start().await;
    let ev = h.run_build("long").await;
    assert!(text_of(&ev).len() > 150_000);
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    h.check();
}

#[tokio::test]
async fn write_really_creates_a_file_with_a_true_diff() {
    let mut h = Harness::start().await;
    let ev = h.run_build("write src/hello.rs").await;
    let content = std::fs::read_to_string(h.file("src/hello.rs")).unwrap();
    assert!(content.contains("Hello from the fake agent"));

    let change = items_of(&ev)
        .into_iter()
        .find_map(|i| match i.kind {
            ItemKind::FileChange { changes } if i.status == ItemStatus::Completed => Some(changes),
            _ => None,
        })
        .expect("no completed FileChange");
    assert_eq!(change.len(), 1);
    let diff = &change[0];
    assert_eq!(diff.path, "src/hello.rs");
    assert_eq!(diff.change, ChangeKind::Added);
    assert_eq!(diff.added as usize, content.lines().count());
    assert_eq!(diff.removed, 0);
    let patch = diff.patch.as_deref().unwrap();
    assert!(patch.starts_with("--- /dev/null\n+++ b/src/hello.rs\n@@ -0,0 +1,"));
    let plus: Vec<_> = patch
        .lines()
        .filter(|l| l.starts_with('+') && !l.starts_with("+++"))
        .collect();
    assert_eq!(plus.len(), content.lines().count());
    h.assert_nothing_outside();
    h.check();
}

#[tokio::test]
async fn edit_really_changes_the_file_and_reports_the_real_difference() {
    let mut h = Harness::start().await;
    std::fs::write(h.file("notes.txt"), "title\nbody\n").unwrap();
    let ev = h.run_build("edit notes.txt").await;
    assert_eq!(
        std::fs::read_to_string(h.file("notes.txt")).unwrap(),
        "title [edited]\nbody\nEdited by the fake agent on turn 1.\n"
    );
    let diff = items_of(&ev)
        .into_iter()
        .find_map(|i| match i.kind {
            ItemKind::FileChange { changes } => Some(changes[0].clone()),
            _ => None,
        })
        .unwrap();
    assert_eq!(diff.change, ChangeKind::Modified);
    assert_eq!((diff.added, diff.removed), (2, 1));
    assert_eq!(
        diff.patch.as_deref().unwrap(),
        "--- a/notes.txt\n+++ b/notes.txt\n@@ -1,2 +1,3 @@\n-title\n+title [edited]\n body\n+Edited by the fake agent on turn 1.\n"
    );
    h.check();
}

#[tokio::test]
async fn write_then_edit_in_one_message_use_the_same_file() {
    let mut h = Harness::start().await;
    let ev = h.run_build("write and edit").await;
    let content = std::fs::read_to_string(h.file("fake-notes.md")).unwrap();
    assert!(content.starts_with("# Notes [edited]\n"));
    assert!(content.ends_with("Edited by the fake agent on turn 1.\n"));
    let changes: Vec<_> = items_of(&ev)
        .into_iter()
        .filter_map(|i| match i.kind {
            ItemKind::FileChange { changes } => Some(changes[0].change),
            _ => None,
        })
        .collect();
    assert_eq!(changes, vec![ChangeKind::Added, ChangeKind::Modified]);
    h.check();
}

#[tokio::test]
async fn nothing_is_ever_written_outside_the_folder() {
    let mut h = Harness::start().await;
    for text in [
        "write ../escape.txt",
        "write sub/../../escape2.txt",
        "edit /escape3.txt",
        "write ..\\escape4.txt",
        "write .git/notes.txt",
    ] {
        let ev = h.run_build(text).await;
        assert_eq!(the_outcome(&ev), TurnOutcome::Completed, "{text}");
        assert!(
            !has_kind(&ev, |k| matches!(k, ItemKind::FileChange { .. })),
            "{text}"
        );
        let said = text_of(&ev);
        assert!(
            said.contains("left") && said.contains("alone"),
            "{text}: {said}"
        );
        h.assert_nothing_outside();
    }
    assert!(dir_names(&h.cwd).is_empty());
    h.check();
}

#[tokio::test]
async fn run_shows_a_command_that_is_not_executed() {
    let mut h = Harness::start().await;
    let ev = h.run_build("run `touch should-not-exist`").await;
    let cmd = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    let ItemKind::Command {
        command,
        output,
        exit_code,
        cwd,
        duration_ms,
    } = cmd.kind
    else {
        panic!()
    };
    assert_eq!(command, "touch should-not-exist");
    assert!(output.contains("3 passed"));
    assert_eq!(exit_code, Some(0));
    assert!(cwd.is_some() && duration_ms.is_some());
    assert_eq!(cmd.status, ItemStatus::Completed);
    assert!(ev.iter().any(|e| matches!(
        e,
        AgentEvent::ItemDelta {
            field: DeltaField::Output,
            ..
        }
    )));
    assert!(dir_names(&h.cwd).is_empty(), "nothing was executed");
    h.check();
}

#[tokio::test]
async fn fail_command_fails() {
    let mut h = Harness::start().await;
    let ev = h.run_build("fail-command").await;
    let cmd = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Failed);
    assert!(matches!(
        cmd.kind,
        ItemKind::Command {
            exit_code: Some(1),
            ..
        }
    ));
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    h.check();
}

#[tokio::test]
async fn a_question_waits_and_the_answer_is_echoed() {
    let mut h = Harness::start().await;
    h.send("ask me something", Access::FullAccess).await;
    let (id, request) = h.request().await;
    let AgentEvent::QuestionAsked { questions, .. } = request else {
        panic!("not a question")
    };
    assert_eq!(questions.len(), 1);
    assert!(questions[0].options.len() >= 2);
    // Nothing happens until it is answered.
    assert!(collect_all(&mut h.rx).is_empty());
    h.session
        .answer(
            &id,
            vec![Answer {
                question_id: questions[0].id.clone(),
                values: vec!["Bigger rewrite".into()],
            }],
        )
        .await
        .unwrap();
    let ev = h.turn().await;
    assert!(text_of(&ev).contains("**Bigger rewrite**"));
    // A second answer to the same request has nowhere to go.
    assert!(h.session.answer(&id, vec![]).await.is_err());
    h.check();
}

#[tokio::test]
async fn a_question_cannot_be_approved_nor_an_approval_answered() {
    let mut h = Harness::start().await;
    h.send("ask", Access::FullAccess).await;
    let (qid, _) = h.request().await;
    assert!(h
        .session
        .approve(&qid, ApprovalDecision::Approve)
        .await
        .is_err());
    h.session.answer(&qid, vec![]).await.unwrap();
    h.turn().await;

    h.send("run", Access::AutoEdit).await;
    let (aid, _) = h.request().await;
    assert!(h.session.answer(&aid, vec![]).await.is_err());
    assert!(h
        .session
        .approve("no-such-request", ApprovalDecision::Approve)
        .await
        .is_err());
    h.session
        .approve(&aid, ApprovalDecision::Approve)
        .await
        .unwrap();
    h.turn().await;
    h.check();
}

#[tokio::test]
async fn plan_mode_makes_no_change_before_approval_and_goes_ahead_after() {
    let mut h = Harness::start().await;
    h.send_as("write plan.txt", Mode::Plan, Access::FullAccess)
        .await;
    let (id, request) = h.request().await;
    let AgentEvent::ApprovalRequested {
        request: ApprovalRequest::Plan { markdown },
        ..
    } = request
    else {
        panic!("expected a plan approval")
    };
    assert!(markdown.contains("Plan"));
    assert!(has_kind(
        &h.all,
        |k| matches!(k, ItemKind::Plan { markdown } if markdown.contains("## Plan"))
    ));
    assert!(!has_kind(&h.all, |k| matches!(
        k,
        ItemKind::FileChange { .. }
    )));
    assert!(
        !h.file("plan.txt").exists(),
        "a file was written before the plan was approved"
    );

    h.session
        .approve(&id, ApprovalDecision::Approve)
        .await
        .unwrap();
    h.turn().await;
    assert!(h.file("plan.txt").exists());
    h.check();
}

#[tokio::test]
async fn a_plan_that_is_denied_changes_nothing() {
    let mut h = Harness::start().await;
    h.send("plan and write plan.txt and run", Access::FullAccess)
        .await;
    let (id, _) = h.request().await;
    h.session
        .approve(
            &id,
            ApprovalDecision::Deny {
                message: Some("too risky".into()),
            },
        )
        .await
        .unwrap();
    let ev = h.turn().await;
    assert!(!h.file("plan.txt").exists());
    assert!(!has_kind(&h.all, |k| matches!(
        k,
        ItemKind::FileChange { .. } | ItemKind::Command { .. }
    )));
    let said = text_of(&ev);
    assert!(
        said.contains("too risky") && said.contains("made no changes"),
        "{said}"
    );
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    h.check();
}

#[tokio::test]
async fn supervised_access_asks_before_a_file_change_and_a_denial_is_respected() {
    let mut h = Harness::start().await;
    h.send("write a.txt", Access::Supervised).await;
    let (id, request) = h.request().await;
    let AgentEvent::ApprovalRequested {
        request: ApprovalRequest::FileChange { changes, .. },
        ..
    } = request
    else {
        panic!("expected a file change approval")
    };
    assert_eq!(changes[0].path, "a.txt");
    assert!(changes[0].patch.as_deref().unwrap().contains("+++ b/a.txt"));
    assert!(!h.file("a.txt").exists());
    h.session
        .approve(&id, ApprovalDecision::Deny { message: None })
        .await
        .unwrap();
    let ev = h.turn().await;
    assert!(!h.file("a.txt").exists(), "the denied change was made");
    let item = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::FileChange { .. }))
        .unwrap();
    assert_eq!(item.status, ItemStatus::Cancelled);
    assert!(text_of(&ev).contains("You said no to my request to create a.txt"));
    h.check();
}

#[tokio::test]
async fn supervised_access_goes_ahead_when_approved() {
    let mut h = Harness::start().await;
    h.send("write a.txt", Access::Supervised).await;
    let (id, _) = h.request().await;
    h.session
        .approve(&id, ApprovalDecision::Approve)
        .await
        .unwrap();
    let ev = h.turn().await;
    assert!(h.file("a.txt").exists());
    let item = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::FileChange { .. }))
        .unwrap();
    assert_eq!(item.status, ItemStatus::Completed);
    h.check();
}

#[tokio::test]
async fn auto_edit_asks_for_commands_only_and_a_denied_command_does_not_run() {
    let mut h = Harness::start().await;
    h.send("write a.txt and run", Access::AutoEdit).await;
    let (id, request) = h.request().await;
    assert!(matches!(
        request,
        AgentEvent::ApprovalRequested {
            request: ApprovalRequest::Command { .. },
            ..
        }
    ));
    assert!(h.file("a.txt").exists(), "the edit did not need asking");
    h.session
        .approve(
            &id,
            ApprovalDecision::Deny {
                message: Some("not now".into()),
            },
        )
        .await
        .unwrap();
    let ev = h.turn().await;
    let cmd = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    assert!(
        matches!(cmd.kind, ItemKind::Command { exit_code: None, ref output, .. } if output.is_empty())
    );
    assert!(text_of(&ev).contains("not now"));
    h.check();
}

#[tokio::test]
async fn full_access_never_asks_but_the_word_approve_does() {
    let mut h = Harness::start().await;
    h.run_build("write a.txt and run").await;
    assert!(!h
        .all
        .iter()
        .any(|e| matches!(e, AgentEvent::ApprovalRequested { .. })));

    h.send("approve write b.txt", Access::FullAccess).await;
    let (id, _) = h.request().await;
    h.session
        .approve(&id, ApprovalDecision::Approve)
        .await
        .unwrap();
    h.turn().await;
    assert!(h.file("b.txt").exists());
    h.check();
}

#[tokio::test]
async fn approve_for_thread_stops_the_asking() {
    let mut h = Harness::start().await;
    h.send("write a.txt", Access::Supervised).await;
    let (id, _) = h.request().await;
    h.session
        .approve(&id, ApprovalDecision::ApproveForThread)
        .await
        .unwrap();
    h.turn().await;

    h.send("write b.txt", Access::Supervised).await;
    let ev = h.turn().await;
    assert!(!ev
        .iter()
        .any(|e| matches!(e, AgentEvent::ApprovalRequested { .. })));
    assert!(h.file("b.txt").exists());
    // Commands are a different kind of step and are still asked about.
    h.send("run", Access::Supervised).await;
    let _ = h.request().await;
    h.session.interrupt().await.unwrap();
    h.turn().await;
    h.check();
}

#[tokio::test]
async fn an_error_fails_the_turn_and_the_session_carries_on() {
    let mut h = Harness::start().await;
    let ev = h.run_build("error").await;
    let TurnOutcome::Failed { message } = the_outcome(&ev) else {
        panic!("not failed")
    };
    assert!(!message.is_empty());
    let ev = h.run_build("hello again").await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    h.check();
}

#[tokio::test]
async fn a_crash_ends_the_turn_then_the_session() {
    let mut h = Harness::start().await;
    h.send("crash", Access::FullAccess).await;
    let ev = h.until(|e| matches!(e, AgentEvent::Closed { .. })).await;
    let n = ev.len();
    assert!(matches!(ev[n - 1], AgentEvent::Closed { error: Some(_) }));
    assert!(matches!(
        ev[n - 2],
        AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Failed { .. }
        }
    ));
    // The half-written message was ended, not left open.
    let msg = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::AssistantMessage { .. }))
        .unwrap();
    assert_eq!(msg.status, ItemStatus::Failed);
    assert!(h
        .session
        .start_turn(Harness::input("more", Mode::Build, Access::AutoEdit))
        .await
        .is_err());
    h.session.close().await;
    assert!(
        collect_all(&mut h.rx).is_empty(),
        "nothing comes after Closed"
    );
    h.check();
}

#[tokio::test]
async fn interrupting_a_slow_turn_cancels_what_is_in_progress() {
    let mut h = Harness::start().await;
    h.send("slow", Access::FullAccess).await;
    h.until(|e| {
        matches!(
            e,
            AgentEvent::ItemDelta {
                field: DeltaField::Output,
                ..
            }
        )
    })
    .await;
    h.session.interrupt().await.unwrap();
    let ev = h.turn().await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Interrupted);
    let cmd = items_of(&h.all)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Command { .. }))
        .unwrap();
    assert_eq!(cmd.status, ItemStatus::Cancelled);
    // What had streamed so far is kept in the finished item.
    assert!(matches!(&cmd.kind, ItemKind::Command { output, .. } if output.contains("[01]")));
    h.check();

    // The session is still good.
    let ev = h.run_build("hello").await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    h.check();
}

#[tokio::test]
async fn interrupting_a_long_answer_while_it_streams() {
    let mut h = Harness::start().await;
    h.send("long", Access::FullAccess).await;
    h.until(|e| matches!(e, AgentEvent::ItemDelta { field: DeltaField::Text, text, .. } if text.contains("Section"))).await;
    h.session.interrupt().await.unwrap();
    h.turn().await;
    assert_eq!(the_outcome(&h.all), TurnOutcome::Interrupted);
    let msgs: Vec<_> = items_of(&h.all)
        .into_iter()
        .filter(|i| matches!(i.kind, ItemKind::AssistantMessage { .. }))
        .collect();
    assert_eq!(msgs.last().unwrap().status, ItemStatus::Cancelled);
    h.check();
}

#[tokio::test]
async fn interrupting_while_waiting_for_an_approval_or_an_answer() {
    let mut h = Harness::start().await;
    for (text, access) in [
        ("run", Access::AutoEdit),
        ("ask", Access::FullAccess),
        ("plan", Access::FullAccess),
    ] {
        h.send(text, access).await;
        let (id, _) = h.request().await;
        h.session.interrupt().await.unwrap();
        let ev = h.turn().await;
        assert_eq!(the_outcome(&ev), TurnOutcome::Interrupted, "{text}");
        // The request is gone.
        assert!(h
            .session
            .approve(&id, ApprovalDecision::Approve)
            .await
            .is_err());
        assert!(h.session.answer(&id, vec![]).await.is_err());
    }
    h.check();
}

#[tokio::test]
async fn interrupting_in_the_middle_of_a_todo_list_and_with_no_turn_running() {
    let mut h = Harness::start().await;
    h.session.interrupt().await.unwrap();
    h.send("todos subagent", Access::FullAccess).await;
    h.until(|e| matches!(e, AgentEvent::ItemUpdated { .. }))
        .await;
    h.session.interrupt().await.unwrap();
    h.turn().await;
    assert_eq!(the_outcome(&h.all), TurnOutcome::Interrupted);
    let todo = items_of(&h.all)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Todos { .. }))
        .unwrap();
    assert_eq!(todo.status, ItemStatus::Cancelled);
    h.check();
}

#[tokio::test]
async fn a_second_turn_while_one_runs_is_refused() {
    let mut h = Harness::start().await;
    h.send("ask", Access::FullAccess).await;
    let (id, _) = h.request().await;
    let err = h
        .session
        .start_turn(Harness::input("again", Mode::Build, Access::AutoEdit))
        .await;
    assert!(err.is_err());
    h.session.answer(&id, vec![]).await.unwrap();
    h.turn().await;
    h.check();
}

#[tokio::test]
async fn close_ends_a_running_turn_properly_and_nothing_follows() {
    let mut h = Harness::start().await;
    h.send("slow", Access::FullAccess).await;
    h.until(|e| matches!(e, AgentEvent::ItemDelta { .. })).await;
    h.session.close().await;
    let rest = collect_all(&mut h.rx);
    h.all.extend(rest.iter().cloned());
    assert!(matches!(
        rest.last(),
        Some(AgentEvent::Closed { error: None })
    ));
    assert!(rest.iter().any(|e| matches!(
        e,
        AgentEvent::TurnCompleted {
            outcome: TurnOutcome::Interrupted
        }
    )));
    h.session.close().await;
    assert!(collect_all(&mut h.rx).is_empty());
    assert!(h
        .session
        .start_turn(Harness::input("x", Mode::Build, Access::AutoEdit))
        .await
        .is_err());
    h.check();
}

#[tokio::test]
async fn closing_an_idle_session_sends_closed_once() {
    let mut h = Harness::start().await;
    h.run_build("hi").await;
    h.session.close().await;
    h.session.close().await;
    let rest = collect_all(&mut h.rx);
    assert_eq!(
        rest.iter()
            .filter(|e| matches!(e, AgentEvent::Closed { .. }))
            .count(),
        1
    );
}

#[tokio::test]
async fn dropping_a_session_stops_its_turn_and_sends_nothing_more() {
    let mut h = Harness::start().await;
    h.send("slow", Access::FullAccess).await;
    h.until(|e| matches!(e, AgentEvent::ItemDelta { .. })).await;
    let Harness {
        session, mut rx, ..
    } = h;
    drop(session);
    tokio::time::sleep(Duration::from_millis(100)).await;
    let _ = collect_all(&mut rx);
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(
        collect_all(&mut rx).is_empty(),
        "events kept coming after the drop"
    );
}

fn last_resume(events: &[AgentEvent]) -> Option<String> {
    events.iter().rev().find_map(|e| match e {
        AgentEvent::SessionStarted {
            resume: Some(r), ..
        } => Some(r.clone()),
        _ => None,
    })
}

#[tokio::test]
async fn a_resumed_session_remembers_how_many_turns_there_were() {
    let mut first = Harness::start().await;
    first.run_build("one").await;
    first.run_build("two").await;
    let token = last_resume(&first.all).expect("no resume token");
    first.check();
    first.session.close().await;

    // A different provider value, as after a restart of the app.
    let mut second =
        Harness::start_with(FakeProvider::instant(), |c| c.resume = Some(token.clone())).await;
    let ev = second.run_build("three").await;
    assert!(
        text_of(&ev).contains("I remember 2 earlier turns"),
        "{}",
        text_of(&ev)
    );
    assert!(!has_kind(&ev, |k| matches!(k, ItemKind::Notice { .. })));
    let ev = second.run_build("four").await;
    assert!(!text_of(&ev).contains("remember"));
    assert_eq!(last_resume(&second.all).unwrap(), "fake:v1:4");
    second.check();
}

#[tokio::test]
async fn an_unknown_token_starts_fresh_with_a_notice() {
    let mut h = Harness::start_with(FakeProvider::instant(), |c| {
        c.resume = Some("claude:abc".into())
    })
    .await;
    let ev = h.run_build("hello").await;
    let notice = items_of(&ev)
        .into_iter()
        .find(|i| matches!(i.kind, ItemKind::Notice { .. }))
        .expect("no notice");
    assert_eq!(notice.status, ItemStatus::Completed);
    assert!(!text_of(&ev).contains("remember"));
    let ev = h.run_build("again").await;
    assert!(
        !has_kind(&ev, |k| matches!(k, ItemKind::Notice { .. })),
        "told only once"
    );
    h.check();
}

#[tokio::test]
async fn a_change_of_model_is_noted() {
    let mut h = Harness::start_with(FakeProvider::instant(), |c| {
        c.model = Some("fake-fast".into())
    })
    .await;
    let mut input = Harness::input("hi", Mode::Build, Access::AutoEdit);
    input.model = Some("fake-fast".into());
    h.session.start_turn(input).await.unwrap();
    h.turns += 1;
    let ev = h.turn().await;
    assert!(!has_kind(&ev, |k| matches!(k, ItemKind::Notice { .. })));
    let mut input = Harness::input("hi", Mode::Build, Access::AutoEdit);
    input.model = Some("fake-smart".into());
    h.session.start_turn(input).await.unwrap();
    h.turns += 1;
    let ev = h.turn().await;
    assert!(has_kind(
        &ev,
        |k| matches!(k, ItemKind::Notice { text } if text.contains("fake-smart"))
    ));
    h.check();
}

#[tokio::test]
async fn every_word_alone_and_all_together_pass_the_checker() {
    let words = [
        "hello",
        "read",
        "search",
        "web",
        "tool",
        "mcp",
        "todos",
        "subagent",
        "ask",
        "plan",
        "write",
        "edit",
        "run",
        "fail-command",
        "approve",
        "limits",
        "error",
        "long",
    ];
    for access in [Access::Supervised, Access::AutoEdit, Access::FullAccess] {
        for word in words {
            let mut h = Harness::start().await;
            let ev = h.run(word, Mode::Build, access).await;
            assert!(!outcomes(&ev).is_empty(), "{word}");
            h.assert_nothing_outside();
            h.check();
        }
    }
    let mut h = Harness::start().await;
    let ev = h
        .run(
            "read search web tool mcp todos subagent ask plan write edit run fail-command limits long",
            Mode::Build,
            Access::Supervised,
        )
        .await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    let items = items_of(&ev);
    for want in [
        "FileRead",
        "Search",
        "Web",
        "Tool",
        "Todos",
        "SubAgent",
        "Plan",
        "FileChange",
        "Command",
    ] {
        assert!(
            items
                .iter()
                .any(|i| format!("{:?}", i.kind).starts_with(want)),
            "no {want} item"
        );
    }
    h.check();
}

#[tokio::test]
async fn plan_mode_with_every_access_never_changes_before_the_plan_is_decided() {
    for access in [Access::Supervised, Access::AutoEdit, Access::FullAccess] {
        let mut h = Harness::start().await;
        h.send_as("write x.txt and run and edit y.txt", Mode::Plan, access)
            .await;
        let _ = h.request().await;
        assert!(!has_kind(&h.all, |k| matches!(
            k,
            ItemKind::FileChange { .. } | ItemKind::Command { .. }
        )));
        assert!(dir_names(&h.cwd).is_empty());
        h.session.interrupt().await.unwrap();
        h.turn().await;
        h.check();
    }
}

#[tokio::test]
async fn the_same_message_gives_the_same_events_at_either_pace() {
    // The command item shows the folder it ran in, which differs between test folders.
    async fn events(provider: FakeProvider) -> String {
        let mut h = Harness::start_with(provider, |_| {}).await;
        let ev = h
            .run(
                "read todos subagent run limits and some text",
                Mode::Build,
                Access::FullAccess,
            )
            .await;
        // Rate limit times follow the clock; everything else is fixed.
        let ev: Vec<_> = ev
            .into_iter()
            .filter(|e| !matches!(e, AgentEvent::RateLimits(_)))
            .collect();
        let folder = format!("{:?}", h.cwd.display().to_string());
        format!("{ev:?}").replace(folder.trim_matches('"'), "FOLDER")
    }
    let a = events(FakeProvider::instant()).await;
    let b = events(FakeProvider::instant()).await;
    let c = events(FakeProvider::new()).await;
    assert!(a.contains("FOLDER"));
    assert_eq!(a, b);
    assert_eq!(a, c);
}

#[tokio::test]
async fn the_realistic_pace_takes_time_but_finishes() {
    let mut h = Harness::start_with(FakeProvider::new(), |_| {}).await;
    let started = std::time::Instant::now();
    let ev = h.run_build("hello").await;
    assert_eq!(the_outcome(&ev), TurnOutcome::Completed);
    assert!(
        started.elapsed() > Duration::from_millis(300),
        "no pauses at all"
    );
    assert!(started.elapsed() < Duration::from_secs(15));
    h.check();
}

#[tokio::test]
async fn the_realistic_slow_turn_can_be_interrupted() {
    let mut h = Harness::start_with(FakeProvider::new(), |_| {}).await;
    h.send("slow", Access::FullAccess).await;
    h.until(|e| {
        matches!(
            e,
            AgentEvent::ItemDelta {
                field: DeltaField::Output,
                ..
            }
        )
    })
    .await;
    let started = std::time::Instant::now();
    h.session.interrupt().await.unwrap();
    h.turn().await;
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "interrupt took {:?}",
        started.elapsed()
    );
    assert_eq!(the_outcome(&h.all), TurnOutcome::Interrupted);
    h.check();
}
