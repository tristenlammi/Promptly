//! Tests against real temporary repositories made with the `git` program.
//!
//! Every test makes its own folders with `tempfile` and never touches this repository's own
//! git state. The whole suite is skipped, with a message, when `git` is not on the PATH.

use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;

use pp_protocol::api::git::*;
use pp_protocol::{codes, ApiError, ChangeKind, Method, WorkspaceRef};
use pp_rpc::{Ctx, Events, FixedWorkspaces, Router};
use tempfile::TempDir;

use crate::watch::{WatchConfig, Watchers};
use crate::{
    current_branch, default_branch, free_branch_name, is_repo, worktree_add, worktree_remove,
};

fn have(program: &str) -> bool {
    Command::new(program)
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

macro_rules! need_git {
    () => {
        if !have("git") {
            eprintln!("SKIPPED: `git` is not on the PATH, so the pp-git tests were not run.");
            return;
        }
    };
}

fn git_cmd(dir: &Path) -> Command {
    let mut c = Command::new("git");
    for var in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    ] {
        c.env_remove(var);
    }
    c.current_dir(dir).env("GIT_TERMINAL_PROMPT", "0");
    c
}

/// Runs git for the test's own setup; panics if it fails.
fn sh(dir: &Path, args: &[&str]) -> String {
    let out = git_cmd(dir).args(args).output().expect("git runs");
    assert!(
        out.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    String::from_utf8_lossy(&out.stdout).trim().to_owned()
}

/// Runs git and says whether it succeeded.
fn sh_ok(dir: &Path, args: &[&str]) -> bool {
    git_cmd(dir)
        .args(args)
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn configure(dir: &Path) {
    sh(dir, &["config", "user.name", "Test Person"]);
    sh(dir, &["config", "user.email", "test@example.com"]);
    sh(dir, &["config", "commit.gpgsign", "false"]);
    sh(dir, &["config", "core.autocrlf", "false"]);
}

struct Repo {
    _tmp: TempDir,
    dir: PathBuf,
}

fn new_repo() -> Repo {
    let tmp = tempfile::tempdir().expect("temp folder");
    let dir = tmp.path().join("repo");
    std::fs::create_dir_all(&dir).unwrap();
    sh(&dir, &["init", "-q", "-b", "main"]);
    configure(&dir);
    Repo { _tmp: tmp, dir }
}

/// A repository with one commit holding `a.txt`.
fn repo_with_commit() -> Repo {
    let r = new_repo();
    write(&r.dir, "a.txt", "1\n2\n3\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "first"]);
    r
}

fn write(dir: &Path, rel: &str, content: &str) {
    let path = dir.join(rel);
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).unwrap();
    }
    std::fs::write(path, content).unwrap();
}

fn ws() -> WorkspaceRef {
    WorkspaceRef::Project {
        project_id: "p".into(),
    }
}

struct Svc {
    router: Router,
    events: Events,
}

fn svc_with(dir: &Path, cfg: WatchConfig) -> Svc {
    let (workspaces, _) = FixedWorkspaces::project(dir);
    let events = Events::new();
    let ctx = Ctx {
        events: events.clone(),
        workspaces,
        data_dir: dir.join("data-unused"),
    };
    let mut router = Router::new();
    crate::serve::register_with(&mut router, &ctx, cfg);
    Svc { router, events }
}

fn svc(dir: &Path) -> Svc {
    svc_with(dir, WatchConfig::default())
}

impl Svc {
    async fn call<M: Method>(&self, params: M::Params) -> Result<M::Result, ApiError> {
        let value = self
            .router
            .dispatch(M::NAME, serde_json::to_value(params).unwrap())
            .await?;
        Ok(serde_json::from_value(value).expect("the result decodes"))
    }

    async fn st(&self) -> GitStatus {
        self.call::<GitStatusGet>(GitRef { workspace: ws() })
            .await
            .unwrap()
    }

    async fn stage(&self, paths: &[&str]) -> Result<GitStatus, ApiError> {
        self.call::<GitStage>(paths_params(paths)).await
    }

    async fn unstage(&self, paths: &[&str]) -> Result<GitStatus, ApiError> {
        self.call::<GitUnstage>(paths_params(paths)).await
    }

    async fn discard(&self, paths: &[&str]) -> Result<GitStatus, ApiError> {
        self.call::<GitDiscard>(paths_params(paths)).await
    }

    async fn commit(&self, message: &str, all: bool) -> Result<GitCommitResult, ApiError> {
        self.call::<GitCommit>(GitCommitParams {
            workspace: ws(),
            message: message.into(),
            all,
        })
        .await
    }

    async fn diff(
        &self,
        against: GitDiffBase,
        path: Option<&str>,
        summary_only: bool,
    ) -> Result<Vec<pp_protocol::FileDiff>, ApiError> {
        Ok(self
            .call::<GitDiff>(GitDiffParams {
                workspace: ws(),
                against,
                path: path.map(str::to_owned),
                summary_only,
            })
            .await?
            .files)
    }

    async fn checkout(
        &self,
        branch: &str,
        create: bool,
        from: Option<&str>,
    ) -> Result<GitStatus, ApiError> {
        self.call::<GitCheckout>(GitCheckoutParams {
            workspace: ws(),
            branch: branch.into(),
            create,
            from: from.map(str::to_owned),
        })
        .await
    }

    async fn plain<M: Method<Params = GitRef>>(&self) -> Result<M::Result, ApiError> {
        self.call::<M>(GitRef { workspace: ws() }).await
    }
}

fn paths_params(paths: &[&str]) -> GitPathsParams {
    GitPathsParams {
        workspace: ws(),
        paths: paths.iter().map(|p| (*p).to_owned()).collect(),
    }
}

fn file<'a>(s: &'a GitStatus, path: &str) -> &'a GitFile {
    s.files
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| panic!("{path} is not in {:?}", s.files))
}

fn diff_of<'a>(files: &'a [pp_protocol::FileDiff], path: &str) -> &'a pp_protocol::FileDiff {
    files
        .iter()
        .find(|f| f.path == path)
        .unwrap_or_else(|| panic!("{path} is not in the diff"))
}

#[test]
fn every_git_method_is_served() {
    let (workspaces, _) = FixedWorkspaces::project(std::env::temp_dir());
    let ctx = Ctx {
        events: Events::new(),
        workspaces,
        data_dir: std::env::temp_dir(),
    };
    let mut router = Router::new();
    crate::register(&mut router, &ctx);
    let missing: Vec<_> = router
        .missing()
        .into_iter()
        .filter(|m| m.starts_with("git."))
        .collect();
    assert!(missing.is_empty(), "not served: {missing:?}");
}

