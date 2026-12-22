//! Making the workspace's saved files what they were at a saved point.
//!
//! The list of what to do is computed, never searched for: the folder is staged as it is now
//! (tree `now`), and git compares the saved point's tree with it, file by file, renames not
//! looked for. Each difference is one exact path:
//!
//! * in the saved point and changed or gone since: written back from the store's object;
//! * only in `now` (made since): removed, unless the saved point's rules would not have saved
//!   it (it is ignored once the saved point's `.gitignore` files are back) or it was left out
//!   of that saved point for being too large or unreadable;
//! * anything else (ignored files, files never saved) is not on the list, so not touched.
//!
//! A file that could not be saved just now (too large, unreadable, or in a folder that could
//! not be read) is never overwritten or removed, only listed in `not_restored`: the saved
//! point the caller takes before a restore could not bring it back. Nor is anything that is
//! on disk at a path the folder as staged now does not hold (a file the rules ignore now,
//! `.env` put in `.gitignore` after it was saved; or one that appeared after staging): it is
//! left as it is and listed. So everything a restore overwrites or removes is in `now`, and
//! `now` is the undo point when the caller restores through
//! `Checkpoints::restore_with_undo`.
//!
//! The order: the `.gitignore` files first (so the rules are the saved point's), then the
//! `.gitignore` files made since, then everything else made since (deepest first, then the
//! folders that this emptied), then the rest of the writes. A file that cannot be written or
//! removed is listed and the rest carries on. Every write and removal goes through
//! [`crate::guard`].

use std::collections::BTreeSet;

use pp_protocol::ApiError;

use crate::diff::{read_raw, Raw};
use crate::git::{Git, Talk};
use crate::guard;
use crate::stage::{self, Ignores};
use crate::Restored;

/// The largest saved file a restore writes back (saving skips files over 50 MB).
const BLOB_CAP: u64 = 64 * 1024 * 1024;
/// A commit message line that lists files left out of a saved point (a JSON list).
pub(crate) const SKIPPED_TRAILER: &str = "pp-skipped: ";

/// One write: the saved point's mode and object for a path.
#[derive(Debug, Clone)]
struct Write {
    path: String,
    mode: String,
    id: String,
    /// The folder as staged now does not hold this path: whatever is on disk there now is
    /// in no saved point, and is not overwritten.
    absent_now: bool,
}

/// Whether `path` is in `list`, or inside a folder of it (an entry ending in `/`; `/` alone
/// is the whole workspace).
fn listed_in(path: &str, list: &BTreeSet<String>) -> bool {
    if list.is_empty() {
        return false;
    }
    if list.contains(path) {
        return true;
    }
    list.iter().any(|e| match e.strip_suffix('/') {
        Some(dir) => {
            dir.is_empty()
                || (path.len() > dir.len()
                    && path.starts_with(dir)
                    && path.as_bytes()[dir.len()] == b'/')
        }
        None => false,
    })
}

fn is_gitignore(path: &str) -> bool {
    path.rsplit('/').next() == Some(".gitignore")
}

fn in_scope(path: &str, scope: &Option<Vec<String>>) -> bool {
    match scope {
        None => true,
        Some(list) => list.iter().any(|s| {
            s.is_empty()
                || path == s
                || (path.len() > s.len()
                    && path.starts_with(s.as_str())
                    && path.as_bytes()[s.len()] == b'/')
        }),
    }
}

/// Reads saved files from the store, one git for all of them.
struct Blobs {
    talk: Talk,
}

impl Blobs {
    fn open(git: &Git) -> Result<Self, ApiError> {
        Ok(Blobs {
            talk: git.open(&["cat-file", "--batch"])?,
        })
    }

    /// The object's bytes, or `None` if it is missing or too large (passed over).
    async fn read(&mut self, id: &str) -> Result<Option<Vec<u8>>, ApiError> {
        self.talk.send(format!("{id}\n").as_bytes()).await?;
        let head = self.talk.read_until(b'\n', 512).await?;
        let head = String::from_utf8_lossy(&head).to_string();
        let mut f = head.split(' ');
        let (Some(_), Some(kind), Some(size)) = (f.next(), f.next(), f.next()) else {
            return Ok(None); // "<id> missing"
        };
        let Ok(size) = size.trim().parse::<u64>() else {
            return Err(ApiError::internal(
                "git's answer about a saved file made no sense.",
            ));
        };
        if kind != "blob" || size > BLOB_CAP {
            self.talk.skip(size + 1).await?;
            return Ok(None);
        }
        let mut data = self.talk.read_exact(size as usize + 1).await?;
        data.pop(); // the newline after the object
        Ok(Some(data))
    }
}

