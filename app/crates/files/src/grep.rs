//! `files.grep`: search inside the non-ignored text files of a workspace.

use std::io::Read;
use std::path::Path;
use std::time::{Duration, Instant};

use pp_protocol::api::files::{FilesGrepParams, FilesGrepResult, GrepMatch};
use pp_protocol::ApiError;
use pp_rpc::paths;
use regex::RegexBuilder;

use crate::walk;
use crate::{blocking, State};

pub const DEFAULT_LIMIT: usize = 200;
pub const MAX_LIMIT: usize = 2_000;
pub const MAX_FILE: u64 = 2 * 1024 * 1024;
pub const MAX_LINE_CHARS: usize = 400;
pub const TIME_LIMIT: Duration = Duration::from_secs(10);

pub async fn handle(state: &State, params: FilesGrepParams) -> Result<FilesGrepResult, ApiError> {
    let root = state.root(&params.workspace).await?;
    blocking(move || grep(&root, &params, TIME_LIMIT)).await
}

pub fn grep(
    root: &Path,
    params: &FilesGrepParams,
    time_limit: Duration,
) -> Result<FilesGrepResult, ApiError> {
    if params.query.is_empty() {
        return Err(ApiError::invalid("Type something to search for."));
    }
    let pattern = if params.regex {
        params.query.clone()
    } else {
        regex::escape(&params.query)
    };
    let re = RegexBuilder::new(&pattern)
        .case_insensitive(!params.case_sensitive)
        .size_limit(10 * 1024 * 1024)
        .build()
        .map_err(|_| ApiError::invalid("That isn't a search pattern that can be used. Check the brackets and slashes, or turn off the regular-expression option."))?;
    let limit = params
        .limit
        .map_or(DEFAULT_LIMIT, |l| (l as usize).clamp(1, MAX_LIMIT));
    // `inside` on "" checks the folder is there and is ours.
    paths::inside(root, "")?;
    let started = Instant::now();
    let mut matches = Vec::new();
    let mut truncated = false;
    let mut buf = Vec::new();

    'files: for entry in walk::builder(root)
        .sort_by_file_path(|a, b| a.cmp(b))
        .build()
    {
        if started.elapsed() >= time_limit {
            truncated = true;
            break;
        }
        let Ok(entry) = entry else { continue };
        if !entry.file_type().is_some_and(|t| t.is_file()) {
            continue;
        }
        let Ok(meta) = entry.metadata() else { continue };
        if meta.len() > MAX_FILE {
            continue;
        }
        let Ok(file) = std::fs::File::open(entry.path()) else {
            continue;
        };
        buf.clear();
        if file.take(MAX_FILE).read_to_end(&mut buf).is_err() {
            continue;
        }
        if buf[..buf.len().min(8192)].contains(&0) {
            continue;
        }
        let Some(rel) = paths::relative(root, entry.path()) else {
            continue;
        };
        let text = String::from_utf8_lossy(&buf);
        for (i, line) in text.split('\n').enumerate() {
            let line = line.strip_suffix('\r').unwrap_or(line);
            if re.is_match(line) {
                if matches.len() >= limit {
                    truncated = true;
                    break 'files;
                }
                matches.push(GrepMatch {
                    path: rel.clone(),
                    line: (i + 1) as u32,
                    text: cut(line),
                });
            }
            if i % 4096 == 4095 && started.elapsed() > time_limit {
                truncated = true;
                break 'files;
            }
        }
    }
    Ok(FilesGrepResult { matches, truncated })
}

