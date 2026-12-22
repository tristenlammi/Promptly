//! What one Codex thread item (`ThreadItem` in app-server-protocol `v2/item.rs`) is on our
//! timeline.
//!
//! | Codex `type` | Our kind |
//! |---|---|
//! | `agentMessage` | `AssistantMessage` (both `commentary` and `final_answer` phases) |
//! | `reasoning` | `Reasoning` (the summary; the raw `content` when there is no summary) |
//! | `plan` | `Plan` |
//! | `commandExecution` | `Command` |
//! | `fileChange` | `FileChange` (see [`super::diff`]) |
//! | `mcpToolCall` | `Tool` with `server` |
//! | `dynamicToolCall`, `functionCallOutput`, `sleep`, `imageGeneration` | `Tool` |
//! | `collabAgentToolCall` with `spawnAgent` | `SubAgent`; its other tools are `Tool` |
//! | `subAgentActivity`, `contextCompaction`, `enteredReviewMode`, `exitedReviewMode`, `hookPrompt` | `Notice` |
//! | `webSearch` | `Web` |
//! | `imageView` | `FileRead` |
//! | `userMessage` | nothing: it is the person's own message, which the engine already has |
//! | anything else | `Tool` named after its type, with the whole item as its input |

use std::path::Path;

use pp_protocol::timeline::{ItemKind, ItemStatus};
use serde_json::{json, Value};

use super::diff::{display_path, file_diff};

/// The most text kept for one item's streamed output: 1 MB.
pub const OUTPUT_CAP: usize = 1024 * 1024;

/// The note put where output was cut.
pub const CUT_NOTE: &str = "\n[Output cut here: Codex printed more than 1 MB.]\n";

/// The item's `type`.
pub fn type_of(item: &Value) -> &str {
    item.get("type").and_then(Value::as_str).unwrap_or("")
}

