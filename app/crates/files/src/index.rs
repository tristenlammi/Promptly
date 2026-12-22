//! `files.search`: a per-workspace index of non-ignored paths and a fuzzy match over it.
//!
//! The index is built on first use with the `ignore` crate's parallel walker, kept fresh
//! by the watcher (small changes are applied in place, big ones or a changed ignore file
//! mark it stale), and rebuilt when older than 30 s. It holds at most 200,000 paths.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use ignore::WalkState;
use nucleo_matcher::pattern::{AtomKind, CaseMatching, Normalization, Pattern};
use nucleo_matcher::{Config, Matcher, Utf32Str};
use pp_protocol::api::files::{FileEntry, FilesSearchParams, FilesSearchResult};
use pp_protocol::ApiError;

use crate::rules::Rules;
use crate::walk::{self, is_temp_name};
use crate::{blocking, State};

pub const MAX_PATHS: usize = 200_000;
pub const MAX_AGE: Duration = Duration::from_secs(30);
pub const DEFAULT_LIMIT: usize = 50;
pub const MAX_LIMIT: usize = 500;
/// Indexes kept at once; the least recently used one is dropped beyond this.
const MAX_INDEXES: usize = 16;

#[derive(Debug, Clone, PartialEq)]
pub struct Entry {
    pub path: String,
    /// Where the file name starts in `path`.
    pub name_start: usize,
    pub is_dir: bool,
    pub mtime_ms: i64,
    pub size: u64,
    /// The path in lower case with a `_` at each camelCase hump, so that `thrpan` is as good
    /// a match for `ThreadPanel` as for `thread_panel`. Matched against when the query has
    /// no capital letter.
    key: String,
    key_name_start: usize,
}

/// See [`Entry::key`], and where the file name starts in it.
fn camel_key(path: &str, name_start: usize) -> (String, usize) {
    let mut key = String::with_capacity(path.len() + 4);
    let mut key_name_start = 0;
    let mut prev: Option<char> = None;
    for (i, c) in path.char_indices() {
        if i == name_start {
            key_name_start = key.len();
        }
        if c.is_uppercase() && prev.is_some_and(|p| p.is_lowercase() || p.is_ascii_digit()) {
            key.push('_');
            if i == name_start {
                key_name_start = key.len() - 1;
            }
        }
        key.extend(c.to_lowercase());
        prev = Some(c);
    }
    (key, key_name_start)
}

impl Entry {
    pub fn new(path: String, is_dir: bool, mtime_ms: i64, size: u64) -> Self {
        let name_start = path.rfind('/').map_or(0, |i| i + 1);
        let (key, key_name_start) = camel_key(&path, name_start);
        Self {
            path,
            name_start,
            is_dir,
            mtime_ms,
            size,
            key,
            key_name_start,
        }
    }
    fn name(&self) -> &str {
        &self.path[self.name_start..]
    }
}

struct Inner {
    /// `None` until built.
    entries: Option<Vec<Entry>>,
    built: Instant,
    stale: bool,
    rules: Rules,
    last_used: Instant,
}

/// The index of one workspace folder.
pub struct Index {
    root: PathBuf,
    inner: Mutex<Inner>,
    /// Held while building, so two searches do not walk the same folder twice.
    building: tokio::sync::Mutex<()>,
}