#[test]
fn a_missing_git_is_one_clear_sentence() {
    let e = crate::run::RunError::Missing.into_git_error();
    assert_eq!(e.code, "git_not_installed");
    assert!(e.message.contains("isn't installed"));
}

// ---- status ----

#[tokio::test]
async fn status_of_a_folder_that_is_not_a_repository() {
    need_git!();
    let tmp = tempfile::tempdir().unwrap();
    let s = svc(tmp.path());
    let st = s.st().await;
    assert!(!st.is_repo);
    assert!(st.files.is_empty());
    assert!(!is_repo(tmp.path()).await);
    assert_eq!(current_branch(tmp.path()).await, None);
    let err = s
        .call::<GitBranches>(GitRef { workspace: ws() })
        .await
        .unwrap_err();
    assert_eq!(err.code, "git_not_a_repo");
}

#[tokio::test]
async fn status_in_every_state() {
    need_git!();
    let r = new_repo();
    let s = svc(&r.dir);

    // no commits yet
    let st = s.st().await;
    assert!(st.is_repo);
    assert_eq!(st.branch.as_deref(), Some("main"));
    assert_eq!(st.head, None);
    assert_eq!(st.last_commit_subject, None);
    assert!(st.files.is_empty());
    assert!(!st.has_remote);

    // untracked
    write(&r.dir, "a.txt", "one\ntwo\n");
    let st = s.st().await;
    let f = file(&st, "a.txt");
    assert!(f.untracked);
    assert_eq!(f.unstaged, Some(ChangeKind::Added));
    assert_eq!(f.added, 2);

    // staged, still no commit
    sh(&r.dir, &["add", "-A"]);
    let st = s.st().await;
    let f = file(&st, "a.txt");
    assert_eq!(f.staged, Some(ChangeKind::Added));
    assert!(!f.untracked);
    assert_eq!(f.added, 2);

    // clean after a commit
    sh(&r.dir, &["commit", "-q", "-m", "first"]);
    let st = s.st().await;
    assert!(st.files.is_empty());
    assert!(st.head.is_some());
    assert_eq!(st.last_commit_subject.as_deref(), Some("first"));

    // unstaged change with counts
    write(&r.dir, "a.txt", "one\nTWO\nthree\n");
    let st = s.st().await;
    let f = file(&st, "a.txt");
    assert_eq!(f.unstaged, Some(ChangeKind::Modified));
    assert_eq!(f.staged, None);
    assert_eq!((f.added, f.removed), (2, 1));

    // staged and unstaged at once
    sh(&r.dir, &["add", "a.txt"]);
    write(&r.dir, "a.txt", "x\n");
    let st = s.st().await;
    let f = file(&st, "a.txt");
    assert_eq!(f.staged, Some(ChangeKind::Modified));
    assert_eq!(f.unstaged, Some(ChangeKind::Modified));

    // renamed
    sh(&r.dir, &["checkout", "-q", "--", "a.txt"]);
    sh(&r.dir, &["reset", "-q"]);
    sh(&r.dir, &["mv", "a.txt", "b.txt"]);
    let st = s.st().await;
    let f = file(&st, "b.txt");
    assert_eq!(f.staged, Some(ChangeKind::Renamed));
    assert_eq!(f.old_path.as_deref(), Some("a.txt"));
    sh(&r.dir, &["commit", "-q", "-m", "rename"]);

    // detached
    sh(&r.dir, &["checkout", "-q", "--detach"]);
    let st = s.st().await;
    assert_eq!(st.branch, None);
    assert!(st.head.is_some());
    sh(&r.dir, &["checkout", "-q", "main"]);
}

#[tokio::test]
async fn status_of_a_conflict_and_a_merge_in_progress() {
    need_git!();
    let r = repo_with_commit();
    sh(&r.dir, &["checkout", "-q", "-b", "other"]);
    write(&r.dir, "a.txt", "other\n");
    sh(&r.dir, &["commit", "-q", "-am", "other"]);
    sh(&r.dir, &["checkout", "-q", "main"]);
    write(&r.dir, "a.txt", "main\n");
    sh(&r.dir, &["commit", "-q", "-am", "main"]);
    assert!(!sh_ok(&r.dir, &["merge", "other"]));
    let st = svc(&r.dir).st().await;
    assert!(file(&st, "a.txt").conflicted);
    assert_eq!(st.busy.as_deref(), Some("merge"));
}

#[tokio::test]
async fn status_counts_ahead_behind_and_remote() {
    need_git!();
    let r = repo_with_commit();
    let remote = r._tmp.path().join("remote.git");
    std::fs::create_dir_all(&remote).unwrap();
    sh(&remote, &["init", "-q", "--bare", "-b", "main"]);
    sh(
        &r.dir,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    sh(&r.dir, &["push", "-q", "-u", "origin", "main"]);
    write(&r.dir, "b.txt", "b\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "second"]);
    let st = svc(&r.dir).st().await;
    assert!(st.has_remote);
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));
    assert_eq!((st.ahead, st.behind), (1, 0));
}

#[tokio::test]
async fn a_workspace_inside_a_repository_sees_only_its_folder() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "sub/in.txt", "in\n");
    write(&r.dir, "out.txt", "out\n");
    let sub = r.dir.join("sub");
    let s = svc(&sub);
    let st = s.st().await;
    assert_eq!(st.files.len(), 1, "{:?}", st.files);
    assert_eq!(st.files[0].path, "in.txt");
    let st = s.stage(&["in.txt"]).await.unwrap();
    assert_eq!(file(&st, "in.txt").staged, Some(ChangeKind::Added));
    let files = s.diff(GitDiffBase::Staged, None, false).await.unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].path, "in.txt");
    // the file outside the workspace was not touched
    let all = svc(&r.dir).st().await;
    assert!(file(&all, "out.txt").untracked);
}

// ---- diff ----