/// The item's `id`.
pub fn id_of(item: &Value) -> Option<&str> {
    item.get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

fn string(v: &Value, key: &str) -> String {
    s(v, key).unwrap_or("").to_owned()
}

/// Our kind for a Codex item, or `None` for an item that is not shown (the person's own
/// message). Never fails: an item it does not know is a `Tool`.
pub fn kind_of(item: &Value, cwd: &Path) -> Option<ItemKind> {
    let kind = match type_of(item) {
        "userMessage" => return None,
        "agentMessage" => ItemKind::AssistantMessage {
            text: string(item, "text"),
        },
        "reasoning" => ItemKind::Reasoning {
            text: reasoning_text(item),
        },
        "plan" => ItemKind::Plan {
            markdown: string(item, "text"),
        },
        "commandExecution" => ItemKind::Command {
            command: string(item, "command"),
            cwd: s(item, "cwd").map(|c| display_path(c, cwd)),
            output: cap(s(item, "aggregatedOutput").unwrap_or("")),
            exit_code: item
                .get("exitCode")
                .and_then(Value::as_i64)
                .and_then(|c| i32::try_from(c).ok()),
            duration_ms: item
                .get("durationMs")
                .and_then(Value::as_i64)
                .and_then(|d| u64::try_from(d).ok()),
        },
        "fileChange" => ItemKind::FileChange {
            changes: item
                .get("changes")
                .and_then(Value::as_array)
                .map(|cs| cs.iter().map(|c| file_diff(c, cwd)).collect())
                .unwrap_or_default(),
        },
        "mcpToolCall" => ItemKind::Tool {
            name: string(item, "tool"),
            server: s(item, "server").map(str::to_owned),
            title: None,
            input: item.get("arguments").cloned().unwrap_or(Value::Null),
            output: mcp_output(item),
        },
        "dynamicToolCall" => ItemKind::Tool {
            name: match s(item, "namespace") {
                Some(ns) if !ns.is_empty() => format!("{ns}.{}", string(item, "tool")),
                _ => string(item, "tool"),
            },
            server: None,
            title: None,
            input: item.get("arguments").cloned().unwrap_or(Value::Null),
            output: content_items_text(item.get("contentItems")),
        },
        "functionCallOutput" => ItemKind::Tool {
            name: string(item, "name"),
            server: s(item, "namespace").map(str::to_owned),
            title: None,
            input: json!({}),
            output: item.get("output").map(output_text),
        },
        "collabAgentToolCall" => collab(item),
        "subAgentActivity" => ItemKind::Notice {
            text: sub_agent_activity(item),
        },
        "webSearch" => {
            let action = item.get("action");
            let url = action
                .and_then(|a| s(a, "url"))
                .filter(|u| !u.is_empty())
                .map(str::to_owned);
            let query = s(item, "query")
                .filter(|q| !q.is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    action
                        .and_then(|a| s(a, "query"))
                        .filter(|q| !q.is_empty())
                        .map(str::to_owned)
                });
            ItemKind::Web {
                query,
                url,
                summary: None,
            }
        }
        "imageView" => ItemKind::FileRead {
            paths: vec![display_path(s(item, "path").unwrap_or(""), cwd)],
        },
        "sleep" => ItemKind::Tool {
            name: "sleep".into(),
            server: None,
            title: None,
            input: json!({ "durationMs": item.get("durationMs").cloned().unwrap_or(Value::Null) }),
            output: None,
        },
        "imageGeneration" => ItemKind::Tool {
            name: "image_generation".into(),
            server: None,
            title: s(item, "revisedPrompt").map(str::to_owned),
            input: without_type(item),
            output: s(item, "savedPath").map(str::to_owned),
        },
        "contextCompaction" => ItemKind::Notice {
            text: "The conversation was compacted to fit in the model's context window.".into(),
        },
        "enteredReviewMode" => ItemKind::Notice {
            text: match s(item, "review").filter(|r| !r.trim().is_empty()) {
                Some(r) => format!("Codex started a review: {r}"),
                None => "Codex started a review.".into(),
            },
        },
        "exitedReviewMode" => ItemKind::Notice {
            text: match s(item, "review").filter(|r| !r.trim().is_empty()) {
                Some(r) => format!("Codex finished the review.\n\n{r}"),
                None => "Codex finished the review.".into(),
            },
        },
        "hookPrompt" => ItemKind::Notice {
            text: "A hook added instructions to the conversation.".into(),
        },
        other => ItemKind::Tool {
            name: if other.is_empty() {
                "unknown".into()
            } else {
                other.to_owned()
            },
            server: None,
            title: None,
            input: item.clone(),
            output: None,
        },
    };
    Some(kind)
}

/// The kind as it should be shown when the item starts: what streams starts empty, so the
/// deltas that follow are not doubled.
pub fn started_kind(item: &Value, cwd: &Path) -> Option<ItemKind> {
    let mut kind = kind_of(item, cwd)?;
    match &mut kind {
        ItemKind::AssistantMessage { text } | ItemKind::Reasoning { text } => text.clear(),
        ItemKind::Plan { markdown } => markdown.clear(),
        ItemKind::Command {
            output,
            exit_code,
            duration_ms,
            ..
        } => {
            output.clear();
            *exit_code = None;
            *duration_ms = None;
        }
        _ => {}
    }
    Some(kind)
}

/// How a completed item ended.
pub fn completed_status(item: &Value) -> ItemStatus {
    match s(item, "status").unwrap_or("completed") {
        "failed" => ItemStatus::Failed,
        "declined" | "interrupted" | "cancelled" | "canceled" => ItemStatus::Cancelled,
        _ => {
            let tool_failed = match type_of(item) {
                "dynamicToolCall" => item.get("success").and_then(Value::as_bool) == Some(false),
                "mcpToolCall" => item.get("error").is_some_and(|e| !e.is_null()),
                _ => false,
            };
            if tool_failed {
                ItemStatus::Failed
            } else {
                ItemStatus::Completed
            }
        }
    }
}

