//! The app's settings in Claude Code's words, and the command line a session starts with.

use pp_protocol::{Access, Effort, Mode};

/// Claude Code's permission mode for the app's mode and access.
///
/// | App | Claude Code |
/// |---|---|
/// | `Mode::Plan` (any access) | `plan` |
/// | `Supervised` | `default` |
/// | `AutoEdit` | `acceptEdits` |
/// | `FullAccess` | `bypassPermissions` |
pub fn permission_mode(mode: Mode, access: Access) -> &'static str {
    match (mode, access) {
        (Mode::Plan, _) => "plan",
        (Mode::Build, Access::Supervised) => "default",
        (Mode::Build, Access::AutoEdit) => "acceptEdits",
        (Mode::Build, Access::FullAccess) => "bypassPermissions",
    }
}

/// Claude Code's `--effort` level. It has no "minimal": that is its lowest, `low`.
pub fn effort_flag(effort: Effort) -> &'static str {
    match effort {
        Effort::Minimal | Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::XHigh => "xhigh",
        Effort::Max => "max",
    }
}

/// One of Claude Code's effort words as the app's level.
pub fn effort_from_word(word: &str) -> Option<Effort> {
    match word {
        "low" => Some(Effort::Low),
        "medium" => Some(Effort::Medium),
        "high" => Some(Effort::High),
        "xhigh" => Some(Effort::XHigh),
        "max" => Some(Effort::Max),
        _ => None,
    }
}

/// What a session is started with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Launch {
    pub model: Option<String>,
    pub effort: Option<Effort>,
    pub permission_mode: &'static str,
    pub resume: Option<String>,
    /// With `resume`: `--fork-session`, which starts a new conversation that knows the old
    /// one and leaves the old one as it was (a side chat).
    pub fork: bool,
    /// With `resume`: `--resume-session-at <message>` and `--fork-session`, a conversation
    /// of its own that knows the old one up to that message.
    pub resume_at: Option<String>,
    /// The app's permission rules, handed over with `--settings`. Claude Code's own
    /// settings files are neither read nor written; their rules apply as well.
    pub rules: pp_protocol::PermissionRules,
    /// The app's hooks, handed over in the same `--settings`. Claude Code runs them; its
    /// own settings files' hooks run as well.
    pub hooks: Vec<pp_protocol::Hook>,
    /// A file of tool servers the app gives the session (`--mcp-config <file>`).
    pub mcp_config: Option<std::path::PathBuf>,
    /// `--thinking-display summarized`, which makes Claude Code show its thinking as text. It
    /// is not in `claude --help` (2.1.332 accepts it); a program that refuses it is started
    /// again without it.
    pub show_thinking: bool,
    /// A conversation and nothing else (`SessionConfig::talk_only`): no tools, none of the
    /// person's own setup for the program, and nothing written down unless it is kept.
    pub talk_only: Option<pp_provider::TalkOnly>,
    /// `--allow-dangerously-skip-permissions`: lets the program switch to
    /// `bypassPermissions` later (Claude Code 2.1.332 refuses `set_permission_mode
    /// bypassPermissions` with "the session was not launched with
    /// --dangerously-skip-permissions" without it). It turns nothing on by itself, but it also
    /// changes how plan mode treats some tools, so it is given only to a session whose access
    /// is full; raising access to full mid-thread restarts the program with `--resume`.
    pub allow_bypass: bool,
    /// A helper's run (`SessionConfig::helper`), and what is left out of it.
    pub helper: Option<Lean>,
}

/// What a helper's Claude Code is started without. The built-in tools stay as they are: they
/// come first in what is sent, and as long as they are the same for every session on the
/// computer they are remembered from one to the next.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Lean {
    /// Plugins to leave out, by the name the settings know them by.
    pub without_plugins: Vec<String>,
    /// The connectors of the person's account are left out.
    pub without_connectors: bool,
    /// Skills are listed by name only.
    pub short_skills: bool,
}

/// How much of the context the list of skills may take, when a helper is to see little more
/// than their names (Claude Code's own setting; it stands at 0.01).
const SHORT_SKILLS: f64 = 0.001;

