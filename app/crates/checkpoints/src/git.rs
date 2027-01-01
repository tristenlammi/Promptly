//! Running the person's `git` on a store, sealed off from everything of theirs.
//!
//! Every git this crate starts is built by [`Git::command`]: the store as `--git-dir`, the
//! workspace as `--work-tree`, the store's private index, and a fixed set of settings that
//! leave nothing to the person's setup. What that promises:
//!
//! * No configuration of theirs is read: not the system's, not their global one (both are
//!   pointed at an empty file of the store's, and `HOME` at an empty folder for a git too old
//!   to know `GIT_CONFIG_GLOBAL`), not the project's `.git/config` (the store is the git
//!   directory). Every `GIT_*` variable of the environment is removed first.
//! * No hook runs (`core.hooksPath` is an empty folder), no fsmonitor, no pager, no prompt,
//!   no signing, no automatic `gc`.
//! * No content filter runs and no line ending is changed: the store's `info/attributes`
//!   (which wins over every `.gitattributes`) unsets `filter`, `text`, `ident` and
//!   `working-tree-encoding` for every path, and `core.autocrlf` is off. Files are stored as
//!   the bytes on disk, LFS pointers and all.
//! * Every git has a time limit and is ended, with its children, when it is passed or when
//!   what started it is dropped.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use pp_proc::Tree;
use pp_protocol::ApiError;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{ChildStdin, ChildStdout, Command};

/// The time one ordinary git command is given.
pub(crate) const LIMIT: Duration = Duration::from_secs(300);
/// The time the store's upkeep (`repack`, `prune`) is given.
pub(crate) const UPKEEP_LIMIT: Duration = Duration::from_secs(900);
/// The most a git command's output is read into memory.
const OUTPUT_CAP: usize = 256 * 1024 * 1024;
/// The most of git's error output kept (and shown, shortened, in a message).
const ERR_CAP: usize = 64 * 1024;

/// The settings every git of this crate runs with (see the module's notes).
fn settings() -> Vec<&'static str> {
    let mut list = vec![
        "core.autocrlf=false",
        "core.safecrlf=false",
        "core.eol=lf",
        "core.longpaths=true",
        // Links are read with lstat and stored as links; never followed. `true` also keeps a
        // link that became a plain file from being stored as a link (what `false` does).
        "core.symlinks=true",
        "core.fsmonitor=false",
        "core.untrackedCache=false",
        "core.splitIndex=false",
        "core.sparseCheckout=false",
        "core.quotePath=false",
        "core.pager=cat",
        "core.protectNTFS=true",
        "core.protectHFS=true",
        "index.sparse=false",
        "commit.gpgSign=false",
        "tag.gpgSign=false",
        "gc.auto=0",
        "maintenance.auto=false",
        "color.ui=false",
        "diff.renameLimit=2000",
        "user.name=Saved points",
        "user.email=saved-points@localhost",
    ];
    // On Windows the executable bit is not real; on Linux it is part of a file.
    if cfg!(windows) {
        list.push("core.fileMode=false");
    } else {
        list.push("core.fileMode=true");
    }
    list
}

/// What the store's `info/attributes` says: for every path, no filter, no line ending
/// conversion, no keyword expansion, no re-encoding.
pub(crate) const ATTRIBUTES: &str = "* -filter -text -eol -ident -working-tree-encoding -crlf\n";

/// The words a person sees when git is not there.
pub(crate) fn not_installed() -> ApiError {
    ApiError::internal(if cfg!(target_os = "macos") {
        "Saved points need git, and git isn't installed on this Mac. \
         Open Terminal and run `xcode-select --install`."
    } else {
        "Saved points need git, and git isn't installed on this computer (or isn't on its PATH). \
         Install it from git-scm.com, then restart the app."
    })
}

/// What one git command left.
#[derive(Debug)]
pub(crate) struct Out {
    pub code: Option<i32>,
    pub out: Vec<u8>,
    pub err: Vec<u8>,
}