#[tokio::test]
async fn diff_for_each_base() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "keep.bin", "\u{0}\u{1}\u{2}old");
    write(&r.dir, "ren.txt", "r1\nr2\nr3\nr4\nr5\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "more"]);

    write(&r.dir, "a.txt", "1\nTWO\n3\n");
    sh(&r.dir, &["add", "a.txt"]);
    write(&r.dir, "a.txt", "1\nTWO\n3\n4\n");
    write(&r.dir, "keep.bin", "\u{0}\u{1}\u{2}new");
    write(&r.dir, "new.txt", "fresh\nfile");
    sh(&r.dir, &["mv", "ren.txt", "ren2.txt"]);
    let s = svc(&r.dir);

    let head = s.diff(GitDiffBase::Head, None, false).await.unwrap();
    let a = diff_of(&head, "a.txt");
    assert_eq!((a.added, a.removed), (2, 1));
    assert_eq!(a.change, ChangeKind::Modified);
    let patch = a.patch.as_deref().unwrap();
    assert!(patch.contains("+TWO") && patch.contains("+4"));
    let bin = diff_of(&head, "keep.bin");
    assert!(bin.binary);
    assert_eq!(bin.patch, None);
    let ren = diff_of(&head, "ren2.txt");
    assert_eq!(ren.change, ChangeKind::Renamed);
    assert_eq!(ren.old_path.as_deref(), Some("ren.txt"));
    let new = diff_of(&head, "new.txt");
    assert_eq!(new.change, ChangeKind::Added);
    assert_eq!(new.added, 2);
    let np = new.patch.as_deref().unwrap();
    assert!(np.contains("+fresh") && np.contains("+file") && np.contains("No newline"));

    let staged = s.diff(GitDiffBase::Staged, None, false).await.unwrap();
    let a = diff_of(&staged, "a.txt");
    assert_eq!((a.added, a.removed), (1, 1));
    let patch = a.patch.as_deref().unwrap();
    assert!(patch.contains("+TWO") && !patch.contains("+4"));
    assert!(staged.iter().all(|f| f.path != "new.txt"));
    assert_eq!(diff_of(&staged, "ren2.txt").change, ChangeKind::Renamed);

    let unstaged = s.diff(GitDiffBase::Unstaged, None, false).await.unwrap();
    let a = diff_of(&unstaged, "a.txt");
    assert_eq!((a.added, a.removed), (1, 0));
    assert!(a.patch.as_deref().unwrap().contains("+4"));
    assert!(unstaged.iter().any(|f| f.path == "new.txt"));

    // one path only, and counts without patches
    let one = s
        .diff(GitDiffBase::Head, Some("a.txt"), true)
        .await
        .unwrap();
    assert_eq!(one.len(), 1);
    assert_eq!(one[0].patch, None);
    assert_eq!(one[0].added, 2);
}

#[tokio::test]
async fn diff_against_a_branch_is_what_a_pull_request_shows() {
    need_git!();
    let r = repo_with_commit();
    sh(&r.dir, &["checkout", "-q", "-b", "feature"]);
    write(&r.dir, "f.txt", "feature\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "feature work"]);
    sh(&r.dir, &["checkout", "-q", "main"]);
    write(&r.dir, "m.txt", "main only\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "main work"]);
    sh(&r.dir, &["checkout", "-q", "feature"]);
    write(&r.dir, "a.txt", "changed\n");
    let s = svc(&r.dir);
    let files = s
        .diff(
            GitDiffBase::Branch {
                branch: "main".into(),
            },
            None,
            false,
        )
        .await
        .unwrap();
    assert!(files.iter().any(|f| f.path == "f.txt"));
    assert!(files.iter().any(|f| f.path == "a.txt"));
    assert!(files.iter().all(|f| f.path != "m.txt"), "{files:?}");
    let err = s
        .diff(
            GitDiffBase::Branch {
                branch: "nope".into(),
            },
            None,
            false,
        )
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::NOT_FOUND);
}

#[tokio::test]
async fn a_patch_over_512_kb_is_left_out_but_counted() {
    need_git!();
    let r = new_repo();
    let old: String = (0..60_000).map(|i| format!("old line {i}\n")).collect();
    write(&r.dir, "big.txt", &old);
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "big"]);
    let new: String = (0..60_000).map(|i| format!("new line {i}\n")).collect();
    write(&r.dir, "big.txt", &new);
    let files = svc(&r.dir)
        .diff(GitDiffBase::Head, None, false)
        .await
        .unwrap();
    let big = diff_of(&files, "big.txt");
    assert_eq!(big.patch, None);
    assert_eq!((big.added, big.removed), (60_000, 60_000));
}

#[tokio::test]
async fn commits_since_counts_what_was_merged_since_not_what_was_written_since() {
    let r = repo_with_commit();
    // Written on another branch first, brought in later: it came here when it was merged.
    sh(&r.dir, &["checkout", "-q", "-b", "work"]);
    write(&r.dir, "b.txt", "b\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "second"]);
    sh(&r.dir, &["checkout", "-q", "main"]);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64;
    assert_eq!(crate::commits_since(&r.dir, now).await, None);
    tokio::time::sleep(std::time::Duration::from_millis(1100)).await;
    sh(&r.dir, &["merge", "-q", "--ff-only", "work"]);
    assert_eq!(
        crate::commits_since(&r.dir, now).await,
        Some((1, "second".to_owned()))
    );
    let none = tempfile::tempdir().unwrap();
    assert_eq!(crate::commits_since(none.path(), now).await, None);
}

#[tokio::test]
async fn diff_with_no_commit_yet() {
    need_git!();
    let r = new_repo();
    write(&r.dir, "a.txt", "x\n");
    sh(&r.dir, &["add", "-A"]);
    write(&r.dir, "u.txt", "y\n");
    let s = svc(&r.dir);
    let head = s.diff(GitDiffBase::Head, None, false).await.unwrap();
    assert_eq!(diff_of(&head, "a.txt").change, ChangeKind::Added);
    assert_eq!(diff_of(&head, "u.txt").change, ChangeKind::Added);
}

// ---- stage, unstage, discard ----

#[tokio::test]
async fn stage_and_unstage() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "u1.txt", "1\n");
    write(&r.dir, "u2.txt", "2\n");
    write(&r.dir, "a.txt", "changed\n");
    let s = svc(&r.dir);
    let st = s.stage(&["u2.txt"]).await.unwrap();
    assert_eq!(file(&st, "u2.txt").staged, Some(ChangeKind::Added));
    assert!(file(&st, "u1.txt").untracked);
    assert_eq!(file(&st, "a.txt").staged, None);
    let st = s.unstage(&["u2.txt"]).await.unwrap();
    assert!(file(&st, "u2.txt").untracked);
    let st = s.stage(&[]).await.unwrap();
    assert!(st.files.iter().all(|f| f.staged.is_some()));
    let st = s.unstage(&[]).await.unwrap();
    assert!(st.files.iter().all(|f| f.staged.is_none()));
}

#[tokio::test]
async fn unstage_before_the_first_commit() {
    need_git!();
    let r = new_repo();
    write(&r.dir, "a.txt", "x\n");
    let s = svc(&r.dir);
    s.stage(&[]).await.unwrap();
    let st = s.unstage(&["a.txt"]).await.unwrap();
    assert!(file(&st, "a.txt").untracked);
}

