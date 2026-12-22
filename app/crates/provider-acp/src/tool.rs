//! An ACP tool call as the app's timeline item, and as the request of a permission prompt.
//!
//! The item's kind is chosen once, from the call's `kind` when it is first seen, because an
//! item may not change kind; later updates change what the item holds.

use std::path::Path;

use pp_protocol::common::{ChangeKind, FileDiff};
use pp_protocol::timeline::{ApprovalRequest, ItemKind};
use serde_json::{json, Value};

use crate::diff::unified_diff;
use crate::wire::{ToolCallContent, ToolCallFields, ToolCallLocation, ToolKind, ToolStatus};

/// The most text kept of one tool's output; the rest is dropped with a note.
pub const MAX_OUTPUT_BYTES: usize = 1024 * 1024;
/// The most text kept of a search's or a fetch's summary.
const MAX_SUMMARY_CHARS: usize = 4000;

/// Which timeline kind a tool call becomes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Command,
    FileChange,
    FileRead,
    Search,
    Web,
    Reasoning,
    Tool,
}

impl Category {
    pub fn of(kind: Option<ToolKind>) -> Category {
        match kind {
            Some(ToolKind::Execute) => Category::Command,
            Some(ToolKind::Edit | ToolKind::Delete | ToolKind::Move) => Category::FileChange,
            Some(ToolKind::Read) => Category::FileRead,
            Some(ToolKind::Search) => Category::Search,
            Some(ToolKind::Fetch) => Category::Web,
            Some(ToolKind::Think) => Category::Reasoning,
            _ => Category::Tool,
        }
    }
}

/// Everything known about one tool call, merged from its `tool_call` and every
/// `tool_call_update` (and the permission request that named it).
#[derive(Debug, Clone)]
pub struct ToolCall {
    pub id: String,
    pub kind: Option<ToolKind>,
    pub title: String,
    pub name: Option<String>,
    pub status: ToolStatus,
    pub content: Vec<ToolCallContent>,
    pub locations: Vec<ToolCallLocation>,
    pub raw_input: Value,
    pub raw_output: Option<Value>,
}

impl ToolCall {
    pub fn new(fields: &ToolCallFields) -> ToolCall {
        let mut t = ToolCall {
            id: fields.tool_call_id.clone(),
            kind: None,
            title: String::new(),
            name: None,
            status: ToolStatus::Pending,
            content: Vec::new(),
            locations: Vec::new(),
            raw_input: Value::Null,
            raw_output: None,
        };
        t.merge(fields);
        t
    }

    /// Apply an update: present fields replace, absent ones stay (`content` replaces the
    /// whole list, as the specification says).
    pub fn merge(&mut self, f: &ToolCallFields) {
        if let Some(k) = f.kind {
            if self.kind.is_none() || self.kind == Some(ToolKind::Unknown) {
                self.kind = Some(k);
            }
        }
        if let Some(t) = &f.title {
            self.title = t.clone();
        }
        if let Some(n) = &f.name {
            self.name = Some(n.clone());
        }
        if let Some(s) = f.status {
            if s != ToolStatus::Unknown {
                self.status = s;
            }
        }
        if let Some(c) = &f.content {
            self.content = c.clone();
        }
        if let Some(l) = &f.locations {
            self.locations = l.clone();
        }
        if let Some(i) = f.raw_input.as_ref().filter(|v| !v.is_null()) {
            self.raw_input = i.clone();
        }
        if let Some(o) = f.raw_output.as_ref().filter(|v| !v.is_null()) {
            self.raw_output = Some(o.clone());
        }
    }

    pub fn is_finished(&self) -> bool {
        matches!(self.status, ToolStatus::Completed | ToolStatus::Failed)
    }

    /// The text of the call's regular content blocks, joined.
    pub fn content_text(&self) -> String {
        let mut out = String::new();
        for c in &self.content {
            if let ToolCallContent::Content { content } = c {
                let piece = content.display_text();
                if piece.is_empty() {
                    continue;
                }
                if !out.is_empty() && !out.ends_with('\n') {
                    out.push('\n');
                }
                out.push_str(&piece);
            }
        }
        bound(out, MAX_OUTPUT_BYTES)
    }