impl Out {
    pub(crate) fn ok(&self) -> bool {
        self.code == Some(0)
    }

    /// git's own words, shortened, for a message.
    pub(crate) fn why(&self) -> String {
        let text = String::from_utf8_lossy(&self.err);
        let text = text.trim();
        let short: String = text.chars().take(300).collect();
        if short.is_empty() {
            "git stopped without saying why.".to_string()
        } else {
            short
        }
    }

    pub(crate) fn line(&self) -> String {
        String::from_utf8_lossy(&self.out).trim().to_string()
    }
}

/// Tests: settings and environment a hostile setup would give git, by workspace.
#[cfg(test)]
pub(crate) type Hostile = (Vec<String>, Vec<(String, String)>);
#[cfg(test)]
pub(crate) static HOSTILE: std::sync::LazyLock<
    std::sync::Mutex<std::collections::HashMap<PathBuf, Hostile>>,
> = std::sync::LazyLock::new(Default::default);

/// One store and the workspace it saves, as git is told about them.
#[derive(Debug, Clone)]
pub(crate) struct Git {
    pub store: PathBuf,
    pub work: PathBuf,
    /// Settings put before this crate's own, as a person's global configuration would be.
    /// Tests use it to prove that such settings cannot run anything.
    #[cfg(test)]
    pub hostile_config: Vec<String>,
    /// Variables put in the environment before it is cleaned, as a person's shell would.
    #[cfg(test)]
    pub hostile_env: Vec<(String, String)>,
}