#[tokio::test]
async fn discard_touches_only_what_was_named() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "b.txt", "b\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "b"]);
    write(&r.dir, "a.txt", "changed a\n");
    write(&r.dir, "b.txt", "changed b\n");
    write(&r.dir, "u1.txt", "u1\n");
    write(&r.dir, "u2.txt", "u2\n");
    write(&r.dir, "dir/u3.txt", "u3\n");
    let s = svc(&r.dir);

    let err = s.discard(&[]).await.unwrap_err();
    assert_eq!(err.code, codes::INVALID);
    // the folder itself is "everything", which is not offered either
    for everything in ["", ".", "./"] {
        assert!(s.discard(&[everything]).await.is_err(), "{everything:?}");
    }
    assert!(r.dir.join("u1.txt").exists());

    let st = s.discard(&["a.txt", "u1.txt"]).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(r.dir.join("a.txt")).unwrap(),
        "1\n2\n3\n"
    );
    assert!(!r.dir.join("u1.txt").exists());
    assert!(r.dir.join("u2.txt").exists());
    assert!(r.dir.join("dir/u3.txt").exists());
    assert_eq!(
        std::fs::read_to_string(r.dir.join("b.txt")).unwrap(),
        "changed b\n"
    );
    assert!(st.files.iter().any(|f| f.path == "b.txt"));
    assert!(st.files.iter().all(|f| f.path != "a.txt"));
}

#[tokio::test]
async fn discard_a_staged_new_file_and_a_staged_rename() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "n.txt", "new\n");
    sh(&r.dir, &["add", "n.txt"]);
    sh(&r.dir, &["mv", "a.txt", "moved.txt"]);
    let s = svc(&r.dir);
    let st = s.discard(&["n.txt", "moved.txt"]).await.unwrap();
    assert!(!r.dir.join("n.txt").exists());
    assert!(!r.dir.join("moved.txt").exists());
    assert_eq!(
        std::fs::read_to_string(r.dir.join("a.txt")).unwrap(),
        "1\n2\n3\n"
    );
    assert!(st.files.is_empty(), "{:?}", st.files);
}

#[tokio::test]
async fn discard_a_directory_removes_only_its_untracked_files() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "d/x.txt", "x\n");
    write(&r.dir, "d/y.txt", "y\n");
    write(&r.dir, "keep.txt", "k\n");
    svc(&r.dir).discard(&["d"]).await.unwrap();
    assert!(!r.dir.join("d/x.txt").exists());
    assert!(!r.dir.join("d/y.txt").exists());
    assert!(r.dir.join("keep.txt").exists());
}

// ---- commit ----

#[tokio::test]
async fn commit_and_its_refusals() {
    need_git!();
    let r = repo_with_commit();
    let s = svc(&r.dir);
    let err = s.commit("   ", false).await.unwrap_err();
    assert_eq!(err.code, codes::INVALID);
    let err = s.commit("nothing here", false).await.unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(err.message.contains("nothing to commit"));

    write(&r.dir, "new.txt", "n\n");
    let err = s.commit("not staged", false).await.unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    let done = s.commit("add new", true).await.unwrap();
    assert_eq!(done.commit, sh(&r.dir, &["rev-parse", "--short", "HEAD"]));
    assert_eq!(sh(&r.dir, &["log", "-1", "--format=%s"]), "add new");
    assert!(s.st().await.files.is_empty());
}

#[tokio::test]
async fn a_failing_hook_is_reported_with_its_output() {
    need_git!();
    let r = repo_with_commit();
    let hook = r.dir.join(".git").join("hooks").join("pre-commit");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(&hook, "#!/bin/sh\necho 'lint says nope' >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write(&r.dir, "x.txt", "x\n");
    let err = svc(&r.dir).commit("try", true).await.unwrap_err();
    assert!(err.message.contains("lint says nope"), "{}", err.message);
}

#[tokio::test]
async fn a_hook_past_the_time_limit_is_killed_with_git() {
    need_git!();
    let r = repo_with_commit();
    let beat = r._tmp.path().join("beat");
    let beat_text = beat.to_string_lossy().replace('\\', "/");
    let hook = r.dir.join(".git").join("hooks").join("pre-commit");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    // A hook that never ends and shows it is alive by rewriting a file.
    std::fs::write(
        &hook,
        format!(
            "#!/bin/sh\ni=0\nwhile true; do i=$((i+1)); echo $i > '{beat_text}'; sleep 0.1; done\n"
        ),
    )
    .unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    write(&r.dir, "x.txt", "x\n");
    sh(&r.dir, &["add", "-A"]);

    crate::run::test_limit::set(Some(Duration::from_secs(3)));
    let res = crate::run::run_git(&r.dir, crate::run::Kind::Write, ["commit", "-m", "slow"]).await;
    crate::run::test_limit::set(None);
    assert!(
        matches!(res, Err(crate::run::RunError::TimedOut(_))),
        "{res:?}"
    );
    assert!(beat.exists(), "the hook never ran");

    // The hook must be dead: its file stops changing.
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    loop {
        tokio::time::sleep(Duration::from_millis(300)).await;
        let a = std::fs::read_to_string(&beat).unwrap_or_default();
        tokio::time::sleep(Duration::from_millis(800)).await;
        let b = std::fs::read_to_string(&beat).unwrap_or_default();
        if a == b {
            break;
        }
        assert!(
            std::time::Instant::now() < deadline,
            "the hook is still running ({a} then {b})"
        );
    }
}

// ---- branches and checkout ----

#[tokio::test]
async fn branches_and_checkout() {
    need_git!();
    let r = repo_with_commit();
    let s = svc(&r.dir);
    let list = s.plain::<GitBranches>().await.unwrap();
    assert_eq!(list.default_branch.as_deref(), Some("main"));
    assert!(list.branches.iter().any(|b| b.name == "main" && b.current));

    let st = s.checkout("feature", true, None).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("feature"));
    assert_eq!(
        s.checkout("feature", true, None).await.unwrap_err().code,
        codes::CONFLICT
    );
    let st = s.checkout("main", false, None).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("main"));
    let st = s.checkout("from-main", true, Some("main")).await.unwrap();
    assert_eq!(st.branch.as_deref(), Some("from-main"));
    assert_eq!(
        s.checkout("x", true, Some("no-such"))
            .await
            .unwrap_err()
            .code,
        codes::NOT_FOUND
    );
    assert_eq!(
        s.checkout("missing", false, None).await.unwrap_err().code,
        codes::NOT_FOUND
    );
    assert_eq!(
        s.checkout("bad name", false, None).await.unwrap_err().code,
        codes::INVALID
    );
    assert_eq!(
        s.checkout("-x", true, None).await.unwrap_err().code,
        codes::INVALID
    );
}

#[tokio::test]
async fn checkout_refuses_a_branch_that_another_worktree_has() {
    need_git!();
    let r = repo_with_commit();
    let wt = r._tmp.path().join("wt");
    worktree_add(&r.dir, &wt, "taken", None).await.unwrap();
    let s = svc(&r.dir);
    let err = s.checkout("taken", false, None).await.unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(err.message.contains("another worktree"), "{}", err.message);
    let list = s.plain::<GitBranches>().await.unwrap();
    let b = list.branches.iter().find(|b| b.name == "taken").unwrap();
    assert!(b.worktree_path.is_some());
    let main = list.branches.iter().find(|b| b.name == "main").unwrap();
    assert!(main.worktree_path.is_none());
}

