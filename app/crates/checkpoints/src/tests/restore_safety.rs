//! What a restore must never do: write or remove through a link, remove what it cannot,
//! act on something that is not a saved point of this folder.

use super::{dir_link, need_git, snapshot, Fixture};

#[tokio::test]
async fn a_linked_folder_pointing_outside_is_never_written_or_emptied_through() {
    need_git!();
    let f = Fixture::new();
    let outside = f.tmp.path().join("outside");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("f.txt"), "outside f\n").unwrap();
    std::fs::write(outside.join("extra.txt"), "outside extra\n").unwrap();
    let outside_before = snapshot(&outside, true);

    f.write("d/f.txt", "inside f\n");
    f.write("keep.txt", "keep\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();

    // The real folder `d` is swapped for a link to the folder outside.
    std::fs::remove_file(f.path("d/f.txt")).unwrap();
    std::fs::remove_dir(f.path("d")).unwrap();
    dir_link(&f.path("d"), &outside);
    let b = f.cps.take(&f.ws, "b").await.unwrap();
    let listed = f.listed(&b.id).await;
    assert_eq!(
        listed.get("d").map(String::as_str),
        Some("120000"),
        "{listed:?}"
    );
    assert!(
        !listed.keys().any(|p| p.starts_with("d/")),
        "files behind the link were saved: {listed:?}"
    );

    // Only d/f.txt: the way to it leads outside, so the request is refused as a whole, and
    // nothing outside changes.
    let e = f
        .cps
        .restore(&f.ws, &a.id, Some(&["d/f.txt".to_string()]))
        .await
        .unwrap_err();
    assert_eq!(e.code, "invalid");
    assert_eq!(snapshot(&outside, true), outside_before);

    // The whole saved point: the link (made since) is removed as a link, the folder comes
    // back, and the folder outside is exactly as it was.
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(r.not_restored.is_empty(), "{:?}", r.not_restored);
    assert_eq!(snapshot(&outside, true), outside_before);
    let meta = std::fs::symlink_metadata(f.path("d")).unwrap();
    assert!(meta.is_dir() && !meta.file_type().is_symlink());
    assert_eq!(f.read("d/f.txt"), b"inside f\n");
}