impl Git {
    pub(crate) fn new(store: PathBuf, work: PathBuf) -> Self {
        #[cfg(test)]
        let (hostile_config, hostile_env) = HOSTILE
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&work)
            .cloned()
            .unwrap_or_default();
        Git {
            store,
            work,
            #[cfg(test)]
            hostile_config,
            #[cfg(test)]
            hostile_env,
        }
    }

    pub(crate) fn index(&self) -> PathBuf {
        self.store.join("pp-index")
    }
    pub(crate) fn empty_file(&self) -> PathBuf {
        self.store.join("pp-empty")
    }
    pub(crate) fn hooks_dir(&self) -> PathBuf {
        self.store.join("pp-hooks")
    }
    pub(crate) fn home_dir(&self) -> PathBuf {
        self.store.join("pp-home")
    }

    /// A git command on this store, sealed off as the module's notes say.
    pub(crate) fn command<S: AsRef<OsStr>>(&self, args: &[S]) -> Command {
        self.command_for(args, true)
    }

    /// [`Git::command`], with or without naming the store and the workspace (`git init`
    /// makes the store and must not be told about a work tree).
    fn command_for<S: AsRef<OsStr>>(&self, args: &[S], dirs: bool) -> Command {
        let mut cmd = Command::new("git");
        #[cfg(test)]
        for (k, v) in &self.hostile_env {
            cmd.env(k, v);
        }
        let inherited: Vec<OsString> = std::env::vars_os().map(|(k, _)| k).collect();
        #[cfg(test)]
        let inherited: Vec<OsString> = inherited
            .into_iter()
            .chain(self.hostile_env.iter().map(|(k, _)| OsString::from(k)))
            .collect();
        for key in inherited {
            if key
                .to_string_lossy()
                .to_ascii_uppercase()
                .starts_with("GIT_")
            {
                cmd.env_remove(&key);
            }
        }
        let empty = self.empty_file();
        let home = self.home_dir();
        cmd.env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_SYSTEM", &empty)
            .env("GIT_CONFIG_GLOBAL", &empty)
            .env("GIT_ATTR_NOSYSTEM", "1")
            .env("GIT_NO_REPLACE_OBJECTS", "1")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_OPTIONAL_LOCKS", "0")
            .env("GIT_INDEX_FILE", self.index())
            .env("GIT_AUTHOR_NAME", "Saved points")
            .env("GIT_AUTHOR_EMAIL", "saved-points@localhost")
            .env("GIT_COMMITTER_NAME", "Saved points")
            .env("GIT_COMMITTER_EMAIL", "saved-points@localhost")
            .env("HOME", &home)
            .env("XDG_CONFIG_HOME", &home)
            .env_remove("PAGER");
        cmd.arg("--no-pager");
        // Paths are paths, never patterns. (`check-ignore` refuses this; it takes its paths
        // as they are anyway.)
        if args.first().map(|a| a.as_ref()) != Some(OsStr::new("check-ignore")) {
            cmd.arg("--literal-pathspecs");
        }
        if dirs {
            cmd.arg(join_arg("--git-dir=", &self.store));
            cmd.arg(join_arg("--work-tree=", &self.work));
        }
        #[cfg(test)]
        for setting in &self.hostile_config {
            cmd.arg("-c").arg(setting);
        }
        for setting in settings() {
            cmd.arg("-c").arg(setting);
        }
        cmd.arg("-c")
            .arg(join_arg("core.hooksPath=", &self.hooks_dir()));
        cmd.arg("-c").arg(join_arg("core.attributesFile=", &empty));
        cmd.arg("-c").arg(join_arg("core.excludesFile=", &empty));
        cmd.args(args);
        // Run from inside the store, never from the person's folder.
        cmd.current_dir(&self.store);
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        pp_proc::prepare(&mut cmd);
        cmd
    }

    /// Runs one git command to its end (or its time limit), handing it `input`.
    pub(crate) async fn run<S: AsRef<OsStr>>(
        &self,
        args: &[S],
        input: Option<Vec<u8>>,
        limit: Duration,
    ) -> Result<Out, ApiError> {
        self.execute(self.command(args), input, limit).await
    }

    /// Makes the store's bare repository (no hooks or samples copied into it).
    pub(crate) async fn init(&self) -> Result<(), ApiError> {
        let args: Vec<OsString> = vec![
            "init".into(),
            "--bare".into(),
            "--quiet".into(),
            "--object-format=sha1".into(),
            join_arg("--template=", &self.home_dir()),
            self.store.as_os_str().to_os_string(),
        ];
        let out = self
            .execute(self.command_for(&args, false), None, LIMIT)
            .await?;
        if !out.ok() {
            return Err(ApiError::internal(format!(
                "The saved points could not be set up: {}",
                out.why()
            )));
        }
        Ok(())
    }

    async fn execute(
        &self,
        cmd: Command,
        input: Option<Vec<u8>>,
        limit: Duration,
    ) -> Result<Out, ApiError> {
        let limits = pp_proc::Limits {
            time: limit,
            stdout: OUTPUT_CAP,
            stderr: ERR_CAP,
        };
        if !pp_proc::git_is_there() {
            return Err(not_installed());
        }
        match pp_proc::run(cmd, input, limits).await {
            Ok(out) if out.stdout_cut => Err(ApiError::internal(
                "git gave back more than the saved points can read at once.",
            )),
            Ok(out) => Ok(Out {
                code: out.status.code(),
                out: out.stdout,
                err: out.stderr,
            }),
            Err(pp_proc::RunError::Spawn(e)) => Err(spawn_error(e)),
            Err(pp_proc::RunError::Wait(_)) => Err(broken()),
            Err(pp_proc::RunError::TimedOut(limit)) => Err(timed_out(limit)),
        }
    }

    /// Runs one git command and wants it to succeed. `what` starts the message if it fails
    /// ("Saving a point of the folder failed").
    pub(crate) async fn ok<S: AsRef<OsStr>>(
        &self,
        what: &str,
        args: &[S],
        input: Option<Vec<u8>>,
    ) -> Result<Out, ApiError> {
        let out = self.run(args, input, LIMIT).await?;
        if !out.ok() {
            return Err(ApiError::internal(format!("{what}: {}", out.why())));
        }
        Ok(out)
    }

    /// Starts a git that is talked to line by line (`cat-file --batch`, `check-ignore
    /// --stdin`). Each exchange has its own time limit.
    pub(crate) fn open<S: AsRef<OsStr>>(&self, args: &[S]) -> Result<Talk, ApiError> {
        let mut cmd = self.command(args);
        cmd.stdin(Stdio::piped()).stderr(Stdio::null());
        let mut tree = spawn(&mut cmd)?;
        let stdin = tree.child.stdin.take().ok_or_else(broken)?;
        let stdout = tree.child.stdout.take().ok_or_else(broken)?;
        Ok(Talk {
            _tree: tree,
            stdin: Some(stdin),
            stdout: BufReader::with_capacity(64 * 1024, stdout),
        })
    }
}

