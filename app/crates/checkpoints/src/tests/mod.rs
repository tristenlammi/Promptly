//! Tests with real temporary folders and the real `git` program. Every test that needs git
//! says so and passes over itself when git is not installed.

mod hostile;
mod restore_safety;
mod round_trip;
mod store_rules;
mod timing;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use crate::Checkpoints;

pub(crate) fn git_present() -> bool {
    std::process::Command::new("git")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success())
}

/// Passes over the test (with a clear line) when git is not installed.
macro_rules! need_git {
    () => {
        if !crate::tests::git_present() {
            eprintln!("SKIPPED: git is not installed on this computer, so this test did not run.");
            return;
        }
    };
}
pub(crate) use need_git;

/// A data folder, a workspace and the saved points, all in one temporary folder.
pub(crate) struct Fixture {
    pub tmp: tempfile::TempDir,
    pub ws: PathBuf,
    pub cps: Checkpoints,
}

impl Fixture {
    pub fn new() -> Self {
        let tmp = tempfile::tempdir().expect("temp dir");
        let ws = tmp.path().join("work space");
        std::fs::create_dir_all(&ws).unwrap();
        let data = tmp.path().join("data");
        std::fs::create_dir_all(&data).unwrap();
        let ws = crate::store::plain(ws.canonicalize().unwrap());
        let cps = Checkpoints::open(&data);
        Fixture { tmp, ws, cps }
    }

    pub fn write(&self, rel: &str, data: impl AsRef<[u8]>) {
        let path = self.path(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, data).unwrap();
    }

    pub fn read(&self, rel: &str) -> Vec<u8> {
        std::fs::read(self.path(rel)).unwrap_or_else(|e| panic!("{rel}: {e}"))
    }

    pub fn exists(&self, rel: &str) -> bool {
        std::fs::symlink_metadata(self.path(rel)).is_ok()
    }

    pub fn path(&self, rel: &str) -> PathBuf {
        crate::stage::full_path(&self.ws, rel)
    }

    /// The store's directory for this workspace.
    pub fn store(&self) -> PathBuf {
        crate::store::store_dir(self.cps.root(), &self.ws)
    }

    /// Every file under the workspace (not entering `.git` unless asked), path to content.
    pub fn snapshot(&self) -> BTreeMap<String, Vec<u8>> {
        snapshot(&self.ws, false)
    }

    /// The files a saved point holds (`ls-tree`), path to mode.
    pub async fn listed(&self, id: &str) -> BTreeMap<String, String> {
        let git = crate::git::Git::new(self.store(), self.ws.clone());
        let out = git
            .ok("ls-tree", &["ls-tree", "-r", "-z", id], None)
            .await
            .unwrap();
        crate::stage::read_ls_tree(&out.out)
            .into_iter()
            .map(|(k, v)| (k, v.mode))
            .collect()
    }
}

/// Every file and link under `root`: relative path to content (a link: "LINK:" + target).
/// Folders are listed too ("DIR"), so an extra empty folder shows.
pub(crate) fn snapshot(root: &Path, into_git: bool) -> BTreeMap<String, Vec<u8>> {
    let mut out = BTreeMap::new();
    let mut todo = vec![(root.to_path_buf(), String::new())];
    while let Some((dir, rel)) = todo.pop() {
        for item in std::fs::read_dir(&dir).unwrap() {
            let item = item.unwrap();
            let name = item.file_name().to_string_lossy().to_string();
            if !into_git && name == ".git" {
                continue;
            }
            let r = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            let kind = item.file_type().unwrap();
            if kind.is_symlink() {
                let target = std::fs::read_link(item.path()).unwrap();
                out.insert(r, format!("LINK:{}", target.display()).into_bytes());
            } else if kind.is_dir() {
                out.insert(r.clone(), b"DIR".to_vec());
                todo.push((item.path(), r));
            } else {
                out.insert(r, std::fs::read(item.path()).unwrap());
            }
        }
    }
    out
}

/// A hash of everything under `dir` (names, kinds and bytes), `.git` included.
pub(crate) fn hash_tree(dir: &Path) -> String {
    use sha1::{Digest, Sha1};
    let mut h = Sha1::new();
    for (path, data) in snapshot(dir, true) {
        h.update(path.as_bytes());
        h.update([0]);
        h.update(&data);
        h.update([0]);
    }
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Runs the person's git in a project, for setting up a test repository: isolated from this
/// computer's configuration, with a fixed identity.
pub(crate) fn project_git(dir: &Path, args: &[&str]) {
    let empty = dir.parent().unwrap().join("project-git-empty-config");
    if !empty.exists() {
        std::fs::write(&empty, "").unwrap();
    }
    let mut cmd = std::process::Command::new("git");
    for (k, _) in std::env::vars_os() {
        if k.to_string_lossy().to_ascii_uppercase().starts_with("GIT_") {
            cmd.env_remove(k);
        }
    }
    let out = cmd
        .env("GIT_CONFIG_GLOBAL", &empty)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .args([
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@localhost",
            "-c",
            "commit.gpgSign=false",
            "-c",
            "core.autocrlf=false",
            "-c",
            "init.defaultBranch=main",
        ])
        .args(args)
        .current_dir(dir)
        .output()
        .unwrap();
    assert!(
        out.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&out.stderr)
    );
}

/// Makes a link to a folder: a symlink on Unix, a junction on Windows (which needs no
/// special permission there).
pub(crate) fn dir_link(link: &Path, to: &Path) {
    #[cfg(unix)]
    std::os::unix::fs::symlink(to, link).unwrap();
    #[cfg(windows)]
    {
        let out = std::process::Command::new("cmd")
            .arg("/C")
            .arg("mklink")
            .arg("/J")
            .arg(link)
            .arg(to)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "mklink: {}",
            String::from_utf8_lossy(&out.stdout)
        );
    }
}