fn ms(t: SystemTime) -> i64 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl Index {
    fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            inner: Mutex::new(Inner {
                entries: None,
                built: Instant::now(),
                stale: true,
                rules: Rules::new(root),
                last_used: Instant::now(),
            }),
            building: tokio::sync::Mutex::new(()),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn mark_stale(&self) {
        self.lock().stale = true;
    }

    fn needs_build(&self) -> bool {
        let g = self.lock();
        g.entries.is_none() || g.stale || g.built.elapsed() > MAX_AGE
    }

    /// Walk the workspace now. Blocking.
    pub fn build(&self) {
        let found = walk_all(&self.root);
        let mut g = self.lock();
        g.entries = Some(found);
        g.built = Instant::now();
        g.stale = false;
        g.rules.invalidate();
    }

    /// The watcher saw these paths change (relative, forward slashes, not `.git`). Returns
    /// the ones that are not ignored, which are the ones worth telling the UI about.
    pub fn apply_changes(&self, rels: Vec<String>) -> Vec<String> {
        let mut g = self.lock();
        if rels
            .iter()
            .any(|r| r == ".gitignore" || r.ends_with("/.gitignore") || r.ends_with("info/exclude"))
        {
            g.rules.invalidate();
            g.stale = true;
        }
        let many = rels.len() > 200;
        let mut kept = Vec::new();
        for rel in rels {
            if rel.split('/').any(|c| c == ".git" || is_temp_name(c)) {
                continue;
            }
            let abs = self.root.join(&rel);
            let meta = std::fs::symlink_metadata(&abs).ok();
            let is_dir = meta.as_ref().is_some_and(|m| m.is_dir());
            let ignored = match &meta {
                Some(_) => g.rules.is_ignored(&rel, is_dir),
                // Gone: a folder-only rule could match it, so ask both ways.
                None => g.rules.is_ignored(&rel, false) || g.rules.is_ignored(&rel, true),
            };
            if ignored {
                continue;
            }
            kept.push(rel.clone());
            if many || g.entries.is_none() {
                continue;
            }
            let mut stale = false;
            if let Some(entries) = g.entries.as_mut() {
                match meta {
                    None => {
                        let dir_prefix = format!("{rel}/");
                        entries.retain(|e| e.path != rel && !e.path.starts_with(&dir_prefix));
                    }
                    Some(m) => {
                        let mtime = m.modified().map(ms).unwrap_or(0);
                        let size = if m.is_dir() { 0 } else { m.len() };
                        match entries.iter_mut().find(|e| e.path == rel) {
                            Some(e) => {
                                e.mtime_ms = mtime;
                                e.size = size;
                                e.is_dir = m.is_dir();
                            }
                            None => {
                                if m.is_dir() {
                                    // Its contents may have come with it.
                                    stale = true;
                                }
                                if entries.len() < MAX_PATHS {
                                    entries.push(Entry::new(rel.clone(), m.is_dir(), mtime, size));
                                }
                            }
                        }
                    }
                }
            }
            if stale {
                g.stale = true;
            }
        }
        if many {
            g.stale = true;
        }
        kept
    }

    /// Search the index. Blocking. `entries` of the built index must exist.
    pub fn search(&self, query: &str, limit: usize, include_dirs: bool) -> Vec<FileEntry> {
        let mut g = self.lock();
        g.last_used = Instant::now();
        let Some(entries) = g.entries.as_ref() else {
            return Vec::new();
        };
        rank(entries, query, limit, include_dirs)
            .into_iter()
            .map(|e| FileEntry {
                name: e.name().to_owned(),
                path: e.path.clone(),
                is_dir: e.is_dir,
                size: (!e.is_dir).then_some(e.size),
                ignored: false,
            })
            .collect()
    }
}

/// Every non-ignored path under `root`, up to [`MAX_PATHS`].
fn walk_all(root: &Path) -> Vec<Entry> {
    let (tx, rx) = mpsc::channel::<Entry>();
    let count = Arc::new(AtomicUsize::new(0));
    let root_owned = root.to_path_buf();
    walk::builder(root).build_parallel().run(|| {
        let tx = tx.clone();
        let count = count.clone();
        let root = root_owned.clone();
        Box::new(move |result| {
            let Ok(entry) = result else {
                return WalkState::Continue;
            };
            if entry.depth() == 0 {
                return WalkState::Continue;
            }
            if count.fetch_add(1, Ordering::Relaxed) >= MAX_PATHS {
                return WalkState::Quit;
            }
            let Some(rel) = pp_rpc::paths::relative(&root, entry.path()) else {
                return WalkState::Continue;
            };
            let (is_dir, mtime, size) = match entry.metadata() {
                Ok(m) => (
                    m.is_dir(),
                    m.modified().map(ms).unwrap_or(0),
                    if m.is_dir() { 0 } else { m.len() },
                ),
                Err(_) => (false, 0, 0),
            };
            let _ = tx.send(Entry::new(rel, is_dir, mtime, size));
            WalkState::Continue
        })
    });
    drop(tx);
    let mut all: Vec<Entry> = rx.into_iter().collect();
    all.truncate(MAX_PATHS);
    all
}