/// Even a link that stays inside the workspace is never written through: the file behind
/// it is someone else's path.
#[tokio::test]
async fn nothing_is_written_through_a_link_even_one_pointing_inside() {
    need_git!();
    let f = Fixture::new();
    f.write("d/f.txt", "saved f\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    std::fs::remove_file(f.path("d/f.txt")).unwrap();
    std::fs::remove_dir(f.path("d")).unwrap();
    f.write("real/f.txt", "the real one\n");
    dir_link(&f.path("d"), &f.path("real"));
    let r = f
        .cps
        .restore(&f.ws, &a.id, Some(&["d/f.txt".to_string()]))
        .await
        .unwrap();
    assert_eq!(r.not_restored, vec!["d/f.txt".to_string()]);
    assert_eq!(r.restored, 0);
    assert_eq!(f.read("real/f.txt"), b"the real one\n");
    // And removing: a file made since behind the link is not even seen (links are not
    // entered), so it stays.
    f.write("real/made since.txt", "x\n");
    let r = f
        .cps
        .restore(&f.ws, &a.id, Some(&["d".to_string()]))
        .await
        .unwrap();
    assert!(f.exists("real/made since.txt"));
    assert!(f.exists("real/f.txt"));
    // `d` itself (a link made since) was removed as a link, and the saved folder is back.
    assert!(r.not_restored.is_empty(), "{:?}", r.not_restored);
    assert_eq!(f.read("d/f.txt"), b"saved f\n");
}

#[tokio::test]
async fn a_saved_link_is_put_back_and_never_followed_when_removing() {
    need_git!();
    let f = Fixture::new();
    let outside = f.tmp.path().join("outside2");
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(outside.join("precious.txt"), "precious\n").unwrap();
    let outside_before = snapshot(&outside, true);
    f.write("a.txt", "a\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    // A link made since, pointing outside: removing it removes the link only.
    dir_link(&f.path("link"), &outside);
    f.cps.take(&f.ws, "b").await.unwrap();
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(r.not_restored.is_empty(), "{:?}", r.not_restored);
    assert!(!f.exists("link"));
    assert_eq!(snapshot(&outside, true), outside_before);
}

#[tokio::test]
async fn a_file_that_cannot_be_removed_is_listed_and_the_rest_goes_on() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.write("changed.txt", "before\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("locked/held.txt", "held\n");
    f.write("changed.txt", "after\n");
    f.write("free.txt", "free\n");

    #[cfg(windows)]
    let _held = {
        use std::os::windows::fs::OpenOptionsExt;
        // Open so others may read it but not remove it, as a running program can.
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .open(f.path("locked/held.txt"))
            .unwrap()
    };
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(f.path("locked"), std::fs::Permissions::from_mode(0o555)).unwrap();
    }

    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // As root the removal succeeds anyway (and the emptied folder goes): then there is
        // nothing more to check.
        if f.exists("locked") {
            std::fs::set_permissions(f.path("locked"), std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
    }
    if f.exists("locked/held.txt") {
        assert_eq!(r.not_restored, vec!["locked/held.txt".to_string()]);
    }
    assert!(!f.exists("free.txt"));
    assert_eq!(f.read("changed.txt"), b"before\n");
}

#[cfg(windows)]
#[tokio::test]
async fn a_file_open_in_another_program_is_listed_when_it_cannot_be_written() {
    use std::os::windows::fs::OpenOptionsExt;
    need_git!();
    let f = Fixture::new();
    f.write("open.txt", "before\n");
    f.write("other.txt", "before\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("open.txt", "after\n");
    f.write("other.txt", "after\n");
    let held = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .open(f.path("open.txt"))
        .unwrap();
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    drop(held);
    assert_eq!(r.not_restored, vec!["open.txt".to_string()]);
    assert_eq!(f.read("open.txt"), b"after\n");
    assert_eq!(f.read("other.txt"), b"before\n");
    // No temporary file is left behind.
    let names: Vec<String> = std::fs::read_dir(&f.ws)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .collect();
    assert!(
        names.iter().all(|n| !n.starts_with(".pp-restore-")),
        "{names:?}"
    );
}

#[cfg(windows)]
const FILE_SHARE_READ: u32 = 1;

/// A file that cannot even be read now is in no saved point, so the saved point taken before
/// a restore could not bring it back: it is listed, never overwritten or removed.
#[cfg(windows)]
#[tokio::test]
async fn a_file_that_cannot_be_read_now_is_listed_never_overwritten_or_removed() {
    use std::os::windows::fs::OpenOptionsExt;
    need_git!();
    let f = Fixture::new();
    f.write("saved.txt", "before\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("saved.txt", "after\n");
    f.write("made since.txt", "new\n");
    let open = |rel: &str| {
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(f.path(rel))
            .unwrap()
    };
    let held = (open("saved.txt"), open("made since.txt"));
    let now = f.cps.take(&f.ws, "now").await.unwrap();
    assert_eq!(
        now.unreadable,
        vec!["made since.txt".to_string(), "saved.txt".to_string()]
    );
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    drop(held);
    assert_eq!(
        r.not_restored,
        vec!["made since.txt".to_string(), "saved.txt".to_string()]
    );
    assert_eq!(f.read("saved.txt"), b"after\n");
    assert_eq!(f.read("made since.txt"), b"new\n");
}

#[tokio::test]
async fn only_a_saved_point_of_this_folder_is_restored() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.cps.take(&f.ws, "a").await.unwrap();
    let other = Fixture::new();
    other.write("b.txt", "b\n");
    let theirs = other.cps.take(&other.ws, "b").await.unwrap();
    let before = f.snapshot();
    for bad in [
        theirs.id.as_str(),
        "0123456789012345678901234567890123456789",
        "HEAD",
        "saved-points",
        "--all",
        "",
    ] {
        let e = f.cps.restore(&f.ws, bad, None).await.unwrap_err();
        assert_eq!(e.code, "not_found", "{bad}: {e:?}");
    }
    // The tree of a saved point is not a saved point either.
    let mine = f.cps.take(&f.ws, "again").await.unwrap();
    assert!(f.cps.restore(&f.ws, &mine.tree, None).await.is_err());
    assert_eq!(f.snapshot(), before);
}

#[tokio::test]
async fn the_folders_a_restore_empties_go_and_no_other() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    std::fs::create_dir_all(f.path("was empty")).unwrap();
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("new/deeper/x.txt", "x\n");
    f.write("mixed/y.txt", "y\n");
    f.write("mixed/ignored.log", "log\n");
    f.write(".gitignore", "*.log\n");
    std::fs::create_dir_all(f.path("empty since")).unwrap();
    f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(!f.exists("new"), "a folder the restore emptied stays");
    assert!(f.exists("mixed/ignored.log"));
    assert!(!f.exists("mixed/y.txt"));
    assert!(
        f.exists("was empty"),
        "an empty folder that was there was removed"
    );
    assert!(
        f.exists("empty since"),
        "an empty folder the restore did not empty was removed"
    );
    assert!(!f.exists(".gitignore"));
}

/// A file saved while it was not ignored, ignored now (`.env` put in `.gitignore` later, real
/// keys in it since): going back must not overwrite it, because no saved point holds what it
/// holds now. It is listed instead, and restoring the undo point changes nothing of it.
#[tokio::test]
async fn a_file_ignored_since_it_was_saved_is_not_overwritten() {
    need_git!();
    let f = Fixture::new();
    f.write(".env", "old\n");
    f.write("code.txt", "one\n");
    let s1 = f.cps.take(&f.ws, "s1").await.unwrap();

    f.write(".gitignore", ".env\n");
    f.write(".env", "REAL-SECRET\n");
    f.write("code.txt", "two\n");

    let (undo, r) = f
        .cps
        .restore_with_undo(&f.ws, &s1.id, None, "before going back")
        .await
        .unwrap();
    let r = r.unwrap();
    assert_eq!(f.read(".env"), b"REAL-SECRET\n");
    assert!(r.not_restored.contains(&".env".to_string()), "{r:?}");
    assert_eq!(f.read("code.txt"), b"one\n");
    assert!(!f.exists(".gitignore"));

    // The undo point brings the rest back; the secret was never lost.
    f.cps.restore(&f.ws, &undo.id, None).await.unwrap();
    assert_eq!(f.read("code.txt"), b"two\n");
    assert_eq!(f.read(".gitignore"), b".env\n");
    assert_eq!(f.read(".env"), b"REAL-SECRET\n");
}

/// The undo point and the restore are one step: what the restore removes is in the undo
/// point.
#[tokio::test]
async fn what_the_restore_removes_is_in_the_undo_point() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    let s1 = f.cps.take(&f.ws, "s1").await.unwrap();
    f.write("made since.txt", "new\n");
    let (undo, second_restore) = f
        .cps
        .restore_with_undo(&f.ws, &s1.id, None, "undo")
        .await
        .unwrap();
    second_restore.unwrap();
    assert!(!f.exists("made since.txt"));
    assert!(f.listed(&undo.id).await.contains_key("made since.txt"));
}

/// A lock left by a git that was killed does not stop saved points for good.
#[tokio::test]
async fn a_lock_left_behind_is_cleared() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "one\n");
    let first = f.cps.take(&f.ws, "a").await.unwrap();
    for store in walk_for(f.cps.root(), "pp-index") {
        std::fs::write(store.with_extension("lock"), "").unwrap();
    }
    f.write("a.txt", "two\n");
    let second = f.cps.take(&f.ws, "b").await.unwrap();
    assert_ne!(first.tree, second.tree);
}

fn walk_for(dir: &std::path::Path, name: &str) -> Vec<std::path::PathBuf> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            out.extend(walk_for(&path, name));
        } else if entry.file_name() == name {
            out.push(path);
        }
    }
    assert!(dir.file_name().is_none_or(|n| n != "checkpoints") || !out.is_empty());
    out
}