#[tokio::test]
async fn checkout_refuses_when_changes_would_be_overwritten() {
    need_git!();
    let r = repo_with_commit();
    sh(&r.dir, &["checkout", "-q", "-b", "other"]);
    write(&r.dir, "a.txt", "other\n");
    sh(&r.dir, &["commit", "-q", "-am", "other"]);
    sh(&r.dir, &["checkout", "-q", "main"]);
    write(&r.dir, "a.txt", "mine, not committed\n");
    let err = svc(&r.dir)
        .checkout("other", false, None)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(err.message.contains("a.txt"), "{}", err.message);
    assert_eq!(current_branch(&r.dir).await.as_deref(), Some("main"));
    assert_eq!(
        std::fs::read_to_string(r.dir.join("a.txt")).unwrap(),
        "mine, not committed\n"
    );
}

#[tokio::test]
async fn init_makes_a_repository_with_a_first_commit() {
    need_git!();
    let tmp = tempfile::tempdir().unwrap();
    // The commit needs an identity; give this folder one through the environment-free route:
    // a global-free `init` can't set local config before the call, so the first commit may
    // be refused on a machine with no identity. Both outcomes keep the repository.
    write(tmp.path(), "hello.txt", "hi\n");
    let s = svc(tmp.path());
    let st = s.call::<GitInit>(GitRef { workspace: ws() }).await.unwrap();
    assert!(st.is_repo);
    let committed = st.head.is_some();
    if committed {
        assert!(st.files.is_empty());
    } else {
        assert_eq!(file(&st, "hello.txt").staged, Some(ChangeKind::Added));
    }
    assert_eq!(
        s.call::<GitInit>(GitRef { workspace: ws() })
            .await
            .unwrap_err()
            .code,
        codes::CONFLICT
    );
}

#[tokio::test]
async fn init_of_an_empty_folder_makes_no_commit() {
    need_git!();
    let tmp = tempfile::tempdir().unwrap();
    let st = svc(tmp.path())
        .call::<GitInit>(GitRef { workspace: ws() })
        .await
        .unwrap();
    assert!(st.is_repo);
    assert_eq!(st.head, None);
}

// ---- worktrees ----

#[tokio::test]
async fn worktree_add_and_its_refusals() {
    need_git!();
    let r = repo_with_commit();
    let wt = r._tmp.path().join("deep").join("er").join("wt1");
    worktree_add(&r.dir, &wt, "t1", None).await.unwrap();
    assert!(wt.join("a.txt").exists());
    assert_eq!(current_branch(&wt).await.as_deref(), Some("t1"));

    // the folder exists
    let err = worktree_add(&r.dir, &wt, "t2", None).await.unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    // the branch exists
    let err = worktree_add(&r.dir, &r._tmp.path().join("wt2"), "t1", None)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(!r._tmp.path().join("wt2").exists());
    // from a base
    worktree_add(&r.dir, &r._tmp.path().join("wt3"), "t3", Some("main"))
        .await
        .unwrap();
    assert_eq!(
        worktree_add(&r.dir, &r._tmp.path().join("wt4"), "t4", Some("nope"))
            .await
            .unwrap_err()
            .code,
        codes::NOT_FOUND
    );
}