/// The files the saved point `id` left out (too large, unreadable), from its message.
async fn skipped_of(git: &Git, id: &str) -> Result<BTreeSet<String>, ApiError> {
    let out = git
        .ok(
            "Reading the saved point failed",
            &["cat-file", "commit", id],
            None,
        )
        .await?;
    let text = String::from_utf8_lossy(&out.out);
    let mut set = BTreeSet::new();
    for line in text.lines() {
        if let Some(json) = line.strip_prefix(SKIPPED_TRAILER) {
            if let Ok(list) = serde_json::from_str::<Vec<String>>(json) {
                set.extend(list);
            }
        }
    }
    Ok(set)
}

struct Tally {
    done: u32,
    failed: BTreeSet<String>,
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> T + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|_| ApiError::internal("Restoring stopped unexpectedly."))
}

async fn write_one(
    git: &Git,
    blobs: &mut Blobs,
    w: &Write,
) -> Result<Result<(), String>, ApiError> {
    if w.absent_now {
        let at = git.work.join(&w.path);
        let there = blocking(move || std::fs::symlink_metadata(at).is_ok()).await?;
        if there {
            return Ok(Err(format!(
                "{}: something that is in no saved point is there now",
                w.path
            )));
        }
    }
    if w.mode == "160000" {
        return Ok(Err(format!(
            "{}: a repository link is not restored",
            w.path
        )));
    }
    let Some(data) = blobs.read(&w.id).await? else {
        return Ok(Err(format!("{}: its saved copy could not be read", w.path)));
    };
    let root = git.work.clone();
    let path = w.path.clone();
    let mode = w.mode.clone();
    blocking(move || {
        if mode == "120000" {
            guard::write_link(&root, &path, &data)
        } else {
            guard::write_file(&root, &path, &data, mode == "100755")
        }
    })
    .await
}

async fn remove_one(git: &Git, path: &str) -> Result<Result<bool, String>, ApiError> {
    let root = git.work.clone();
    let path = path.to_string();
    blocking(move || guard::remove_file(&root, &path)).await
}