/// What to leave out of a helper that works in `cwd`.
pub fn lean(
    loads: &pp_protocol::api::projects::HelperLoads,
    home: Option<&std::path::Path>,
    cwd: &std::path::Path,
) -> Lean {
    Lean {
        without_plugins: match (loads.plugins, home) {
            (false, Some(home)) => own_plugins(home, cwd),
            _ => Vec::new(),
        },
        without_connectors: !loads.connectors,
        short_skills: !loads.skills,
    }
}

/// The plugins the person turned on for all their work. One the project's own settings speak
/// of is the project's to decide. Of these files only the list of plugins is looked at.
fn own_plugins(home: &std::path::Path, cwd: &std::path::Path) -> Vec<String> {
    let listed = |file: std::path::PathBuf| -> serde_json::Map<String, serde_json::Value> {
        std::fs::read(file)
            .ok()
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b).ok())
            .and_then(|v| v.get("enabledPlugins")?.as_object().cloned())
            .unwrap_or_default()
    };
    let project: Vec<_> = ["settings.json", "settings.local.json"]
        .iter()
        .map(|f| listed(cwd.join(".claude").join(f)))
        .collect();
    listed(home.join("settings.json"))
        .into_iter()
        .filter(|(name, on)| {
            *on != serde_json::Value::Bool(false) && !project.iter().any(|p| p.contains_key(name))
        })
        .map(|(name, _)| name)
        .collect()
}

impl Launch {
    /// Whether a program started with this launch can take the turn's settings without a
    /// restart: same effort, and bypass possible if full access is wanted.
    pub fn fits(
        &self,
        effort: Option<Effort>,
        access: Access,
        rules: &pp_protocol::PermissionRules,
    ) -> bool {
        self.effort == effort
            && (self.allow_bypass || access != Access::FullAccess)
            && self.rules == *rules
    }
}

/// What a side chat is told on top of Claude Code's own instructions. Fixed text, not the
/// person's.
pub const SIDE_CHAT_NOTE: &str = "This conversation is a side chat that branched off the main \
conversation above. The main conversation carries on separately and does not see anything said \
here. Answer the person's questions about the work so far. Do not carry on with the main task, \
and do not change files or run commands that change anything unless the person asks for that here.";

