//! Unified diffs for the files Claude Code changes, so the timeline shows a real patch with
//! real counts.
//!
//! Two sources: the tool's own input (`old_string`/`new_string` of an `Edit`, the `content` of
//! a `Write`), compared line by line here, and the `structuredPatch` Claude Code puts in a
//! finished `Edit`'s result, which has the file's real line numbers.

use serde_json::Value;

/// A unified diff of one file, and how many lines it adds and removes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diff {
    pub patch: String,
    pub added: u32,
    pub removed: u32,
}

const CONTEXT: usize = 3;
/// Above this many cells (old lines times new lines) the texts are not compared line by line:
/// the whole old text is shown removed and the whole new text added.
const MAX_CELLS: usize = 4_000_000;
/// A patch longer than this is not kept (the counts still are).
pub const MAX_PATCH_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Same,
    Del,
    Add,
}

/// The diff from `old` to `new` of the file `path` (relative, forward slashes). `old` is `None`
/// for a file that did not exist.
pub fn unified_diff(path: &str, old: Option<&str>, new: &str) -> Diff {
    let old_lines = lines_of(old.unwrap_or(""));
    let new_lines = lines_of(new);
    let ops = diff_ops(&old_lines, &new_lines);

    let added = ops.iter().filter(|o| **o == Op::Add).count() as u32;
    let removed = ops.iter().filter(|o| **o == Op::Del).count() as u32;

    let mut patch = header(path, old.is_some());

    let mut old_before = Vec::with_capacity(ops.len());
    let mut new_before = Vec::with_capacity(ops.len());
    let (mut o, mut n) = (0usize, 0usize);
    for op in &ops {
        old_before.push(o);
        new_before.push(n);
        match op {
            Op::Same => {
                o += 1;
                n += 1;
            }
            Op::Del => o += 1,
            Op::Add => n += 1,
        }
    }

    let changes: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter(|(_, op)| **op != Op::Same)
        .map(|(i, _)| i)
        .collect();

    let mut i = 0;
    while i < changes.len() {
        let first = changes[i];
        let mut last = first;
        i += 1;
        while i < changes.len() && changes[i] - last <= 2 * CONTEXT + 1 {
            last = changes[i];
            i += 1;
        }
        let from = first.saturating_sub(CONTEXT);
        let to = (last + 1 + CONTEXT).min(ops.len());

        let old_count = ops[from..to].iter().filter(|o| **o != Op::Add).count();
        let new_count = ops[from..to].iter().filter(|o| **o != Op::Del).count();
        let old_start = old_before[from] + usize::from(old_count != 0);
        let new_start = new_before[from] + usize::from(new_count != 0);
        patch.push_str(&format!(
            "@@ -{old_start},{old_count} +{new_start},{new_count} @@\n"
        ));
        for k in from..to {
            let (mark, line) = match ops[k] {
                Op::Same => (' ', new_lines[new_before[k]]),
                Op::Del => ('-', old_lines[old_before[k]]),
                Op::Add => ('+', new_lines[new_before[k]]),
            };
            patch.push(mark);
            patch.push_str(line);
            if !line.ends_with('\n') {
                patch.push_str("\n\\ No newline at end of file\n");
            }
        }
    }

    Diff {
        patch: cap_patch(patch),
        added,
        removed,
    }
}

/// The diff Claude Code reported for a finished edit: `structuredPatch` is a list of hunks
/// `{oldStart, oldLines, newStart, newLines, lines: [" ctx", "-old", "+new"]}`. `None` when it
/// is not that shape.
pub fn from_structured_patch(path: &str, hunks: &Value, new_file: bool) -> Option<Diff> {
    let hunks = hunks.as_array()?;
    let mut patch = header(path, !new_file);
    let (mut added, mut removed) = (0u32, 0u32);
    for h in hunks {
        let num = |k: &str| h.get(k).and_then(Value::as_u64);
        let (os, ol, ns, nl) = (
            num("oldStart")?,
            num("oldLines")?,
            num("newStart")?,
            num("newLines")?,
        );
        patch.push_str(&format!("@@ -{os},{ol} +{ns},{nl} @@\n"));
        for line in h.get("lines")?.as_array()? {
            let line = line.as_str()?;
            match line.chars().next() {
                Some('+') => added += 1,
                Some('-') => removed += 1,
                _ => {}
            }
            patch.push_str(line);
            patch.push('\n');
        }
    }
    Some(Diff {
        patch: cap_patch(patch),
        added,
        removed,
    })
}