    fn input_str(&self, keys: &[&str]) -> Option<String> {
        keys.iter().find_map(|k| match self.raw_input.get(*k) {
            Some(Value::String(s)) if !s.trim().is_empty() => Some(s.clone()),
            Some(Value::Array(items)) if !items.is_empty() => {
                let parts: Vec<&str> = items.iter().filter_map(Value::as_str).collect();
                (!parts.is_empty()).then(|| parts.join(" "))
            }
            _ => None,
        })
    }

    fn display_title(&self) -> String {
        if self.title.trim().is_empty() {
            self.name.clone().unwrap_or_else(|| "Tool".to_owned())
        } else {
            self.title.clone()
        }
    }

    /// The command line of an `execute` call.
    pub fn command(&self) -> String {
        self.input_str(&["command", "cmd", "commandLine", "command_line"])
            .unwrap_or_else(|| self.display_title())
    }

    fn output_and_exit(&self) -> (String, Option<i32>) {
        let mut output = self.content_text();
        let raw = self.raw_output.as_ref();
        if output.is_empty() {
            output = match raw {
                Some(Value::String(s)) => s.clone(),
                Some(v) => ["output", "stdout", "result"]
                    .iter()
                    .find_map(|k| v.get(*k).and_then(Value::as_str))
                    .map(str::to_owned)
                    .unwrap_or_default(),
                None => String::new(),
            };
            output = bound(output, MAX_OUTPUT_BYTES);
        }
        let exit = raw.and_then(|v| {
            ["exit_code", "exitCode", "code"]
                .iter()
                .find_map(|k| v.get(*k).and_then(Value::as_i64))
                .and_then(|c| i32::try_from(c).ok())
        });
        (output, exit)
    }

    /// The call as a timeline item of `category`, with paths made relative to `cwd`.
    pub fn item_kind(&self, category: Category, cwd: &Path) -> ItemKind {
        match category {
            Category::Command => {
                let (output, exit_code) = self.output_and_exit();
                ItemKind::Command {
                    command: self.command(),
                    cwd: self.input_str(&["cwd", "workdir", "directory", "dir_path"]),
                    output,
                    exit_code,
                    duration_ms: None,
                }
            }
            Category::FileChange => ItemKind::FileChange {
                changes: self.file_changes(cwd),
            },
            Category::FileRead => {
                let mut paths: Vec<String> = self
                    .locations
                    .iter()
                    .filter(|l| !l.path.is_empty())
                    .map(|l| relative(&l.path, cwd))
                    .collect();
                if paths.is_empty() {
                    if let Some(p) =
                        self.input_str(&["path", "file_path", "filePath", "absolute_path"])
                    {
                        paths.push(relative(&p, cwd));
                    }
                }
                paths.dedup();
                ItemKind::FileRead { paths }
            }
            Category::Search => ItemKind::Search {
                query: self
                    .input_str(&["pattern", "query", "regex", "glob", "search"])
                    .unwrap_or_else(|| self.display_title()),
                path: self
                    .input_str(&["path", "dir_path", "directory"])
                    .map(|p| relative(&p, cwd)),
                summary: summary(self.content_text()),
            },
            Category::Web => {
                let url = self.input_str(&["url", "uri"]);
                let query = self
                    .input_str(&["query", "prompt"])
                    .or_else(|| url.is_none().then(|| self.display_title()));
                ItemKind::Web {
                    query,
                    url,
                    summary: summary(self.content_text()),
                }
            }
            Category::Reasoning => {
                let text = self.content_text();
                ItemKind::Reasoning {
                    text: if text.is_empty() {
                        self.display_title()
                    } else {
                        text
                    },
                }
            }
            Category::Tool => {
                let output = self.content_text();
                ItemKind::Tool {
                    name: self
                        .name
                        .clone()
                        .filter(|n| !n.is_empty())
                        .unwrap_or_else(|| self.display_title()),
                    server: None,
                    title: (!self.title.trim().is_empty()).then(|| self.title.clone()),
                    input: if self.raw_input.is_null() {
                        json!({})
                    } else {
                        self.raw_input.clone()
                    },
                    output: (!output.is_empty()).then_some(output),
                }
            }
        }
    }

