//! Putting the workspace as it is now into the store's private index, and getting its tree.
//!
//! What is saved is decided here, and only here:
//!
//! * The folder is walked by this crate, never by git, and links are never entered: a
//!   symlink (or a junction, on Windows) is saved as a link, holding where it points.
//!   (git for Windows walks into junctions as if they were folders.)
//! * Anything named `.git` is never read: not the project's repository, not a nested one's.
//!   The files of a nested repository are saved as ordinary files.
//! * The project's ignore rules decide the rest: every `.gitignore` in the folder and the
//!   project's `.git/info/exclude`, asked of `git check-ignore` level by level, so an ignored
//!   folder (`node_modules`, `target`) is never walked at all.
//! * A file over [`TOO_LARGE`] is left out and listed; so is one that cannot be read.
//!
//! The index is git's stat cache: a file whose size and times have not changed since the last
//! staging is not read again, which is what makes a saved point quick when little changed.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::{Path, PathBuf};

use pp_protocol::ApiError;

use crate::git::{self, Git, Talk};
use crate::store;

/// Files larger than this are not saved.
pub const TOO_LARGE: u64 = 50 * 1024 * 1024;
/// The most entries one staging looks at (files and folders not ignored, and the ignored
/// ones it sees but does not enter).
const WALK_CEILING: usize = 2_000_000;
/// How many paths are put to `check-ignore` in one exchange.
const ASK_CHUNK: usize = 2048;
/// Retries of the staging when git cannot read a file (each leaves that file out).
const RETRIES: usize = 64;

/// The workspace as staged.
#[derive(Debug, Clone, Default)]
pub(crate) struct Staged {
    pub tree: String,
    /// Not saved: larger than [`TOO_LARGE`].
    pub too_large: Vec<String>,
    /// Not saved: could not be read (no permission, open elsewhere, a name that is not
    /// text).
    pub unreadable: Vec<String>,
}

#[derive(Debug)]
enum Kind {
    File(u64),
    Dir,
    Link(Vec<u8>),
}

#[derive(Debug)]
struct Entry {
    rel: String,
    kind: Kind,
}

/// One level of the walk: the entries of the folders in `dirs`.
fn read_level(work: &Path, dirs: &[String]) -> (Vec<Entry>, Vec<String>) {
    let mut entries = Vec::new();
    let mut unreadable = Vec::new();
    for dir in dirs {
        let full = full_path(work, dir);
        let list = match std::fs::read_dir(&full) {
            Ok(list) => list,
            Err(_) => {
                unreadable.push(format!("{dir}/"));
                continue;
            }
        };
        for item in list {
            let Ok(item) = item else {
                unreadable.push(format!("{dir}/"));
                continue;
            };
            let name = item.file_name();
            let Some(name) = name.to_str() else {
                unreadable.push(join(dir, &item.file_name().to_string_lossy()));
                continue;
            };
            if is_dot_git(name) {
                continue;
            }
            let rel = join(dir, name);
            let Ok(kind) = item.file_type() else {
                unreadable.push(rel);
                continue;
            };
            let kind = if kind.is_symlink() {
                match std::fs::read_link(item.path()) {
                    Ok(target) => Kind::Link(link_bytes(&target)),
                    Err(_) => {
                        unreadable.push(rel);
                        continue;
                    }
                }
            } else if kind.is_dir() {
                Kind::Dir
            } else if kind.is_file() {
                match item.metadata() {
                    Ok(meta) => Kind::File(meta.len()),
                    Err(_) => {
                        unreadable.push(rel);
                        continue;
                    }
                }
            } else {
                // A socket, a pipe, a device: nothing a saved point can hold.
                continue;
            };
            entries.push(Entry { rel, kind });
        }
    }
    (entries, unreadable)
}

/// Whether a name is `.git`, as the system reads it (case and, on Windows, trailing dots
/// and spaces ignored).
pub(crate) fn is_dot_git(name: &str) -> bool {
    let name = if cfg!(windows) {
        name.trim_end_matches(['.', ' '])
    } else {
        name
    };
    name.eq_ignore_ascii_case(".git")
}

