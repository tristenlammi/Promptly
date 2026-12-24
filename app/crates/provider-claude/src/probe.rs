//! What `probe` learns, without spending anything: `claude --version`, `claude auth status`
//! (JSON, exit 1 when signed out), and Claude Code's answer to an `initialize` control
//! request sent to a program that is given no prompt (it lists the models with their effort
//! levels, the slash commands and the account's plan; measured at about 0.4 s, no request to
//! the model). The three run at the same time, each with a time limit.

use std::path::Path;
use std::time::Duration;

use pp_protocol::api::providers::{
    AuthState, AuthStatus, Capabilities, CommandKind, Hint, ModelInfo, ProviderInfo, SlashCommand,
};
use pp_protocol::Effort;
use pp_provider::process::{run_capture_with, Captured, Child, ProcessError, SpawnOptions};
use serde_json::{json, Value};

use crate::settings::effort_from_word;

/// The oldest version this adapter is written for. Older ones may lack parts of the
/// control protocol it relies on (permission prompts on standard input, `set_model`).
pub const MIN_VERSION: (u32, u32, u32) = (2, 0, 0);

const QUICK: Duration = Duration::from_secs(5);
const INIT_WAIT: Duration = Duration::from_secs(8);
const MAX_COMMANDS: usize = 300;
const MAX_MODELS: usize = 50;

/// `2.1.332 (Claude Code)` -> `2.1.332`.
pub fn parse_version(stdout: &str) -> Option<String> {
    let first = stdout.split_whitespace().next()?;
    let ok = first.split('.').count() >= 2
        && first
            .chars()
            .all(|c| c.is_ascii_digit() || c == '.' || c == '-' || c.is_ascii_alphabetic());
    let starts_digit = first.chars().next().is_some_and(|c| c.is_ascii_digit());
    (ok && starts_digit).then(|| first.to_owned())
}

/// Why this version cannot be used, if it is too old.
pub fn version_problem(version: &str) -> Option<String> {
    let mut nums = version
        .split(['.', '-'])
        .map(|p| p.parse::<u32>().unwrap_or(0));
    let v = (
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
        nums.next().unwrap_or(0),
    );
    (v < MIN_VERSION).then(|| {
        format!(
            "Claude Code {version} is too old for this app. Update it (run `claude update` in a terminal) to {}.{}.{} or newer.",
            MIN_VERSION.0, MIN_VERSION.1, MIN_VERSION.2
        )
    })
}

/// What `claude auth status` said.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct AuthInfo {
    pub logged_in: Option<bool>,
    /// "subscription", "api_key", or Claude Code's own word for anything else.
    pub method: Option<String>,
    pub account: Option<String>,
    pub plan: Option<String>,
}

/// Read `claude auth status` (JSON). `None` when it is not JSON.
pub fn parse_auth_status(stdout: &str) -> Option<AuthInfo> {
    let v: Value = serde_json::from_str(stdout.trim()).ok()?;
    let method = v
        .get("authMethod")
        .and_then(Value::as_str)
        .map(|m| match m {
            "claude.ai" | "oauth_token" => "subscription".to_owned(),
            "api_key" | "api_key_helper" => "api_key".to_owned(),
            "none" => "none".to_owned(),
            other => other.to_owned(),
        });
    let plan = match (
        v.get("planTier").and_then(Value::as_str),
        v.get("subscriptionType").and_then(Value::as_str),
    ) {
        (Some(tier), _) => Some(plan_words(tier)),
        (None, Some(sub)) => Some(plan_words(sub)),
        _ => None,
    };
    Some(AuthInfo {
        logged_in: v.get("loggedIn").and_then(Value::as_bool),
        method,
        account: v.get("email").and_then(Value::as_str).map(str::to_owned),
        plan,
    })
}