    /// The file changes the call reports: one per `diff` content, else from its locations.
    pub fn file_changes(&self, cwd: &Path) -> Vec<FileDiff> {
        let mut out = Vec::new();
        for c in &self.content {
            if let ToolCallContent::Diff {
                path,
                old_text,
                new_text,
            } = c
            {
                let rel = relative(path, cwd);
                let change = if self.kind == Some(ToolKind::Delete) {
                    ChangeKind::Deleted
                } else if old_text.is_none() {
                    ChangeKind::Added
                } else {
                    ChangeKind::Modified
                };
                let d = unified_diff(&rel, old_text.as_deref(), new_text);
                out.push(FileDiff {
                    path: rel,
                    old_path: None,
                    change,
                    added: d.added,
                    removed: d.removed,
                    binary: false,
                    patch: Some(d.patch),
                });
            }
        }
        if !out.is_empty() {
            return out;
        }
        let paths: Vec<String> = self
            .locations
            .iter()
            .filter(|l| !l.path.is_empty())
            .map(|l| relative(&l.path, cwd))
            .collect();
        let bare = |path: String, change: ChangeKind, old_path: Option<String>| FileDiff {
            path,
            old_path,
            change,
            added: 0,
            removed: 0,
            binary: false,
            patch: None,
        };
        match self.kind {
            Some(ToolKind::Move) => {
                let from = self
                    .input_str(&["from", "source", "old_path", "oldPath"])
                    .map(|p| relative(&p, cwd))
                    .or_else(|| paths.first().cloned());
                let to = self
                    .input_str(&["to", "destination", "new_path", "newPath"])
                    .map(|p| relative(&p, cwd))
                    .or_else(|| paths.get(1).cloned());
                match (from, to) {
                    (Some(f), Some(t)) => vec![bare(t, ChangeKind::Renamed, Some(f))],
                    (Some(p), None) | (None, Some(p)) => vec![bare(p, ChangeKind::Renamed, None)],
                    (None, None) => Vec::new(),
                }
            }
            Some(ToolKind::Delete) => paths
                .into_iter()
                .map(|p| bare(p, ChangeKind::Deleted, None))
                .collect(),
            _ => paths
                .into_iter()
                .map(|p| bare(p, ChangeKind::Modified, None))
                .collect(),
        }
    }

    /// The call as what a permission prompt asks for.
    pub fn approval_request(&self, cwd: &Path) -> ApprovalRequest {
        match (Category::of(self.kind), self.kind) {
            (Category::Command, _) => ApprovalRequest::Command {
                command: self.command(),
                cwd: self.input_str(&["cwd", "workdir", "directory", "dir_path"]),
                reason: None,
            },
            (Category::FileChange, _) => ApprovalRequest::FileChange {
                changes: self.file_changes(cwd),
                reason: (!self.title.trim().is_empty()).then(|| self.title.clone()),
            },
            (_, Some(ToolKind::SwitchMode)) => {
                let text = self.content_text();
                ApprovalRequest::Plan {
                    markdown: if text.is_empty() {
                        self.display_title()
                    } else {
                        text
                    },
                }
            }
            _ => ApprovalRequest::Tool {
                name: self
                    .name
                    .clone()
                    .filter(|n| !n.is_empty())
                    .unwrap_or_else(|| self.display_title()),
                server: None,
                input: if self.raw_input.is_null() {
                    json!({})
                } else {
                    self.raw_input.clone()
                },
                reason: (!self.title.trim().is_empty()).then(|| self.title.clone()),
            },
        }
    }
}

