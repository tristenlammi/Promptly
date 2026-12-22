//! Claude Code's tools as timeline items: what an item looks like when the tool is called,
//! and what it looks like once its result is in.

use pp_protocol::common::{ChangeKind, FileDiff};
use pp_protocol::timeline::{ItemKind, TodoEntry, TodoStatus};
use serde_json::{json, Value};

use crate::diff::{from_structured_patch, unified_diff, Diff};
use crate::text::{capped, short, workspace_path, ITEM_TEXT_LIMIT};

/// How long a summary (of a search, a page, a sub-agent's work) may be.
pub const SUMMARY_LIMIT: usize = 4000;
/// The largest tool input shown as it is; bigger inputs are replaced by a note.
const INPUT_LIMIT: usize = 64 * 1024;

/// The names Claude Code has used for its sub-agent tool.
pub fn is_sub_agent_tool(name: &str) -> bool {
    matches!(name, "Agent" | "Task")
}

pub fn is_command_tool(name: &str) -> bool {
    matches!(name, "Bash" | "PowerShell")
}

pub fn is_file_change_tool(name: &str) -> bool {
    matches!(name, "Edit" | "MultiEdit" | "Write" | "NotebookEdit")
}

/// `mcp__server__tool` as `(server, tool)`.
pub fn mcp_parts(name: &str) -> Option<(String, String)> {
    let rest = name.strip_prefix("mcp__")?;
    let (server, tool) = rest.split_once("__")?;
    if server.is_empty() || tool.is_empty() {
        return None;
    }
    Some((server.to_owned(), tool.to_owned()))
}

fn s<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    v.get(key).and_then(Value::as_str)
}

/// The item for a tool call, as it starts. `None` for tools whose call is shown another way
/// (`AskUserQuestion` becomes a question) and for `TodoWrite` (handled as one list per turn).
/// Is this file tool writing one of Claude Code's own plan files (`<its config folder>/plans/`)?
pub fn is_own_plan_file(input: &Value) -> bool {
    let Some(path) = s(input, "file_path").or_else(|| s(input, "notebook_path")) else {
        return false;
    };
    let path = path.replace('\\', "/").to_lowercase();
    path.contains("/.claude/plans/") || path.contains("/claude/plans/")
}

pub fn start_kind(name: &str, input: &Value, cwd: &str) -> Option<ItemKind> {
    let path_of = |key: &str| s(input, key).map(|p| workspace_path(cwd, p));
    let kind = match name {
        _ if is_command_tool(name) => ItemKind::Command {
            command: s(input, "command").unwrap_or_default().to_owned(),
            cwd: None,
            output: String::new(),
            exit_code: None,
            duration_ms: None,
        },
        _ if is_file_change_tool(name) => ItemKind::FileChange {
            changes: planned_changes(name, input, cwd),
        },
        "Read" => ItemKind::FileRead {
            paths: path_of("file_path").into_iter().collect(),
        },
        "Grep" | "Glob" => ItemKind::Search {
            query: s(input, "pattern").unwrap_or_default().to_owned(),
            path: path_of("path"),
            summary: None,
        },
        "WebSearch" => ItemKind::Web {
            query: s(input, "query").map(str::to_owned),
            url: None,
            summary: None,
        },
        "WebFetch" => ItemKind::Web {
            query: s(input, "prompt").map(|p| short(p, 300)),
            url: s(input, "url").map(str::to_owned),
            summary: None,
        },
        _ if is_sub_agent_tool(name) => ItemKind::SubAgent {
            name: s(input, "subagent_type")
                .or_else(|| s(input, "description"))
                .map(str::to_owned),
            prompt: capped(s(input, "prompt").unwrap_or_default(), ITEM_TEXT_LIMIT),
            summary: None,
            model: s(input, "model").map(|m| short(m, 100)),
        },
        "ExitPlanMode" => ItemKind::Plan {
            markdown: capped(s(input, "plan").unwrap_or_default(), ITEM_TEXT_LIMIT),
        },
        "AskUserQuestion" | "TodoWrite" => return None,
        _ => match mcp_parts(name) {
            Some((server, tool)) => ItemKind::Tool {
                name: tool,
                server: Some(server),
                title: None,
                input: shown_input(input),
                output: None,
            },
            None => ItemKind::Tool {
                name: name.to_owned(),
                server: None,
                title: s(input, "description").map(|d| short(d, 200)),
                input: shown_input(input),
                output: None,
            },
        },
    };
    Some(kind)
}

fn shown_input(input: &Value) -> Value {
    let size = serde_json::to_string(input).map(|t| t.len()).unwrap_or(0);
    if size > INPUT_LIMIT {
        json!({ "note": "The input is too large to show." })
    } else {
        input.clone()
    }
}