/// The best `limit` entries for `query`; with an empty query, the most recently changed.
pub fn rank<'a>(
    entries: &'a [Entry],
    query: &str,
    limit: usize,
    include_dirs: bool,
) -> Vec<&'a Entry> {
    let query = query.trim().replace('\\', "/");
    if query.is_empty() {
        let mut recent: Vec<&Entry> = entries
            .iter()
            .filter(|e| include_dirs || !e.is_dir)
            .collect();
        recent.sort_by(|a, b| {
            b.mtime_ms
                .cmp(&a.mtime_ms)
                .then_with(|| a.path.cmp(&b.path))
        });
        recent.truncate(limit);
        return recent;
    }
    let pattern = Pattern::new(
        &query,
        CaseMatching::Smart,
        Normalization::Smart,
        AtomKind::Fuzzy,
    );
    let by_key = !query.chars().any(char::is_uppercase);
    let score_chunk = |chunk: &'a [Entry]| -> Vec<(i64, &'a Entry)> {
        let mut matcher = Matcher::new(Config::DEFAULT.match_paths());
        let mut buf = Vec::new();
        let mut out = Vec::new();
        for e in chunk {
            if e.is_dir && !include_dirs {
                continue;
            }
            let (full_s, name_s) = if by_key {
                (e.key.as_str(), &e.key[e.key_name_start..])
            } else {
                (e.path.as_str(), e.name())
            };
            let Some(full) = pattern.score(Utf32Str::new(full_s, &mut buf), &mut matcher) else {
                continue;
            };
            let mut score = i64::from(full);
            // A match inside the file name beats one spread over the folders.
            if let Some(name) = pattern.score(Utf32Str::new(name_s, &mut buf), &mut matcher) {
                score += i64::from(name) * 2 + 100;
            }
            // Shorter paths first among equals.
            score -= e.path.len() as i64;
            out.push((score, e));
        }
        out
    };
    let threads = std::thread::available_parallelism()
        .map_or(1, |n| n.get())
        .min(8);
    let mut scored: Vec<(i64, &Entry)> = if entries.len() < 10_000 || threads < 2 {
        score_chunk(entries)
    } else {
        let size = entries.len().div_ceil(threads);
        std::thread::scope(|scope| {
            let handles: Vec<_> = entries
                .chunks(size)
                .map(|chunk| scope.spawn(|| score_chunk(chunk)))
                .collect();
            handles
                .into_iter()
                .flat_map(|h| h.join().unwrap_or_default())
                .collect()
        })
    };
    let better =
        |a: &(i64, &Entry), b: &(i64, &Entry)| b.0.cmp(&a.0).then_with(|| a.1.path.cmp(&b.1.path));
    if scored.len() > limit {
        scored.select_nth_unstable_by(limit, better);
        scored.truncate(limit);
    }
    scored.sort_by(better);
    scored.into_iter().map(|(_, e)| e).collect()
}

/// The indexes of every workspace asked about.
#[derive(Default)]
pub struct Indexes {
    map: Mutex<HashMap<PathBuf, Arc<Index>>>,
}

impl Indexes {
    pub fn get(&self, root: &Path) -> Arc<Index> {
        let mut map = self.map.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(found) = map.get(root) {
            return found.clone();
        }
        if map.len() >= MAX_INDEXES {
            // Drop the one used longest ago that nobody else holds.
            let victim = map
                .iter()
                .filter(|(_, i)| Arc::strong_count(i) == 1)
                .min_by_key(|(_, i)| i.lock().last_used)
                .map(|(k, _)| k.clone());
            if let Some(k) = victim {
                map.remove(&k);
            }
        }
        let fresh = Arc::new(Index::new(root));
        map.insert(root.to_path_buf(), fresh.clone());
        fresh
    }
}