#[tokio::test]
async fn worktree_remove_and_its_refusals() {
    need_git!();
    let r = repo_with_commit();

    // clean: goes, with its branch
    let wt = r._tmp.path().join("wt-clean");
    worktree_add(&r.dir, &wt, "clean", None).await.unwrap();
    worktree_remove(&r.dir, &wt, Some("clean"), false)
        .await
        .unwrap();
    assert!(!wt.exists());
    assert!(!sh_ok(
        &r.dir,
        &["rev-parse", "--verify", "-q", "refs/heads/clean"]
    ));

    // work that is in no commit: refused, then forced
    let wt = r._tmp.path().join("wt-dirty");
    worktree_add(&r.dir, &wt, "dirty", None).await.unwrap();
    write(&wt, "scratch.txt", "unsaved work\n");
    let err = worktree_remove(&r.dir, &wt, Some("dirty"), false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(wt.join("scratch.txt").exists());
    worktree_remove(&r.dir, &wt, Some("dirty"), true)
        .await
        .unwrap();
    assert!(!wt.exists());
    assert!(!sh_ok(
        &r.dir,
        &["rev-parse", "--verify", "-q", "refs/heads/dirty"]
    ));

    // commits on no other branch: refused (branch deletion), then forced
    let wt = r._tmp.path().join("wt-commits");
    worktree_add(&r.dir, &wt, "ahead", None).await.unwrap();
    configure(&wt);
    write(&wt, "work.txt", "w\n");
    sh(&wt, &["add", "-A"]);
    sh(&wt, &["commit", "-q", "-m", "work"]);
    let err = worktree_remove(&r.dir, &wt, Some("ahead"), false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(err.message.contains("ahead"));
    assert!(wt.exists());
    // without deleting the branch the work stays on it, so removal is fine
    worktree_remove(&r.dir, &wt, None, false).await.unwrap();
    assert!(sh_ok(
        &r.dir,
        &["rev-parse", "--verify", "-q", "refs/heads/ahead"]
    ));
    worktree_remove(&r.dir, &wt, Some("ahead"), true)
        .await
        .unwrap();
    assert!(!sh_ok(
        &r.dir,
        &["rev-parse", "--verify", "-q", "refs/heads/ahead"]
    ));
}

/// A link to a folder: a junction on Windows, which needs no rights of its own.
fn link_folder(target: &Path, link: &Path) {
    #[cfg(windows)]
    {
        let out = Command::new("cmd")
            .args(["/c", "mklink", "/J"])
            .args([link, target])
            .output()
            .unwrap();
        assert!(out.status.success());
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(target, link).unwrap();
}

#[tokio::test]
async fn worktree_remove_never_deletes_through_a_link() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, ".gitignore", "node_modules\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "ignore"]);
    write(&r.dir, "node_modules/pkg/index.js", "keep\n");
    for force in [false, true] {
        let wt = r._tmp.path().join("linked");
        worktree_add(&r.dir, &wt, "linked", None).await.unwrap();
        link_folder(&r.dir.join("node_modules"), &wt.join("node_modules"));
        worktree_remove(&r.dir, &wt, Some("linked"), force)
            .await
            .unwrap();
        assert!(!wt.exists());
        assert!(r.dir.join("node_modules/pkg/index.js").exists());
    }
    // Nothing is left beside it either, and git has forgotten it.
    assert!(!r._tmp.path().join("linked.pp-removed").exists());
    assert_eq!(sh(&r.dir, &["worktree", "list"]).lines().count(), 1);
}

#[tokio::test]
async fn worktree_remove_keeps_ignored_files_nothing_would_make_again() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, ".gitignore", ".env*\nnotes/\ndist\n*.log\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "ignore"]);
    write(&r.dir, ".env", "A=1\n");
    let wt = r._tmp.path().join("wt");
    worktree_add(&r.dir, &wt, "t", None).await.unwrap();
    for (name, text) in [
        (".env", "A=1\n"),
        ("dist/app.js", "x"),
        ("web/dist/app.js", "x"),
        ("a.log", "x"),
    ] {
        write(&wt, name, text);
    }
    for (name, text) in [(".env.local", "KEY=x\n"), ("notes/plan.md", "x")] {
        write(&wt, name, text);
        let err = worktree_remove(&r.dir, &wt, Some("t"), false)
            .await
            .unwrap_err();
        assert!(
            err.message.contains(name.split('/').next().unwrap()),
            "{}",
            err.message
        );
        assert!(wt.join(name).exists());
        std::fs::remove_file(wt.join(name)).unwrap();
        let _ = std::fs::remove_dir(wt.join("notes"));
    }
    worktree_remove(&r.dir, &wt, Some("t"), false)
        .await
        .unwrap();
    assert!(!wt.exists());
}

#[tokio::test]
async fn worktree_remove_keeps_commits_that_are_on_no_branch() {
    need_git!();
    let r = repo_with_commit();
    let wt = r._tmp.path().join("wt");
    worktree_add(&r.dir, &wt, "t", None).await.unwrap();
    configure(&wt);
    sh(&wt, &["checkout", "-q", "--detach"]);
    write(&wt, "work.txt", "w\n");
    sh(&wt, &["add", "-A"]);
    sh(&wt, &["commit", "-q", "-m", "work"]);
    // Its branch has nothing of its own; the commit is only here.
    let err = worktree_remove(&r.dir, &wt, Some("t"), false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(wt.join("work.txt").exists());
}

#[tokio::test]
async fn worktree_remove_never_takes_the_repository_itself() {
    need_git!();
    let r = repo_with_commit();
    let err = worktree_remove(&r.dir, &r.dir, None, true)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::INVALID);
    assert!(r.dir.join("a.txt").exists());
}

/// A file that a program holds open keeps the whole copy, not the half git did not get to.
#[cfg(windows)]
#[tokio::test]
async fn worktree_remove_is_all_or_nothing() {
    need_git!();
    let r = repo_with_commit();
    let wt = r._tmp.path().join("wt");
    worktree_add(&r.dir, &wt, "t", None).await.unwrap();
    let open = std::fs::File::open(wt.join("a.txt")).unwrap();
    let err = worktree_remove(&r.dir, &wt, Some("t"), false)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(wt.join(".git").exists() && wt.join("a.txt").exists());
    drop(open);
    worktree_remove(&r.dir, &wt, Some("t"), false)
        .await
        .unwrap();
    assert!(!wt.exists());
}

/// Two branches that change the same line, and the folder on the first of them.
fn repo_in_two_minds() -> Repo {
    let r = repo_with_commit();
    sh(&r.dir, &["checkout", "-q", "-b", "theirs"]);
    write(&r.dir, "a.txt", "theirs\n");
    sh(&r.dir, &["commit", "-q", "-am", "theirs"]);
    sh(&r.dir, &["checkout", "-q", "-b", "other", "main"]);
    write(&r.dir, "b.txt", "other\n");
    sh(&r.dir, &["add", "-A"]);
    sh(&r.dir, &["commit", "-q", "-m", "other"]);
    sh(&r.dir, &["checkout", "-q", "main"]);
    write(&r.dir, "a.txt", "ours\n");
    sh(&r.dir, &["commit", "-q", "-am", "ours"]);
    r
}

#[tokio::test]
async fn a_merge_leaves_somebody_elses_open_merge_alone() {
    need_git!();
    let r = repo_in_two_minds();
    assert!(!sh_ok(&r.dir, &["merge", "--no-edit", "theirs"]));
    write(&r.dir, "a.txt", "half settled by hand\n");
    assert!(matches!(
        crate::merge(&r.dir, "other").await.unwrap(),
        crate::Merged::Refused(_)
    ));
    assert!(crate::merge_abort_of(&r.dir, "other").await.is_err());
    // Nor is it committed with its conflicts in it.
    assert!(crate::commit_all(&r.dir, "all").await.is_err());
    assert_eq!(
        std::fs::read_to_string(r.dir.join("a.txt")).unwrap(),
        "half settled by hand\n"
    );
    crate::merge_abort_of(&r.dir, "theirs").await.unwrap();
    assert_eq!(crate::in_progress(&r.dir).await, None);
}

#[tokio::test]
async fn a_merge_a_hook_refuses_is_not_left_open() {
    need_git!();
    let r = repo_in_two_minds();
    let hook = r.dir.join(".git/hooks/commit-msg");
    std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
    std::fs::write(&hook, "#!/bin/sh\necho no thanks >&2\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&hook, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    assert!(matches!(
        crate::merge(&r.dir, "other").await.unwrap(),
        crate::Merged::Refused(_)
    ));
    assert_eq!(crate::in_progress(&r.dir).await, None);
    assert!(!r.dir.join("b.txt").exists());
}

#[tokio::test]
async fn worktree_remove_leaves_a_folder_git_does_not_own() {
    need_git!();
    let r = repo_with_commit();
    let stranger = r._tmp.path().join("stranger");
    write(&stranger, "precious.txt", "mine\n");
    let err = worktree_remove(&r.dir, &stranger, None, true)
        .await
        .unwrap_err();
    assert_eq!(err.code, codes::INVALID);
    assert!(stranger.join("precious.txt").exists());
}

#[tokio::test]
async fn free_branch_names() {
    need_git!();
    let r = repo_with_commit();
    assert_eq!(
        free_branch_name(&r.dir, "Fix the login page").await,
        "fix-the-login-page"
    );
    sh(&r.dir, &["branch", "fix-the-login-page"]);
    assert_eq!(
        free_branch_name(&r.dir, "Fix the login page").await,
        "fix-the-login-page-2"
    );
    sh(&r.dir, &["branch", "fix-the-login-page-2"]);
    assert_eq!(
        free_branch_name(&r.dir, "  FIX the Login page!! ").await,
        "fix-the-login-page-3"
    );
    assert_eq!(free_branch_name(&r.dir, "日本語 ... ").await, "thread");
    assert_eq!(free_branch_name(&r.dir, "").await, "thread");
    assert_eq!(free_branch_name(&r.dir, "..").await, "thread");
    assert_eq!(free_branch_name(&r.dir, "-rf").await, "rf");
    let long = "word ".repeat(40);
    let name = free_branch_name(&r.dir, &long).await;
    assert!(name.len() <= 48 && !name.ends_with('-'), "{name}");
    sh(&r.dir, &["branch", &name]);
    let next = free_branch_name(&r.dir, &long).await;
    assert!(
        next.len() <= 48 && next != name && next.ends_with("-2"),
        "{next}"
    );
    assert_eq!(default_branch(&r.dir).await.as_deref(), Some("main"));
}