/// The arguments for `claude`. Nothing here is free text from the person: the prompt and every
/// message go over standard input. The model name is the one argument that comes from
/// settings, and it is refused unless it looks like a model name.
pub fn args(launch: &Launch) -> Vec<String> {
    let mut a: Vec<String> = [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--include-partial-messages",
        // Permission prompts come to us as `can_use_tool` control requests.
        "--permission-prompt-tool",
        "stdio",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    if let Some(talk) = &launch.talk_only {
        let search = if talk.search { "WebSearch" } else { "" };
        a.extend(["--tools", search].map(str::to_owned));
        if launch.mcp_config.is_none() {
            a.push("--safe-mode".into());
        } else {
            // Safe mode would leave out the tools the app gives too (seen with 2.1.332). This
            // leaves out the person's settings, plugins and hooks, and `env.rs` their notes.
            a.push("--setting-sources=".into());
            a.push("--allowedTools".into());
            a.push(match talk.search {
                true => format!("mcp__{},{search}", pp_provider::GIVEN_TOOLS),
                false => format!("mcp__{}", pp_provider::GIVEN_TOOLS),
            });
        }
        a.extend(["--strict-mcp-config", "--disable-slash-commands"].map(str::to_owned));
        if !talk.kept {
            a.push("--no-session-persistence".into());
        }
        a.push("--system-prompt-file".into());
        a.push(talk.instructions.display().to_string());
    }
    if launch.allow_bypass {
        // Lets the session be put in full access; it does not turn it on.
        a.push("--allow-dangerously-skip-permissions".into());
    }
    a.push("--permission-mode".into());
    a.push(launch.permission_mode.to_owned());
    if let Some(model) = launch.model.as_deref().filter(|m| is_model_name(m)) {
        a.push("--model".into());
        a.push(model.to_owned());
    }
    if let Some(effort) = launch.effort {
        a.push("--effort".into());
        a.push(effort_flag(effort).into());
    }
    // The rules are the person's own words: they go as one argument of JSON, never split
    // into options, and only rules that can be rules (checked when they were saved, and
    // again here).
    let mut settings = serde_json::Map::new();
    if !launch.rules.is_empty() && launch.rules.first_bad().is_none() {
        settings.insert(
            "permissions".into(),
            serde_json::json!({
                "allow": launch.rules.allow,
                "ask": launch.rules.ask,
                "deny": launch.rules.deny,
            }),
        );
    }
    // Hooks are the person's own commands, checked when they were saved and again here.
    // They too travel as JSON inside the one argument: Claude Code runs them, not this app.
    if !launch.hooks.is_empty() && pp_protocol::hooks_fault(&launch.hooks).is_none() {
        settings.insert("hooks".into(), hooks_json(&launch.hooks));
    }
    if let Some(lean) = &launch.helper {
        if !lean.without_plugins.is_empty() {
            let off: serde_json::Map<_, _> = lean
                .without_plugins
                .iter()
                .map(|name| (name.clone(), serde_json::Value::Bool(false)))
                .collect();
            settings.insert("enabledPlugins".into(), off.into());
        }
        if lean.short_skills {
            settings.insert("skillListingBudgetFraction".into(), SHORT_SKILLS.into());
        }
    }
    if !settings.is_empty() {
        a.push("--settings".into());
        a.push(serde_json::Value::Object(settings).to_string());
    }
    if let Some(file) = &launch.mcp_config {
        a.push("--mcp-config".into());
        a.push(file.display().to_string());
    }
    if let Some(id) = launch.resume.as_deref().filter(|id| is_session_id(id)) {
        a.push("--resume".into());
        a.push(id.to_owned());
        // A message's id as Claude Code prints it (a UUID): nothing else is passed on.
        let at = launch.resume_at.as_deref().filter(|m| is_session_id(m));
        if let Some(mark) = at {
            a.push("--resume-session-at".into());
            a.push(mark.to_owned());
        }
        if launch.fork || at.is_some() {
            a.push("--fork-session".into());
        }
        if launch.fork {
            a.push("--append-system-prompt".into());
            a.push(SIDE_CHAT_NOTE.into());
        }
    }
    if launch.show_thinking {
        a.push("--thinking-display".into());
        a.push("summarized".into());
    }
    a
}

/// The app's hooks as Claude Code's settings write them: by event, then by which tools.
pub fn hooks_json(hooks: &[pp_protocol::Hook]) -> serde_json::Value {
    use pp_protocol::HookEvent;
    let mut by_event = serde_json::Map::new();
    for h in hooks {
        let event = match h.event {
            HookEvent::BeforeTool => "PreToolUse",
            HookEvent::AfterTool => "PostToolUse",
            HookEvent::MessageSent => "UserPromptSubmit",
            HookEvent::TurnEnd => "Stop",
            HookEvent::SessionStart => "SessionStart",
        };
        let mut entry = serde_json::Map::new();
        if let Some(m) = &h.matcher {
            entry.insert("matcher".into(), m.clone().into());
        }
        entry.insert(
            "hooks".into(),
            serde_json::json!([{"type": "command", "command": h.command.trim()}]),
        );
        by_event
            .entry(event)
            .or_insert_with(|| serde_json::Value::Array(Vec::new()))
            .as_array_mut()
            .expect("an array was put there")
            .push(serde_json::Value::Object(entry));
    }
    serde_json::Value::Object(by_event)
}

/// Model aliases and ids are letters, digits, `-`, `.`, `_`, `:`, `[`, `]` (e.g. `opus[1m]`).
pub fn is_model_name(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && !s.starts_with('-')
        && s.chars()
            .all(|c| c.is_ascii_alphanumeric() || "-._:[]".contains(c))
}

/// Claude Code's session ids are UUIDs; anything else is not passed on.
pub fn is_session_id(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && !s.starts_with('-')
        && s.chars().all(|c| c.is_ascii_hexdigit() || c == '-')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn talk(kept: bool, search: bool) -> Option<pp_provider::TalkOnly> {
        Some(pp_provider::TalkOnly {
            instructions: "C:/x/system.txt".into(),
            kept,
            search,
        })
    }

    #[test]
    fn a_kept_conversation_can_be_picked_up_and_may_search() {
        let line = args(&Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: Some("0b0b0b0b-1111-4222-8333-444444444444".into()),
            fork: false,
            resume_at: None,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: Some("C:/x/tools.json".into()),
            show_thinking: false,
            talk_only: talk(true, true),
            allow_bypass: false,
            helper: None,
        })
        .join(" ");
        assert!(!line.contains("--no-session-persistence"), "{line}");
        assert!(line.contains(
            "--tools WebSearch --setting-sources= --allowedTools mcp__promptly,WebSearch --strict-mcp-config"
        ));
        assert!(line.contains("--resume 0b0b0b0b"));
    }

    #[test]
    fn a_conversation_only_session_has_no_tools_and_leaves_nothing_behind() {
        let launch = Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: None,
            fork: false,
            resume_at: None,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            show_thinking: false,
            talk_only: talk(false, false),
            allow_bypass: false,
            helper: None,
        };
        let a = args(&launch);
        let at = a.iter().position(|x| x == "--tools").unwrap();
        assert_eq!(a[at + 1], "");
        for flag in [
            "--safe-mode",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
        ] {
            assert!(a.iter().any(|x| x == flag), "{flag}");
        }
        let at = a.iter().position(|x| x == "--system-prompt-file").unwrap();
        assert_eq!(a[at + 1], "C:/x/system.txt");
    }

    #[test]
    fn a_helper_is_started_without_the_persons_own_extras() {
        let (home, cwd) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(
            home.path().join("settings.json"),
            r#"{"env": {"KEY": "x"}, "enabledPlugins": {"a@m": true, "b@m": false, "c@m": true}}"#,
        )
        .unwrap();
        // The project itself asks for one of them.
        std::fs::create_dir(cwd.path().join(".claude")).unwrap();
        std::fs::write(
            cwd.path().join(".claude/settings.json"),
            r#"{"enabledPlugins": {"c@m": true}}"#,
        )
        .unwrap();
        let none = pp_protocol::api::projects::HelperLoads::default();
        let lean = super::lean(&none, Some(home.path()), cwd.path());
        assert_eq!(lean.without_plugins, ["a@m"]);
        assert!(lean.without_connectors && lean.short_skills);
        let all = pp_protocol::api::projects::HelperLoads {
            plugins: true,
            connectors: true,
            skills: true,
        };
        assert_eq!(
            super::lean(&all, Some(home.path()), cwd.path()),
            Lean::default()
        );
    }

    #[test]
    fn a_conversation_with_given_tools_has_those_and_no_others() {
        let a = args(&Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: None,
            fork: false,
            resume_at: None,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: Some("C:/x/tools.json".into()),
            show_thinking: false,
            talk_only: talk(false, false),
            allow_bypass: false,
            helper: None,
        });
        let line = a.join(" ");
        assert!(line.contains(
            "--tools  --setting-sources= --allowedTools mcp__promptly --strict-mcp-config"
        ));
        assert!(line.contains("--mcp-config C:/x/tools.json"));
        assert!(!line.contains("--safe-mode"));
    }

    #[test]
    fn access_and_mode_map_to_permission_modes() {
        assert_eq!(permission_mode(Mode::Build, Access::Supervised), "default");
        assert_eq!(
            permission_mode(Mode::Build, Access::AutoEdit),
            "acceptEdits"
        );
        assert_eq!(
            permission_mode(Mode::Build, Access::FullAccess),
            "bypassPermissions"
        );
        for access in [Access::Supervised, Access::AutoEdit, Access::FullAccess] {
            assert_eq!(permission_mode(Mode::Plan, access), "plan");
        }
    }

    #[test]
    fn efforts_map_both_ways() {
        assert_eq!(effort_flag(Effort::Minimal), "low");
        assert_eq!(effort_flag(Effort::XHigh), "xhigh");
        for e in [
            Effort::Low,
            Effort::Medium,
            Effort::High,
            Effort::XHigh,
            Effort::Max,
        ] {
            assert_eq!(effort_from_word(effort_flag(e)), Some(e));
        }
        assert_eq!(effort_from_word("ultracode"), None);
    }

    #[test]
    fn the_command_line_carries_the_settings_and_never_a_prompt() {
        let a = args(&Launch {
            model: Some("haiku".into()),
            effort: Some(Effort::High),
            permission_mode: "acceptEdits",
            resume: Some("8a08b73a-50cf-472a-b735-2e368defccff".into()),
            fork: false,
            resume_at: None,
            show_thinking: true,
            talk_only: None,
            allow_bypass: false,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            helper: None,
        });
        let line = a.join(" ");
        assert!(line.starts_with("-p --output-format stream-json --input-format stream-json"));
        for part in [
            "--permission-prompt-tool stdio",
            "--permission-mode acceptEdits",
            "--model haiku",
            "--effort high",
            "--resume 8a08b73a-50cf-472a-b735-2e368defccff",
            "--thinking-display summarized",
            "--include-partial-messages",
        ] {
            assert!(line.contains(part), "{part} missing from {line}");
        }
        assert!(!line.contains("--bare"));
        assert!(!line.contains("dangerously"));
    }

    #[test]
    fn bypass_is_made_possible_only_for_full_access() {
        let mut launch = Launch {
            model: None,
            effort: None,
            permission_mode: "bypassPermissions",
            resume: None,
            fork: false,
            resume_at: None,
            show_thinking: false,
            talk_only: None,
            allow_bypass: true,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            helper: None,
        };
        let line = args(&launch).join(" ");
        assert!(line
            .contains("--allow-dangerously-skip-permissions --permission-mode bypassPermissions"));
        launch.allow_bypass = false;
        assert!(!args(&launch).iter().any(|a| a.contains("dangerously")));

        // A program started without it cannot be raised to full access in place.
        assert!(launch.fits(None, Access::AutoEdit, &Default::default()));
        assert!(!launch.fits(None, Access::FullAccess, &Default::default()));
        assert!(!launch.fits(Some(Effort::High), Access::Supervised, &Default::default()));
        launch.allow_bypass = true;
        assert!(launch.fits(None, Access::FullAccess, &Default::default()));
        // Lowering access needs no restart.
        assert!(launch.fits(None, Access::Supervised, &Default::default()));
    }

    #[test]
    fn a_conversation_is_picked_up_from_an_earlier_message_as_one_of_its_own() {
        let launch = Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: Some("306feb47-2826-45b0-a9b0-694013acd959".into()),
            fork: false,
            resume_at: Some("0c96ead7-e71b-413b-8dbc-5afe0e7361a7".into()),
            show_thinking: false,
            talk_only: None,
            allow_bypass: false,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            helper: None,
        };
        let line = args(&launch).join(" ");
        assert!(
            line.contains(
                "--resume 306feb47-2826-45b0-a9b0-694013acd959 --resume-session-at 0c96ead7-e71b-413b-8dbc-5afe0e7361a7 --fork-session"
            ),
            "{line}"
        );
        // It is the thread itself, not a side chat: no note about adding nothing to it.
        assert!(!line.contains("--append-system-prompt"), "{line}");
        // Only a message's id is passed on, and only with a conversation to resume.
        let odd = Launch {
            resume_at: Some("--dangerous".into()),
            ..launch.clone()
        };
        assert!(!args(&odd).join(" ").contains("--resume-session-at"));
        let alone = Launch {
            resume: None,
            ..launch
        };
        assert!(!args(&alone).join(" ").contains("--resume-session-at"));
    }

    #[test]
    fn the_apps_rules_go_as_one_argument_and_a_change_of_rules_needs_a_restart() {
        let rules = pp_protocol::PermissionRules {
            allow: vec!["Bash(npm run *)".into()],
            ask: vec![],
            deny: vec!["Read(./secrets/**)".into(), "Bash(rm -rf *)".into()],
        };
        let launch = Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: None,
            fork: false,
            resume_at: None,
            rules: rules.clone(),
            hooks: Vec::new(),
            show_thinking: false,
            talk_only: None,
            allow_bypass: false,
            mcp_config: None,
            helper: None,
        };
        let a = args(&launch);
        let at = a.iter().position(|x| x == "--settings").unwrap();
        let given: serde_json::Value = serde_json::from_str(&a[at + 1]).unwrap();
        assert_eq!(
            given,
            serde_json::json!({"permissions": {
                "allow": ["Bash(npm run *)"],
                "ask": [],
                "deny": ["Read(./secrets/**)", "Bash(rm -rf *)"],
            }})
        );
        // Hooks ride in the same argument, written the way Claude Code's settings write them.
        use pp_protocol::{Hook, HookEvent};
        let hook = |event, matcher: Option<&str>, command: &str| Hook {
            event,
            matcher: matcher.map(str::to_owned),
            command: command.into(),
        };
        let with_hooks = Launch {
            hooks: vec![
                hook(
                    HookEvent::AfterTool,
                    Some("Edit|Write"),
                    " npx prettier --write . ",
                ),
                hook(HookEvent::AfterTool, None, "echo done"),
                hook(HookEvent::TurnEnd, None, "npm test"),
            ],
            ..launch.clone()
        };
        let a = args(&with_hooks);
        let at = a.iter().position(|x| x == "--settings").unwrap();
        let given: serde_json::Value = serde_json::from_str(&a[at + 1]).unwrap();
        assert!(given["permissions"].is_object());
        assert_eq!(
            given["hooks"],
            serde_json::json!({
                "PostToolUse": [
                    {"matcher": "Edit|Write", "hooks": [{"type": "command", "command": "npx prettier --write ."}]},
                    {"hooks": [{"type": "command", "command": "echo done"}]},
                ],
                "Stop": [{"hooks": [{"type": "command", "command": "npm test"}]}],
            })
        );
        // A hook that cannot be one is not passed on.
        let bad = Launch {
            rules: Default::default(),
            hooks: vec![hook(HookEvent::TurnEnd, Some("Bash"), "x")],
            ..launch.clone()
        };
        assert!(!args(&bad).contains(&"--settings".to_owned()));
        assert!(launch.fits(None, Access::Supervised, &rules));
        assert!(!launch.fits(None, Access::Supervised, &Default::default()));
        // No rules, no argument; a rule that cannot be one is not passed on.
        let none = Launch {
            rules: Default::default(),
            hooks: Vec::new(),
            ..launch.clone()
        };
        assert!(!args(&none).iter().any(|x| x == "--settings"));
        let odd = Launch {
            rules: pp_protocol::PermissionRules {
                allow: vec!["--dangerously-skip-permissions".into()],
                ..Default::default()
            },
            ..launch
        };
        assert!(!args(&odd).iter().any(|x| x == "--settings"));
    }

    #[test]
    fn a_side_chat_forks_the_conversation_it_resumes() {
        let mut launch = Launch {
            model: None,
            effort: None,
            permission_mode: "default",
            resume: Some("8a08b73a-50cf-472a-b735-2e368defccff".into()),
            fork: true,
            resume_at: None,
            show_thinking: false,
            talk_only: None,
            allow_bypass: false,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            helper: None,
        };
        let a = args(&launch);
        let at = a.iter().position(|x| x == "--fork-session").unwrap();
        assert_eq!(a[at - 1], "8a08b73a-50cf-472a-b735-2e368defccff");
        assert_eq!(a[at + 1], "--append-system-prompt");
        assert_eq!(a[at + 2], SIDE_CHAT_NOTE);
        // Nothing to branch off: an ordinary new conversation.
        launch.resume = None;
        assert!(!args(&launch).iter().any(|x| x == "--fork-session"));
    }

    #[test]
    fn odd_model_names_and_resume_ids_are_left_out() {
        let a = args(&Launch {
            model: Some("--dangerously-skip-permissions".into()),
            effort: None,
            permission_mode: "default",
            resume: Some("--continue".into()),
            fork: false,
            resume_at: None,
            show_thinking: false,
            talk_only: None,
            allow_bypass: false,
            rules: Default::default(),
            hooks: Vec::new(),
            mcp_config: None,
            helper: None,
        });
        assert!(!a.iter().any(|x| x == "--model" || x == "--resume"));
        assert!(is_model_name("claude-opus-5-5"));
        assert!(is_model_name("opus[1m]"));
        assert!(!is_model_name("a b"));
        assert!(!is_model_name("x%PATH%"));
    }
}