/// A git process that is handed questions and read answers from, kept open between them.
/// It ends when this is dropped.
pub(crate) struct Talk {
    _tree: Tree,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl Talk {
    pub(crate) async fn send(&mut self, data: &[u8]) -> Result<(), ApiError> {
        let pipe = self.stdin.as_mut().ok_or_else(broken)?;
        let write = async {
            pipe.write_all(data).await?;
            pipe.flush().await
        };
        match tokio::time::timeout(LIMIT, write).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(_)) => Err(broken()),
            Err(_) => Err(timed_out(LIMIT)),
        }
    }

    /// Reads up to and including `end`, at most `cap` bytes.
    pub(crate) async fn read_until(&mut self, end: u8, cap: usize) -> Result<Vec<u8>, ApiError> {
        let mut buf = Vec::new();
        let read = async {
            let mut limited = (&mut self.stdout).take(cap as u64);
            limited.read_until(end, &mut buf).await
        };
        match tokio::time::timeout(LIMIT, read).await {
            Ok(Ok(n)) if n > 0 && buf.last() == Some(&end) => {
                buf.pop();
                Ok(buf)
            }
            Ok(_) => Err(broken()),
            Err(_) => Err(timed_out(LIMIT)),
        }
    }

    /// Hands git `data` and, at the same time, reads `count` answers that each end in a NUL
    /// (at most `cap` bytes each). Writing and reading together means neither side can
    /// wait on the other with a full pipe.
    pub(crate) async fn exchange(
        &mut self,
        data: &[u8],
        count: usize,
        cap: usize,
    ) -> Result<Vec<Vec<u8>>, ApiError> {
        let pipe = self.stdin.as_mut().ok_or_else(broken)?;
        let stdout = &mut self.stdout;
        let write = async {
            pipe.write_all(data).await?;
            pipe.flush().await
        };
        let read = async {
            let mut fields = Vec::with_capacity(count);
            for _ in 0..count {
                let mut buf = Vec::new();
                let n = (&mut *stdout)
                    .take(cap as u64)
                    .read_until(0, &mut buf)
                    .await?;
                if n == 0 || buf.last() != Some(&0) {
                    return Err(std::io::Error::other("git's answer was cut short"));
                }
                buf.pop();
                fields.push(buf);
            }
            Ok::<_, std::io::Error>(fields)
        };
        let both = async { tokio::join!(write, read) };
        match tokio::time::timeout(LIMIT, both).await {
            Ok((Ok(()), Ok(fields))) => Ok(fields),
            Ok(_) => Err(broken()),
            Err(_) => Err(timed_out(LIMIT)),
        }
    }

    pub(crate) async fn read_exact(&mut self, n: usize) -> Result<Vec<u8>, ApiError> {
        let mut buf = vec![0u8; n];
        match tokio::time::timeout(LIMIT, self.stdout.read_exact(&mut buf)).await {
            Ok(Ok(_)) => Ok(buf),
            Ok(Err(_)) => Err(broken()),
            Err(_) => Err(timed_out(LIMIT)),
        }
    }

    /// Passes over `n` bytes without keeping them.
    pub(crate) async fn skip(&mut self, n: u64) -> Result<(), ApiError> {
        let mut limited = (&mut self.stdout).take(n);
        let mut sink = tokio::io::sink();
        let skip = tokio::io::copy(&mut limited, &mut sink);
        match tokio::time::timeout(LIMIT, skip).await {
            Ok(Ok(got)) if got == n => Ok(()),
            Ok(_) => Err(broken()),
            Err(_) => Err(timed_out(LIMIT)),
        }
    }
}

