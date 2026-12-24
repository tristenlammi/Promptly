//! The things a turn can do, one function each, and the order they run in.

use std::time::Duration;

use pp_protocol::api::providers::{RateLimits, RateWindow};
use pp_protocol::common::{ChangeKind, Usage};
use pp_protocol::timeline::{
    ApprovalDecision, ApprovalRequest, DeltaField, GoalState, ItemKind, ItemStatus, Question,
    QuestionOption, TodoEntry, TodoStatus,
};
use pp_protocol::Access;
use pp_provider::AgentEvent;
use serde_json::json;

use crate::files::{self, Planned};
use crate::runner::{Pace, Runner, Step, Stop, Tempo};
use crate::text;

/// Whether a rule in Claude Code's notation covers a command: `Bash` covers every command,
/// `Bash(text)` that command, and a `*` in the text stands for anything.
pub(crate) fn rule_covers(rule: &str, command: &str) -> bool {
    let Some(rest) = rule.strip_prefix("Bash") else {
        return false;
    };
    if rest.is_empty() {
        return true;
    }
    let Some(pattern) = rest.strip_prefix('(').and_then(|r| r.strip_suffix(')')) else {
        return false;
    };
    let mut parts = pattern.split('*');
    let first = parts.next().unwrap_or("");
    if !command.starts_with(first) {
        return false;
    }
    let mut at = first.len();
    let mut last = first;
    for part in parts {
        match command[at..].find(part) {
            Some(i) => at += i + part.len(),
            None => return false,
        }
        last = part;
    }
    // Without a `*` at the end the command must end where the pattern does.
    pattern.ends_with('*') || (at == command.len() && command.ends_with(last))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Class {
    File,
    Command,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum FileOp {
    Write,
    Edit,
}

impl Runner {
    /// The whole turn, in a fixed order whatever the order of the words in the message.
    pub(crate) async fn script(&mut self) -> Step {
        self.opening_notices();
        if let Some(done) = self.goal_command() {
            return done;
        }
        self.thinking().await?;

        if self.d.read {
            self.read_step().await?;
        }
        if self.d.search {
            self.search_step().await?;
        }
        if self.d.web {
            self.web_step().await?;
        }
        if self.d.tool {
            self.tool_step(false).await?;
        }
        if self.d.mcp {
            self.tool_step(true).await?;
        }
        if self.d.given_tool {
            let query = self.d.query.clone().unwrap_or_else(|| "streaming".into());
            self.given_tool_step(None, json!({ "query": query }))
                .await?;
        }
        for (name, input) in std::mem::take(&mut self.d.uses) {
            self.given_tool_step(Some(name), input).await?;
        }
        if self.d.todos {
            self.todos_step().await?;
        }
        if self.d.subagent {
            self.subagent_step().await?;
        }
        if self.d.ask {
            self.ask_step().await?;
        }

        if self.d.withdraw {
            self.withdraw_step().await?;
        }

        let mut may_change = true;
        if self.d.plan {
            may_change = self.plan_step().await?;
        }
        if may_change {
            if self.d.write {
                self.file_step(FileOp::Write).await?;
            }
            if self.d.edit {
                self.file_step(FileOp::Edit).await?;
            }
            if self.d.run {
                self.command_step(false).await?;
            }
            if self.d.fail_command {
                self.command_step(true).await?;
            }
        } else if self.d.changes_things() {
            self.notes
                .push("Because the plan wasn't approved, I made no changes.".into());
        }

        if self.d.slow {
            self.slow_step().await?;
        }
        if self.d.error {
            return self.error_step().await;
        }
        if self.d.crash {
            return self.crash_step().await;
        }
        self.goal_rounds().await?;
        self.final_message().await?;
        self.goal_met();
        self.usage();
        Ok(())
    }

    /// Asks for a yes and gives it up a moment later.
    async fn withdraw_step(&mut self) -> Step {
        let id = self.request_given_up(ApprovalRequest::Command {
            command: "npm test".into(),
            cwd: None,
            reason: None,
        });
        self.pause(Tempo::Step).await?;
        self.emit(AgentEvent::RequestWithdrawn { request_id: id });
        self.notes.push("I no longer needed your yes.".into());
        Ok(())
    }

    fn goal_news(&mut self, condition: &str, state: GoalState, round: Option<u32>, why: &str) {
        self.instant_item(
            ItemKind::Goal {
                condition: condition.to_owned(),
                state,
                round,
                detail: (!why.is_empty()).then(|| why.to_owned()),
            },
            ItemStatus::Completed,
        );
    }

    /// `/goal <condition>` sets a goal and the turn works towards it; `/goal clear` clears
    /// it and is the whole turn.
    fn goal_command(&mut self) -> Option<Step> {
        let said = self.d.text.trim().strip_prefix("/goal")?.trim().to_owned();
        if said.is_empty() || said == "clear" {
            let held = self.inner.lock().goal.take();
            match held {
                Some(goal) if said == "clear" => {
                    self.goal_news(&goal, GoalState::Cleared, None, "")
                }
                Some(goal) => {
                    self.inner.lock().goal = Some(goal.clone());
                    self.notice(&format!("The goal is: {goal}"));
                }
                None => self.notice("No goal is set."),
            }
            self.usage();
            return Some(Ok(()));
        }
        self.inner.lock().goal = Some(said.clone());
        self.goal_news(&said, GoalState::Set, None, "");
        None
    }

    /// With a goal set, a turn is checked when it would end: twice the check finds the goal
    /// not met and the work goes on. A goal with the word "stuck" is never met: after two
    /// checks the agent stops checking, and the goal stays.
    async fn goal_rounds(&mut self) -> Step {
        let Some(goal) = self.inner.lock().goal.clone() else {
            return Ok(());
        };
        for round in 1..=2u32 {
            let id = self.begin(
                ItemKind::AssistantMessage {
                    text: String::new(),
                },
                None,
            );
            let said = format!("That is step {round} of the goal done.");
            self.stream(&id, DeltaField::Text, &said, 40, Tempo::Text)
                .await?;
            self.finish(&id, ItemStatus::Completed);
            self.pause(Tempo::Step).await?;
            let why = format!("Step {round} is done, but the condition does not hold yet.");
            self.goal_news(&goal, GoalState::NotYet, Some(round), &why);
        }
        if goal.to_lowercase().contains("stuck") {
            self.goal_news(
                &goal,
                GoalState::Paused,
                Some(2),
                "The fake agent stopped after 2 checks found the goal not met. The goal is still set.",
            );
        }
        Ok(())
    }

    fn goal_met(&mut self) {
        let goal = self.inner.lock().goal.clone();
        if let Some(goal) = goal.filter(|g| !g.to_lowercase().contains("stuck")) {
            self.inner.lock().goal = None;
            self.goal_news(&goal, GoalState::Met, Some(3), "");
        }
    }

    /// Things the person should be told before anything else happens.
    fn opening_notices(&mut self) {
        let unknown = std::mem::take(&mut self.inner.lock().unknown_resume);
        if unknown {
            self.notice("The earlier conversation could not be found, so this one starts fresh.");
        }
        let changed = {
            let mut state = self.inner.lock();
            match &self.input.model {
                Some(m) if state.model.as_deref() != Some(m.as_str()) => {
                    state.model = Some(m.clone());
                    true
                }
                _ => false,
            }
        };
        if changed {
            if let Some(m) = self.input.model.clone() {
                self.notice(&format!("Now using the model {m}."));
            }
        }
        if self.d.files > 0 {
            self.notes.push(format!(
                "I was handed {}.",
                text::plural(self.d.files as u32, "attached file", "attached files")
            ));
        }
        if self.d.images > 0 {
            self.notes.push(format!(
                "I can see {}, though I can't really look at it.",
                text::plural(self.d.images as u32, "picture", "pictures")
            ));
        }
    }

    async fn thinking(&mut self) -> Step {
        let id = self.begin(
            ItemKind::Reasoning {
                text: String::new(),
            },
            None,
        );
        let words = text::reasoning(&self.d.text);
        self.stream(&id, DeltaField::Text, &words, 24, Tempo::Reasoning)
            .await?;
        self.finish(&id, ItemStatus::Completed);
        self.pause(Tempo::Step).await
    }

    async fn read_step(&mut self) -> Step {
        let paths = if !self.d.mentions.is_empty() {
            self.d.mentions.clone()
        } else {
            vec![
                self.d.path.clone().unwrap_or_else(|| "README.md".into()),
                "src/main.rs".into(),
            ]
        };
        let id = self.begin(
            ItemKind::FileRead {
                paths: paths.clone(),
            },
            None,
        );
        self.pause(Tempo::Step).await?;
        self.finish(&id, ItemStatus::Completed);
        self.notes.push(format!(
            "I read {}.",
            text::plural(paths.len() as u32, "file", "files")
        ));
        Ok(())
    }

    async fn search_step(&mut self) -> Step {
        let query = self.d.query.clone().unwrap_or_else(|| "TODO".into());
        let id = self.begin(
            ItemKind::Search {
                query: query.clone(),
                path: Some("src".into()),
                summary: None,
            },
            None,
        );
        self.pause(Tempo::Step).await?;
        self.finish_with(&id, ItemStatus::Completed, |k| {
            if let ItemKind::Search { summary, .. } = k {
                *summary = Some("4 matches in 3 files".into());
            }
        });
        self.notes.push(format!(
            "I searched for \"{query}\" and found 4 matches in 3 files."
        ));
        Ok(())
    }

    async fn web_step(&mut self) -> Step {
        let query = self
            .d
            .query
            .clone()
            .unwrap_or_else(|| "rust async tutorial".into());
        let id = self.begin(
            ItemKind::Web {
                query: Some(query.clone()),
                url: None,
                summary: None,
            },
            None,
        );
        self.pause(Tempo::Step).await?;
        self.finish_with(&id, ItemStatus::Completed, |k| {
            if let ItemKind::Web { url, summary, .. } = k {
                *url = Some("https://example.com/fake-result".into());
                *summary = Some("Found 5 results; opened the first one.".into());
            }
        });
        self.notes
            .push(format!("I looked \"{query}\" up on the web."));
        Ok(())
    }

    async fn tool_step(&mut self, mcp: bool) -> Step {
        let (name, server, title, input) = if mcp {
            (
                "lookup_docs",
                Some("fake-docs".to_owned()),
                "Looking something up in the docs",
                json!({"query": "streaming", "limit": 3}),
            )
        } else {
            (
                "format_code",
                None,
                "Formatting 3 files",
                json!({"files": ["a.rs", "b.rs", "c.rs"]}),
            )
        };
        let id = self.begin(
            ItemKind::Tool {
                name: name.into(),
                server,
                title: Some(title.into()),
                input,
                output: None,
            },
            None,
        );
        let output = if mcp {
            "1. Streaming guide\n2. Backpressure notes\n3. Timeouts\n"
        } else {
            "formatted a.rs\nformatted b.rs\nformatted c.rs\n"
        };
        self.stream(&id, DeltaField::Output, output, 20, Tempo::Output)
            .await?;
        self.finish(&id, ItemStatus::Completed);
        self.notes.push(format!("I used the {} tool.", name));
        Ok(())
    }

    async fn given_tool_step(&mut self, name: Option<String>, input: serde_json::Value) -> Step {
        let Some(file) = self.inner.given.clone() else {
            self.notes.push("I was given no tools.".into());
            return Ok(());
        };
        match crate::given::call(&file, name.as_deref(), &input, |server, tool| {
            self.begin(
                ItemKind::Tool {
                    name: tool.into(),
                    server: Some(server.into()),
                    title: None,
                    input: input.clone(),
                    output: None,
                },
                None,
            )
        })
        .await
        {
            Ok((id, said)) => {
                self.finish(&id, ItemStatus::Completed);
                self.notes.push(format!("The tool said: {said}"));
            }
            Err(e) => self.notes.push(format!("The tool could not be used: {e}")),
        }
        Ok(())
    }

    async fn todos_step(&mut self) -> Step {
        let steps = [
            "Read the code",
            "Make the change",
            "Run the tests",
            "Write it up",
        ];
        let list = |states: &[TodoStatus]| ItemKind::Todos {
            entries: steps
                .iter()
                .zip(states)
                .map(|(t, s)| TodoEntry {
                    text: (*t).into(),
                    status: *s,
                })
                .collect(),
        };
        let mut states = vec![TodoStatus::Pending; steps.len()];
        let id = self.begin(list(&states), None);
        for i in 0..steps.len() {
            states[i] = TodoStatus::InProgress;
            self.update(&id, list(&states));
            self.pause(Tempo::Step).await?;
            states[i] = TodoStatus::Done;
            self.update(&id, list(&states));
            self.pause(Tempo::Step).await?;
        }
        self.finish(&id, ItemStatus::Completed);
        self.notes.push("I worked through my to-do list.".into());
        Ok(())
    }

    async fn subagent_step(&mut self) -> Step {
        let sub = self.begin(
            ItemKind::SubAgent {
                name: Some("explorer".into()),
                prompt: "Look around the project and report what you find.".into(),
                summary: None,
                model: Some("fake-small".into()),
            },
            None,
        );
        self.pause(Tempo::Step).await?;

        let search = self.begin(
            ItemKind::Search {
                query: "fn main".into(),
                path: None,
                summary: None,
            },
            Some(&sub),
        );
        self.pause(Tempo::Step).await?;
        self.finish_with(&search, ItemStatus::Completed, |k| {
            if let ItemKind::Search { summary, .. } = k {
                *summary = Some("1 match".into());
            }
        });

        let read = self.begin(
            ItemKind::FileRead {
                paths: vec!["src/main.rs".into()],
            },
            Some(&sub),
        );
        self.pause(Tempo::Step).await?;
        self.finish(&read, ItemStatus::Completed);

        let said = self.begin(
            ItemKind::AssistantMessage {
                text: String::new(),
            },
            Some(&sub),
        );
        self.stream(
            &said,
            DeltaField::Text,
            "The project has one entry point, in `src/main.rs`.",
            24,
            Tempo::Text,
        )
        .await?;
        self.finish(&said, ItemStatus::Completed);

        self.finish_with(&sub, ItemStatus::Completed, |k| {
            if let ItemKind::SubAgent { summary, .. } = k {
                *summary = Some("One entry point, in src/main.rs.".into());
            }
        });
        self.notes
            .push("A helper agent looked around and reported back.".into());
        Ok(())
    }

    async fn ask_step(&mut self) -> Step {
        let questions = vec![Question {
            id: "approach".into(),
            text: "Which approach would you like me to take?".into(),
            header: Some("Approach".into()),
            options: vec![
                QuestionOption {
                    label: "Small change".into(),
                    description: Some("Touch as little as possible.".into()),
                },
                QuestionOption {
                    label: "Bigger rewrite".into(),
                    description: Some("Tidy things up while I'm there.".into()),
                },
            ],
            multi_select: false,
        }];
        let answers = self.question(questions, None).await?;
        let said: Vec<String> = answers
            .iter()
            .map(|a| {
                if a.values.is_empty() {
                    "nothing".to_owned()
                } else {
                    a.values.join(", ")
                }
            })
            .collect();
        let said = if said.is_empty() {
            "nothing".to_owned()
        } else {
            said.join("; ")
        };
        self.notes.push(format!("You answered: **{said}**."));
        Ok(())
    }

    /// Write the plan and ask to leave plan mode. `true` if it was approved.
    async fn plan_step(&mut self) -> Step<bool> {
        let markdown = "## Plan\n\n1. Look at the code that is there\n2. Make the change\n3. Check that it works\n";
        let id = self.begin(
            ItemKind::Plan {
                markdown: String::new(),
            },
            None,
        );
        self.stream(&id, DeltaField::Text, markdown, 24, Tempo::Text)
            .await?;
        self.finish(&id, ItemStatus::Completed);

        let decision = self
            .approval(
                ApprovalRequest::Plan {
                    markdown: markdown.into(),
                },
                None,
            )
            .await?;
        match decision {
            ApprovalDecision::Approve
            | ApprovalDecision::ApproveForThread
            | ApprovalDecision::ApproveForTeam => {
                self.notes.push("You approved the plan.".into());
                Ok(true)
            }
            ApprovalDecision::Deny { message } => {
                self.notes.push(denied("the plan", message.as_deref()));
                Ok(false)
            }
        }
    }

    /// Does this kind of step need a yes first?
    fn needs_approval(&self, class: Class) -> bool {
        let state = self.inner.lock();
        let remembered = match class {
            Class::File => state.auto_files,
            Class::Command => state.auto_commands,
        };
        if remembered {
            return false;
        }
        if self.d.approve {
            return true;
        }
        match self.input.access {
            Access::Supervised => true,
            Access::AutoEdit => class == Class::Command,
            Access::FullAccess => false,
        }
    }

    /// Ask, and say whether the answer was yes.
    async fn ask_leave(
        &mut self,
        class: Class,
        request: ApprovalRequest,
        what: &str,
    ) -> Step<bool> {
        match self.approval(request, None).await? {
            ApprovalDecision::Approve | ApprovalDecision::ApproveForTeam => Ok(true),
            ApprovalDecision::ApproveForThread => {
                let mut state = self.inner.lock();
                match class {
                    Class::File => state.auto_files = true,
                    Class::Command => state.auto_commands = true,
                }
                Ok(true)
            }
            ApprovalDecision::Deny { message } => {
                self.notes.push(denied(what, message.as_deref()));
                Ok(false)
            }
        }
    }

    async fn file_step(&mut self, op: FileOp) -> Step {
        let rel = self
            .d
            .path
            .clone()
            .unwrap_or_else(|| "fake-notes.md".into());
        let cwd = self.inner.cwd.clone();
        let planned = match op {
            FileOp::Write => files::plan_write(&cwd, &rel, self.turn_no).await,
            FileOp::Edit => files::plan_edit(&cwd, &rel, self.turn_no).await,
        };
        let planned: Planned = match planned {
            Ok(p) => p,
            Err(message) => {
                self.notes.push(message);
                return Ok(());
            }
        };
        let verb = match (op, planned.diff.change) {
            (_, ChangeKind::Added) => "create",
            (FileOp::Write, _) => "rewrite",
            (FileOp::Edit, _) => "edit",
        };
        let what = format!("{verb} {}", planned.rel);

        if self.needs_approval(Class::File) {
            let request = ApprovalRequest::FileChange {
                changes: vec![planned.diff.clone()],
                reason: Some(format!("I'd like to {what}.")),
            };
            if !self
                .ask_leave(Class::File, request, &format!("my request to {what}"))
                .await?
            {
                self.instant_item(
                    ItemKind::FileChange {
                        changes: vec![planned.diff.clone()],
                    },
                    ItemStatus::Cancelled,
                );
                return Ok(());
            }
        }

        let id = self.begin(
            ItemKind::FileChange {
                changes: vec![planned.diff.clone()],
            },
            None,
        );
        self.pause(Tempo::Step).await?;
        match files::apply(&planned).await {
            Ok(()) => {
                self.finish(&id, ItemStatus::Completed);
                self.notes.push(format!(
                    "I did {what} (+{} -{}).",
                    planned.diff.added, planned.diff.removed
                ));
            }
            Err(message) => {
                self.finish(&id, ItemStatus::Failed);
                self.notes.push(message);
            }
        }
        Ok(())
    }

    async fn command_step(&mut self, fail: bool) -> Step {
        let command = self
            .d
            .command
            .clone()
            .unwrap_or_else(|| "npm test".to_owned());
        let cwd = self.inner.cwd.display().to_string();
        // The app's rules come first: a command a rule forbids is not run, one a rule
        // allows is run without asking, and one a rule says to ask about is asked about
        // whatever the access level.
        let rules = &self.input.rules;
        let any = |list: &[String]| list.iter().any(|r| rule_covers(r, &command));
        if any(&rules.deny) {
            self.instant_item(
                ItemKind::Command {
                    command: command.clone(),
                    cwd: Some(cwd),
                    output: String::new(),
                    exit_code: None,
                    duration_ms: None,
                },
                ItemStatus::Cancelled,
            );
            self.notes
                .push(format!("A rule forbids `{command}`, so I did not run it."));
            return Ok(());
        }
        let must_ask = any(&rules.ask);
        let allowed = !must_ask && any(&rules.allow);
        if must_ask || (!allowed && self.needs_approval(Class::Command)) {
            let request = ApprovalRequest::Command {
                command: command.clone(),
                cwd: Some(cwd.clone()),
                reason: Some("I'd like to run this.".into()),
            };
            if !self
                .ask_leave(
                    Class::Command,
                    request,
                    &format!("my request to run `{command}`"),
                )
                .await?
            {
                self.instant_item(
                    ItemKind::Command {
                        command,
                        cwd: Some(cwd),
                        output: String::new(),
                        exit_code: None,
                        duration_ms: None,
                    },
                    ItemStatus::Cancelled,
                );
                return Ok(());
            }
        }

        let id = self.begin(
            ItemKind::Command {
                command: command.clone(),
                cwd: Some(cwd),
                output: String::new(),
                exit_code: None,
                duration_ms: None,
            },
            None,
        );
        let output = if fail {
            "Running 3 tests\n  ok      adds numbers\n  FAILED  subtracts numbers\n    expected 1, got 2\n  ok      multiplies numbers\n\n1 failed, 2 passed\n"
        } else {
            "Running 3 tests\n  ok      adds numbers\n  ok      subtracts numbers\n  ok      multiplies numbers\n\n3 passed\n"
        };
        for line in output.split_inclusive('\n') {
            self.delta(&id, DeltaField::Output, line);
            self.pause(Tempo::Output).await?;
        }
        let code = if fail { 1 } else { 0 };
        self.finish_with(
            &id,
            if fail {
                ItemStatus::Failed
            } else {
                ItemStatus::Completed
            },
            |k| {
                if let ItemKind::Command {
                    exit_code,
                    duration_ms,
                    ..
                } = k
                {
                    *exit_code = Some(code);
                    *duration_ms = Some(1840);
                }
            },
        );
        self.notes.push(if fail {
            format!("`{command}` failed with exit code 1.")
        } else {
            format!("`{command}` passed.")
        });
        Ok(())
    }

    /// A long-running command and then a long, slow answer: about 30 seconds in all. With
    /// the instant pace it does not wait in steps: it starts, then waits to be interrupted
    /// (for up to 30 seconds), so a test can stop it while it is working.
    async fn slow_step(&mut self) -> Step {
        let id = self.begin(
            ItemKind::Command {
                command: "tail -f build.log".into(),
                cwd: Some(self.inner.cwd.display().to_string()),
                output: String::new(),
                exit_code: None,
                duration_ms: None,
            },
            None,
        );
        match self.inner.pace {
            Pace::Realistic => {
                for n in 1..=40 {
                    self.delta(
                        &id,
                        DeltaField::Output,
                        &format!("[{n:02}] still working...\n"),
                    );
                    self.pause(Tempo::Slow).await?;
                }
            }
            Pace::Instant => {
                self.delta(&id, DeltaField::Output, "[01] still working...\n");
                self.delta(&id, DeltaField::Output, "[02] still working...\n");
                self.park(Duration::from_secs(30)).await?;
            }
        }
        self.finish_with(&id, ItemStatus::Completed, |k| {
            if let ItemKind::Command {
                exit_code,
                duration_ms,
                ..
            } = k
            {
                *exit_code = Some(0);
                *duration_ms = Some(10_000);
            }
        });
        Ok(())
    }

    async fn error_step(&mut self) -> Step {
        let id = self.begin(
            ItemKind::AssistantMessage {
                text: String::new(),
            },
            None,
        );
        self.stream(
            &id,
            DeltaField::Text,
            "Let me try that now...",
            24,
            Tempo::Text,
        )
        .await?;
        self.finish(&id, ItemStatus::Completed);
        Err(Stop::Fail(
            "The fake agent was asked to fail (the message has the word \"error\"), so this turn ended with an error."
                .into(),
        ))
    }

    async fn crash_step(&mut self) -> Step {
        let id = self.begin(
            ItemKind::AssistantMessage {
                text: String::new(),
            },
            None,
        );
        self.stream(
            &id,
            DeltaField::Text,
            "Let me try that now, and then",
            12,
            Tempo::Text,
        )
        .await?;
        Err(Stop::Crash(
            "The fake agent stopped unexpectedly (the message has the word \"crash\").".into(),
        ))
    }

    /// The answer: what was done, and prose, or the long or slow text.
    async fn final_message(&mut self) -> Step {
        let mut md = String::new();
        let remembered = self.inner.lock().resumed_turns.take();
        let forked = std::mem::take(&mut self.inner.lock().forked);
        if let (Some(n), true) = (remembered, forked) {
            md.push_str(&format!(
                "*This is a side chat: I know the main thread's {}, and nothing said here is added to it.*\n\n",
                text::plural(n, "earlier turn", "earlier turns")
            ));
        } else if let Some(n) = remembered {
            md.push_str(&format!(
                "*Picking up where we left off: I remember {}.*\n\n",
                text::plural(n, "earlier turn", "earlier turns")
            ));
        }
        if !self.notes.is_empty() {
            md.push_str("Here is what happened:\n\n");
            for note in &self.notes {
                md.push_str(&format!("- {note}\n"));
            }
            md.push('\n');
        }
        let (size, tempo) = if self.d.long {
            md.push_str(&text::long_answer(400));
            (600, Tempo::Fast)
        } else if self.d.slow {
            md.push_str(&text::slow_answer(40));
            (25, Tempo::Slow)
        } else {
            if self.notes.is_empty() {
                md.push_str(&text::default_answer(&self.d.text));
            }
            (40, Tempo::Text)
        };
        if let Some(reply) = &self.d.reply {
            md = reply.clone();
        }
        let id = self.begin(
            ItemKind::AssistantMessage {
                text: String::new(),
            },
            None,
        );
        self.stream(&id, DeltaField::Text, &md, size, tempo).await?;
        self.finish(&id, ItemStatus::Completed);
        Ok(())
    }

    /// Usage, and rate limits when asked for.
    fn usage(&mut self) {
        let input = 1_200 + 350 * u64::from(self.turn_no);
        let output = 80 + 40 * self.notes.len() as u64 + if self.d.long { 40_000 } else { 0 };
        self.emit(AgentEvent::Usage(Usage {
            input_tokens: Some(input),
            output_tokens: Some(output),
            cached_input_tokens: Some(800),
            context_used: Some(input + output),
            context_window: Some(200_000),
            cost_usd: Some((input * 3 + output * 15) as f64 / 1_000_000.0),
        }));
        if self.d.limits {
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            self.emit(AgentEvent::RateLimits(RateLimits {
                provider_id: "fake".into(),
                windows: vec![
                    RateWindow {
                        label: "5 hours".into(),
                        used_percent: Some(42.0),
                        status: Some("allowed".into()),
                        resets_at: Some(now + 3 * 60 * 60 * 1000),
                        minutes: Some(5 * 60),
                        ..RateWindow::default()
                    },
                    RateWindow {
                        label: "week".into(),
                        used_percent: Some(self.d.week.unwrap_or(17.5)),
                        status: Some("allowed".into()),
                        resets_at: Some(now + 4 * 24 * 60 * 60 * 1000),
                        minutes: Some(7 * 24 * 60),
                        ..RateWindow::default()
                    },
                ],
            }));
        }
    }
}

fn denied(what: &str, message: Option<&str>) -> String {
    match message.map(str::trim).filter(|m| !m.is_empty()) {
        Some(m) => format!("You said no to {what} (\"{m}\"), so I left it alone."),
        None => format!("You said no to {what}, so I left it alone."),
    }
}