// ---- push and pull ----

struct Remote {
    repo: Repo,
    remote: PathBuf,
}

fn with_remote() -> Remote {
    let repo = repo_with_commit();
    let remote = repo._tmp.path().join("remote.git");
    std::fs::create_dir_all(&remote).unwrap();
    sh(&remote, &["init", "-q", "--bare", "-b", "main"]);
    sh(
        &repo.dir,
        &["remote", "add", "origin", remote.to_str().unwrap()],
    );
    Remote { repo, remote }
}

/// A second clone of the remote, to play "somebody else".
fn clone_of(r: &Remote) -> PathBuf {
    let other = r.repo._tmp.path().join("other");
    let parent = r.repo._tmp.path();
    sh(
        parent,
        &[
            "clone",
            "-q",
            r.remote.to_str().unwrap(),
            other.to_str().unwrap(),
        ],
    );
    configure(&other);
    other
}

#[tokio::test]
async fn push_sets_the_upstream_then_pull_and_fetch_follow() {
    need_git!();
    let r = with_remote();
    let dir = &r.repo.dir;
    let s = svc(dir);
    let pushed = s.plain::<GitPush>().await.unwrap();
    assert_eq!(
        (pushed.remote.as_str(), pushed.branch.as_str()),
        ("origin", "main")
    );
    let st = s.st().await;
    assert_eq!(st.upstream.as_deref(), Some("origin/main"));
    assert_eq!((st.ahead, st.behind), (0, 0));

    // somebody else pushes; fetch shows it behind, pull brings it in
    let other = clone_of(&r);
    write(&other, "from-other.txt", "o\n");
    sh(&other, &["add", "-A"]);
    sh(&other, &["commit", "-q", "-m", "other work"]);
    sh(&other, &["push", "-q", "origin", "main"]);
    s.plain::<GitFetch>().await.unwrap();
    assert_eq!(s.st().await.behind, 1);
    s.plain::<GitPull>().await.unwrap();
    assert!(dir.join("from-other.txt").exists());
    assert_eq!(s.st().await.behind, 0);

    // a second push of a new commit uses the upstream
    write(dir, "mine.txt", "m\n");
    s.commit("mine", true).await.unwrap();
    s.plain::<GitPush>().await.unwrap();
    assert_eq!(sh(&r.remote, &["log", "-1", "--format=%s", "main"]), "mine");
}

#[tokio::test]
async fn push_is_never_forced_and_pull_is_fast_forward_only() {
    need_git!();
    let r = with_remote();
    let dir = &r.repo.dir;
    let s = svc(dir);
    s.plain::<GitPush>().await.unwrap();
    let other = clone_of(&r);
    write(&other, "o.txt", "o\n");
    sh(&other, &["add", "-A"]);
    sh(&other, &["commit", "-q", "-m", "theirs"]);
    sh(&other, &["push", "-q", "origin", "main"]);

    write(dir, "m.txt", "m\n");
    s.commit("ours", true).await.unwrap();
    let err = s.plain::<GitPush>().await.unwrap_err();
    assert!(err.message.contains("Pull first"), "{}", err.message);
    // the remote still has only their commit on top
    assert_eq!(
        sh(&r.remote, &["log", "-1", "--format=%s", "main"]),
        "theirs"
    );

    let err = s.plain::<GitPull>().await.unwrap_err();
    assert_eq!(err.code, "git_pull_failed");
    assert!(err.message.contains("merge"), "{}", err.message);
}

#[tokio::test]
async fn push_without_a_remote_or_a_branch_says_why() {
    need_git!();
    let r = repo_with_commit();
    let s = svc(&r.dir);
    assert_eq!(
        s.plain::<GitPush>().await.unwrap_err().code,
        "git_no_remote"
    );
    assert_eq!(
        s.plain::<GitFetch>().await.unwrap_err().code,
        "git_no_remote"
    );
    assert_eq!(
        s.plain::<GitPull>().await.unwrap_err().code,
        codes::CONFLICT
    );
    sh(&r.dir, &["checkout", "-q", "--detach"]);
    let err = s.plain::<GitPush>().await.unwrap_err();
    assert_eq!(err.code, codes::CONFLICT);
    assert!(err.message.contains("detached"));
}

// ---- paths ----

#[tokio::test]
async fn paths_outside_the_workspace_are_refused() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "u.txt", "u\n");
    let s = svc(&r.dir);
    for bad in [
        "../x",
        "a/../../x",
        "/etc/passwd",
        "C:/Windows",
        ".git/config",
    ] {
        assert!(s.stage(&[bad]).await.is_err(), "stage {bad}");
        assert!(s.unstage(&[bad]).await.is_err(), "unstage {bad}");
        assert!(s.discard(&[bad]).await.is_err(), "discard {bad}");
        assert!(
            s.diff(GitDiffBase::Head, Some(bad), false).await.is_err(),
            "diff {bad}"
        );
    }
    assert!(r.dir.join("u.txt").exists());
}

#[tokio::test]
async fn paths_with_spaces_and_non_ascii_names() {
    need_git!();
    let r = repo_with_commit();
    // `*` and `[` are not allowed in Windows file names; on Linux they must be taken literally.
    let star = if cfg!(windows) {
        "plain.txt"
    } else {
        "star*[x].txt"
    };
    let names = [
        "my file.txt",
        "naïve ファイル.txt",
        "sub dir/ünï cödé.txt",
        star,
    ];
    for n in names {
        write(&r.dir, n, "line\n");
    }
    let s = svc(&r.dir);
    let st = s.st().await;
    for n in names {
        assert!(file(&st, n).untracked);
    }
    let st = s.stage(&["naïve ファイル.txt", star]).await.unwrap();
    assert_eq!(
        file(&st, "naïve ファイル.txt").staged,
        Some(ChangeKind::Added)
    );
    assert_eq!(file(&st, star).staged, Some(ChangeKind::Added));
    assert!(file(&st, "my file.txt").untracked);
    let files = s
        .diff(GitDiffBase::Staged, Some("naïve ファイル.txt"), false)
        .await
        .unwrap();
    assert_eq!(files.len(), 1);
    assert!(files[0].patch.as_deref().unwrap().contains("+line"));
    s.commit("names", true).await.unwrap();
    write(&r.dir, "my file.txt", "changed\n");
    write(&r.dir, "sub dir/ünï cödé.txt", "changed\n");
    let files = s.diff(GitDiffBase::Head, None, false).await.unwrap();
    assert_eq!(files.len(), 2);
    assert!(files[0].patch.is_some() && files[1].patch.is_some());
    s.discard(&["my file.txt"]).await.unwrap();
    assert_eq!(
        std::fs::read_to_string(r.dir.join("my file.txt")).unwrap(),
        "line\n"
    );
    assert_eq!(
        std::fs::read_to_string(r.dir.join("sub dir/ünï cödé.txt")).unwrap(),
        "changed\n"
    );
}