/// The changes a file tool means to make, from its input alone (used before it runs, and in
/// its approval request). A `Write` is shown as a new file until its result says otherwise.
pub fn planned_changes(name: &str, input: &Value, cwd: &str) -> Vec<FileDiff> {
    let raw_path = s(input, "file_path")
        .or_else(|| s(input, "notebook_path"))
        .unwrap_or_default();
    let path = workspace_path(cwd, raw_path);
    let (diff, change) = match name {
        "Write" => (
            unified_diff(&path, None, s(input, "content").unwrap_or_default()),
            ChangeKind::Added,
        ),
        "Edit" => (
            unified_diff(
                &path,
                Some(s(input, "old_string").unwrap_or_default()),
                s(input, "new_string").unwrap_or_default(),
            ),
            ChangeKind::Modified,
        ),
        "MultiEdit" => {
            let edits = input
                .get("edits")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let join = |key: &str| {
                edits
                    .iter()
                    .map(|e| line_ended(s(e, key).unwrap_or_default()))
                    .collect::<String>()
            };
            (
                unified_diff(&path, Some(&join("old_string")), &join("new_string")),
                ChangeKind::Modified,
            )
        }
        _ => (
            // NotebookEdit: only the new cell is known.
            unified_diff(&path, Some(""), s(input, "new_source").unwrap_or_default()),
            ChangeKind::Modified,
        ),
    };
    vec![file_diff(path, change, diff)]
}

/// Replace the planned diff of a `Write` with the real one, now that the old text is known
/// (`None`: the file did not exist).
pub fn write_changes(input: &Value, cwd: &str, old: Option<&str>) -> Vec<FileDiff> {
    let path = workspace_path(cwd, s(input, "file_path").unwrap_or_default());
    let content = s(input, "content").unwrap_or_default();
    let change = if old.is_some() {
        ChangeKind::Modified
    } else {
        ChangeKind::Added
    };
    vec![file_diff(
        path.clone(),
        change,
        unified_diff(&path, old, content),
    )]
}

fn line_ended(s: &str) -> String {
    if s.is_empty() || s.ends_with('\n') {
        s.to_owned()
    } else {
        format!("{s}\n")
    }
}

fn file_diff(path: String, change: ChangeKind, diff: Diff) -> FileDiff {
    FileDiff {
        path,
        old_path: None,
        change,
        added: diff.added,
        removed: diff.removed,
        binary: false,
        patch: Some(diff.patch),
    }
}

