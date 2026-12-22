//! Claude Code's `can_use_tool` control requests, as approvals and questions, and the
//! answers that go back.
//!
//! Recorded from Claude Code 2.1.332: the request carries `tool_name`, `input`,
//! `tool_use_id`, often `description`, `decision_reason` and `permission_suggestions`. An
//! allow must echo `updatedInput`. "Allow always" is an allow with `updatedPermissions`.

use pp_protocol::timeline::{Answer, ApprovalDecision, ApprovalRequest, Question, QuestionOption};
use serde_json::{json, Value};

use super::tools::{is_command_tool, is_file_change_tool, mcp_parts, planned_changes};
use crate::text::short;

/// What a request that waits for the person is about.
#[derive(Debug, Clone, PartialEq)]
pub enum Pending {
    Permission {
        tool_name: String,
        input: Value,
        tool_use_id: Option<String>,
        suggestions: Value,
    },
    Question {
        input: Value,
        tool_use_id: Option<String>,
    },
    Plan {
        input: Value,
        tool_use_id: Option<String>,
    },
}

impl Pending {
    pub fn tool_use_id(&self) -> Option<&str> {
        match self {
            Pending::Permission { tool_use_id, .. }
            | Pending::Question { tool_use_id, .. }
            | Pending::Plan { tool_use_id, .. } => tool_use_id.as_deref(),
        }
    }

    pub fn tool_name(&self) -> &str {
        match self {
            Pending::Permission { tool_name, .. } => tool_name,
            Pending::Question { .. } => "AskUserQuestion",
            Pending::Plan { .. } => "ExitPlanMode",
        }
    }

    pub fn input(&self) -> &Value {
        match self {
            Pending::Permission { input, .. }
            | Pending::Question { input, .. }
            | Pending::Plan { input, .. } => input,
        }
    }
}

fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// The approval the person is asked for a tool call.
pub fn approval_for(tool_name: &str, input: &Value, request: &Value, cwd: &str) -> ApprovalRequest {
    let reason = s(request, "decision_reason")
        .or_else(|| s(request, "description"))
        .or_else(|| s(input, "description"))
        .map(|r| short(r, 1000));
    if is_command_tool(tool_name) {
        return ApprovalRequest::Command {
            command: s(input, "command").unwrap_or_default().to_owned(),
            cwd: None,
            reason,
        };
    }
    if is_file_change_tool(tool_name) {
        return ApprovalRequest::FileChange {
            changes: planned_changes(tool_name, input, cwd),
            reason,
        };
    }
    let (server, name) = match mcp_parts(tool_name) {
        Some((server, tool)) => (Some(server), tool),
        None => (None, tool_name.to_owned()),
    };
    ApprovalRequest::Tool {
        name,
        server,
        input: input.clone(),
        reason,
    }
}