// ---- pull requests ----

#[tokio::test]
async fn pull_requests_without_gh_say_what_to_install() {
    need_git!();
    if have("gh") {
        eprintln!("SKIPPED: `gh` is installed here, so the \"not installed\" path can't be shown.");
        return;
    }
    let r = with_remote();
    let s = svc(&r.repo.dir);
    let got = s.plain::<GitPullRequestGet>().await.unwrap();
    assert!(got.pull_request.is_none());
    let why = got.unavailable.unwrap();
    assert!(
        why.contains("cli.github.com") && why.contains("gh auth login"),
        "{why}"
    );
    let err = s
        .call::<GitPullRequestCreate>(GitPullRequestParams {
            workspace: ws(),
            title: "A change".into(),
            body: "Body".into(),
            base: None,
            draft: false,
        })
        .await
        .unwrap_err();
    assert_eq!(err.code, "git_pr_unavailable");
    // nothing was pushed on the way
    assert_eq!(sh(&r.remote, &["branch", "--list"]), "");
}

#[tokio::test]
async fn pull_requests_without_a_remote() {
    need_git!();
    let r = repo_with_commit();
    let got = svc(&r.dir).plain::<GitPullRequestGet>().await.unwrap();
    assert!(got.unavailable.unwrap().contains("no remote"));
}

// ---- git.changed ----

fn fast() -> WatchConfig {
    WatchConfig {
        poll: Duration::from_millis(100),
        min_gap: Duration::from_millis(300),
        idle: Duration::from_secs(600),
        max: 16,
    }
}

async fn next_changed(
    rx: &mut tokio::sync::broadcast::Receiver<pp_protocol::EventFrame>,
    wait: Duration,
    mut want: impl FnMut(&GitStatus) -> bool,
) -> Option<GitStatus> {
    let deadline = tokio::time::Instant::now() + wait;
    loop {
        let left = deadline.checked_duration_since(tokio::time::Instant::now())?;
        let frame = tokio::time::timeout(left, rx.recv()).await.ok()?.ok()?;
        if frame.event != "git.changed" {
            continue;
        }
        let status: GitStatus = serde_json::from_value(frame.data).unwrap();
        if want(&status) {
            return Some(status);
        }
    }
}

#[tokio::test]
async fn a_change_on_disk_sends_git_changed() {
    need_git!();
    let r = repo_with_commit();
    let s = svc_with(&r.dir, fast());
    let mut rx = s.events.subscribe();
    s.st().await; // someone asks: the watcher starts
    tokio::time::sleep(Duration::from_millis(300)).await;
    write(&r.dir, "appears.txt", "hello\n");
    let got = next_changed(&mut rx, Duration::from_secs(10), |st| {
        st.files.iter().any(|f| f.path == "appears.txt")
    })
    .await;
    assert!(got.is_some(), "no git.changed for a file that appeared");
}

#[tokio::test]
async fn a_nudge_makes_the_watcher_look_now() {
    need_git!();
    let r = repo_with_commit();
    // A poll so slow that only the nudge can be what sends the event.
    let s = svc_with(
        &r.dir,
        WatchConfig {
            poll: Duration::from_secs(3600),
            ..fast()
        },
    );
    let mut rx = s.events.subscribe();
    s.st().await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    write(&r.dir, "from a turn.txt", "x\n");
    crate::nudge(&r.dir);
    let got = next_changed(&mut rx, Duration::from_secs(20), |st| {
        st.files.iter().any(|f| f.path == "from a turn.txt")
    })
    .await;
    assert!(got.is_some(), "no git.changed after a nudge");
}

#[tokio::test]
async fn a_mutation_sends_git_changed_and_events_are_rate_limited() {
    need_git!();
    let r = repo_with_commit();
    write(&r.dir, "u.txt", "u\n");
    let s = svc_with(
        &r.dir,
        WatchConfig {
            min_gap: Duration::from_millis(500),
            ..fast()
        },
    );
    let mut rx = s.events.subscribe();
    s.st().await;
    tokio::time::sleep(Duration::from_millis(400)).await;
    s.stage(&["u.txt"]).await.unwrap();
    let got = next_changed(&mut rx, Duration::from_secs(10), |st| {
        st.files.iter().any(|f| f.staged.is_some())
    })
    .await;
    assert!(got.is_some(), "no git.changed after staging");

    // a burst of mutations makes at most one event per min_gap
    let times = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let seen = times.clone();
    let mut burst_rx = s.events.subscribe();
    let collector = tokio::spawn(async move {
        while burst_rx.recv().await.is_ok() {
            seen.lock().unwrap().push(tokio::time::Instant::now());
        }
    });
    for _ in 0..6 {
        s.unstage(&["u.txt"]).await.unwrap();
        s.stage(&["u.txt"]).await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(1500)).await;
    collector.abort();
    let times = times.lock().unwrap();
    assert!(!times.is_empty(), "the burst sent no event");
    for pair in times.windows(2) {
        let gap = pair[1] - pair[0];
        assert!(
            gap >= Duration::from_millis(450),
            "two events {gap:?} apart, with a 500 ms limit"
        );
    }
}

#[tokio::test]
async fn watchers_are_bounded_and_expire() {
    let events = Events::new();
    let dir = std::env::temp_dir();
    let w = Watchers::new(events.clone(), WatchConfig { max: 2, ..fast() });
    for i in 0..5 {
        w.asked(
            &WorkspaceRef::Thread {
                thread_id: format!("t{i}"),
            },
            &dir,
        );
    }
    assert_eq!(w.count(), 2);

    let w = Watchers::new(
        events,
        WatchConfig {
            idle: Duration::from_millis(300),
            ..fast()
        },
    );
    w.asked(&ws(), &dir);
    assert_eq!(w.count(), 1);
    tokio::time::sleep(Duration::from_millis(1200)).await;
    assert_eq!(
        w.count(),
        0,
        "a workspace nobody asked about was still watched"
    );
}
