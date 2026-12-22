//! Reading git's machine-readable formats. Pure functions: bytes in, shapes out.

use pp_protocol::api::git::{GitFile, GitPullRequest};
use pp_protocol::ChangeKind;

/// The most files one status lists; a folder with more is shown cut at this many.
pub const MAX_FILES: usize = 5000;

#[derive(Debug, Default, PartialEq)]
pub struct ParsedStatus {
    pub branch: Option<String>,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<GitFile>,
    /// More files than [`MAX_FILES`] were left out.
    pub cut: bool,
}

fn kind_of(c: char) -> Option<ChangeKind> {
    match c {
        'M' | 'T' => Some(ChangeKind::Modified),
        'A' | 'C' => Some(ChangeKind::Added),
        'D' => Some(ChangeKind::Deleted),
        'R' => Some(ChangeKind::Renamed),
        _ => None,
    }
}

/// `path` as seen from the folder `prefix` (a repository-relative folder ending in `/`, or
/// empty). `None` when the path is outside it.
fn within(path: &str, prefix: &str) -> Option<String> {
    if prefix.is_empty() {
        return Some(path.to_owned());
    }
    path.strip_prefix(prefix).map(str::to_owned)
}

fn file(path: String) -> GitFile {
    GitFile {
        path,
        old_path: None,
        staged: None,
        unstaged: None,
        untracked: false,
        conflicted: false,
        added: 0,
        removed: 0,
    }
}

/// `git status --porcelain=v2 -z --branch` output.
pub fn parse_status(raw: &[u8], prefix: &str) -> ParsedStatus {
    let text = String::from_utf8_lossy(raw);
    let mut parsed = ParsedStatus::default();
    let mut tokens = text.split('\0');
    while let Some(record) = tokens.next() {
        if record.is_empty() {
            continue;
        }
        if let Some(header) = record.strip_prefix("# ") {
            if let Some(oid) = header.strip_prefix("branch.oid ") {
                if oid != "(initial)" {
                    parsed.head = Some(oid.chars().take(7).collect());
                }
            } else if let Some(head) = header.strip_prefix("branch.head ") {
                if head != "(detached)" {
                    parsed.branch = Some(head.to_owned());
                }
            } else if let Some(up) = header.strip_prefix("branch.upstream ") {
                parsed.upstream = Some(up.to_owned());
            } else if let Some(ab) = header.strip_prefix("branch.ab ") {
                for part in ab.split(' ') {
                    if let Some(n) = part.strip_prefix('+') {
                        parsed.ahead = n.parse().unwrap_or(0);
                    } else if let Some(n) = part.strip_prefix('-') {
                        parsed.behind = n.parse().unwrap_or(0);
                    }
                }
            }
            continue;
        }
        let entry = match record.as_bytes()[0] {
            b'1' => one(record, prefix),
            b'2' => {
                let orig = tokens.next().unwrap_or("");
                renamed(record, orig, prefix)
            }
            b'u' => unmerged(record, prefix),
            b'?' => record
                .strip_prefix("? ")
                .and_then(|p| within(p, prefix))
                .map(|path| {
                    let mut f = file(path);
                    f.unstaged = Some(ChangeKind::Added);
                    f.untracked = true;
                    f
                }),
            _ => None,
        };
        if let Some(entry) = entry {
            if parsed.files.len() >= MAX_FILES {
                parsed.cut = true;
            } else {
                parsed.files.push(entry);
            }
        }
    }
    parsed
}

fn xy(field: &str) -> (Option<ChangeKind>, Option<ChangeKind>) {
    let mut chars = field.chars();
    let x = chars.next().and_then(kind_of);
    let y = chars.next().and_then(kind_of);
    (x, y)
}

fn one(record: &str, prefix: &str) -> Option<GitFile> {
    let mut parts = record.splitn(9, ' ');
    let fields: Vec<&str> = parts.by_ref().collect();
    if fields.len() < 9 {
        return None;
    }
    let mut f = file(within(fields[8], prefix)?);
    (f.staged, f.unstaged) = xy(fields[1]);
    Some(f)
}

fn renamed(record: &str, orig: &str, prefix: &str) -> Option<GitFile> {
    let fields: Vec<&str> = record.splitn(10, ' ').collect();
    if fields.len() < 10 {
        return None;
    }
    let mut f = file(within(fields[9], prefix)?);
    (f.staged, f.unstaged) = xy(fields[1]);
    f.old_path = Some(within(orig, prefix).unwrap_or_else(|| orig.to_owned()));
    Some(f)
}