/// `max_20x` -> `Max 20x`, `pro` -> `Pro`.
fn plan_words(raw: &str) -> String {
    raw.split('_')
        .map(|w| {
            let mut c = w.chars();
            match c.next() {
                Some(f) if f.is_ascii_digit() => w.to_owned(),
                Some(f) => f.to_uppercase().collect::<String>() + c.as_str(),
                None => String::new(),
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// What the `initialize` answer said.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct InitInfo {
    pub models: Vec<ModelInfo>,
    pub commands: Vec<SlashCommand>,
    pub plan: Option<String>,
    pub account: Option<String>,
    pub version: Option<String>,
}

/// Read the `response` of Claude Code's answer to `initialize`.
pub fn parse_initialize(response: &Value) -> InitInfo {
    let models = response
        .get("models")
        .and_then(Value::as_array)
        .map(|ms| {
            ms.iter()
                .take(MAX_MODELS)
                .filter_map(|m| {
                    let id = m.get("value").and_then(Value::as_str)?.to_owned();
                    let efforts: Vec<Effort> = m
                        .get("supportedEffortLevels")
                        .and_then(Value::as_array)
                        .map(|l| {
                            l.iter()
                                .filter_map(|e| e.as_str().and_then(effort_from_word))
                                .collect()
                        })
                        .unwrap_or_default();
                    Some(ModelInfo {
                        name: m
                            .get("displayName")
                            .and_then(Value::as_str)
                            .unwrap_or(&id)
                            .to_owned(),
                        description: m
                            .get("description")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                        is_default: id == "default",
                        efforts,
                        default_effort: None,
                        images: true,
                        id,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let commands = response
        .get("commands")
        .and_then(Value::as_array)
        .map(|cs| cs.iter().filter_map(command).take(MAX_COMMANDS).collect())
        .unwrap_or_default();
    let account = response.get("account");
    InitInfo {
        models,
        commands,
        plan: account
            .and_then(|a| a.get("subscriptionType"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        account: account
            .and_then(|a| a.get("email"))
            .and_then(Value::as_str)
            .map(str::to_owned),
        version: response
            .get("claude_code_version")
            .and_then(Value::as_str)
            .map(str::to_owned),
    }
}

/// Commands of Claude Code that only do something in its own terminal window (they open a
/// screen there, or change how it looks), so are not offered in the message box.
const TERMINAL_ONLY: &[&str] = &[
    "agents",
    "auto-mode-setup",
    "clear",
    "color",
    "config",
    "doctor",
    "effort",
    "extra-usage",
    "fast",
    "focus",
    "heapdump",
    "import",
    "mcp",
    "model",
    "output-style",
    "rename",
    "usage",
    "usage-credits",
];

/// One entry of `commands`. Claude Code marks its own commands `builtin`; everything else
/// is a skill (or an older custom command, which works the same way), and its description
/// ends with where it comes from in brackets: "(project)", "(user)", "(claude.ai sync)".
fn command(c: &Value) -> Option<SlashCommand> {
    let name = c.get("name").and_then(Value::as_str)?.trim();
    if name.is_empty() || name.starts_with('_') || name.chars().any(char::is_whitespace) {
        return None;
    }
    let builtin = c.get("builtin").and_then(Value::as_bool) == Some(true);
    if builtin && TERMINAL_ONLY.contains(&name) {
        return None;
    }
    let mut description = c
        .get("description")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let mut source = None;
    if !builtin {
        if let Some((rest, tail)) = description.rsplit_once(" (") {
            if let Some(word) = tail.strip_suffix(')') {
                if !word.is_empty() && word.len() <= 30 && !word.contains(['(', ')']) {
                    source = Some(word.to_owned());
                    description = rest.trim_end();
                }
            }
        }
        // A plugin's skill is named "plugin:skill".
        if source.is_none() {
            source = name.split_once(':').map(|(plugin, _)| plugin.to_owned());
        }
    }
    Some(SlashCommand {
        name: name.to_owned(),
        description: (!description.is_empty()).then(|| crate::text::short(description, 300)),
        argument_hint: c
            .get("argumentHint")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|h| !h.is_empty())
            .map(|h| crate::text::short(h, 120)),
        kind: Some(if builtin {
            CommandKind::Command
        } else {
            CommandKind::Skill
        }),
        source,
    })
}

/// The aliases Claude Code documents, for when it could not be asked.
pub fn fallback_models() -> Vec<ModelInfo> {
    let all = vec![
        Effort::Low,
        Effort::Medium,
        Effort::High,
        Effort::XHigh,
        Effort::Max,
    ];
    [
        ("default", "Default (recommended)", true),
        ("opus", "Opus", false),
        ("sonnet", "Sonnet", false),
        ("haiku", "Haiku", false),
        ("fable", "Fable", false),
    ]
    .into_iter()
    .map(|(id, name, is_default)| ModelInfo {
        id: id.into(),
        name: name.into(),
        description: None,
        is_default,
        efforts: all.clone(),
        default_effort: None,
        images: true,
    })
    .collect()
}

pub fn install_hint() -> Hint {
    Hint {
        text: "Claude Code isn't installed. Install it, then sign in with your Claude account."
            .into(),
        command: Some(if cfg!(windows) {
            "irm https://claude.ai/install.ps1 | iex".into()
        } else {
            "curl -fsSL https://claude.ai/install.sh | bash".into()
        }),
        url: Some("https://code.claude.com/docs/en/setup".into()),
    }
}

pub fn sign_in_hint() -> Hint {
    Hint {
        text: "Sign in to Claude Code in a terminal with your Claude account, then refresh.".into(),
        command: Some("claude auth login".into()),
        url: Some("https://code.claude.com/docs/en/authentication".into()),
    }
}

fn capabilities(commands: Vec<SlashCommand>) -> Capabilities {
    Capabilities {
        plan_mode: true,
        approvals: true,
        questions: true,
        images: true,
        resume: true,
        interrupt: true,
        slash_commands: commands,
        mcp: true,
        sub_agents: true,
        side_chat: true,
        goals: true,
        mcp_settings: true,
        fork: true,
        permission_rules: true,
        agent_preview: true,
        custom_agents: true,
        team_lead: true,
        hooks: true,
        steer: false,
    }
}

/// Is an API key in this app's environment? Claude Code then bills it instead of the plan
/// when run with `-p`. Only its presence is looked at.
pub fn api_key_in_env() -> bool {
    std::env::var_os("ANTHROPIC_API_KEY").is_some_and(|v| !v.is_empty())
}

/// Put together what was learnt. Pure, for tests.
pub fn build_info(
    path: &Path,
    version: Option<String>,
    auth: Option<AuthInfo>,
    init: Option<InitInfo>,
    api_key: bool,
) -> ProviderInfo {
    let version = version.or_else(|| init.as_ref().and_then(|i| i.version.clone()));
    let mut problem = version.as_deref().and_then(version_problem);
    let auth = auth.unwrap_or_default();
    let status = match auth.logged_in {
        _ if api_key => AuthStatus::SignedIn,
        Some(true) => AuthStatus::SignedIn,
        Some(false) => AuthStatus::SignedOut,
        None => AuthStatus::Unknown,
    };
    let method = if api_key {
        Some("api_key".to_owned())
    } else {
        auth.method.clone().filter(|m| m != "none")
    };
    let plan = init
        .as_ref()
        .and_then(|i| i.plan.clone())
        .or(auth.plan.clone());
    let account = auth
        .account
        .clone()
        .or_else(|| init.as_ref().and_then(|i| i.account.clone()));
    let (models, commands) = match init {
        Some(i) if !i.models.is_empty() => (i.models, i.commands),
        Some(i) => (fallback_models(), i.commands),
        None => (fallback_models(), Vec::new()),
    };
    if version.is_none() && problem.is_none() {
        problem = Some(
            "Claude Code was found but did not say which version it is. Try running `claude --version` in a terminal."
                .into(),
        );
    }
    ProviderInfo {
        id: "claude".into(),
        name: "Claude Code".into(),
        installed: true,
        version,
        path: Some(path.display().to_string()),
        auth: AuthState {
            status,
            account,
            plan,
            method,
        },
        models,
        capabilities: capabilities(commands),
        install_hint: None,
        sign_in_hint: (status != AuthStatus::SignedIn).then(sign_in_hint),
        problem,
        update: None,
    }
}

/// Ask the installed program. Never fails; what could not be learnt stays unknown.
pub async fn probe(program: &Path) -> ProviderInfo {
    let nowhere = std::env::temp_dir();
    let (version, auth, init) = tokio::join!(
        ask(program, &["--version"]),
        ask(program, &["auth", "status"]),
        initialize_only(program, &nowhere),
    );
    let version = version.ok().and_then(|c| parse_version(&c.stdout));
    let auth = auth.ok().and_then(|c| parse_auth_status(&c.stdout));
    build_info(program, version, auth, init, api_key_in_env())
}

/// Whether `claude auth status` says the person is signed out (and no API key is set).
/// `false` when it cannot tell.
pub async fn signed_out(program: &Path) -> bool {
    if api_key_in_env() {
        return false;
    }
    match ask(program, &["auth", "status"]).await {
        Ok(c) => parse_auth_status(&c.stdout).and_then(|a| a.logged_in) == Some(false),
        Err(_) => false,
    }
}

/// A quick question to the program, in the environment a session would have.
async fn ask(program: &Path, args: &[&str]) -> Result<Captured, ProcessError> {
    let opts =
        crate::env::without_parent_session(SpawnOptions::new(program).args(args.iter().copied()));
    run_capture_with(opts, QUICK).await
}

/// The commands and skills Claude Code has when it works in `cwd`: its own, the person's,
/// their plugins', and the project's.
pub async fn commands_in(program: &Path, cwd: &Path) -> Option<Vec<SlashCommand>> {
    initialize_only(program, cwd).await.map(|i| i.commands)
}

/// Start the program with no prompt, send `initialize`, read the answer, stop it.
async fn initialize_only(program: &Path, cwd: &Path) -> Option<InitInfo> {
    let initialize = json!({"subtype": "initialize", "hooks": null});
    let answer = control(program, cwd, vec![initialize]).await?;
    Some(parse_initialize(&answer))
}

/// How much of the plan is used, by Claude Code's own account (its `/usage`): every counter,
/// also those of one model that a turn on another does not tell. No request to a model;
/// measured at 0.8 s.
pub async fn usage(program: &Path) -> Option<pp_protocol::api::providers::RateLimits> {
    let nowhere = std::env::temp_dir();
    let requests = vec![
        json!({"subtype": "initialize", "hooks": null}),
        json!({"subtype": "get_usage", "skip_behaviors": true}),
    ];
    let answer = control(program, &nowhere, requests).await?;
    crate::translate::limits_of_usage(&answer)
}

/// Start the program without a prompt, make these control requests one after another, and
/// stop it. The answer to the last.
async fn control(program: &Path, cwd: &Path, requests: Vec<Value>) -> Option<Value> {
    let args = [
        "-p",
        "--output-format",
        "stream-json",
        "--input-format",
        "stream-json",
        "--verbose",
        "--no-session-persistence",
    ];
    // For the probe this is a folder with no project in it, so no project's settings are read.
    let opts = crate::env::without_parent_session(SpawnOptions::new(program).args(args).cwd(cwd));
    let child = Child::spawn(opts).ok()?;
    let mut lines = child.take_json_lines()?;
    let answer = async {
        let mut last = None;
        for (n, request) in requests.into_iter().enumerate() {
            let id = format!("pp-probe-{n}");
            let request = json!({"type": "control_request", "request_id": id, "request": request});
            child.writer().send_json(&request).await.ok()?;
            last = loop {
                let v = lines.next_value("claude").await.ok()??;
                if v.get("type").and_then(Value::as_str) == Some("control_response")
                    && v.pointer("/response/request_id").and_then(Value::as_str)
                        == Some(id.as_str())
                {
                    break v.pointer("/response/response").cloned();
                }
            };
        }
        last
    };
    let response = tokio::time::timeout(INIT_WAIT, answer).await.ok().flatten();
    let _ = child.shutdown(Duration::from_secs(2)).await;
    response
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `claude auth status` from Claude Code 2.1.332, signed in to a Max plan (account
    /// details replaced).
    const AUTH_SIGNED_IN: &str = r#"{
  "loggedIn": true,
  "authMethod": "claude.ai",
  "apiProvider": "firstParty",
  "analyticsDisabled": false,
  "projectsDirectory": "C:\\Users\\person\\.claude\\projects",
  "configDirectory": "C:\\Users\\person\\.claude",
  "loginExpiresAt": "2026-12-26T18:44:52.355Z",
  "consoleProfileSignInOffered": true,
  "email": "person@example.com",
  "orgId": "00000000-0000-0000-0000-000000000000",
  "orgName": "person@example.com's Organization",
  "subscriptionType": "max",
  "storedClaudeAiLogin": true,
  "planTier": "max_20x"
}"#;

    #[test]
    fn the_version_line_is_read() {
        assert_eq!(
            parse_version("2.1.332 (Claude Code)\n").as_deref(),
            Some("2.1.332")
        );
        assert_eq!(parse_version("error: something"), None);
        assert_eq!(parse_version(""), None);
    }

    #[test]
    fn old_versions_are_a_problem() {
        assert!(version_problem("2.1.332").is_none());
        assert!(version_problem("2.0.0").is_none());
        assert!(version_problem("1.0.128").unwrap().contains("too old"));
    }

    #[test]
    fn auth_status_is_read() {
        let a = parse_auth_status(AUTH_SIGNED_IN).unwrap();
        assert_eq!(a.logged_in, Some(true));
        assert_eq!(a.method.as_deref(), Some("subscription"));
        assert_eq!(a.account.as_deref(), Some("person@example.com"));
        assert_eq!(a.plan.as_deref(), Some("Max 20x"));
        let out = parse_auth_status(r#"{"loggedIn": false, "authMethod": "none"}"#).unwrap();
        assert_eq!(out.logged_in, Some(false));
        assert!(parse_auth_status("Not JSON").is_none());
    }

    fn init_response() -> Value {
        // Trimmed from Claude Code 2.1.332's answer to `initialize`.
        json!({
            "account": {"email": "person@example.com", "organization": "Org",
                        "subscriptionType": "Claude Ultra", "apiProvider": "firstParty"},
            "claude_code_version": "2.1.332",
            "commands": [{"name": "review", "description": "Review a pull request", "argumentHint": ""},
                         {"name": "compact", "description": "Compact the conversation"}],
            "models": [
                {"value": "default", "resolvedModel": "claude-opus-5-5", "displayName": "Default (recommended)",
                 "description": "Opus 5.5 · Best for everyday, complex tasks", "supportsEffort": true,
                 "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
                {"value": "haiku", "resolvedModel": "claude-haiku-5-5", "displayName": "Haiku 5.5",
                 "description": "Fastest for quick answers", "supportsEffort": true,
                 "supportedEffortLevels": ["low", "medium", "high", "xhigh", "max"]},
                {"value": "claude-haiku-4-5-20251001", "displayName": "Haiku 4.5",
                 "description": "Fastest for quick answers", "supportsThinkingOff": true}]
        })
    }

    #[test]
    fn skills_are_told_from_the_programs_own_commands() {
        let r = json!({"commands": [
            {"name": "shout", "description": "Answer in capitals. (project)", "argumentHint": ""},
            {"name": "runpod:migrate", "description": "(Runpod) Move to v2.", "argumentHint": "[path]"},
            {"name": "compact", "description": "Free up context", "argumentHint": "<notes>", "builtin": true},
            {"name": "config", "description": "Open the settings screen", "builtin": true},
            {"name": "__remote-workflow", "description": "", "builtin": true},
            {"name": "pdf", "description": "Work with PDFs (see docs) (claude.ai sync)"}
        ]});
        let c = parse_initialize(&r).commands;
        let names: Vec<&str> = c.iter().map(|c| c.name.as_str()).collect();
        // The settings screen only exists in Claude Code's own window.
        assert_eq!(names, ["shout", "runpod:migrate", "compact", "pdf"]);
        assert_eq!(c[0].kind, Some(CommandKind::Skill));
        assert_eq!(c[0].source.as_deref(), Some("project"));
        assert_eq!(c[0].description.as_deref(), Some("Answer in capitals."));
        assert_eq!(c[0].argument_hint, None);
        assert_eq!(c[1].source.as_deref(), Some("runpod"));
        assert_eq!(c[1].description.as_deref(), Some("(Runpod) Move to v2."));
        assert_eq!(c[1].argument_hint.as_deref(), Some("[path]"));
        assert_eq!(c[2].kind, Some(CommandKind::Command));
        assert_eq!(c[2].source, None);
        assert_eq!(c[3].source.as_deref(), Some("claude.ai sync"));
        assert_eq!(
            c[3].description.as_deref(),
            Some("Work with PDFs (see docs)")
        );
    }

    #[test]
    fn the_initialize_answer_gives_models_commands_and_plan() {
        let i = parse_initialize(&init_response());
        assert_eq!(i.models.len(), 3);
        assert!(i.models[0].is_default);
        assert_eq!(i.models[1].id, "haiku");
        assert_eq!(i.models[1].name, "Haiku 5.5");
        assert_eq!(i.models[1].efforts.len(), 5);
        assert!(i.models[2].efforts.is_empty());
        assert_eq!(i.commands[0].name, "review");
        assert_eq!(i.plan.as_deref(), Some("Claude Ultra"));
        assert_eq!(i.version.as_deref(), Some("2.1.332"));
    }

    #[test]
    fn everything_put_together() {
        let info = build_info(
            Path::new("/usr/bin/claude"),
            Some("2.1.332".into()),
            parse_auth_status(AUTH_SIGNED_IN),
            Some(parse_initialize(&init_response())),
            false,
        );
        assert!(info.installed);
        assert_eq!(info.auth.status, AuthStatus::SignedIn);
        assert_eq!(info.auth.method.as_deref(), Some("subscription"));
        assert_eq!(info.auth.plan.as_deref(), Some("Claude Ultra"));
        assert!(info.sign_in_hint.is_none());
        assert!(info.problem.is_none());
        assert_eq!(info.capabilities.slash_commands.len(), 2);

        let key = build_info(
            Path::new("/usr/bin/claude"),
            Some("2.1.332".into()),
            parse_auth_status(r#"{"loggedIn": false, "authMethod": "none"}"#),
            None,
            true,
        );
        assert_eq!(key.auth.method.as_deref(), Some("api_key"));
        assert_eq!(key.auth.status, AuthStatus::SignedIn);
        assert_eq!(key.models, fallback_models());

        let out = build_info(
            Path::new("claude"),
            Some("1.0.0".into()),
            parse_auth_status(r#"{"loggedIn": false, "authMethod": "none"}"#),
            None,
            false,
        );
        assert_eq!(out.auth.status, AuthStatus::SignedOut);
        assert_eq!(out.auth.method, None);
        assert!(out.sign_in_hint.is_some());
        assert!(out.problem.unwrap().contains("too old"));
    }
}