/// `path` relative to `cwd` with forward slashes, when it is inside it; otherwise as given.
pub fn relative(path: &str, cwd: &Path) -> String {
    let p = Path::new(path);
    match p.strip_prefix(cwd) {
        Ok(rel) if !rel.as_os_str().is_empty() => rel
            .components()
            .map(|c| c.as_os_str().to_string_lossy().into_owned())
            .collect::<Vec<_>>()
            .join("/"),
        _ => path.to_owned(),
    }
}

fn summary(text: String) -> Option<String> {
    if text.trim().is_empty() {
        return None;
    }
    if text.chars().count() <= MAX_SUMMARY_CHARS {
        return Some(text);
    }
    let mut cut: String = text.chars().take(MAX_SUMMARY_CHARS).collect();
    cut.push('…');
    Some(cut)
}

/// `text` cut to at most `max` bytes (at a character boundary), with a note when cut.
pub fn bound(mut text: String, max: usize) -> String {
    if text.len() <= max {
        return text;
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text.truncate(end);
    text.push_str("\n[output cut: too long to keep]");
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::path::PathBuf;

    fn cwd() -> PathBuf {
        if cfg!(windows) {
            PathBuf::from(r"C:\work\proj")
        } else {
            PathBuf::from("/work/proj")
        }
    }

    fn abs(rel: &str) -> String {
        cwd().join(rel).to_string_lossy().into_owned()
    }

    fn call(v: Value) -> ToolCall {
        ToolCall::new(&serde_json::from_value(v).unwrap())
    }

    #[test]
    fn an_execute_call_is_a_command_with_its_output() {
        let mut t = call(
            json!({"toolCallId": "t", "title": "Run tests", "kind": "execute",
            "rawInput": {"command": ["cargo", "test"]}}),
        );
        t.merge(
            &serde_json::from_value(json!({"toolCallId": "t", "status": "completed",
                "content": [{"type": "content", "content": {"type": "text", "text": "ok"}}],
                "rawOutput": {"exit_code": 0}}))
            .unwrap(),
        );
        match t.item_kind(Category::of(t.kind), &cwd()) {
            ItemKind::Command {
                command,
                output,
                exit_code,
                ..
            } => {
                assert_eq!(command, "cargo test");
                assert_eq!(output, "ok");
                assert_eq!(exit_code, Some(0));
            }
            other => panic!("{other:?}"),
        }
        assert!(t.is_finished());
    }

    #[test]
    fn a_command_without_input_uses_the_title() {
        let t = call(json!({"toolCallId": "t", "title": "ls -la", "kind": "execute"}));
        assert!(
            matches!(t.item_kind(Category::Command, &cwd()), ItemKind::Command { command, .. } if command == "ls -la")
        );
    }

    #[test]
    fn edits_become_diffs_and_new_files_are_added() {
        let t = call(
            json!({"toolCallId": "e", "title": "Edit", "kind": "edit", "content": [
                {"type": "diff", "path": abs("src/a.rs"), "oldText": "a\nb\n", "newText": "a\nB\n"},
                {"type": "diff", "path": abs("new.txt"), "oldText": null, "newText": "hi\n"}
            ]}),
        );
        let changes = t.file_changes(&cwd());
        assert_eq!(changes.len(), 2);
        assert_eq!(changes[0].path, "src/a.rs");
        assert_eq!(changes[0].change, ChangeKind::Modified);
        assert_eq!((changes[0].added, changes[0].removed), (1, 1));
        assert_eq!(changes[1].path, "new.txt");
        assert_eq!(changes[1].change, ChangeKind::Added);
        assert!(changes[1]
            .patch
            .as_deref()
            .unwrap()
            .starts_with("--- /dev/null\n+++ b/new.txt\n"));
    }

    #[test]
    fn moves_and_deletes_without_diffs_use_locations() {
        let t = call(json!({"toolCallId": "m", "title": "Move", "kind": "move",
            "locations": [{"path": abs("a.txt")}, {"path": abs("b.txt")}]}));
        let c = t.file_changes(&cwd());
        assert_eq!(c[0].change, ChangeKind::Renamed);
        assert_eq!(c[0].old_path.as_deref(), Some("a.txt"));
        assert_eq!(c[0].path, "b.txt");
        let d = call(
            json!({"toolCallId": "d", "title": "Delete", "kind": "delete",
            "locations": [{"path": abs("old.log")}]}),
        );
        assert_eq!(d.file_changes(&cwd())[0].change, ChangeKind::Deleted);
    }

    #[test]
    fn read_search_fetch_and_other() {
        let r = call(json!({"toolCallId": "r", "title": "Read", "kind": "read",
            "locations": [{"path": abs("src/main.rs"), "line": 3}]}));
        assert_eq!(
            r.item_kind(Category::FileRead, &cwd()),
            ItemKind::FileRead {
                paths: vec!["src/main.rs".into()]
            }
        );

        let s = call(
            json!({"toolCallId": "s", "title": "Search", "kind": "search",
            "rawInput": {"pattern": "TODO", "path": abs("src")},
            "content": [{"type": "content", "content": {"type": "text", "text": "3 matches"}}]}),
        );
        assert_eq!(
            s.item_kind(Category::Search, &cwd()),
            ItemKind::Search {
                query: "TODO".into(),
                path: Some("src".into()),
                summary: Some("3 matches".into())
            }
        );

        let f = call(json!({"toolCallId": "f", "title": "Fetch", "kind": "fetch",
            "rawInput": {"url": "https://example.com"}}));
        assert_eq!(
            f.item_kind(Category::Web, &cwd()),
            ItemKind::Web {
                query: None,
                url: Some("https://example.com".into()),
                summary: None
            }
        );

        let o = call(
            json!({"toolCallId": "o", "title": "Ask the docs", "name": "docs_lookup",
            "rawInput": {"q": 1}}),
        );
        assert_eq!(Category::of(o.kind), Category::Tool);
        match o.item_kind(Category::Tool, &cwd()) {
            ItemKind::Tool {
                name,
                title,
                input,
                output,
                ..
            } => {
                assert_eq!(name, "docs_lookup");
                assert_eq!(title.as_deref(), Some("Ask the docs"));
                assert_eq!(input, json!({"q": 1}));
                assert_eq!(output, None);
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn approval_requests_follow_the_kind() {
        let cmd = call(
            json!({"toolCallId": "c", "title": "Run", "kind": "execute", "rawInput": {"command": "rm -rf build"}}),
        );
        assert_eq!(
            cmd.approval_request(&cwd()),
            ApprovalRequest::Command {
                command: "rm -rf build".into(),
                cwd: None,
                reason: None
            }
        );
        let plan = call(
            json!({"toolCallId": "p", "title": "Ready", "kind": "switch_mode",
            "content": [{"type": "content", "content": {"type": "text", "text": "## Plan"}}]}),
        );
        assert_eq!(
            plan.approval_request(&cwd()),
            ApprovalRequest::Plan {
                markdown: "## Plan".into()
            }
        );
        let other = call(json!({"toolCallId": "x", "title": "Use MCP"}));
        assert!(matches!(
            other.approval_request(&cwd()),
            ApprovalRequest::Tool { .. }
        ));
    }

    #[test]
    fn paths_outside_the_folder_stay_as_they_are() {
        let outside = if cfg!(windows) {
            r"D:\elsewhere\x.txt"
        } else {
            "/elsewhere/x.txt"
        };
        assert_eq!(relative(outside, &cwd()), outside);
        assert_eq!(relative(&abs("a/b.txt"), &cwd()), "a/b.txt");
    }

    #[test]
    fn long_output_is_bounded() {
        let s = bound("é".repeat(10), 5);
        assert!(s.starts_with("éé"));
        assert!(s.ends_with("too long to keep]"));
    }
}
