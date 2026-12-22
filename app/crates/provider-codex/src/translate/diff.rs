//! A per-file unified diff, with counts, from what a Codex `fileChange` item carries.
//!
//! The item's `changes` are `{path, kind, diff}` (app-server-protocol `v2/item.rs`,
//! `FileUpdateChange`). What `diff` holds depends on the kind (`item_builders.rs`,
//! `format_file_change_diff`):
//!
//! * `add`: the new file's whole content;
//! * `delete`: the removed file's whole content;
//! * `update`: unified-diff hunks with no `---`/`+++` header (apply-patch `file_update.rs`,
//!   `unified_diff_from_chunks`), followed by `"\n\nMoved to: <path>"` when the file was
//!   also renamed (`kind.move_path` set).
//!
//! The patch made here is a full unified diff of one file, as the rest of the app expects.

use std::path::Path;

use pp_protocol::common::{ChangeKind, FileDiff};
use serde_json::Value;

/// A patch longer than this is not kept (the counts still are): 1 MB.
pub const MAX_PATCH_BYTES: usize = 1024 * 1024;

/// One entry of a `fileChange` item's `changes`, as a [`FileDiff`]. Paths inside `cwd` become
/// relative with forward slashes; others are kept as they came.
pub fn file_diff(change: &Value, cwd: &Path) -> FileDiff {
    let raw_path = change.get("path").and_then(Value::as_str).unwrap_or("");
    let path = display_path(raw_path, cwd);
    let text = change.get("diff").and_then(Value::as_str).unwrap_or("");
    let kind = change.get("kind");
    // `kind` is `{"type": "add"}`; accept a bare string too.
    let kind_name = kind
        .and_then(|k| k.get("type").or(Some(k)))
        .and_then(Value::as_str)
        .unwrap_or("update");
    let move_path = kind
        .and_then(|k| k.get("move_path").or_else(|| k.get("movePath")))
        .and_then(Value::as_str)
        .filter(|p| !p.is_empty())
        .map(|p| display_path(p, cwd));

    match kind_name {
        "add" => whole_file(&path, text, true),
        "delete" => whole_file(&path, text, false),
        _ => update(&path, text, move_path),
    }
}

/// `path` relative to `cwd` with forward slashes when it lies inside it; otherwise as given.
pub fn display_path(path: &str, cwd: &Path) -> String {
    let p = Path::new(path);
    if p.is_absolute() {
        if let Ok(rel) = p.strip_prefix(cwd) {
            let parts: Vec<String> = rel
                .components()
                .map(|c| c.as_os_str().to_string_lossy().into_owned())
                .collect();
            if !parts.is_empty() {
                return parts.join("/");
            }
        }
        return path.to_owned();
    }
    path.replace('\\', "/")
}

/// A file added (`added`) or deleted (`!added`) whole.
fn whole_file(path: &str, content: &str, added: bool) -> FileDiff {
    let lines: Vec<&str> = content.split_inclusive('\n').collect();
    let n = lines.len();
    let mut patch = if added {
        format!("--- /dev/null\n+++ b/{path}\n")
    } else {
        format!("--- a/{path}\n+++ /dev/null\n")
    };
    if n > 0 {
        if added {
            patch.push_str(&format!("@@ -0,0 +1,{n} @@\n"));
        } else {
            patch.push_str(&format!("@@ -1,{n} +0,0 @@\n"));
        }
        let mark = if added { '+' } else { '-' };
        for line in &lines {
            patch.push(mark);
            patch.push_str(line);
            if !line.ends_with('\n') {
                patch.push_str("\n\\ No newline at end of file\n");
            }
        }
    }
    let count = u32::try_from(n).unwrap_or(u32::MAX);
    FileDiff {
        path: path.to_owned(),
        old_path: None,
        change: if added {
            ChangeKind::Added
        } else {
            ChangeKind::Deleted
        },
        added: if added { count } else { 0 },
        removed: if added { 0 } else { count },
        binary: false,
        patch: keep(patch),
    }
}

fn update(path: &str, text: &str, move_path: Option<String>) -> FileDiff {
    let mut hunks = text;
    // The rename note the app-server appends after the hunks.
    if let Some(at) = hunks.rfind("\n\nMoved to: ") {
        hunks = &hunks[..at];
    }
    let (new_path, old_path, change) = match &move_path {
        Some(to) if to != path => (to.clone(), Some(path.to_owned()), ChangeKind::Renamed),
        _ => (path.to_owned(), None, ChangeKind::Modified),
    };

    let mut added = 0u32;
    let mut removed = 0u32;
    let mut in_hunk = false;
    for line in hunks.lines() {
        if line.starts_with("@@") {
            in_hunk = true;
            continue;
        }
        if !in_hunk {
            continue;
        }
        if line.starts_with('+') {
            added = added.saturating_add(1);
        } else if line.starts_with('-') {
            removed = removed.saturating_add(1);
        }
    }

    let has_header = hunks.starts_with("--- ") || hunks.starts_with("diff ");
    let mut patch = String::with_capacity(hunks.len() + 64);
    if !has_header {
        patch.push_str(&format!("--- a/{path}\n+++ b/{new_path}\n"));
    }
    patch.push_str(hunks);
    if !patch.ends_with('\n') {
        patch.push('\n');
    }
    FileDiff {
        path: new_path,
        old_path,
        change,
        added,
        removed,
        binary: false,
        patch: keep(patch),
    }
}

