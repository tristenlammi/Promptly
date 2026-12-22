//! Unified diffs from the old and new text an agent reports for a file edit (ACP's `diff`
//! tool call content), with counts of added and removed lines. A best-effort preview: the
//! engine's saved points are what the person reviews.

/// A unified diff of one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diff {
    pub patch: String,
    pub added: u32,
    pub removed: u32,
}

/// Lines of context around each change.
const CONTEXT: usize = 3;
/// Above this many cells (old lines times new lines) the texts are not compared line by
/// line: the whole old text is shown removed and the whole new text added.
const MAX_CELLS: usize = 4_000_000;
/// A patch longer than this is cut, with a last line saying so.
pub const MAX_PATCH_BYTES: usize = 512 * 1024;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Op {
    Same,
    Del,
    Add,
}

/// The diff from `old` (`None`: the file did not exist) to `new`, for the file `path`
/// (relative, forward slashes).
pub fn unified_diff(path: &str, old: Option<&str>, new: &str) -> Diff {
    let a = lines_of(old.unwrap_or(""));
    let b = lines_of(new);
    let ops = diff_ops(&a, &b);
    let added = ops.iter().filter(|o| **o == Op::Add).count() as u32;
    let removed = ops.iter().filter(|o| **o == Op::Del).count() as u32;

    let mut patch = String::new();
    match old {
        Some(_) => patch.push_str(&format!("--- a/{path}\n")),
        None => patch.push_str("--- /dev/null\n"),
    }
    patch.push_str(&format!("+++ b/{path}\n"));

    // Lines of the old and the new text before each op.
    let mut before_a = Vec::with_capacity(ops.len());
    let mut before_b = Vec::with_capacity(ops.len());
    let (mut i, mut j) = (0usize, 0usize);
    for op in &ops {
        before_a.push(i);
        before_b.push(j);
        match op {
            Op::Same => {
                i += 1;
                j += 1;
            }
            Op::Del => i += 1,
            Op::Add => j += 1,
        }
    }

    let changes: Vec<usize> = (0..ops.len()).filter(|k| ops[*k] != Op::Same).collect();
    let mut c = 0;
    while c < changes.len() {
        let first = changes[c];
        let mut last = first;
        c += 1;
        while c < changes.len() && changes[c] - last <= 2 * CONTEXT + 1 {
            last = changes[c];
            c += 1;
        }
        let from = first.saturating_sub(CONTEXT);
        let to = (last + 1 + CONTEXT).min(ops.len());
        let a_count = ops[from..to].iter().filter(|o| **o != Op::Add).count();
        let b_count = ops[from..to].iter().filter(|o| **o != Op::Del).count();
        let a_start = if a_count == 0 {
            before_a[from]
        } else {
            before_a[from] + 1
        };
        let b_start = if b_count == 0 {
            before_b[from]
        } else {
            before_b[from] + 1
        };
        patch.push_str(&format!(
            "@@ -{a_start},{a_count} +{b_start},{b_count} @@\n"
        ));
        for k in from..to {
            let (sign, line) = match ops[k] {
                Op::Same => (' ', a[before_a[k]]),
                Op::Del => ('-', a[before_a[k]]),
                Op::Add => ('+', b[before_b[k]]),
            };
            patch.push(sign);
            patch.push_str(line.trim_end_matches(['\n', '\r']));
            patch.push('\n');
            if !line.ends_with('\n') {
                patch.push_str("\\ No newline at end of file\n");
            }
            if patch.len() > MAX_PATCH_BYTES {
                cut(&mut patch);
                return Diff {
                    patch,
                    added,
                    removed,
                };
            }
        }
    }
    Diff {
        patch,
        added,
        removed,
    }
}

fn cut(patch: &mut String) {
    let mut end = MAX_PATCH_BYTES.min(patch.len());
    while !patch.is_char_boundary(end) {
        end -= 1;
    }
    patch.truncate(end);
    if !patch.ends_with('\n') {
        patch.push('\n');
    }
    patch.push_str("\\ (the rest of this change is too long to show)\n");
}

/// Lines with their endings, so "no newline at the end" can be told apart.
fn lines_of(text: &str) -> Vec<&str> {
    text.split_inclusive('\n').collect()
}

fn diff_ops(a: &[&str], b: &[&str]) -> Vec<Op> {
    // Common start and end are kept out of the table.
    let mut start = 0;
    while start < a.len() && start < b.len() && same(a[start], b[start]) {
        start += 1;
    }
    let mut end = 0;
    while end < a.len() - start
        && end < b.len() - start
        && same(a[a.len() - 1 - end], b[b.len() - 1 - end])
    {
        end += 1;
    }
    let ma = &a[start..a.len() - end];
    let mb = &b[start..b.len() - end];

    let mut ops = vec![Op::Same; start];
    if ma.len().saturating_mul(mb.len()) > MAX_CELLS {
        ops.extend(std::iter::repeat_n(Op::Del, ma.len()));
        ops.extend(std::iter::repeat_n(Op::Add, mb.len()));
    } else {
        ops.extend(lcs_ops(ma, mb));
    }
    ops.extend(std::iter::repeat_n(Op::Same, end));
    ops
}

