//! The parameters of the requests a session sends, and how the app's settings map to
//! Codex's (app-server-protocol `v2/turn.rs` `TurnStartParams`, `v2/shared.rs`
//! `AskForApproval` / `SandboxMode` / `ApprovalsReviewer`, `v2/permissions.rs`
//! `SandboxPolicy`, `codex_protocol::config_types::CollaborationMode`).
//!
//! | `Access` | `approvalPolicy` | sandbox |
//! |---|---|---|
//! | `Supervised` | `untrusted`: asks before any command it does not know to be harmless, and before edits | `workspaceWrite` |
//! | `AutoEdit` | `on-request`: edits in the workspace and commands inside the sandbox go ahead; anything that needs to leave the sandbox (network, files outside the workspace) is asked | `workspaceWrite` |
//! | `FullAccess` | `never` | `dangerFullAccess` |
//!
//! `AutoEdit` is not exactly "ask before every command": Codex's sandbox is real (it stops
//! writes outside the workspace and network access), so Codex lets sandboxed commands run.
//! `approvalsReviewer` is always `user`, so every request comes to the person rather than to
//! Codex's automatic reviewer (its default for some accounts).
//!
//! `Mode::Plan` uses Codex's own plan mode: `collaborationMode: {mode: "plan", ...}` on
//! `turn/start` (experimental, hence `experimentalApi: true` at `initialize`), plus a
//! read-only sandbox so nothing can change even if the model tries. Codex's collaboration
//! mode needs the model's name; when the session does not know it yet, the turn gets the
//! read-only sandbox and a written instruction to only plan instead.

use std::path::Path;

use pp_protocol::timeline::InputPart;
use pp_protocol::{Access, Effort, Mode};
use pp_provider::{SessionConfig, TurnInput};
use serde_json::{json, Map, Value};

/// The instruction put before the person's message when plan mode cannot be asked for by
/// name.
pub const PLAN_ONLY_TEXT: &str = "Plan mode: do not change any file and do not run commands \
that change anything. Investigate as needed, then reply with a step-by-step plan and wait for \
approval before doing any of it.";

/// The approval policy for an access setting.
pub fn approval_policy(access: Access) -> &'static str {
    match access {
        Access::Supervised => "untrusted",
        Access::AutoEdit => "on-request",
        Access::FullAccess => "never",
    }
}

/// The sandbox mode (`thread/start`, `thread/resume`).
pub fn sandbox_mode(access: Access, mode: Mode) -> &'static str {
    match (mode, access) {
        (Mode::Plan, _) => "read-only",
        (Mode::Build, Access::FullAccess) => "danger-full-access",
        (Mode::Build, _) => "workspace-write",
    }
}

/// The sandbox policy (`turn/start`).
pub fn sandbox_policy(access: Access, mode: Mode) -> Value {
    match (mode, access) {
        (Mode::Plan, _) => json!({ "type": "readOnly" }),
        (Mode::Build, Access::FullAccess) => json!({ "type": "dangerFullAccess" }),
        (Mode::Build, _) => json!({ "type": "workspaceWrite" }),
    }
}

/// Codex's name for an effort.
pub fn effort_name(effort: Effort) -> &'static str {
    match effort {
        Effort::Minimal => "minimal",
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::XHigh => "xhigh",
        Effort::Max => "max",
    }
}

/// Our effort for one of Codex's names; `None` for the ones we have no word for
/// (`none`, `ultra`, `persistent`, a model's own).
pub fn effort_from_name(name: &str) -> Option<Effort> {
    Some(match name {
        "minimal" => Effort::Minimal,
        "low" => Effort::Low,
        "medium" => Effort::Medium,
        "high" => Effort::High,
        "xhigh" => Effort::XHigh,
        "max" => Effort::Max,
        _ => return None,
    })
}

