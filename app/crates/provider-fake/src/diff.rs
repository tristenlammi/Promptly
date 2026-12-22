//! Unified diffs for the files the fake agent writes, so a saved point or a diff view has a
//! real patch to show.

/// A unified diff of one file, and how many lines it adds and removes.
pub(crate) struct Diff {
    pub patch: String,
    pub added: u32,
    pub removed: u32,
}

const CONTEXT: usize = 3;
/// Above this many cells (old lines times new lines) the files are not compared line by
/// line: the whole old text is shown removed and the whole new text added.
const MAX_CELLS: usize = 4_000_000;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Op {
    Same,
    Del,
    Add,
}

/// `old` is `None` for a file that did not exist.
pub(crate) fn unified_diff(path: &str, old: Option<&str>, new: &str) -> Diff {
    let old_lines = lines_of(old.unwrap_or(""));
    let new_lines = lines_of(new);
    let ops = diff_ops(&old_lines, &new_lines);

    let added = ops.iter().filter(|o| **o == Op::Add).count() as u32;
    let removed = ops.iter().filter(|o| **o == Op::Del).count() as u32;

    let mut patch = String::new();
    match old {
        Some(_) => patch.push_str(&format!("--- a/{path}\n")),
        None => patch.push_str("--- /dev/null\n"),
    }
    patch.push_str(&format!("+++ b/{path}\n"));

    // Where each op sits in the old and the new file (lines before it).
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
        let old_start = if old_count == 0 {
            old_before[from]
        } else {
            old_before[from] + 1
        };
        let new_start = if new_count == 0 {
            new_before[from]
        } else {
            new_before[from] + 1
        };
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
        patch,
        added,
        removed,
    }
}

fn lines_of(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

/// The edit script, by the longest common subsequence of whole lines.
fn diff_ops(old: &[&str], new: &[&str]) -> Vec<Op> {
    // Lines both files share at the start and end need no comparing.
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
    // lcs[i][j]: length of the common subsequence of old[i..] and new[j..].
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
                " " => {
                    out.push_str(body);
                    if !no_newline {
                        out.push('\n');
                    }
                    pos += 1;
                }
                "-" => pos += 1,
                "+" => {
                    out.push_str(body);
                    if !no_newline {
                        out.push('\n');
                    }
                }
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
        let d = unified_diff("a/b.txt", old, new);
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
            .starts_with("--- /dev/null\n+++ b/a/b.txt\n@@ -0,0 +1,2 @@\n+one\n+two\n"));
    }

    #[test]
    fn a_changed_line_is_one_removal_and_one_addition() {
        let d = check(Some("a\nb\nc\n"), "a\nB\nc\n");
        assert_eq!((d.added, d.removed), (1, 1));
        assert!(
            d.patch.contains("@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n"),
            "{}",
            d.patch
        );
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
    fn close_changes_share_a_hunk() {
        let old: String = (1..=12).map(|n| format!("line {n}\n")).collect();
        let new = old
            .replace("line 4\n", "four\n")
            .replace("line 8\n", "eight\n");
        let d = check(Some(&old), &new);
        assert_eq!(d.patch.matches("@@ ").count(), 1);
    }

    #[test]
    fn appending_a_line() {
        let d = check(Some("a\nb\n"), "a\nb\nc\n");
        assert_eq!((d.added, d.removed), (1, 0));
    }

    #[test]
    fn a_missing_final_newline_is_marked() {
        let d = check(Some("a\nb"), "a\nb\nc\n");
        assert_eq!((d.added, d.removed), (2, 1));
        assert!(d.patch.contains("\\ No newline at end of file"));
        check(Some("a\n"), "a\nb");
    }

    #[test]
    fn identical_text_has_no_hunks() {
        let d = check(Some("a\nb\n"), "a\nb\n");
        assert_eq!((d.added, d.removed), (0, 0));
        assert!(!d.patch.contains("@@"));
    }

    #[test]
    fn emptying_a_file() {
        let d = check(Some("a\nb\n"), "");
        assert_eq!((d.added, d.removed), (0, 2));
    }
}