/// Restores `id` (already checked to be a saved point of this store) into the workspace.
/// `now` is the workspace as just staged (the undo point's tree when there is one).
pub(crate) async fn restore(
    git: &Git,
    id: &str,
    scope: Option<Vec<String>>,
    now: stage::Staged,
) -> Result<Restored, ApiError> {
    let failed = "Restoring the saved point failed";
    let then_tree = git
        .ok(
            failed,
            &["rev-parse", "--verify", &format!("{id}^{{tree}}")],
            None,
        )
        .await?
        .line();
    let raw: Vec<Raw> = read_raw(
        &git.ok(
            failed,
            &[
                "diff-tree",
                "-r",
                "-z",
                "--raw",
                "--no-renames",
                &then_tree,
                &now.tree,
            ],
            None,
        )
        .await?
        .out,
    );
    let skipped_then = skipped_of(git, id).await?;

    // What could not be saved just now (too large, unreadable) is in no saved point, so the
    // saved point the caller took before this restore could not bring it back: it is never
    // overwritten or removed, only listed.
    let unsaved_files: BTreeSet<String> = now
        .too_large
        .iter()
        .chain(now.unreadable.iter())
        .filter(|p| !p.ends_with('/'))
        .cloned()
        .collect();
    let unsaved_all: BTreeSet<String> = now
        .too_large
        .iter()
        .chain(now.unreadable.iter())
        .cloned()
        .collect();
    let unsaved = |path: &str| listed_in(path, &unsaved_all);

    let mut tally = Tally {
        done: 0,
        failed: BTreeSet::new(),
    };
    let mut writes: Vec<Write> = Vec::new();
    let mut made_since: Vec<String> = Vec::new();
    let mut in_then: BTreeSet<String> = BTreeSet::new();
    for r in raw.into_iter().filter(|r| in_scope(&r.path, &scope)) {
        if r.status != 'A' {
            in_then.insert(r.path.clone());
        }
        if unsaved(&r.path) {
            tally.failed.insert(r.path);
            continue;
        }
        match r.status {
            'A' => {
                if r.new_mode != "160000" {
                    made_since.push(r.path);
                }
            }
            status => writes.push(Write {
                absent_now: status == 'D',
                path: r.path,
                mode: r.old_mode,
                id: r.old_id,
            }),
        }
    }
    // Files that are there now but could not be saved, and that the saved point does not
    // hold (one it holds is a difference above): they would be removed, so they are listed
    // instead, if the saved point's rules would have saved them (checked below).
    let unsaved_since: Vec<String> = unsaved_files
        .iter()
        .filter(|p| in_scope(p, &scope) && !in_then.contains(*p) && !listed_in(p, &skipped_then))
        .cloned()
        .collect();
    let mut blobs = Blobs::open(git)?;

    // 1. The saved point's .gitignore files, so the rules below are its rules.
    let (rules, rest): (Vec<Write>, Vec<Write>) =
        writes.into_iter().partition(|w| is_gitignore(&w.path));
    let mut retry = Vec::new();
    for w in &rules {
        match write_one(git, &mut blobs, w).await? {
            Ok(()) => tally.done += 1,
            Err(_) => retry.push(w.clone()),
        }
    }

    // 2. .gitignore files made since, then 3. everything else made since. Each is removed
    // only if the saved point's rules would have saved it.
    let (new_rules, new_rest): (Vec<String>, Vec<String>) =
        made_since.into_iter().partition(|p| is_gitignore(p));
    let mut emptied: BTreeSet<String> = BTreeSet::new();
    for (mut group, act) in [(new_rules, true), (new_rest, true), (unsaved_since, false)] {
        group.retain(|p| !listed_in(p, &skipped_then));
        if group.is_empty() {
            continue;
        }
        // A new git each time: it reads the rules as they are on disk now.
        let mut ignores = Ignores::open(git)?;
        let ignored = ignores.ask(&group).await?;
        drop(ignores);
        let mut remove: Vec<String> = group
            .into_iter()
            .zip(ignored)
            .filter(|(_, ignored)| !ignored)
            .map(|(p, _)| p)
            .collect();
        if !act {
            tally.failed.extend(remove);
            continue;
        }
        // Deepest first.
        remove.sort_by(|a, b| {
            b.matches('/')
                .count()
                .cmp(&a.matches('/').count())
                .then(a.cmp(b))
        });
        for path in remove {
            match remove_one(git, &path).await? {
                Ok(_) => {
                    tally.done += 1;
                    let mut parent = path.as_str();
                    while let Some((up, _)) = parent.rsplit_once('/') {
                        emptied.insert(up.to_string());
                        parent = up;
                    }
                }
                Err(_) => {
                    tally.failed.insert(path);
                }
            }
        }
    }
    // The folders those removals emptied, deepest first, each only if it is empty now.
    let mut folders: Vec<String> = emptied.into_iter().collect();
    folders.sort_by(|a, b| {
        b.matches('/')
            .count()
            .cmp(&a.matches('/').count())
            .then(a.cmp(b))
    });
    {
        let root = git.work.clone();
        blocking(move || {
            for f in folders {
                guard::remove_empty_folder(&root, &f);
            }
        })
        .await?;
    }

    // 4. Every other write, and the .gitignore files that could not be written before.
    for w in retry.iter().chain(rest.iter()) {
        match write_one(git, &mut blobs, w).await? {
            Ok(()) => tally.done += 1,
            Err(_) => {
                tally.failed.insert(w.path.clone());
            }
        }
    }

    Ok(Restored {
        restored: tally.done,
        not_restored: tally.failed.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_is_a_file_or_a_folder() {
        let scope = Some(vec!["src".to_string(), "README.md".to_string()]);
        assert!(in_scope("src/a.rs", &scope));
        assert!(in_scope("README.md", &scope));
        assert!(!in_scope("srcx/a.rs", &scope));
        assert!(!in_scope("README.md.bak", &scope));
        assert!(in_scope("anything", &None));
        assert!(in_scope("anything", &Some(vec![String::new()])));
        assert!(is_gitignore(".gitignore"));
        assert!(is_gitignore("a/b/.gitignore"));
        assert!(!is_gitignore("a/.gitignore.bak"));
        let list: BTreeSet<String> = ["big.bin".to_string(), "locked/".to_string()].into();
        assert!(listed_in("big.bin", &list));
        assert!(listed_in("locked/a/b.txt", &list));
        assert!(!listed_in("lockedx/a.txt", &list));
        assert!(!listed_in("locked", &list));
        assert!(listed_in("anything", &["/".to_string()].into()));
    }
}