fn join(dir: &str, name: &str) -> String {
    if dir.is_empty() {
        name.to_string()
    } else {
        format!("{dir}/{name}")
    }
}

/// `work` joined with a relative path with forward slashes.
pub(crate) fn full_path(work: &Path, rel: &str) -> PathBuf {
    let mut out = work.to_path_buf();
    for part in rel.split('/').filter(|p| !p.is_empty()) {
        out.push(part);
    }
    out
}

/// Where a link points, as git keeps it (forward slashes on Windows).
fn link_bytes(target: &Path) -> Vec<u8> {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        target.as_os_str().as_bytes().to_vec()
    }
    #[cfg(not(unix))]
    {
        target.to_string_lossy().replace('\\', "/").into_bytes()
    }
}

/// `git check-ignore`, kept open for one staging or one restore.
pub(crate) struct Ignores {
    talk: Talk,
}

impl Ignores {
    pub(crate) fn open(git: &Git) -> Result<Self, ApiError> {
        // `--no-index`: what is in the store's index does not make a file count as saved;
        // the rules alone decide. `-v --non-matching`: one answer for every path.
        let talk = git.open(&[
            "check-ignore",
            "--stdin",
            "-z",
            "--no-index",
            "--non-matching",
            "-v",
        ])?;
        Ok(Ignores { talk })
    }

    /// For each path, whether the project's rules ignore it.
    pub(crate) async fn ask(&mut self, paths: &[String]) -> Result<Vec<bool>, ApiError> {
        let mut answers = Vec::with_capacity(paths.len());
        for chunk in paths.chunks(ASK_CHUNK) {
            let mut data = Vec::new();
            for p in chunk {
                // A leading ':' would be read as pathspec magic; "./" keeps it a name.
                if p.starts_with(':') {
                    data.extend_from_slice(b"./");
                }
                data.extend_from_slice(p.as_bytes());
                data.push(0);
            }
            // Four fields an answer: source, line, pattern, path.
            let fields = self
                .talk
                .exchange(&data, chunk.len() * 4, 64 * 1024)
                .await?;
            for (i, answer) in fields.chunks(4).enumerate() {
                let asked = chunk[i].as_bytes();
                let echoed = answer[3].strip_prefix(b"./").unwrap_or(&answer[3]);
                if echoed != asked {
                    return Err(ApiError::internal(
                        "git's answer about the ignore rules did not match the question.",
                    ));
                }
                // A matching `!pattern` means "not ignored".
                let pattern = &answer[2];
                answers.push(!pattern.is_empty() && pattern[0] != b'!');
            }
        }
        Ok(answers)
    }
}

/// What the walk found.
struct Found {
    files: BTreeMap<String, u64>,
    links: BTreeMap<String, Vec<u8>>,
    too_large: Vec<String>,
    unreadable: Vec<String>,
}

async fn walk(git: &Git) -> Result<Found, ApiError> {
    let mut ignores = Ignores::open(git)?;
    let mut found = Found {
        files: BTreeMap::new(),
        links: BTreeMap::new(),
        too_large: Vec::new(),
        unreadable: Vec::new(),
    };
    let mut level = vec![String::new()];
    let mut seen = 0usize;
    while !level.is_empty() {
        let work = git.work.clone();
        let dirs = std::mem::take(&mut level);
        let (entries, unreadable) = tokio::task::spawn_blocking(move || read_level(&work, &dirs))
            .await
            .map_err(|_| ApiError::internal("Reading the folder stopped unexpectedly."))?;
        if unreadable.iter().any(|p| p == "/") {
            // The workspace itself: an empty saved point would be a lie.
            return Err(ApiError::invalid(
                "The project's folder can't be read, so no saved point was taken.",
            ));
        }
        found.unreadable.extend(unreadable);
        seen += entries.len();
        if seen > WALK_CEILING {
            return Err(ApiError::invalid(format!(
                "This folder has more than {WALK_CEILING} files that are not ignored, too many to \
                 save a point of. Add the folders that don't need saving to .gitignore."
            )));
        }
        let paths: Vec<String> = entries.iter().map(|e| e.rel.clone()).collect();
        let ignored = ignores.ask(&paths).await?;
        for (entry, ignored) in entries.into_iter().zip(ignored) {
            if ignored {
                continue;
            }
            match entry.kind {
                Kind::Dir => level.push(entry.rel),
                Kind::File(len) if len > TOO_LARGE => found.too_large.push(entry.rel),
                Kind::File(len) => {
                    found.files.insert(entry.rel, len);
                }
                Kind::Link(target) => {
                    found.links.insert(entry.rel, target);
                }
            }
        }
    }
    Ok(found)
}