/// The entries of a `TodoWrite` call.
pub fn todo_entries(input: &Value) -> Vec<TodoEntry> {
    input
        .get("todos")
        .and_then(Value::as_array)
        .map(|todos| {
            todos
                .iter()
                .take(200)
                .map(|t| TodoEntry {
                    text: short(s(t, "content").unwrap_or_default(), 500),
                    status: match s(t, "status") {
                        Some("in_progress") => TodoStatus::InProgress,
                        Some("completed") => TodoStatus::Done,
                        _ => TodoStatus::Pending,
                    },
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The text of a `tool_result`'s `content`: a string, or the text blocks of a list.
pub fn result_text(content: &Value) -> String {
    match content {
        Value::String(t) => t.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter_map(|b| match s(b, "type") {
                Some("text") => s(b, "text").map(str::to_owned),
                Some("image") => Some("[image]".to_owned()),
                Some("tool_reference") => s(b, "tool_name").map(|n| format!("[tool {n}]")),
                _ => None,
            })
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// What a finished tool call tells us, for [`finish_kind`].
pub struct Finished<'a> {
    pub input: &'a Value,
    pub text: &'a str,
    /// Claude Code's own structured result (`tool_use_result`), if any.
    pub structured: Option<&'a Value>,
    pub is_error: bool,
    pub duration_ms: Option<u64>,
    /// A summary of a sub-agent's work from its `task_notification`.
    pub sub_agent_summary: Option<String>,
    /// The model a sub-agent's own lines named.
    pub sub_agent_model: Option<String>,
}

/// The item kind once its result is in, from the kind it started as.
pub fn finish_kind(started: &ItemKind, f: &Finished<'_>, cwd: &str) -> ItemKind {
    let structured = f.structured.filter(|v| v.is_object());
    match started {
        ItemKind::Command {
            command, cwd: c, ..
        } => {
            let output = match structured {
                Some(r) if r.get("stdout").is_some() => {
                    let out = s(r, "stdout").unwrap_or_default();
                    let err = s(r, "stderr").unwrap_or_default();
                    if err.is_empty() {
                        out.to_owned()
                    } else if out.is_empty() {
                        err.to_owned()
                    } else {
                        format!("{out}\n{err}")
                    }
                }
                _ => f.text.to_owned(),
            };
            ItemKind::Command {
                command: command.clone(),
                cwd: c.clone(),
                output: capped(&output, ITEM_TEXT_LIMIT),
                exit_code: exit_code(f),
                duration_ms: f.duration_ms,
            }
        }
        ItemKind::FileChange { changes } => ItemKind::FileChange {
            changes: finished_changes(f, cwd).unwrap_or_else(|| changes.clone()),
        },
        ItemKind::Search { query, path, .. } => ItemKind::Search {
            query: query.clone(),
            path: path.clone(),
            summary: non_empty(short(f.text, SUMMARY_LIMIT)),
        },
        ItemKind::Web { query, url, .. } => ItemKind::Web {
            query: query.clone(),
            url: url.clone(),
            summary: non_empty(short(f.text, SUMMARY_LIMIT)),
        },
        ItemKind::SubAgent {
            name,
            prompt,
            model,
            ..
        } => ItemKind::SubAgent {
            name: name.clone(),
            prompt: prompt.clone(),
            model: f.sub_agent_model.clone().or_else(|| model.clone()),
            summary: f
                .sub_agent_summary
                .clone()
                .or_else(|| non_empty(short(f.text, SUMMARY_LIMIT))),
        },
        ItemKind::Tool {
            name,
            server,
            title,
            input,
            ..
        } => ItemKind::Tool {
            name: name.clone(),
            server: server.clone(),
            title: title.clone(),
            input: input.clone(),
            output: Some(capped(f.text, ITEM_TEXT_LIMIT)),
        },
        other => other.clone(),
    }
}

fn non_empty(s: String) -> Option<String> {
    if s.trim().is_empty() {
        None
    } else {
        Some(s)
    }
}

/// Claude Code does not report a command's exit code as a number. A failed command's result
/// text starts `Exit code N`; a successful one is 0; a refused or stopped one has none.
fn exit_code(f: &Finished<'_>) -> Option<i32> {
    if !f.is_error {
        let interrupted = f
            .structured
            .and_then(|r| r.get("interrupted"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        return if interrupted { None } else { Some(0) };
    }
    let rest = f.text.trim_start().strip_prefix("Exit code ")?;
    let digits: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '-')
        .collect();
    digits.parse().ok()
}

/// The real diff from a finished file tool's structured result.
fn finished_changes(f: &Finished<'_>, cwd: &str) -> Option<Vec<FileDiff>> {
    let r = f.structured.filter(|v| v.is_object())?;
    let raw_path = s(r, "filePath").or_else(|| s(f.input, "file_path"))?;
    let path = workspace_path(cwd, raw_path);
    let created = s(r, "type") == Some("create");
    let change = if created {
        ChangeKind::Added
    } else {
        ChangeKind::Modified
    };
    if let Some(hunks) = r
        .get("structuredPatch")
        .filter(|h| h.as_array().map(|a| !a.is_empty()).unwrap_or(false))
    {
        let diff = from_structured_patch(&path, hunks, created)?;
        return Some(vec![file_diff(path, change, diff)]);
    }
    let content = s(r, "content")?;
    let old = if created { None } else { s(r, "originalFile") };
    if !created && old.is_none() {
        return None;
    }
    Some(vec![file_diff(
        path.clone(),
        change,
        unified_diff(&path, old, content),
    )])
}

#[cfg(test)]
mod tests {
    use super::*;

    const CWD: &str = r"C:\work\project";

    #[test]
    fn mcp_names_split_into_server_and_tool() {
        assert_eq!(
            mcp_parts("mcp__github__search_issues"),
            Some(("github".into(), "search_issues".into()))
        );
        assert_eq!(mcp_parts("mcp__x"), None);
        assert_eq!(mcp_parts("Bash"), None);
    }

    #[test]
    fn an_edit_starts_with_a_diff_of_its_strings() {
        let input = json!({"file_path": r"C:\work\project\hello.txt", "old_string": "two", "new_string": "TWO"});
        let kind = start_kind("Edit", &input, CWD).unwrap();
        let ItemKind::FileChange { changes } = kind else {
            panic!()
        };
        assert_eq!(changes[0].path, "hello.txt");
        assert_eq!((changes[0].added, changes[0].removed), (1, 1));
        assert_eq!(changes[0].change, ChangeKind::Modified);
    }

    #[test]
    fn a_failed_command_keeps_its_exit_code() {
        let started = start_kind("Bash", &json!({"command": "false"}), CWD).unwrap();
        let f = Finished {
            input: &json!({}),
            text: "Exit code 1\nboom",
            structured: None,
            is_error: true,
            duration_ms: Some(5),
            sub_agent_summary: None,
            sub_agent_model: None,
        };
        let ItemKind::Command {
            exit_code, output, ..
        } = finish_kind(&started, &f, CWD)
        else {
            panic!()
        };
        assert_eq!(exit_code, Some(1));
        assert!(output.contains("boom"));
    }

    #[test]
    fn todo_statuses_map() {
        let e = todo_entries(&json!({"todos": [
            {"content": "a", "status": "pending", "activeForm": "A-ing"},
            {"content": "b", "status": "in_progress"},
            {"content": "c", "status": "completed"}]}));
        assert_eq!(
            e.iter().map(|t| t.status).collect::<Vec<_>>(),
            vec![
                TodoStatus::Pending,
                TodoStatus::InProgress,
                TodoStatus::Done
            ]
        );
    }

    #[test]
    fn a_write_over_an_existing_file_is_a_modification() {
        let input = json!({"file_path": "/p/a.txt", "content": "new\n"});
        let c = write_changes(&input, "/p", Some("old\n"));
        assert_eq!(c[0].change, ChangeKind::Modified);
        assert_eq!((c[0].added, c[0].removed), (1, 1));
        let c = write_changes(&input, "/p", None);
        assert_eq!(c[0].change, ChangeKind::Added);
    }
}