/// The questions of an `AskUserQuestion` call. A question's id is its text: Claude Code takes
/// answers keyed by the question's text.
pub fn questions_of(input: &Value) -> Vec<Question> {
    input
        .get("questions")
        .and_then(Value::as_array)
        .map(|qs| {
            qs.iter()
                .take(10)
                .filter_map(|q| {
                    let text = s(q, "question")?.to_owned();
                    Some(Question {
                        id: text.clone(),
                        text,
                        header: s(q, "header").map(str::to_owned),
                        options: q
                            .get("options")
                            .and_then(Value::as_array)
                            .map(|os| {
                                os.iter()
                                    .take(20)
                                    .filter_map(|o| {
                                        Some(QuestionOption {
                                            label: s(o, "label")?.to_owned(),
                                            description: s(o, "description").map(str::to_owned),
                                        })
                                    })
                                    .collect()
                            })
                            .unwrap_or_default(),
                        multi_select: q
                            .get("multiSelect")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// A `control_response` that answers request `request_id` with `response`.
pub fn reply(request_id: &str, response: Value) -> Value {
    json!({
        "type": "control_response",
        "response": { "subtype": "success", "request_id": request_id, "response": response }
    })
}

/// A `control_response` that says a request cannot be served.
pub fn error_reply(request_id: &str, error: &str) -> Value {
    json!({
        "type": "control_response",
        "response": { "subtype": "error", "request_id": request_id, "error": error }
    })
}

/// What to tell the model when the person says no without saying why.
pub const DEFAULT_DENIAL: &str = "The person declined this. Do not try it again in another way; ask them what they would like instead.";
/// What to tell the model when the person turns a plan down without saying why.
pub const DEFAULT_PLAN_DENIAL: &str =
    "The person did not approve this plan. Stay in plan mode and ask what to change.";

/// What the model is told when the person says no and types a note. The note itself is not
/// in it: Claude Code reads text inside a denial as something a tool printed, not as the
/// person speaking, and will not act on it. The engine sends the note as the person's next
/// message (`AgentSession::denial_note_needs_a_message`); this only says to wait for it.
pub const DENIAL_BEFORE_A_NOTE: &str = "The person declined this action. They are sending you a message next that says what to do instead. Stop here: do not retry this action, do not try it another way, and do nothing else until you have read their message.";

/// The app's own no to a request, and why. Nothing follows it: the agent goes on.
pub fn refusal(request_id: &str, why: &str) -> Value {
    let message = format!("The app refused this by itself; the person did not see it. {why}");
    reply(
        request_id,
        json!({ "behavior": "deny", "message": message }),
    )
}

/// The answer to a permission or plan request, for the person's decision.
pub fn decision_reply(request_id: &str, pending: &Pending, decision: &ApprovalDecision) -> Value {
    let input = pending.input().clone();
    let response = match decision {
        ApprovalDecision::Deny { message } => {
            let fallback = if matches!(pending, Pending::Plan { .. }) {
                DEFAULT_PLAN_DENIAL
            } else {
                DEFAULT_DENIAL
            };
            let has_note = message.as_deref().is_some_and(|m| !m.trim().is_empty());
            let message = if has_note {
                DENIAL_BEFORE_A_NOTE
            } else {
                fallback
            };
            json!({ "behavior": "deny", "message": message })
        }
        // "For the team" is the app's own to remember: to the agent it is a plain yes.
        ApprovalDecision::Approve | ApprovalDecision::ApproveForTeam => {
            json!({ "behavior": "allow", "updatedInput": input })
        }
        ApprovalDecision::ApproveForThread => match pending {
            Pending::Permission {
                tool_name,
                suggestions,
                ..
            } => match session_rules(tool_name, &input, suggestions) {
                Some(rules) => json!({
                    "behavior": "allow",
                    "updatedInput": input,
                    "updatedPermissions": rules,
                }),
                // Nothing narrow enough to remember: allowed this once.
                None => json!({ "behavior": "allow", "updatedInput": input }),
            },
            _ => json!({ "behavior": "allow", "updatedInput": input }),
        },
    };
    reply(request_id, response)
}

/// Tools whose rule content is a path pattern (gitignore style; a pattern with no leading
/// `/` is relative to the session's working directory, which is the workspace).
const FILE_TOOLS: &[&str] = &[
    "Write",
    "Edit",
    "MultiEdit",
    "NotebookEdit",
    "Read",
    "Glob",
    "Grep",
];

/// Every path under the session's working directory, in Claude Code's rule syntax.
pub const WORKSPACE_PATTERN: &str = "./**";

/// "Do not ask again for things like this" as rules that last for this conversation only, or
/// `None` when nothing narrow enough can be said (the request is then allowed once).
///
/// * Claude Code's own suggestions are used when they are rules that name what they allow
///   (`addRules` with a `ruleContent`, e.g. `mkdir sub *` for a command), moved to the
///   `session` destination: the suggested `localSettings` would write
///   `.claude/settings.local.json` into the person's project.
/// * A file tool with no such suggestion (Claude Code suggests `setMode acceptEdits` for
///   edits, which is the app's to decide) gets a rule for the workspace only
///   ([`WORKSPACE_PATTERN`]): a file outside it is asked about again.
/// * A command with no suggestion gets a rule for exactly that command; one holding `*`
///   (which a rule would read as "anything") is allowed once.
/// * An MCP tool is one named tool: allowed for the session.
/// * Anything else is allowed once. A rule naming only the tool is never sent for a file
///   tool or `Bash`: it would allow every use, anywhere.
pub fn session_rules(tool_name: &str, input: &Value, suggestions: &Value) -> Option<Value> {
    let mut rules: Vec<Value> = Vec::new();
    if let Some(list) = suggestions.as_array() {
        for sug in list {
            if s(sug, "type") == Some("addRules")
                && s(sug, "behavior").unwrap_or("allow") == "allow"
            {
                if let Some(rs) = sug.get("rules").and_then(Value::as_array) {
                    rules.extend(
                        rs.iter()
                            .filter(|r| {
                                r.get("ruleContent")
                                    .and_then(Value::as_str)
                                    .is_some_and(|c| !c.trim().is_empty())
                            })
                            .take(20)
                            .cloned(),
                    );
                }
            }
        }
    }
    if rules.is_empty() {
        let own = if FILE_TOOLS.contains(&tool_name) {
            Some(json!({ "toolName": tool_name, "ruleContent": WORKSPACE_PATTERN }))
        } else if tool_name == "Bash" {
            s(input, "command")
                .map(str::trim)
                .filter(|c| !c.is_empty() && !c.contains('*'))
                .map(|c| json!({ "toolName": "Bash", "ruleContent": c }))
        } else if tool_name.starts_with("mcp__") {
            Some(json!({ "toolName": tool_name }))
        } else {
            None
        };
        rules.extend(own);
    }
    if rules.is_empty() {
        return None;
    }
    Some(json!([{
        "type": "addRules",
        "rules": rules,
        "behavior": "allow",
        "destination": "session",
    }]))
}

/// The answer to an `AskUserQuestion` request: the original input with `answers` keyed by
/// question text. Several labels are joined with ", ", as Claude Code reads them.
pub fn answer_reply(request_id: &str, pending: &Pending, answers: &[Answer]) -> Value {
    let mut input = pending.input().clone();
    let mut map = serde_json::Map::new();
    for a in answers {
        map.insert(a.question_id.clone(), Value::String(a.values.join(", ")));
    }
    if let Some(obj) = input.as_object_mut() {
        obj.insert("answers".into(), Value::Object(map));
    }
    reply(
        request_id,
        json!({ "behavior": "allow", "updatedInput": input }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bash_pending(suggestions: Value) -> Pending {
        Pending::Permission {
            tool_name: "Bash".into(),
            input: json!({"command": "mkdir sub"}),
            tool_use_id: Some("toolu_1".into()),
            suggestions,
        }
    }

    #[test]
    fn approve_echoes_the_input() {
        let r = decision_reply("r1", &bash_pending(json!([])), &ApprovalDecision::Approve);
        assert_eq!(r["response"]["request_id"], "r1");
        assert_eq!(r["response"]["response"]["behavior"], "allow");
        assert_eq!(
            r["response"]["response"]["updatedInput"]["command"],
            "mkdir sub"
        );
    }

    #[test]
    fn deny_announces_a_note_or_gives_a_default() {
        let r = decision_reply(
            "r1",
            &bash_pending(json!([])),
            &ApprovalDecision::Deny {
                message: Some("Use make instead".into()),
            },
        );
        assert_eq!(r["response"]["response"]["behavior"], "deny");
        // The note travels as the person's next message, never inside the denial: Claude Code
        // reads text in a denial as something a tool printed.
        let said = r["response"]["response"]["message"].as_str().unwrap();
        assert_eq!(said, DENIAL_BEFORE_A_NOTE);
        assert!(!said.contains("Use make instead"));
        let r = decision_reply(
            "r1",
            &bash_pending(json!([])),
            &ApprovalDecision::Deny { message: None },
        );
        assert_eq!(r["response"]["response"]["message"], DEFAULT_DENIAL);
    }

    #[test]
    fn the_apps_own_no_does_not_tell_the_agent_to_wait() {
        let r = refusal("r", "Go on another way.");
        assert_eq!(r["response"]["response"]["behavior"], "deny");
        let said = r["response"]["response"]["message"].as_str().unwrap();
        assert!(said.ends_with("Go on another way.") && !said.contains("message next"));
    }

    #[test]
    fn approve_for_thread_keeps_rules_for_the_session_only() {
        // The suggestions as recorded from Claude Code 2.1.332 for `mkdir sub`.
        let sugg = json!([
            {"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "mkdir sub *"}],
             "behavior": "allow", "destination": "localSettings"},
            {"type": "addDirectories", "directories": ["C:\\work"], "destination": "session"},
            {"type": "setMode", "mode": "acceptEdits", "destination": "session"}]);
        let r = decision_reply(
            "r",
            &bash_pending(sugg),
            &ApprovalDecision::ApproveForThread,
        );
        let perms = &r["response"]["response"]["updatedPermissions"];
        assert_eq!(perms.as_array().unwrap().len(), 1);
        assert_eq!(perms[0]["destination"], "session");
        assert_eq!(perms[0]["rules"][0]["ruleContent"], "mkdir sub *");

        let edit = Pending::Permission {
            tool_name: "Edit".into(),
            input: json!({}),
            tool_use_id: None,
            suggestions: json!([{"type": "setMode", "mode": "acceptEdits", "destination": "session"}]),
        };
        let r = decision_reply("r", &edit, &ApprovalDecision::ApproveForThread);
        let rule = &r["response"]["response"]["updatedPermissions"][0]["rules"][0];
        assert_eq!(rule["toolName"], "Edit");
        assert_eq!(
            rule["ruleContent"], WORKSPACE_PATTERN,
            "never the bare tool"
        );
    }

    /// The rule for each kind of request, from the suggestions recorded in the fixtures.
    #[test]
    fn approve_for_thread_never_allows_a_bare_file_tool_or_bash() {
        let rules = |tool: &str, input: Value, sugg: Value| session_rules(tool, &input, &sugg);
        let accept_edits =
            json!([{"type": "setMode", "mode": "acceptEdits", "destination": "session"}]);

        // Write / Edit (tools-approved.jsonl, thinking-and-always-allow.jsonl): the workspace.
        for tool in ["Write", "Edit"] {
            let r = rules(
                tool,
                json!({"file_path": "C:\\work\\project\\a.txt"}),
                accept_edits.clone(),
            )
            .unwrap();
            assert_eq!(r[0]["destination"], "session");
            assert_eq!(
                r[0]["rules"],
                json!([{"toolName": tool, "ruleContent": "./**"}])
            );
        }

        // Bash with Claude Code's own rule (approval-denied.jsonl, interrupt.jsonl): that rule.
        let r = rules(
            "Bash",
            json!({"command": "rm -rf build"}),
            json!([{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "rm -rf build"}],
                    "behavior": "allow", "destination": "localSettings"}]),
        )
        .unwrap();
        assert_eq!(
            r[0]["rules"],
            json!([{"toolName": "Bash", "ruleContent": "rm -rf build"}])
        );
        assert_eq!(r[0]["destination"], "session");

        // Bash with no suggestion: exactly the command; with a star, once only.
        let r = rules("Bash", json!({"command": "cargo test"}), json!([])).unwrap();
        assert_eq!(
            r[0]["rules"],
            json!([{"toolName": "Bash", "ruleContent": "cargo test"}])
        );
        assert!(rules("Bash", json!({"command": "rm *.log"}), json!([])).is_none());
        assert!(rules("Bash", json!({}), json!([])).is_none());
        // A suggested rule with no content is a bare tool: not taken.
        assert!(rules(
            "Bash",
            json!({}),
            json!([{"type": "addRules", "rules": [{"toolName": "Bash"}], "behavior": "allow"}])
        )
        .is_none());

        // An MCP tool is one tool; anything else unknown is allowed once.
        let r = rules("mcp__drive__list", json!({}), json!([])).unwrap();
        assert_eq!(r[0]["rules"], json!([{"toolName": "mcp__drive__list"}]));
        assert!(rules("WebFetch", json!({"url": "https://x"}), json!([])).is_none());

        // Allowed once: no updatedPermissions at all.
        let p = Pending::Permission {
            tool_name: "WebFetch".into(),
            input: json!({"url": "https://x"}),
            tool_use_id: None,
            suggestions: json!([]),
        };
        let r = decision_reply("r", &p, &ApprovalDecision::ApproveForThread);
        assert_eq!(r["response"]["response"]["behavior"], "allow");
        assert!(r["response"]["response"]
            .get("updatedPermissions")
            .is_none());
    }

    #[test]
    fn answers_are_keyed_by_question_text() {
        let input = json!({"questions": [{"question": "Tea or coffee?", "header": "Drink",
            "options": [{"label": "Tea", "description": "Tea"}, {"label": "Coffee"}], "multiSelect": false}]});
        let qs = questions_of(&input);
        assert_eq!(qs[0].id, "Tea or coffee?");
        assert_eq!(qs[0].options.len(), 2);
        let p = Pending::Question {
            input,
            tool_use_id: None,
        };
        let r = answer_reply(
            "r",
            &p,
            &[Answer {
                question_id: "Tea or coffee?".into(),
                values: vec!["Tea".into()],
            }],
        );
        assert_eq!(
            r["response"]["response"]["updatedInput"]["answers"]["Tea or coffee?"],
            "Tea"
        );
        assert!(r["response"]["response"]["updatedInput"]["questions"].is_array());
    }
}