fn path_text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// `initialize`.
pub fn initialize_params() -> Value {
    json!({
        "clientInfo": {
            "name": "promptly_projects",
            "title": "Promptly Projects",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "capabilities": { "experimentalApi": true },
    })
}

/// `thread/start`.
pub fn thread_start_params(config: &SessionConfig) -> Value {
    let mut p = Map::new();
    p.insert("cwd".into(), json!(path_text(&config.cwd)));
    if let Some(m) = config.model.as_deref().filter(|m| !m.is_empty()) {
        p.insert("model".into(), json!(m));
    }
    p.insert(
        "approvalPolicy".into(),
        json!(approval_policy(config.access)),
    );
    p.insert("approvalsReviewer".into(), json!("user"));
    p.insert(
        "sandbox".into(),
        json!(sandbox_mode(config.access, config.mode)),
    );
    Value::Object(p)
}

/// `thread/resume`.
pub fn thread_resume_params(thread_id: &str, config: &SessionConfig) -> Value {
    let mut p = thread_start_params(config);
    if let Some(map) = p.as_object_mut() {
        map.insert("threadId".into(), json!(thread_id));
    }
    p
}

/// The person's message as Codex input items. A picture is a `localImage` (its path), a
/// mention is the path as text (`@src/main.rs`), which the model reads as a file to look at.
pub fn user_inputs(parts: &[InputPart], before: Option<&str>) -> Vec<Value> {
    let mut out = Vec::with_capacity(parts.len() + 1);
    if let Some(text) = before.filter(|t| !t.trim().is_empty()) {
        out.push(json!({ "type": "text", "text": text }));
    }
    for part in parts {
        out.push(match part {
            InputPart::Text { text } => json!({ "type": "text", "text": text }),
            InputPart::Image { path, .. } => json!({ "type": "localImage", "path": path }),
            InputPart::Mention { path } => json!({ "type": "text", "text": format!("@{path}") }),
            // The session turns attached files into text before this (`files_as_text`).
            InputPart::File { path, name } => json!({
                "type": "text",
                "text": format!("[Attached file \"{name}\", saved at {path}.]"),
            }),
        });
    }
    out
}

/// `turn/start`. `model` is the model the turn runs on (the input's, or the session's);
/// `before` is text to put ahead of the person's message (what they said when they declined
/// a step, when it could not be sent at the time).
pub fn turn_start_params(
    thread_id: &str,
    input: &TurnInput,
    cwd: &Path,
    model: Option<&str>,
    before: Option<&str>,
) -> Value {
    let model = input
        .model
        .as_deref()
        .filter(|m| !m.is_empty())
        .or(model.filter(|m| !m.is_empty()));
    let plan_by_text = input.mode == Mode::Plan && model.is_none();
    let lead = match (plan_by_text, before) {
        (true, Some(b)) => Some(format!("{PLAN_ONLY_TEXT}\n\n{b}")),
        (true, None) => Some(PLAN_ONLY_TEXT.to_owned()),
        (false, b) => b.map(str::to_owned),
    };

    let mut p = Map::new();
    p.insert("threadId".into(), json!(thread_id));
    p.insert(
        "input".into(),
        Value::Array(user_inputs(&input.parts, lead.as_deref())),
    );
    p.insert("cwd".into(), json!(path_text(cwd)));
    p.insert(
        "approvalPolicy".into(),
        json!(approval_policy(input.access)),
    );
    p.insert("approvalsReviewer".into(), json!("user"));
    p.insert(
        "sandboxPolicy".into(),
        sandbox_policy(input.access, input.mode),
    );
    if let Some(m) = model {
        p.insert("model".into(), json!(m));
    }
    if let Some(e) = input.effort {
        p.insert("effort".into(), json!(effort_name(e)));
    }
    if let Some(m) = model {
        p.insert(
            "collaborationMode".into(),
            json!({
                "mode": if input.mode == Mode::Plan { "plan" } else { "default" },
                "settings": {
                    "model": m,
                    "reasoning_effort": input.effort.map(effort_name),
                    "developer_instructions": null,
                },
            }),
        );
    }
    Value::Object(p)
}

/// `turn/steer`.
pub fn turn_steer_params(thread_id: &str, turn_id: &str, input: Vec<Value>) -> Value {
    json!({ "threadId": thread_id, "input": input, "expectedTurnId": turn_id })
}

/// `turn/interrupt`.
pub fn turn_interrupt_params(thread_id: &str, turn_id: &str) -> Value {
    json!({ "threadId": thread_id, "turnId": turn_id })
}

/// The text sent to Codex with what the person said when they declined a step.
pub fn declined_text(message: &str) -> String {
    format!("I declined that step. {}", message.trim())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn input(mode: Mode, access: Access) -> TurnInput {
        TurnInput {
            parts: vec![
                InputPart::Text {
                    text: "fix it".into(),
                },
                InputPart::Mention {
                    path: "src/lib.rs".into(),
                },
                InputPart::Image {
                    path: "/tmp/a.png".into(),
                    mime: "image/png".into(),
                },
            ],
            model: None,
            effort: Some(Effort::High),
            mode,
            access,
            rules: Default::default(),
            hooks: Vec::new(),
        }
    }

    #[test]
    fn access_maps_to_approval_and_sandbox() {
        assert_eq!(approval_policy(Access::Supervised), "untrusted");
        assert_eq!(approval_policy(Access::AutoEdit), "on-request");
        assert_eq!(approval_policy(Access::FullAccess), "never");
        assert_eq!(
            sandbox_policy(Access::Supervised, Mode::Build),
            json!({"type": "workspaceWrite"})
        );
        assert_eq!(
            sandbox_policy(Access::AutoEdit, Mode::Build),
            json!({"type": "workspaceWrite"})
        );
        assert_eq!(
            sandbox_policy(Access::FullAccess, Mode::Build),
            json!({"type": "dangerFullAccess"})
        );
        assert_eq!(
            sandbox_policy(Access::FullAccess, Mode::Plan),
            json!({"type": "readOnly"})
        );
        assert_eq!(
            sandbox_mode(Access::AutoEdit, Mode::Build),
            "workspace-write"
        );
        assert_eq!(
            sandbox_mode(Access::FullAccess, Mode::Build),
            "danger-full-access"
        );
        assert_eq!(sandbox_mode(Access::FullAccess, Mode::Plan), "read-only");
    }

    #[test]
    fn efforts_round_trip() {
        for e in [
            Effort::Minimal,
            Effort::Low,
            Effort::Medium,
            Effort::High,
            Effort::XHigh,
            Effort::Max,
        ] {
            assert_eq!(effort_from_name(effort_name(e)), Some(e));
        }
        assert_eq!(effort_from_name("ultra"), None);
        assert_eq!(effort_from_name("none"), None);
    }

    #[test]
    fn a_build_turn_names_everything() {
        let p = turn_start_params(
            "thr",
            &input(Mode::Build, Access::AutoEdit),
            &PathBuf::from("/w"),
            Some("gpt-x"),
            None,
        );
        assert_eq!(
            p,
            json!({
                "threadId": "thr",
                "input": [
                    {"type": "text", "text": "fix it"},
                    {"type": "text", "text": "@src/lib.rs"},
                    {"type": "localImage", "path": "/tmp/a.png"},
                ],
                "cwd": PathBuf::from("/w").to_string_lossy(),
                "approvalPolicy": "on-request",
                "approvalsReviewer": "user",
                "sandboxPolicy": {"type": "workspaceWrite"},
                "model": "gpt-x",
                "effort": "high",
                "collaborationMode": {"mode": "default", "settings": {
                    "model": "gpt-x", "reasoning_effort": "high", "developer_instructions": null}},
            })
        );
    }

    #[test]
    fn plan_mode_uses_codexs_plan_mode_when_the_model_is_known() {
        let p = turn_start_params(
            "thr",
            &input(Mode::Plan, Access::FullAccess),
            &PathBuf::from("/w"),
            Some("gpt-x"),
            None,
        );
        assert_eq!(p["collaborationMode"]["mode"], "plan");
        assert_eq!(p["sandboxPolicy"], json!({"type": "readOnly"}));
        assert_eq!(p["input"][0]["text"], "fix it");
    }

    #[test]
    fn plan_mode_without_a_model_falls_back_to_words_and_read_only() {
        let p = turn_start_params(
            "thr",
            &input(Mode::Plan, Access::AutoEdit),
            &PathBuf::from("/w"),
            None,
            Some("earlier note"),
        );
        assert!(p.get("collaborationMode").is_none());
        assert!(p.get("model").is_none());
        assert_eq!(p["sandboxPolicy"], json!({"type": "readOnly"}));
        let lead = p["input"][0]["text"].as_str().unwrap();
        assert!(lead.starts_with(PLAN_ONLY_TEXT));
        assert!(lead.ends_with("earlier note"));
    }

    #[test]
    fn thread_start_and_resume() {
        let config = SessionConfig {
            thread_id: "t".into(),
            cwd: PathBuf::from("/w"),
            model: Some("gpt-x".into()),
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
        assert_eq!(
            thread_start_params(&config),
            json!({"cwd": PathBuf::from("/w").to_string_lossy(), "model": "gpt-x",
                   "approvalPolicy": "untrusted", "approvalsReviewer": "user",
                   "sandbox": "workspace-write"})
        );
        assert_eq!(thread_resume_params("abc", &config)["threadId"], "abc");
    }

    #[test]
    fn steer_and_interrupt() {
        assert_eq!(
            turn_steer_params("thr", "turn", vec![json!({"type": "text", "text": "x"})]),
            json!({"threadId": "thr", "input": [{"type": "text", "text": "x"}], "expectedTurnId": "turn"})
        );
        assert_eq!(
            turn_interrupt_params("thr", "turn"),
            json!({"threadId": "thr", "turnId": "turn"})
        );
    }
}