/// The receiving threads of a `spawnAgent` call, whose items belong under it.
pub fn spawned_threads(item: &Value) -> Vec<String> {
    if type_of(item) != "collabAgentToolCall" || s(item, "tool") != Some("spawnAgent") {
        return Vec::new();
    }
    item.get("receiverThreadIds")
        .and_then(Value::as_array)
        .map(|ids| {
            ids.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

/// At most [`OUTPUT_CAP`] bytes of `text` (cut at a character boundary), with
/// [`CUT_NOTE`] where it was cut.
pub fn cap(text: &str) -> String {
    if text.len() <= OUTPUT_CAP {
        return text.to_owned();
    }
    let mut end = OUTPUT_CAP;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::with_capacity(end + CUT_NOTE.len());
    out.push_str(&text[..end]);
    out.push_str(CUT_NOTE);
    out
}

fn reasoning_text(item: &Value) -> String {
    let join = |key: &str| -> String {
        item.get(key)
            .and_then(Value::as_array)
            .map(|parts| {
                parts
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|p| !p.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n\n")
            })
            .unwrap_or_default()
    };
    let summary = join("summary");
    if summary.is_empty() {
        join("content")
    } else {
        summary
    }
}

fn mcp_output(item: &Value) -> Option<String> {
    if let Some(err) = item.get("error").filter(|e| !e.is_null()) {
        return Some(s(err, "message").unwrap_or("The tool failed.").to_owned());
    }
    let result = item.get("result").filter(|r| !r.is_null())?;
    let text = content_items_text(result.get("content"));
    match text {
        Some(t) => Some(cap(&t)),
        None => result
            .get("structuredContent")
            .filter(|v| !v.is_null())
            .map(|v| cap(&v.to_string())),
    }
}

/// The text of MCP content blocks (`{"type":"text","text":..}`) or dynamic tool content
/// items (`{"type":"inputText","text":..}`), joined; other blocks are named, not dumped.
fn content_items_text(items: Option<&Value>) -> Option<String> {
    let items = items?.as_array()?;
    let parts: Vec<String> = items
        .iter()
        .map(|block| match s(block, "text") {
            Some(t) => t.to_owned(),
            None => format!("[{}]", s(block, "type").unwrap_or("content")),
        })
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(cap(&parts.join("\n")))
    }
}

fn output_text(v: &Value) -> String {
    match v {
        Value::String(t) => cap(t),
        other => content_items_text(Some(other))
            .or_else(|| content_items_text(other.get("content")))
            .unwrap_or_else(|| cap(&other.to_string())),
    }
}

fn collab(item: &Value) -> ItemKind {
    let tool = string(item, "tool");
    let states = agent_states(item);
    if tool == "spawnAgent" {
        return ItemKind::SubAgent {
            name: s(item, "model").map(str::to_owned),
            prompt: string(item, "prompt"),
            summary: states,
            model: s(item, "model").map(str::to_owned),
        };
    }
    ItemKind::Tool {
        name: if tool.is_empty() {
            "agent".into()
        } else {
            format!("agent.{tool}")
        },
        server: None,
        title: None,
        input: json!({
            "receiverThreadIds": item.get("receiverThreadIds").cloned().unwrap_or(Value::Null),
            "prompt": item.get("prompt").cloned().unwrap_or(Value::Null),
        }),
        output: states,
    }
}

fn agent_states(item: &Value) -> Option<String> {
    let states = item.get("agentsStates")?.as_object()?;
    let lines: Vec<String> = states
        .values()
        .filter_map(|st| {
            let status = s(st, "status").unwrap_or("");
            match s(st, "message").filter(|m| !m.trim().is_empty()) {
                Some(m) => Some(format!("{status}: {m}")),
                None if !status.is_empty() => Some(status.to_owned()),
                None => None,
            }
        })
        .collect();
    if lines.is_empty() {
        None
    } else {
        Some(cap(&lines.join("\n")))
    }
}

fn sub_agent_activity(item: &Value) -> String {
    let who = s(item, "agentPath")
        .filter(|p| !p.is_empty())
        .unwrap_or("a helper agent");
    match s(item, "kind").unwrap_or("") {
        "started" => format!("Codex started a helper agent ({who})."),
        "interrupted" => format!("The helper agent {who} was stopped."),
        "completed" => format!("The helper agent {who} finished."),
        _ => format!("Codex passed a message to the helper agent {who}."),
    }
}

fn without_type(item: &Value) -> Value {
    let mut v = item.clone();
    if let Some(map) = v.as_object_mut() {
        map.remove("type");
    }
    v
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cwd() -> std::path::PathBuf {
        std::path::PathBuf::from(if cfg!(windows) { r"C:\w" } else { "/w" })
    }

    #[test]
    fn a_command_maps_whole() {
        let k = kind_of(
            &json!({"type": "commandExecution", "id": "c1", "command": "ls -la", "cwd": cwd().to_string_lossy(),
                    "status": "completed", "commandActions": [], "aggregatedOutput": "a\nb\n",
                    "exitCode": 0, "durationMs": 12}),
            &cwd(),
        )
        .unwrap();
        assert_eq!(
            k,
            ItemKind::Command {
                command: "ls -la".into(),
                cwd: Some(cwd().to_string_lossy().into_owned()),
                output: "a\nb\n".into(),
                exit_code: Some(0),
                duration_ms: Some(12)
            }
        );
    }

    #[test]
    fn started_items_start_empty() {
        let k = started_kind(
            &json!({"type": "agentMessage", "id": "m", "text": "already"}),
            &cwd(),
        );
        assert_eq!(
            k,
            Some(ItemKind::AssistantMessage {
                text: String::new()
            })
        );
    }

    #[test]
    fn the_persons_own_message_is_not_shown() {
        assert_eq!(
            kind_of(
                &json!({"type": "userMessage", "id": "u", "content": []}),
                &cwd()
            ),
            None
        );
    }

    #[test]
    fn statuses_map() {
        assert_eq!(
            completed_status(&json!({"status": "declined"})),
            ItemStatus::Cancelled
        );
        assert_eq!(
            completed_status(&json!({"status": "failed"})),
            ItemStatus::Failed
        );
        assert_eq!(
            completed_status(
                &json!({"type": "mcpToolCall", "status": "completed", "error": {"message": "x"}})
            ),
            ItemStatus::Failed
        );
        assert_eq!(completed_status(&json!({})), ItemStatus::Completed);
    }

    #[test]
    fn an_unknown_item_is_a_tool_carrying_itself() {
        let item = json!({"type": "hologram", "id": "h", "x": 1});
        match kind_of(&item, &cwd()).unwrap() {
            ItemKind::Tool { name, input, .. } => {
                assert_eq!(name, "hologram");
                assert_eq!(input, item);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn spawn_agent_is_a_sub_agent() {
        let item = json!({"type": "collabAgentToolCall", "id": "s", "tool": "spawnAgent", "status": "completed",
            "senderThreadId": "t", "receiverThreadIds": ["child"], "prompt": "look", "model": "m",
            "agentsStates": {"child": {"status": "running", "message": null}}});
        assert_eq!(
            kind_of(&item, &cwd()),
            Some(ItemKind::SubAgent {
                name: Some("m".into()),
                prompt: "look".into(),
                summary: Some("running".into()),
                model: Some("m".into()),
            })
        );
        assert_eq!(spawned_threads(&item), vec!["child".to_owned()]);
    }

    #[test]
    fn cap_cuts_at_a_character_boundary_with_a_note() {
        let long = "é".repeat(OUTPUT_CAP);
        let c = cap(&long);
        assert!(c.ends_with(CUT_NOTE));
        assert!(c.len() <= OUTPUT_CAP + CUT_NOTE.len());
        assert_eq!(cap("short"), "short");
    }

    #[test]
    fn nonsense_does_not_panic() {
        for v in [
            json!(null),
            json!(5),
            json!({"type": 3}),
            json!({"type": "commandExecution", "exitCode": "x"}),
            json!({"type": "fileChange", "changes": "x"}),
            json!({"type": "mcpToolCall", "result": {"content": 4}}),
            json!({"type": "collabAgentToolCall", "agentsStates": []}),
        ] {
            let _ = kind_of(&v, &cwd());
            let _ = started_kind(&v, &cwd());
            let _ = completed_status(&v);
        }
    }
}