/// One entry of the index, or of a tree (`ls-files -s -z`, `ls-tree -r -z`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Listed {
    pub mode: String,
    pub id: String,
}

/// `<mode> <id> <stage>\t<path>\0`
fn read_ls_files(out: &[u8]) -> HashMap<String, Listed> {
    out.split(|b| *b == 0)
        .filter_map(|rec| {
            let text = std::str::from_utf8(rec).ok()?;
            let (head, path) = text.split_once('\t')?;
            let mut f = head.split(' ');
            let (mode, id) = (f.next()?, f.next()?);
            Some((
                path.to_string(),
                Listed {
                    mode: mode.to_string(),
                    id: id.to_string(),
                },
            ))
        })
        .collect()
}

/// `<mode> <type> <id>\t<path>\0` (from `ls-tree -r -z`). Tests read saved points with it.
#[cfg(test)]
pub(crate) fn read_ls_tree(out: &[u8]) -> BTreeMap<String, Listed> {
    out.split(|b| *b == 0)
        .filter_map(|rec| {
            let text = std::str::from_utf8(rec).ok()?;
            let (head, path) = text.split_once('\t')?;
            let mut f = head.split(' ');
            let (mode, _kind, id) = (f.next()?, f.next()?, f.next()?);
            Some((
                path.to_string(),
                Listed {
                    mode: mode.to_string(),
                    id: id.to_string(),
                },
            ))
        })
        .collect()
}

fn nul_list<'a>(paths: impl IntoIterator<Item = &'a String>) -> Vec<u8> {
    let mut data = Vec::new();
    for p in paths {
        data.extend_from_slice(p.as_bytes());
        data.push(0);
    }
    data
}

/// The path git complained about, if it names one of `files`.
fn complained_about(err: &[u8], files: &BTreeMap<String, u64>) -> Option<String> {
    let text = String::from_utf8_lossy(err);
    for line in text.lines() {
        let mut candidates = Vec::new();
        if let Some(rest) = line.split_once("Unable to process path ").map(|(_, r)| r) {
            candidates.push(rest.trim().to_string());
        }
        for (open, close) in [("'", "'"), ("open(\"", "\")"), ("\"", "\"")] {
            if let Some((_, rest)) = line.split_once(open) {
                if let Some((inside, _)) = rest.split_once(close) {
                    candidates.push(inside.to_string());
                }
            }
        }
        if let Some((head, _)) = line.split_once(": ") {
            let head = head
                .trim_start_matches("error: ")
                .trim_start_matches("fatal: ");
            candidates.push(head.to_string());
        }
        if let Some(found) = candidates.into_iter().find(|c| files.contains_key(c)) {
            return Some(found);
        }
    }
    None
}