fn keep(patch: String) -> Option<String> {
    (patch.len() <= MAX_PATCH_BYTES).then_some(patch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn cwd() -> std::path::PathBuf {
        if cfg!(windows) {
            std::path::PathBuf::from(r"C:\work\proj")
        } else {
            std::path::PathBuf::from("/work/proj")
        }
    }

    fn abs(rel: &str) -> String {
        cwd().join(rel).to_string_lossy().into_owned()
    }

    #[test]
    fn an_update_gets_a_header_and_counts() {
        // The hunk text is the apply-patch test's expected output (file_update_tests.rs).
        let d = file_diff(
            &json!({"path": abs("src/a.txt"), "kind": {"type": "update", "move_path": null},
                    "diff": "@@ -1,4 +1,4 @@\n foo\n-bar\n+BAR\n baz\n-qux\n+QUX\n"}),
            &cwd(),
        );
        assert_eq!(d.path, "src/a.txt");
        assert_eq!(d.change, ChangeKind::Modified);
        assert_eq!((d.added, d.removed), (2, 2));
        assert_eq!(
            d.patch.as_deref(),
            Some("--- a/src/a.txt\n+++ b/src/a.txt\n@@ -1,4 +1,4 @@\n foo\n-bar\n+BAR\n baz\n-qux\n+QUX\n")
        );
    }

    #[test]
    fn an_added_file_is_all_plus_lines() {
        let d = file_diff(
            &json!({"path": abs("new.md"), "kind": {"type": "add"}, "diff": "# Title\nbody\n"}),
            &cwd(),
        );
        assert_eq!(d.change, ChangeKind::Added);
        assert_eq!((d.added, d.removed), (2, 0));
        assert_eq!(
            d.patch.as_deref(),
            Some("--- /dev/null\n+++ b/new.md\n@@ -0,0 +1,2 @@\n+# Title\n+body\n")
        );
    }

    #[test]
    fn a_deleted_file_without_a_last_newline_says_so() {
        let d = file_diff(
            &json!({"path": abs("old.txt"), "kind": {"type": "delete"}, "diff": "one\ntwo"}),
            &cwd(),
        );
        assert_eq!(d.change, ChangeKind::Deleted);
        assert_eq!((d.added, d.removed), (0, 2));
        assert_eq!(
            d.patch.as_deref(),
            Some("--- a/old.txt\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-one\n-two\n\\ No newline at end of file\n")
        );
    }

    #[test]
    fn an_empty_new_file_has_no_hunk() {
        let d = file_diff(
            &json!({"path": abs("empty"), "kind": {"type": "add"}, "diff": ""}),
            &cwd(),
        );
        assert_eq!((d.added, d.removed), (0, 0));
        assert_eq!(d.patch.as_deref(), Some("--- /dev/null\n+++ b/empty\n"));
    }

    #[test]
    fn a_move_is_a_rename_and_the_note_is_dropped() {
        let to = abs("lib/b.rs");
        let d = file_diff(
            &json!({"path": abs("a.rs"), "kind": {"type": "update", "move_path": to},
                    "diff": format!("@@ -1 +1 @@\n-x\n+y\n\n\nMoved to: {to}")}),
            &cwd(),
        );
        assert_eq!(d.change, ChangeKind::Renamed);
        assert_eq!(d.path, "lib/b.rs");
        assert_eq!(d.old_path.as_deref(), Some("a.rs"));
        assert_eq!((d.added, d.removed), (1, 1));
        assert_eq!(
            d.patch.as_deref(),
            Some("--- a/a.rs\n+++ b/lib/b.rs\n@@ -1 +1 @@\n-x\n+y\n")
        );
    }

    #[test]
    fn a_diff_that_already_has_a_header_is_not_given_another() {
        let d = file_diff(
            &json!({"path": "x.txt", "kind": {"type": "update"},
                    "diff": "--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b\n"}),
            &cwd(),
        );
        assert_eq!((d.added, d.removed), (1, 1));
        assert_eq!(
            d.patch.as_deref(),
            Some("--- a/x.txt\n+++ b/x.txt\n@@ -1 +1 @@\n-a\n+b\n")
        );
    }

    #[test]
    fn paths_outside_the_workspace_stay_whole() {
        let outside = if cfg!(windows) {
            r"D:\elsewhere\f.txt"
        } else {
            "/elsewhere/f.txt"
        };
        assert_eq!(display_path(outside, &cwd()), outside);
        assert_eq!(display_path(r"src\x.rs", &cwd()), "src/x.rs");
    }

    #[test]
    fn a_huge_patch_is_not_kept_but_counted() {
        let body = "line\n".repeat(MAX_PATCH_BYTES / 4);
        let d = file_diff(
            &json!({"path": abs("big"), "kind": {"type": "add"}, "diff": body}),
            &cwd(),
        );
        assert!(d.patch.is_none());
        assert_eq!(d.added as usize, MAX_PATCH_BYTES / 4);
    }

    #[test]
    fn unexpected_input_does_not_panic() {
        let d = file_diff(&json!({}), &cwd());
        assert_eq!(d.change, ChangeKind::Modified);
        let d = file_diff(&json!({"path": 3, "kind": "add", "diff": null}), &cwd());
        assert_eq!(d.change, ChangeKind::Added);
    }
}