pub async fn handle_search(
    state: &State,
    params: FilesSearchParams,
) -> Result<FilesSearchResult, ApiError> {
    let root = state.root(&params.workspace).await?;
    if !root.is_dir() {
        return Err(ApiError::not_found(
            "That project's folder isn't there any more.",
        ));
    }
    let index = state.indexes.get(&root);
    let limit = params
        .limit
        .map_or(DEFAULT_LIMIT, |l| (l as usize).clamp(1, MAX_LIMIT));
    let include_dirs = params.include_dirs;
    let query = params.query;
    if index.needs_build() {
        let _building = index.building.lock().await;
        if index.needs_build() {
            let index = index.clone();
            blocking(move || {
                index.build();
                Ok(())
            })
            .await?;
        }
    }
    let entries = blocking(move || Ok(index.search(&query, limit, include_dirs))).await?;
    Ok(FilesSearchResult { entries })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesSearch;
    use serde_json::json;

    fn entries(paths: &[&str]) -> Vec<Entry> {
        paths
            .iter()
            .enumerate()
            .map(|(i, p)| Entry::new((*p).to_owned(), false, i as i64, 1))
            .collect()
    }

    fn top(paths: &[&str], q: &str) -> Vec<String> {
        let all = entries(paths);
        rank(&all, q, 10, false)
            .into_iter()
            .map(|e| e.path.clone())
            .collect()
    }

    #[test]
    fn ranking_table() {
        // (corpus, query, the path that must come first)
        let cases: &[(&[&str], &str, &str)] = &[
            (
                &[
                    "src/old/thread_panel_backup.txt",
                    "ui/ThreadPanel.tsx",
                    "docs/thread-panel-notes.md",
                ],
                "thrpan",
                "ui/ThreadPanel.tsx",
            ),
            (
                &[
                    "src/domain/maintenance/helpers.rs",
                    "src/main.rs",
                    "README.md",
                ],
                "main",
                "src/main.rs",
            ),
            (
                &[
                    "packages/app/src/index.ts",
                    "src/index.ts",
                    "src/components/index/item.ts",
                ],
                "index",
                "src/index.ts",
            ),
            (
                &["a/b/c/d/e/Cargo.toml", "Cargo.toml", "crates/x/Cargo.toml"],
                "cargo",
                "Cargo.toml",
            ),
            (
                &[
                    "src/lib/utils.rs",
                    "src/user_interface/tools.rs",
                    "tests/utils_test.rs",
                ],
                "utils",
                "src/lib/utils.rs",
            ),
            (
                &["docs/readme.txt", "README.md", "src/read_me_not.rs"],
                "readme",
                "README.md",
            ),
            (
                &["src/foo/bar.rs", "src/foobar/baz.rs", "src/bar/foo.rs"],
                "src/foo/bar",
                "src/foo/bar.rs",
            ),
        ];
        for (corpus, q, want) in cases {
            let got = top(corpus, q);
            assert_eq!(
                got.first().map(String::as_str),
                Some(*want),
                "query {q}: {got:?}"
            );
        }
        // Not a subsequence: left out entirely.
        assert!(top(&["abc.rs"], "xyz").is_empty());
        // A backslash from a Windows habit is a slash.
        assert_eq!(top(&["src/foo/bar.rs"], "src\\foo"), ["src/foo/bar.rs"]);
    }

    #[test]
    fn empty_query_lists_most_recent_files() {
        let mut all = entries(&["old.txt", "mid.txt", "new.txt"]);
        all.push(Entry::new("dir".into(), true, 99, 0));
        let got: Vec<_> = rank(&all, "", 2, false)
            .into_iter()
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(got, ["new.txt", "mid.txt"]);
        let with_dirs: Vec<_> = rank(&all, "", 1, true)
            .into_iter()
            .map(|e| e.path.as_str())
            .collect();
        assert_eq!(with_dirs, ["dir"]);
    }

    #[test]
    fn answers_fast_on_50_000_paths() {
        let mut paths = Vec::with_capacity(50_000);
        for i in 0..50_000usize {
            paths.push(format!(
                "packages/pkg{}/src/module{}/component_{}/File{}.tsx",
                i % 40,
                i % 300,
                i % 1000,
                i
            ));
        }
        paths.push("packages/special/src/ThreadPanel.tsx".to_owned());
        let all: Vec<Entry> = paths
            .into_iter()
            .map(|p| Entry::new(p, false, 0, 1))
            .collect();
        let mut best = Duration::MAX;
        let mut first = None;
        for _ in 0..5 {
            let t = Instant::now();
            let got = rank(&all, "thrpan", 50, false);
            best = best.min(t.elapsed());
            first = got.first().map(|e| e.path.clone());
        }
        println!("files.search ranking over 50,000 paths: best of 5 = {best:?}");
        assert_eq!(
            first.as_deref(),
            Some("packages/special/src/ThreadPanel.tsx")
        );
        assert!(best < Duration::from_millis(100), "took {best:?}");
        // A second look at a typical short query.
        let t = Instant::now();
        let _ = rank(&all, "file4", 50, false);
        let second = t.elapsed();
        println!("files.search 'file4' over 50,000 paths: {second:?}");
        assert!(second < Duration::from_millis(250), "took {second:?}");
    }

    #[tokio::test]
    async fn searches_a_real_folder_without_ignored_files() {
        let h = Harness::new();
        h.file(".gitignore", "target/\n");
        h.file("src/ThreadPanel.tsx", "");
        h.file("src/other.rs", "");
        h.file("target/debug/ThreadPanel.o", "");
        h.file(".git/HEAD", "ref");
        let r = h
            .call::<FilesSearch>(json!({"query": "thrpan"}))
            .await
            .unwrap();
        let paths: Vec<_> = r.entries.iter().map(|e| e.path.as_str()).collect();
        assert_eq!(paths, ["src/ThreadPanel.tsx"]);
        let all = h
            .call::<FilesSearch>(json!({"query": "", "limit": 1000}))
            .await
            .unwrap();
        assert_eq!(all.entries.len(), 3); // .gitignore, the two src files
        let dirs = h
            .call::<FilesSearch>(json!({"query": "src", "include_dirs": true}))
            .await
            .unwrap();
        assert!(dirs.entries.iter().any(|e| e.is_dir && e.path == "src"));
        assert!(!dirs
            .entries
            .iter()
            .any(|e| e.path.starts_with(".git/") || e.path.starts_with("target")));
    }

    #[tokio::test]
    async fn limits_are_clamped() {
        let h = Harness::new();
        for i in 0..60 {
            h.file(&format!("f{i}.txt"), "");
        }
        let d = h.call::<FilesSearch>(json!({"query": "f"})).await.unwrap();
        assert_eq!(d.entries.len(), DEFAULT_LIMIT);
        let z = h
            .call::<FilesSearch>(json!({"query": "f", "limit": 0}))
            .await
            .unwrap();
        assert_eq!(z.entries.len(), 1);
        let m = h
            .call::<FilesSearch>(json!({"query": "f", "limit": 100000}))
            .await
            .unwrap();
        assert_eq!(m.entries.len(), 60);
    }

    #[test]
    fn changes_are_applied_in_place() {
        let h = Harness::new();
        h.file("a.txt", "1");
        h.file("keep/b.txt", "1");
        let index = Index::new(h.root());
        index.build();
        let paths = |i: &Index| -> Vec<String> {
            let mut v: Vec<_> = i
                .lock()
                .entries
                .as_ref()
                .unwrap()
                .iter()
                .map(|e| e.path.clone())
                .collect();
            v.sort();
            v
        };
        assert_eq!(paths(&index), ["a.txt", "keep", "keep/b.txt"]);
        h.file("c.txt", "1");
        std::fs::remove_file(h.root().join("a.txt")).unwrap();
        let kept = index.apply_changes(vec!["c.txt".into(), "a.txt".into(), ".git/x".into()]);
        assert_eq!(kept, ["c.txt", "a.txt"]);
        assert_eq!(paths(&index), ["c.txt", "keep", "keep/b.txt"]);
        std::fs::remove_dir_all(h.root().join("keep")).unwrap();
        index.apply_changes(vec!["keep".into()]);
        assert_eq!(paths(&index), ["c.txt"]);
    }
}
