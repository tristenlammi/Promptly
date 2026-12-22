//! Take, compare and restore, round trip, over every kind of file.

use pp_protocol::ChangeKind;

use super::{hash_tree, need_git, project_git, Fixture};
use crate::Side;

const CRLF: &[u8] = b"line one\r\nline two\r\nmixed\nend\r\n";

fn binary() -> Vec<u8> {
    (0..=255u8).cycle().take(4096).collect()
}

/// A workspace with one of everything a test looks at.
fn fill(f: &Fixture) {
    f.write("README.md", "# Shop\n\nhello\n");
    f.write("src/main.rs", "fn main() {\n    println!(\"hi\");\n}\n");
    f.write(
        "src/old name.txt",
        "this file will be renamed\nit has\nseveral\nlines\nso a rename is found\n",
    );
    f.write("src/gone.txt", "deleted later\n");
    f.write("empty.txt", "");
    f.write("with spaces/a file.txt", "spaces\n");
    f.write("ünïcödé/naïve café.txt", "accents\n");
    f.write("日本/ファイル.txt", "japanese\n");
    f.write("crlf.txt", CRLF);
    f.write("logo.bin", binary());
}

#[tokio::test]
async fn round_trip_of_every_kind_of_change() {
    need_git!();
    let f = Fixture::new();
    fill(&f);
    let a = f.cps.take(&f.ws, "before").await.unwrap();
    assert_eq!(a.id.len(), 40);
    assert_eq!(a.tree.len(), 40);
    let at_a = f.snapshot();

    // Every kind of change.
    f.write("README.md", "# Shop\n\nhello world\nmore\n");
    f.write("new file.txt", "brand new\n");
    std::fs::remove_file(f.path("src/gone.txt")).unwrap();
    std::fs::rename(f.path("src/old name.txt"), f.path("src/new name.txt")).unwrap();
    let mut bin = binary();
    bin[10] = 0;
    bin[11] = 1;
    f.write("logo.bin", &bin);
    f.write("empty.txt", "not empty now\n");
    f.write("crlf.txt", b"line one\r\nline 2\r\n");
    f.write("deep/new/folder/x.txt", "x\n");
    std::fs::remove_file(f.path("日本/ファイル.txt")).unwrap();
    std::fs::remove_dir(f.path("日本")).unwrap();

    let b = f.cps.take(&f.ws, "after").await.unwrap();
    assert_ne!(a.id, b.id);
    assert_ne!(a.tree, b.tree);
    let at_b = f.snapshot();

    let diff = f
        .cps
        .diff(
            &f.ws,
            &Side::Checkpoint(a.id.clone()),
            &Side::Checkpoint(b.id.clone()),
            None,
            false,
        )
        .await
        .unwrap();
    let by_path = |p: &str| {
        diff.iter()
            .find(|d| d.path == p)
            .unwrap_or_else(|| panic!("{p} not in {diff:#?}"))
    };
    let readme = by_path("README.md");
    assert_eq!(readme.change, ChangeKind::Modified);
    assert_eq!((readme.added, readme.removed), (2, 1));
    assert!(readme.patch.as_deref().unwrap().contains("+hello world"));
    assert_eq!(by_path("new file.txt").change, ChangeKind::Added);
    assert_eq!(by_path("src/gone.txt").change, ChangeKind::Deleted);
    let renamed = by_path("src/new name.txt");
    assert_eq!(renamed.change, ChangeKind::Renamed);
    assert_eq!(renamed.old_path.as_deref(), Some("src/old name.txt"));
    let logo = by_path("logo.bin");
    assert!(logo.binary);
    assert!(logo.patch.is_none());
    assert_eq!(by_path("日本/ファイル.txt").change, ChangeKind::Deleted);
    assert_eq!(by_path("deep/new/folder/x.txt").change, ChangeKind::Added);
    let crlf = by_path("crlf.txt");
    assert!(crlf.patch.as_deref().unwrap().contains("line 2\r\n"));

    // Summary only: same list, no patches.
    let summary = f
        .cps
        .diff(
            &f.ws,
            &Side::Checkpoint(a.id.clone()),
            &Side::Checkpoint(b.id.clone()),
            None,
            true,
        )
        .await
        .unwrap();
    assert_eq!(summary.len(), diff.len());
    assert!(summary.iter().all(|d| d.patch.is_none()));

    // One file only.
    let one = f
        .cps
        .diff(
            &f.ws,
            &Side::Checkpoint(a.id.clone()),
            &Side::Checkpoint(b.id.clone()),
            Some("README.md"),
            false,
        )
        .await
        .unwrap();
    assert_eq!(one.len(), 1);

    // A saved point against the folder as it is now (no saved point is made for that).
    f.write("README.md", "changed again\n");
    let working = f
        .cps
        .diff(
            &f.ws,
            &Side::Checkpoint(b.id.clone()),
            &Side::Working,
            None,
            false,
        )
        .await
        .unwrap();
    assert_eq!(working.len(), 1);
    assert_eq!(working[0].path, "README.md");
    let head_after = f.cps.take(&f.ws, "x").await.unwrap();
    assert_ne!(
        head_after.id, b.id,
        "the working diff must not have made a saved point"
    );

    // Back to A: exactly A's files, bytes and all (CRLF kept), and no folder left over.
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(r.not_restored.is_empty(), "{:?}", r.not_restored);
    assert!(r.restored > 0);
    assert_eq!(f.snapshot(), at_a);
    assert_eq!(f.read("crlf.txt"), CRLF);
    assert_eq!(f.read("empty.txt"), b"");

    // And forward to B.
    f.cps.restore(&f.ws, &b.id, None).await.unwrap();
    assert_eq!(f.snapshot(), at_b);

    // Restoring the state the folder is already in changes nothing.
    let again = f.cps.restore(&f.ws, &b.id, None).await.unwrap();
    assert_eq!(again.restored, 0);
    assert_eq!(f.snapshot(), at_b);
}

