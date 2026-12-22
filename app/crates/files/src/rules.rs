//! The project's ignore rules for a single path: `.gitignore` files at every level and
//! `.git/info/exclude`, with the same meaning git gives them.
//!
//! Used for the `ignored` flag in listings and to keep ignored paths out of change events
//! and the search index. (Walks use the `ignore` crate's walker with the same settings; see
//! `walk.rs`.)

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use ignore::gitignore::{Gitignore, GitignoreBuilder};

/// Ignore rules of one workspace, loaded lazily and kept until [`Rules::invalidate`].
pub struct Rules {
    root: PathBuf,
    /// Matcher of each folder's own ignore file, by folder (`""` is the workspace).
    matchers: HashMap<String, Option<Gitignore>>,
    /// Decision for a folder on its own (not counting its parents).
    dirs: HashMap<String, bool>,
}

impl Rules {
    pub fn new(root: &Path) -> Self {
        Self {
            root: root.to_path_buf(),
            matchers: HashMap::new(),
            dirs: HashMap::new(),
        }
    }

    /// Forget what was read; call when an ignore file changed.
    pub fn invalidate(&mut self) {
        self.matchers.clear();
        self.dirs.clear();
    }

    fn matcher(&mut self, dir: &str) -> Option<&Gitignore> {
        if !self.matchers.contains_key(dir) {
            let loaded = self.load(dir);
            self.matchers.insert(dir.to_owned(), loaded);
        }
        self.matchers.get(dir).and_then(|m| m.as_ref())
    }

    fn load(&self, dir: &str) -> Option<Gitignore> {
        let base = if dir.is_empty() {
            self.root.clone()
        } else {
            self.root.join(dir)
        };
        let mut builder = GitignoreBuilder::new(&base);
        let mut any = false;
        if dir.is_empty() {
            // Lower priority than `.gitignore`, so added first.
            let exclude = base.join(".git").join("info").join("exclude");
            if exclude.is_file() {
                any = true;
                let _ = builder.add(exclude);
            }
        }
        let file = base.join(".gitignore");
        if file.is_file() {
            any = true;
            let _ = builder.add(file);
        }
        if !any {
            return None;
        }
        builder.build().ok()
    }

    /// Is this one item ignored by the files of its own folder and the folders above?
    fn single(&mut self, parent: &str, item: &str, is_dir: bool) -> bool {
        if is_dir {
            if let Some(known) = self.dirs.get(item) {
                return *known;
            }
        }
        let mut dir = parent.to_owned();
        let verdict = loop {
            let rel: String = if dir.is_empty() {
                item.to_owned()
            } else {
                item[dir.len() + 1..].to_owned()
            };
            let found = self.matcher(&dir).map(|m| m.matched(&rel, is_dir));
            match found {
                Some(m) if m.is_ignore() => break true,
                Some(m) if m.is_whitelist() => break false,
                _ => {}
            }
            if dir.is_empty() {
                break false;
            }
            dir = match dir.rfind('/') {
                Some(i) => dir[..i].to_owned(),
                None => String::new(),
            };
        };
        if is_dir {
            self.dirs.insert(item.to_owned(), verdict);
        }
        verdict
    }

    /// Is `rel` (forward slashes, relative to the workspace) ignored, or inside an ignored
    /// folder? Anything in `.git` counts as ignored.
    pub fn is_ignored(&mut self, rel: &str, is_dir: bool) -> bool {
        let comps: Vec<&str> = rel.split('/').filter(|c| !c.is_empty()).collect();
        let mut prefix = String::new();
        for (i, comp) in comps.iter().enumerate() {
            if *comp == ".git" {
                return true;
            }
            let parent = prefix.clone();
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(comp);
            let dir = i + 1 < comps.len() || is_dir;
            if self.single(&parent, &prefix, dir) {
                return true;
            }
        }
        false
    }
}