/// Stages the workspace as it is now and gives its tree. Holds no lock itself: the caller
/// holds the store's.
pub(crate) async fn stage(git: &Git) -> Result<Staged, ApiError> {
    {
        let git = git.clone();
        tokio::task::spawn_blocking(move || store::write_project_exclude(&git))
            .await
            .map_err(|_| {
                ApiError::internal("Reading the project's ignore rules stopped unexpectedly.")
            })??;
    }
    let mut found = walk(git).await?;
    let failed = "Saving a point of the folder failed";
    let index = read_ls_files(&git.ok(failed, &["ls-files", "-s", "-z"], None).await?.out);

    // What is in the index and no longer to be saved comes out first, so a file that became
    // a folder (or the other way round) never meets itself.
    let gone: Vec<&String> = index
        .keys()
        .filter(|p| !found.files.contains_key(*p) && !found.links.contains_key(*p))
        .collect();
    if !gone.is_empty() {
        git.ok(
            failed,
            &["update-index", "-z", "--force-remove", "--stdin"],
            Some(nul_list(gone)),
        )
        .await?;
    }

    let mut tries = 0;
    loop {
        if found.files.is_empty() {
            break;
        }
        // Every new file goes into one pack instead of a file of its own in the store
        // (`bigFileThreshold` here only; elsewhere it would make diffs call files binary).
        // On Windows that is the difference between a minute and a few seconds for the
        // first saved point of 20,000 files.
        let out = git
            .run(
                &[
                    "-c",
                    "core.bigFileThreshold=1",
                    "update-index",
                    "-z",
                    "--add",
                    "--remove",
                    "--replace",
                    "--stdin",
                ],
                Some(nul_list(found.files.keys())),
                git::LIMIT,
            )
            .await?;
        if out.ok() {
            break;
        }
        tries += 1;
        match complained_about(&out.err, &found.files) {
            Some(path) if tries <= RETRIES => {
                found.files.remove(&path);
                found.unreadable.push(path);
            }
            _ => return Err(ApiError::internal(format!("{failed}: {}", out.why()))),
        }
    }

    // Links: stored as a blob holding where they point, written only when that changed.
    let mut info = Vec::new();
    for (path, target) in &found.links {
        let id = git::blob_id(target);
        if index
            .get(path)
            .is_some_and(|l| l.mode == "120000" && l.id == id)
        {
            continue;
        }
        let written = git
            .ok(
                failed,
                &["hash-object", "-w", "--no-filters", "--stdin"],
                Some(target.clone()),
            )
            .await?
            .line();
        if written != id {
            return Err(ApiError::internal(
                "git stored a link differently than expected, so no saved point was taken.",
            ));
        }
        info.extend_from_slice(format!("120000 {id}\t{path}").as_bytes());
        info.push(0);
    }
    if !info.is_empty() {
        git.ok(failed, &["update-index", "-z", "--index-info"], Some(info))
            .await?;
    }

    let tree = git.ok(failed, &["write-tree"], None).await?.line();
    if !git::is_id(&tree) {
        return Err(ApiError::internal(
            "git gave back something that is not a tree, so no saved point was taken.",
        ));
    }
    let mut unreadable: BTreeSet<String> = found.unreadable.into_iter().collect();
    unreadable.retain(|p| !p.is_empty());
    Ok(Staged {
        tree,
        too_large: found.too_large,
        unreadable: unreadable.into_iter().collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reading_what_git_prints() {
        let idx = read_ls_files(
            b"100644 ce013625030ba8dba906f756967f9e9ca394464a 0\tsrc/a b.rs\x00120000 e69de29bb2d1d6434b8b29ae775ad8c2e48c5391 0\tlink\0",
        );
        assert_eq!(idx.len(), 2);
        assert_eq!(idx["src/a b.rs"].mode, "100644");
        assert_eq!(idx["link"].id, "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        let tree = read_ls_tree(b"100755 blob ce013625030ba8dba906f756967f9e9ca394464a\trun.sh\0");
        assert_eq!(tree["run.sh"].mode, "100755");
    }

    #[test]
    fn dot_git_is_known_in_every_spelling() {
        assert!(is_dot_git(".git"));
        assert!(is_dot_git(".GIT"));
        assert!(!is_dot_git(".gitignore"));
        assert!(!is_dot_git("git"));
        #[cfg(windows)]
        assert!(is_dot_git(".git. "));
    }

    #[test]
    fn the_file_git_could_not_read_is_found_in_its_words() {
        let files: BTreeMap<String, u64> =
            [("a b.txt".to_string(), 1), ("locked.bin".to_string(), 2)].into();
        assert_eq!(
            complained_about(b"error: open(\"locked.bin\"): Permission denied\nerror: unable to index file 'locked.bin'\nfatal: Unable to process path locked.bin\n", &files),
            Some("locked.bin".to_string())
        );
        assert_eq!(complained_about(b"fatal: something else\n", &files), None);
    }
}