fn cut(line: &str) -> String {
    match line.char_indices().nth(MAX_LINE_CHARS) {
        Some((end, _)) => line[..end].to_owned(),
        None => line.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesGrep;
    use serde_json::json;

    async fn g(h: &Harness, p: serde_json::Value) -> Result<FilesGrepResult, ApiError> {
        h.call::<FilesGrep>(p).await
    }

    fn corpus() -> Harness {
        let h = Harness::new();
        h.file(".gitignore", "ignored/\n");
        h.file("a.txt", "Hello World\nsecond line\r\nhello again\n");
        h.file("src/b.rs", "fn hello() {}\nlet x = 1.5;\n");
        h.file("ignored/c.txt", "hello hidden\n");
        h.file(".git/config", "hello git\n");
        h.bytes("bin.dat", b"hello\0binary");
        h
    }

    #[tokio::test]
    async fn literal_is_case_insensitive_by_default_and_skips_ignored_and_binary() {
        let h = corpus();
        let r = g(&h, json!({"query": "hello"})).await.unwrap();
        let got: Vec<_> = r
            .matches
            .iter()
            .map(|m| (m.path.as_str(), m.line))
            .collect();
        assert_eq!(got, [("a.txt", 1), ("a.txt", 3), ("src/b.rs", 1)]);
        assert_eq!(r.matches[0].text, "Hello World");
        assert!(!r.truncated);
    }

    #[tokio::test]
    async fn case_sensitive_and_literal_specials() {
        let h = corpus();
        let r = g(&h, json!({"query": "hello", "case_sensitive": true}))
            .await
            .unwrap();
        assert_eq!(r.matches.len(), 2);
        // "1.5" literal must not match "1x5"; "." is not a wildcard.
        h.file("c.txt", "1x5\n1.5\n");
        let r = g(&h, json!({"query": "1.5"})).await.unwrap();
        let got: Vec<_> = r
            .matches
            .iter()
            .map(|m| (m.path.as_str(), m.line))
            .collect();
        assert_eq!(got, [("c.txt", 2), ("src/b.rs", 2)]);
    }

    #[tokio::test]
    async fn regex_mode_and_bad_regex() {
        let h = corpus();
        let r = g(&h, json!({"query": r"^fn \w+\(\)", "regex": true}))
            .await
            .unwrap();
        assert_eq!(r.matches.len(), 1);
        assert_eq!(r.matches[0].path, "src/b.rs");
        let err = g(&h, json!({"query": "(", "regex": true}))
            .await
            .unwrap_err();
        assert!(err.message.contains("search pattern"));
        assert!(g(&h, json!({"query": ""})).await.is_err());
    }

    #[tokio::test]
    async fn limit_truncates_and_lines_are_cut() {
        let h = Harness::new();
        let many: String = (0..30).map(|i| format!("hit {i}\n")).collect();
        h.file("m.txt", &many);
        let r = g(&h, json!({"query": "hit", "limit": 10})).await.unwrap();
        assert_eq!(r.matches.len(), 10);
        assert!(r.truncated);
        let all = g(&h, json!({"query": "hit"})).await.unwrap();
        assert_eq!(all.matches.len(), 30);
        assert!(!all.truncated);
        h.file("long.txt", &format!("needle{}\n", "é".repeat(1000)));
        let l = g(&h, json!({"query": "needle"})).await.unwrap();
        assert_eq!(l.matches[0].text.chars().count(), MAX_LINE_CHARS);
    }

    #[tokio::test]
    async fn skips_files_over_2_mb() {
        let h = Harness::new();
        h.file(
            "big.txt",
            &format!("needle\n{}", "x".repeat((MAX_FILE + 10) as usize)),
        );
        h.file("small.txt", "needle\n");
        let r = g(&h, json!({"query": "needle"})).await.unwrap();
        assert_eq!(r.matches.len(), 1);
        assert_eq!(r.matches[0].path, "small.txt");
    }

    #[test]
    fn stops_when_time_is_up() {
        let h = Harness::new();
        h.file("a.txt", "needle\n");
        let params = FilesGrepParams {
            workspace: h.ws.clone(),
            query: "needle".into(),
            regex: false,
            case_sensitive: false,
            limit: None,
        };
        let r = grep(h.root(), &params, Duration::ZERO).unwrap();
        assert!(r.truncated);
    }
}