/// Two lines are the same if their text is, whatever their line ending.
fn same(x: &str, y: &str) -> bool {
    x == y
        || x.trim_end_matches(['\n', '\r']) == y.trim_end_matches(['\n', '\r']) && {
            // A missing final newline is a change worth showing.
            x.ends_with('\n') == y.ends_with('\n')
        }
}

fn lcs_ops(a: &[&str], b: &[&str]) -> Vec<Op> {
    let (n, m) = (a.len(), b.len());
    // table[i][j]: length of the longest common subsequence of a[i..] and b[j..].
    let mut table = vec![0u32; (n + 1) * (m + 1)];
    let at = |i: usize, j: usize| i * (m + 1) + j;
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            table[at(i, j)] = if same(a[i], b[j]) {
                table[at(i + 1, j + 1)] + 1
            } else {
                table[at(i + 1, j)].max(table[at(i, j + 1)])
            };
        }
    }
    let mut ops = Vec::with_capacity(n + m);
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if same(a[i], b[j]) {
            ops.push(Op::Same);
            i += 1;
            j += 1;
        } else if table[at(i + 1, j)] >= table[at(i, j + 1)] {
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

    #[test]
    fn a_new_file_is_all_added() {
        let d = unified_diff("src/new.rs", None, "fn main() {}\nlet x = 1;\n");
        assert_eq!(d.added, 2);
        assert_eq!(d.removed, 0);
        assert_eq!(
            d.patch,
            "--- /dev/null\n+++ b/src/new.rs\n@@ -0,0 +1,2 @@\n+fn main() {}\n+let x = 1;\n"
        );
    }

    #[test]
    fn a_one_line_change_has_context() {
        let old = "a\nb\nc\nd\ne\nf\ng\nh\n";
        let new = "a\nb\nc\nd\nE\nf\ng\nh\n";
        let d = unified_diff("x.txt", Some(old), new);
        assert_eq!((d.added, d.removed), (1, 1));
        assert_eq!(
            d.patch,
            "--- a/x.txt\n+++ b/x.txt\n@@ -2,7 +2,7 @@\n b\n c\n d\n-e\n+E\n f\n g\n h\n"
        );
    }

    #[test]
    fn far_apart_changes_make_two_hunks() {
        let old: String = (1..=30).map(|n| format!("{n}\n")).collect();
        let new: String = (1..=30)
            .map(|n| match n {
                2 => "two\n".to_owned(),
                29 => "twenty-nine\n".to_owned(),
                n => format!("{n}\n"),
            })
            .collect();
        let d = unified_diff("n.txt", Some(&old), &new);
        assert_eq!(d.patch.matches("@@ -").count(), 2, "{}", d.patch);
        assert_eq!((d.added, d.removed), (2, 2));
    }

    #[test]
    fn identical_texts_have_no_hunks() {
        let d = unified_diff("same.txt", Some("x\n"), "x\n");
        assert_eq!((d.added, d.removed), (0, 0));
        assert_eq!(d.patch, "--- a/same.txt\n+++ b/same.txt\n");
    }

    #[test]
    fn a_missing_final_newline_is_shown() {
        let d = unified_diff("f", Some("a\nb"), "a\nb\n");
        assert_eq!((d.added, d.removed), (1, 1));
        assert!(
            d.patch.contains("-b\n\\ No newline at end of file\n+b\n"),
            "{}",
            d.patch
        );
    }

    #[test]
    fn crlf_and_lf_lines_with_the_same_text_are_the_same() {
        let d = unified_diff("w.txt", Some("a\r\nb\r\n"), "a\nb\n");
        assert_eq!((d.added, d.removed), (0, 0));
    }

    #[test]
    fn emptying_a_file_removes_every_line() {
        let d = unified_diff("gone.txt", Some("1\n2\n3\n"), "");
        assert_eq!((d.added, d.removed), (0, 3));
        assert!(d.patch.contains("@@ -1,3 +0,0 @@"), "{}", d.patch);
    }

    #[test]
    fn a_huge_patch_is_cut() {
        let new: String = (0..200_000).map(|n| format!("line {n}\n")).collect();
        let d = unified_diff("big.txt", None, &new);
        assert_eq!(d.added, 200_000);
        assert!(d.patch.len() <= MAX_PATCH_BYTES + 100);
        assert!(d.patch.ends_with("too long to show)\n"));
    }
}