#[tokio::test]
async fn nothing_changed_gives_back_the_same_saved_point() {
    need_git!();
    let f = Fixture::new();
    fill(&f);
    let a = f.cps.take(&f.ws, "one").await.unwrap();
    let b = f.cps.take(&f.ws, "two").await.unwrap();
    assert_eq!(a, b);
    f.write("README.md", "changed\n");
    let c = f.cps.take(&f.ws, "three").await.unwrap();
    assert_ne!(c.id, a.id);
    // Same content as A again: a new saved point (history moves on) with A's tree.
    f.write("README.md", "# Shop\n\nhello\n");
    let d = f.cps.take(&f.ws, "four").await.unwrap();
    assert_ne!(d.id, a.id);
    assert_eq!(d.tree, a.tree);
}

#[tokio::test]
async fn a_folder_that_is_not_a_repository_is_fine_and_an_empty_one_too() {
    need_git!();
    let f = Fixture::new();
    let empty = f.cps.take(&f.ws, "empty").await.unwrap();
    assert_eq!(empty.tree, "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
    f.write("a.txt", "a\n");
    let one = f.cps.take(&f.ws, "one").await.unwrap();
    f.cps.restore(&f.ws, &empty.id, None).await.unwrap();
    assert!(!f.exists("a.txt"));
    f.cps.restore(&f.ws, &one.id, None).await.unwrap();
    assert_eq!(f.read("a.txt"), b"a\n");
}

#[tokio::test]
async fn ignored_files_are_never_saved_or_touched() {
    need_git!();
    let f = Fixture::new();
    f.write(".gitignore", "*.log\nbuild/\n");
    f.write("src/.gitignore", "local.txt\n");
    f.write("keep.txt", "keep\n");
    f.write("old.log", "old log\n");
    f.write("src/local.txt", "local\n");
    f.write("build/out.bin", "built\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    let listed = f.listed(&a.id).await;
    assert!(listed.contains_key("keep.txt"));
    assert!(listed.contains_key(".gitignore"));
    for ignored in ["old.log", "src/local.txt", "build/out.bin"] {
        assert!(!listed.contains_key(ignored), "{ignored} was saved");
    }

    // Since: ignored files made and changed, and one file that is not ignored made.
    f.write("new.log", "new log\n");
    f.write("old.log", "changed log\n");
    f.write("build/more/deep.bin", "more\n");
    f.write("src/local.txt", "changed local\n");
    f.write("not ignored.txt", "goes\n");
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(!f.exists("not ignored.txt"));
    assert_eq!(f.read("new.log"), b"new log\n");
    assert_eq!(f.read("old.log"), b"changed log\n");
    assert_eq!(f.read("build/more/deep.bin"), b"more\n");
    assert_eq!(f.read("src/local.txt"), b"changed local\n");
}

#[tokio::test]
async fn a_file_the_saved_points_rules_ignored_is_not_removed() {
    need_git!();
    let f = Fixture::new();
    f.write(".gitignore", "*.tmp\n");
    f.write("a.txt", "a\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    // The rule goes away and a .tmp file appears: it is saved now, but the saved point's
    // rules ignored it, so going back to that saved point leaves it.
    f.write(".gitignore", "");
    f.write("scratch.tmp", "precious\n");
    f.write("b.txt", "b\n");
    f.cps.take(&f.ws, "b").await.unwrap();
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert_eq!(f.read(".gitignore"), b"*.tmp\n");
    assert_eq!(f.read("scratch.tmp"), b"precious\n");
    assert!(!f.exists("b.txt"));
}

#[tokio::test]
async fn restore_of_some_paths_only() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.write("dir/b.txt", "b\n");
    f.write("dir/c.txt", "c\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("a.txt", "A\n");
    f.write("dir/b.txt", "B\n");
    f.write("dir/new.txt", "new\n");
    f.write("other.txt", "other\n");
    let r = f
        .cps
        .restore(&f.ws, &a.id, Some(&["dir".to_string()]))
        .await
        .unwrap();
    assert_eq!(r.restored, 2);
    assert_eq!(f.read("dir/b.txt"), b"b\n");
    assert!(!f.exists("dir/new.txt"));
    assert_eq!(f.read("a.txt"), b"A\n", "outside the paths: untouched");
    assert!(f.exists("other.txt"));
    f.cps
        .restore(&f.ws, &a.id, Some(&["a.txt".to_string()]))
        .await
        .unwrap();
    assert_eq!(f.read("a.txt"), b"a\n");
    assert!(f.exists("other.txt"));
    // A path that leaves the folder is refused.
    assert!(f
        .cps
        .restore(&f.ws, &a.id, Some(&["../x".to_string()]))
        .await
        .is_err());
}

#[tokio::test]
async fn a_workspace_that_is_a_repository_keeps_its_git_untouched() {
    need_git!();
    let f = Fixture::new();
    project_git(&f.ws, &["init", "-q"]);
    f.write("tracked.txt", "one\n");
    f.write("staged.txt", "staged\n");
    project_git(&f.ws, &["add", "tracked.txt"]);
    project_git(&f.ws, &["commit", "-q", "-m", "first"]);
    f.write("tracked.txt", "one, unstaged change\n");
    project_git(&f.ws, &["add", "staged.txt"]);
    project_git(&f.ws, &["stash", "list"]);
    // The project's own private ignore list.
    std::fs::write(f.path(".git/info/exclude"), "secret.txt\n").unwrap();
    f.write("secret.txt", "secret\n");
    let before = hash_tree(&f.path(".git"));

    let a = f.cps.take(&f.ws, "a").await.unwrap();
    let listed = f.listed(&a.id).await;
    assert!(
        !listed.contains_key("secret.txt"),
        ".git/info/exclude not honoured"
    );
    assert!(listed.keys().all(|p| !p.starts_with(".git/")));
    assert!(listed.contains_key("staged.txt"));
    f.write("tracked.txt", "changed by the agent\n");
    f.write("agent.txt", "made by the agent\n");
    f.write("secret.txt", "secret changed\n");
    let b = f.cps.take(&f.ws, "b").await.unwrap();
    f.cps
        .diff(
            &f.ws,
            &Side::Checkpoint(a.id.clone()),
            &Side::Working,
            None,
            false,
        )
        .await
        .unwrap();
    f.cps
        .diff(
            &f.ws,
            &Side::Checkpoint(a.id.clone()),
            &Side::Checkpoint(b.id.clone()),
            None,
            false,
        )
        .await
        .unwrap();
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert_eq!(f.read("tracked.txt"), b"one, unstaged change\n");
    assert!(!f.exists("agent.txt"));
    assert_eq!(
        f.read("secret.txt"),
        b"secret changed\n",
        "excluded file touched"
    );
    assert_eq!(
        hash_tree(&f.path(".git")),
        before,
        "the project's .git changed"
    );
}

#[tokio::test]
async fn a_nested_repository_is_saved_as_plain_files() {
    need_git!();
    let f = Fixture::new();
    f.write("top.txt", "top\n");
    f.write("vendor/lib/lib.txt", "lib v1\n");
    f.write("vendor/lib/.gitignore", "*.cache\n");
    f.write("vendor/lib/x.cache", "cache\n");
    let nested = f.path("vendor/lib");
    project_git(&nested, &["init", "-q"]);
    project_git(&nested, &["add", "-A"]);
    project_git(&nested, &["commit", "-q", "-m", "nested"]);
    // And one with no commit at all (what makes `git add` fail outright).
    f.write("fresh/f.txt", "fresh\n");
    project_git(&f.path("fresh"), &["init", "-q"]);
    let nested_git = hash_tree(&f.path("vendor/lib/.git"));

    let a = f.cps.take(&f.ws, "a").await.unwrap();
    let listed = f.listed(&a.id).await;
    assert_eq!(
        listed.get("vendor/lib/lib.txt").map(String::as_str),
        Some("100644")
    );
    assert_eq!(
        listed.get("fresh/f.txt").map(String::as_str),
        Some("100644")
    );
    assert!(
        !listed.contains_key("vendor/lib/x.cache"),
        "the nested .gitignore counts"
    );
    assert!(
        listed.values().all(|m| m != "160000"),
        "no repository links"
    );
    assert!(listed.keys().all(|p| !p.contains(".git/")));

    f.write("vendor/lib/lib.txt", "lib v2\n");
    f.write("vendor/lib/new.txt", "new\n");
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert_eq!(f.read("vendor/lib/lib.txt"), b"lib v1\n");
    assert!(!f.exists("vendor/lib/new.txt"));
    assert!(f.exists("vendor/lib/x.cache"));
    assert_eq!(hash_tree(&f.path("vendor/lib/.git")), nested_git);
}

#[tokio::test]
async fn a_file_too_large_is_left_out_listed_and_left_alone() {
    need_git!();
    let f = Fixture::new();
    f.write("small.txt", "small\n");
    let big = std::fs::File::create(f.path("big.bin")).unwrap();
    big.set_len(crate::TOO_LARGE + 1).unwrap();
    drop(big);
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    assert_eq!(a.too_large, vec!["big.bin".to_string()]);
    assert!(!f.listed(&a.id).await.contains_key("big.bin"));
    // It shrinks and is saved; going back to A must not remove it (A left it out).
    std::fs::write(f.path("big.bin"), "small now\n").unwrap();
    f.write("other.txt", "other\n");
    f.cps.take(&f.ws, "b").await.unwrap();
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert_eq!(f.read("big.bin"), b"small now\n");
    assert!(!f.exists("other.txt"));
}

#[cfg(unix)]
#[tokio::test]
async fn the_executable_bit_and_symlinks_round_trip() {
    use std::os::unix::fs::PermissionsExt;
    need_git!();
    let f = Fixture::new();
    f.write("run.sh", "#!/bin/sh\necho hi\n");
    std::fs::set_permissions(f.path("run.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
    f.write("target.txt", "target\n");
    std::os::unix::fs::symlink("target.txt", f.path("link")).unwrap();
    std::os::unix::fs::symlink("/nowhere/at/all", f.path("dangling")).unwrap();
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    let listed = f.listed(&a.id).await;
    assert_eq!(listed["run.sh"], "100755");
    assert_eq!(listed["link"], "120000");
    assert_eq!(listed["dangling"], "120000");

    std::fs::set_permissions(f.path("run.sh"), std::fs::Permissions::from_mode(0o644)).unwrap();
    std::fs::remove_file(f.path("link")).unwrap();
    std::fs::write(f.path("link"), "now a file\n").unwrap();
    std::fs::remove_file(f.path("dangling")).unwrap();
    let b = f.cps.take(&f.ws, "b").await.unwrap();
    assert_eq!(f.listed(&b.id).await["link"], "100644");
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    let mode = std::fs::metadata(f.path("run.sh"))
        .unwrap()
        .permissions()
        .mode();
    assert_eq!(mode & 0o111, 0o111);
    assert_eq!(
        std::fs::read_link(f.path("link")).unwrap(),
        std::path::Path::new("target.txt")
    );
    assert_eq!(
        std::fs::read_link(f.path("dangling")).unwrap(),
        std::path::Path::new("/nowhere/at/all")
    );
    assert_eq!(f.read("target.txt"), b"target\n");
}