fn unmerged(record: &str, prefix: &str) -> Option<GitFile> {
    let fields: Vec<&str> = record.splitn(11, ' ').collect();
    if fields.len() < 11 {
        return None;
    }
    let mut f = file(within(fields[10], prefix)?);
    f.conflicted = true;
    f.unstaged = Some(ChangeKind::Modified);
    Some(f)
}

/// One line of `git diff --numstat -z`.
#[derive(Debug, Clone, PartialEq)]
pub struct NumStat {
    pub path: String,
    pub old_path: Option<String>,
    pub added: u32,
    pub removed: u32,
    pub binary: bool,
}

pub fn parse_numstat(raw: &[u8]) -> Vec<NumStat> {
    let text = String::from_utf8_lossy(raw);
    let mut tokens = text.split('\0');
    let mut out = Vec::new();
    while let Some(token) = tokens.next() {
        if token.is_empty() {
            continue;
        }
        let mut parts = token.splitn(3, '\t');
        let (Some(a), Some(r), Some(path)) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        let binary = a == "-" && r == "-";
        let (path, old_path) = if path.is_empty() {
            // A rename: the old and new paths are the next two tokens.
            let old = tokens.next().unwrap_or("").to_owned();
            let new = tokens.next().unwrap_or("").to_owned();
            (new, Some(old))
        } else {
            (path.to_owned(), None)
        };
        out.push(NumStat {
            path,
            old_path,
            added: a.parse().unwrap_or(0),
            removed: r.parse().unwrap_or(0),
            binary,
        });
    }
    out
}

/// One record of `git diff --name-status -z`.
#[derive(Debug, Clone, PartialEq)]
pub struct NameStatus {
    pub kind: ChangeKind,
    pub path: String,
    pub old_path: Option<String>,
}

pub fn parse_name_status(raw: &[u8]) -> Vec<NameStatus> {
    let text = String::from_utf8_lossy(raw);
    let mut tokens = text.split('\0');
    let mut out = Vec::new();
    while let Some(status) = tokens.next() {
        let Some(first) = status.chars().next() else {
            continue;
        };
        let two = matches!(first, 'R' | 'C');
        let (path, old_path) = if two {
            let old = tokens.next().unwrap_or("").to_owned();
            (tokens.next().unwrap_or("").to_owned(), Some(old))
        } else {
            (tokens.next().unwrap_or("").to_owned(), None)
        };
        let kind = match first {
            'A' | 'C' => ChangeKind::Added,
            'D' => ChangeKind::Deleted,
            'R' => ChangeKind::Renamed,
            _ => ChangeKind::Modified,
        };
        out.push(NameStatus {
            kind,
            path,
            old_path,
        });
    }
    out
}

/// One entry of `git worktree list --porcelain`.
#[derive(Debug, Clone, PartialEq)]
pub struct Worktree {
    pub path: String,
    /// Full ref name, e.g. `refs/heads/main`. `None` when detached or bare.
    pub branch: Option<String>,
}

pub fn parse_worktrees(raw: &str) -> Vec<Worktree> {
    let mut out = Vec::new();
    let mut current: Option<Worktree> = None;
    for line in raw.lines() {
        let line = line.trim_end_matches('\r');
        if let Some(path) = line.strip_prefix("worktree ") {
            if let Some(done) = current.take() {
                out.push(done);
            }
            current = Some(Worktree {
                path: path.to_owned(),
                branch: None,
            });
        } else if let Some(branch) = line.strip_prefix("branch ") {
            if let Some(c) = current.as_mut() {
                c.branch = Some(branch.to_owned());
            }
        }
    }
    if let Some(done) = current {
        out.push(done);
    }
    out
}