fn header(path: &str, existed: bool) -> String {
    let mut h = String::new();
    if existed {
        h.push_str(&format!("--- a/{path}\n"));
    } else {
        h.push_str("--- /dev/null\n");
    }
    h.push_str(&format!("+++ b/{path}\n"));
    h
}

/// A patch over the limit is cut at a line end with a note, so the view stays responsive.
fn cap_patch(mut patch: String) -> String {
    if patch.len() <= MAX_PATCH_BYTES {
        return patch;
    }
    let mut cut = MAX_PATCH_BYTES;
    while !patch.is_char_boundary(cut) {
        cut -= 1;
    }
    let cut = patch[..cut].rfind('\n').map(|i| i + 1).unwrap_or(cut);
    patch.truncate(cut);
    patch.push_str("\\ The rest of this diff was cut: it is over 1 MB.\n");
    patch
}

fn lines_of(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// The edit script, by the longest common subsequence of whole lines.
fn diff_ops(old: &[&str], new: &[&str]) -> Vec<Op> {
    let mut head = 0;
    while head < old.len() && head < new.len() && old[head] == new[head] {
        head += 1;
    }
    let mut tail = 0;
    while tail < old.len() - head
        && tail < new.len() - head
        && old[old.len() - 1 - tail] == new[new.len() - 1 - tail]
    {
        tail += 1;
    }
    let old_mid = &old[head..old.len() - tail];
    let new_mid = &new[head..new.len() - tail];

    let mut ops = vec![Op::Same; head];
    ops.extend(middle_ops(old_mid, new_mid));
    ops.extend(std::iter::repeat_n(Op::Same, tail));
    ops
}

fn middle_ops(old: &[&str], new: &[&str]) -> Vec<Op> {
    let (n, m) = (old.len(), new.len());
    if n == 0 || m == 0 || n.saturating_mul(m) > MAX_CELLS {
        let mut ops = vec![Op::Del; n];
        ops.extend(std::iter::repeat_n(Op::Add, m));
        return ops;
    }
    let width = m + 1;
    let mut lcs = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            lcs[i * width + j] = if old[i] == new[j] {
                lcs[(i + 1) * width + j + 1] + 1
            } else {
                lcs[(i + 1) * width + j].max(lcs[i * width + j + 1])
            };
        }
    }
    let mut ops = Vec::with_capacity(n + m);
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if old[i] == new[j] {
            ops.push(Op::Same);
            i += 1;
            j += 1;
        } else if lcs[(i + 1) * width + j] >= lcs[i * width + j + 1] {
            ops.push(Op::Del);
            i += 1;
        } else {
            ops.push(Op::Add);
            j += 1;
        }
    }
    ops.extend(std::iter::repeat_n(Op::Del, n - i));
    ops.extend(std::iter::repeat_n(Op::Add, m - j));
    ops
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// Apply a patch made by `unified_diff` to `old`, the way `git apply` would.
    fn apply(old: &str, patch: &str) -> String {
        let old_lines = lines_of(old);
        let mut out = String::new();
        let mut pos = 0usize;
        let mut lines = patch.lines().peekable();
        while let Some(l) = lines.next() {
            if l.starts_with("---") || l.starts_with("+++") {
                continue;
            }
            if let Some(rest) = l.strip_prefix("@@ -") {
                let start: usize = rest.split([',', ' ']).next().unwrap().parse().unwrap();
                let count: usize = rest
                    .split(' ')
                    .next()
                    .unwrap()
                    .split(',')
                    .nth(1)
                    .unwrap()
                    .parse()
                    .unwrap();
                let begin = if count == 0 { start } else { start - 1 };
                while pos < begin {
                    out.push_str(old_lines[pos]);
                    pos += 1;
                }
                continue;
            }
            if l.starts_with('\\') {
                continue;
            }
            let no_newline = lines.peek().is_some_and(|n| n.starts_with('\\'));
            let body = &l[1..];
            match &l[..1] {
                " " | "+" => {
                    out.push_str(body);
                    if !no_newline {
                        out.push('\n');
                    }
                    if &l[..1] == " " {
                        pos += 1;
                    }
                }
                "-" => pos += 1,
                other => panic!("bad patch line {other:?}"),
            }
        }
        while pos < old_lines.len() {
            out.push_str(old_lines[pos]);
            pos += 1;
        }
        out
    }

    fn check(old: Option<&str>, new: &str) -> Diff {
        let d = unified_diff("src/b.txt", old, new);
        assert_eq!(
            apply(old.unwrap_or(""), &d.patch),
            new,
            "patch:\n{}",
            d.patch
        );
        d
    }

    #[test]
    fn a_new_file_is_all_additions() {
        let d = check(None, "one\ntwo\n");
        assert_eq!((d.added, d.removed), (2, 0));
        assert!(d
            .patch
            .starts_with("--- /dev/null\n+++ b/src/b.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n"));
    }

    #[test]
    fn a_changed_line_is_one_removal_and_one_addition() {
        let d = check(Some("a\nb\nc\n"), "a\nB\nc\n");
        assert_eq!((d.added, d.removed), (1, 1));
        assert!(d.patch.contains("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"));
    }

    #[test]
    fn far_apart_changes_make_separate_hunks() {
        let old: String = (1..=30).map(|n| format!("line {n}\n")).collect();
        let new = old
            .replace("line 2\n", "two\n")
            .replace("line 28\n", "twenty-eight\n");
        let d = check(Some(&old), &new);
        assert_eq!((d.added, d.removed), (2, 2));
        assert_eq!(d.patch.matches("@@ ").count(), 2);
    }

    #[test]
    fn a_missing_final_newline_is_marked() {
        let d = check(Some("a\nb"), "a\nb\nc\n");
        assert_eq!((d.added, d.removed), (2, 1));
        assert!(d.patch.contains("\\ No newline at end of file"));
    }

    #[test]
    fn emptying_a_file_and_identical_text() {
        let d = check(Some("a\nb\n"), "");
        assert_eq!((d.added, d.removed), (0, 2));
        let d = check(Some("a\n"), "a\n");
        assert_eq!((d.added, d.removed), (0, 0));
        assert!(!d.patch.contains("@@"));
    }

    #[test]
    fn the_structured_patch_claude_code_reports_becomes_a_unified_diff() {
        // As recorded from Claude Code 2.1.332 after `Edit` of hello.txt, two -> TWO.
        let hunks = json!([{"oldStart": 1, "oldLines": 3, "newStart": 1, "newLines": 3,
                            "lines": [" one", "-two", "+TWO", " three"]}]);
        let d = from_structured_patch("hello.txt", &hunks, false).unwrap();
        assert_eq!((d.added, d.removed), (1, 1));
        assert_eq!(
            d.patch,
            "--- a/hello.txt\n+++ b/hello.txt\n@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n"
        );
        assert_eq!(apply("one\ntwo\nthree\n", &d.patch), "one\nTWO\nthree\n");
        assert!(from_structured_patch("x", &json!({"not": "a list"}), false).is_none());
        assert!(from_structured_patch("x", &json!([{"oldStart": 1}]), false).is_none());
    }

    #[test]
    fn a_huge_patch_is_cut_with_a_note() {
        let new: String = (0..200_000).map(|n| format!("line number {n}\n")).collect();
        let d = unified_diff("big.txt", None, &new);
        assert_eq!(d.added, 200_000);
        assert!(d.patch.len() <= MAX_PATCH_BYTES + 100);
        assert!(d.patch.ends_with("over 1 MB.\n"));
    }
}