/// Start `cmd` as a tree (it and everything it starts end when the [`Tree`] is dropped).
pub(crate) fn spawn(cmd: &mut Command) -> Result<Tree, ApiError> {
    if !pp_proc::git_is_there() {
        return Err(not_installed());
    }
    Tree::spawn(cmd).map_err(spawn_error)
}

fn spawn_error(e: std::io::Error) -> ApiError {
    if e.kind() == std::io::ErrorKind::NotFound {
        not_installed()
    } else {
        ApiError::internal(format!(
            "git could not be started for the saved points ({e})."
        ))
    }
}

fn broken() -> ApiError {
    ApiError::internal("git stopped answering while working on the saved points.")
}

fn timed_out(limit: Duration) -> ApiError {
    ApiError::internal(format!(
        "git took longer than {} seconds on the saved points and was stopped.",
        limit.as_secs()
    ))
}

/// `prefix` followed by a path, as one argument.
fn join_arg(prefix: &str, path: &Path) -> OsString {
    let mut arg = OsString::from(prefix);
    arg.push(path.as_os_str());
    arg
}

/// Whether `id` looks like an object id of the store (sha1, 40 hex digits).
pub(crate) fn is_id(id: &str) -> bool {
    id.len() == 40 && id.bytes().all(|b| b.is_ascii_hexdigit())
}

/// git's id for a blob holding `data`.
pub(crate) fn blob_id(data: &[u8]) -> String {
    use sha1::{Digest, Sha1};
    let mut h = Sha1::new();
    h.update(format!("blob {}\0", data.len()).as_bytes());
    h.update(data);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_ids_everyone_knows() {
        assert_eq!(blob_id(b""), "e69de29bb2d1d6434b8b29ae775ad8c2e48c5391");
        assert_eq!(
            blob_id(b"hello\n"),
            "ce013625030ba8dba906f756967f9e9ca394464a"
        );
        assert!(is_id("ce013625030ba8dba906f756967f9e9ca394464a"));
        assert!(!is_id("HEAD"));
        assert!(!is_id("ce013625030ba8dba906f756967f9e9ca394464"));
    }

    #[test]
    fn the_environment_of_the_person_is_not_passed_on() {
        let mut git = Git::new(PathBuf::from("store"), PathBuf::from("work"));
        git.hostile_env = vec![
            (
                "GIT_CONFIG_PARAMETERS".into(),
                "'core.hookspath'='/evil'".into(),
            ),
            ("GIT_DIR".into(), "/evil".into()),
            ("git_exec_path".into(), "/evil".into()),
        ];
        let cmd = git.command(&["status"]);
        let envs: Vec<(String, Option<String>)> = cmd
            .as_std()
            .get_envs()
            .map(|(k, v)| {
                (
                    k.to_string_lossy().to_string(),
                    v.map(|v| v.to_string_lossy().to_string()),
                )
            })
            .collect();
        for bad in ["GIT_CONFIG_PARAMETERS", "GIT_DIR", "git_exec_path"] {
            let last = envs.iter().rev().find(|(k, _)| k.eq_ignore_ascii_case(bad));
            assert!(
                matches!(last, Some((_, None))),
                "{bad} is passed on: {last:?}"
            );
        }
        let args: Vec<String> = cmd
            .as_std()
            .get_args()
            .map(|a| a.to_string_lossy().to_string())
            .collect();
        assert!(args.iter().any(|a| a.starts_with("core.hooksPath=")));
        assert!(args.contains(&"commit.gpgSign=false".to_string()));
        assert!(args.contains(&"core.autocrlf=false".to_string()));
    }
}