/// The JSON `gh pr view --json url,number,state,title,isDraft` prints.
pub fn parse_pull_request(json: &str) -> Option<GitPullRequest> {
    let v: serde_json::Value = serde_json::from_str(json.trim()).ok()?;
    let url = v.get("url")?.as_str()?.to_owned();
    let title = v
        .get("title")
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .to_owned();
    let number = v
        .get("number")
        .and_then(|n| n.as_u64())
        .and_then(|n| u32::try_from(n).ok());
    let mut state = v
        .get("state")
        .and_then(|s| s.as_str())
        .unwrap_or("open")
        .to_lowercase();
    if state == "open" && v.get("isDraft").and_then(|d| d.as_bool()).unwrap_or(false) {
        state = "draft".to_owned();
    }
    Some(GitPullRequest {
        url,
        number,
        state,
        title,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn status_headers_and_entries() {
        let raw = b"# branch.oid 0123456789abcdef\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -1\0\
1 .M N... 100644 100644 100644 aaa bbb src/a b.rs\0\
1 A. N... 000000 100644 100644 000 bbb new.txt\0\
2 R. N... 100644 100644 100644 aaa bbb R100 moved.txt\0old.txt\0\
u UU N... 100644 100644 100644 100644 a b c clash.txt\0\
? untracked dir/x.txt\0";
        let p = parse_status(raw, "");
        assert_eq!(p.branch.as_deref(), Some("main"));
        assert_eq!(p.head.as_deref(), Some("0123456"));
        assert_eq!(p.upstream.as_deref(), Some("origin/main"));
        assert_eq!((p.ahead, p.behind), (2, 1));
        assert_eq!(p.files.len(), 5);
        assert_eq!(p.files[0].path, "src/a b.rs");
        assert_eq!(p.files[0].unstaged, Some(ChangeKind::Modified));
        assert_eq!(p.files[1].staged, Some(ChangeKind::Added));
        assert_eq!(p.files[2].staged, Some(ChangeKind::Renamed));
        assert_eq!(p.files[2].old_path.as_deref(), Some("old.txt"));
        assert!(p.files[3].conflicted);
        assert!(p.files[4].untracked);
        assert_eq!(p.files[4].path, "untracked dir/x.txt");
    }

    #[test]
    fn status_detached_and_initial() {
        let p = parse_status(b"# branch.oid (initial)\0# branch.head (detached)\0", "");
        assert_eq!(p.branch, None);
        assert_eq!(p.head, None);
    }

    #[test]
    fn status_prefix_drops_what_is_outside() {
        let raw = b"? sub/in.txt\0? out.txt\0";
        let p = parse_status(raw, "sub/");
        assert_eq!(p.files.len(), 1);
        assert_eq!(p.files[0].path, "in.txt");
    }

    #[test]
    fn numstat_with_rename_and_binary() {
        let raw = b"3\t1\ta.txt\0-\t-\timg.png\x000\t0\t\0old name.txt\0new name.txt\0";
        let n = parse_numstat(raw);
        assert_eq!(n.len(), 3);
        assert_eq!((n[0].added, n[0].removed), (3, 1));
        assert!(n[1].binary);
        assert_eq!(n[2].path, "new name.txt");
        assert_eq!(n[2].old_path.as_deref(), Some("old name.txt"));
    }

    #[test]
    fn name_status_records() {
        let raw = b"M\0a.txt\0R087\0old.txt\0new.txt\0D\0gone.txt\0A\0n.txt\0";
        let n = parse_name_status(raw);
        assert_eq!(n.len(), 4);
        assert_eq!(n[1].kind, ChangeKind::Renamed);
        assert_eq!(n[1].old_path.as_deref(), Some("old.txt"));
        assert_eq!(n[2].kind, ChangeKind::Deleted);
    }

    #[test]
    fn worktree_list() {
        let raw =
            "worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /w\nHEAD def\ndetached\n";
        let w = parse_worktrees(raw);
        assert_eq!(w.len(), 2);
        assert_eq!(w[0].branch.as_deref(), Some("refs/heads/main"));
        assert_eq!(w[1].branch, None);
    }

    #[test]
    fn pull_request_json_fixtures() {
        let open = r#"{"isDraft":false,"number":42,"state":"OPEN","title":"Fix it","url":"https://github.com/a/b/pull/42"}"#;
        let pr = parse_pull_request(open).unwrap();
        assert_eq!(pr.number, Some(42));
        assert_eq!(pr.state, "open");
        let draft = r#"{"isDraft":true,"number":7,"state":"OPEN","title":"WIP","url":"https://github.com/a/b/pull/7"}"#;
        assert_eq!(parse_pull_request(draft).unwrap().state, "draft");
        let merged = r#"{"isDraft":false,"number":1,"state":"MERGED","title":"Done","url":"u"}"#;
        assert_eq!(parse_pull_request(merged).unwrap().state, "merged");
        assert!(parse_pull_request("not json").is_none());
        assert!(parse_pull_request("{}").is_none());
    }
}
