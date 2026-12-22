//! The store: where it is, that `forget` removes only its own, upkeep, and the words when
//! git is missing.

use super::{dir_link, need_git, snapshot, Fixture};
use crate::Side;

#[tokio::test]
async fn forget_removes_the_store_and_nothing_else() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.cps.take(&f.ws, "a").await.unwrap();
    let store = f.store();
    assert!(store.join(crate::store::MARKER).is_file());
    assert_eq!(store.parent(), Some(f.cps.root()));
    let ws_before = snapshot(&f.ws, true);
    f.cps.forget(&f.ws).await.unwrap();
    assert!(!store.exists());
    assert_eq!(snapshot(&f.ws, true), ws_before);
    // Again: nothing to do.
    f.cps.forget(&f.ws).await.unwrap();
    // And saved points start over.
    f.cps.take(&f.ws, "again").await.unwrap();
}

#[tokio::test]
async fn forget_works_after_the_folder_is_gone() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    f.cps.take(&f.ws, "a").await.unwrap();
    let store = f.store();
    std::fs::remove_dir_all(&f.ws).unwrap();
    f.cps.forget(&f.ws).await.unwrap();
    assert!(!store.exists());
}

#[tokio::test]
async fn forget_refuses_what_is_not_its_own_store() {
    let f = Fixture::new();
    let store = f.store();
    std::fs::create_dir_all(&store).unwrap();
    std::fs::write(store.join("precious.txt"), "not a store\n").unwrap();
    // No marker: refused, nothing removed.
    assert!(f.cps.forget(&f.ws).await.is_err());
    assert!(store.join("precious.txt").exists());
    // A marker that is a folder: refused.
    std::fs::create_dir(store.join(crate::store::MARKER)).unwrap();
    assert!(f.cps.forget(&f.ws).await.is_err());
    assert!(store.join("precious.txt").exists());
    std::fs::remove_dir(store.join(crate::store::MARKER)).unwrap();
    // A marker with other words in it: refused.
    std::fs::write(store.join(crate::store::MARKER), "something else\n").unwrap();
    assert!(f.cps.forget(&f.ws).await.is_err());
    assert!(store.join("precious.txt").exists());
    // And take will not use it either.
    if crate::tests::git_present() {
        assert!(f.cps.take(&f.ws, "x").await.is_err());
        assert!(store.join("precious.txt").exists());
    }
}

#[tokio::test]
async fn forget_never_follows_a_link_in_the_place_of_a_store() {
    let f = Fixture::new();
    // A real-looking store somewhere else, with the marker and all.
    let elsewhere = f.tmp.path().join("elsewhere");
    std::fs::create_dir_all(&elsewhere).unwrap();
    std::fs::write(
        elsewhere.join(crate::store::MARKER),
        "pp-checkpoints store\n",
    )
    .unwrap();
    std::fs::write(elsewhere.join("precious.txt"), "keep\n").unwrap();
    std::fs::create_dir_all(f.cps.root()).unwrap();
    dir_link(&f.store(), &elsewhere);
    assert!(f.cps.forget(&f.ws).await.is_err());
    assert!(elsewhere.join("precious.txt").exists());
    assert!(elsewhere.join(crate::store::MARKER).exists());
}

#[test]
fn forget_refuses_a_folder_that_is_not_directly_in_the_root() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("checkpoints");
    let deeper = root.join("x").join("0123456789abcdef0123456789abcdef.git");
    std::fs::create_dir_all(&deeper).unwrap();
    std::fs::write(deeper.join(crate::store::MARKER), "pp-checkpoints store\n").unwrap();
    assert!(crate::store::forget(&root, &deeper).is_err());
    assert!(deeper.exists());
    // Badly named, directly inside: refused too.
    let odd = root.join("not-a-store");
    std::fs::create_dir_all(&odd).unwrap();
    std::fs::write(odd.join(crate::store::MARKER), "pp-checkpoints store\n").unwrap();
    assert!(crate::store::forget(&root, &odd).is_err());
    assert!(odd.exists());
    // The root itself: refused.
    std::fs::write(root.join(crate::store::MARKER), "pp-checkpoints store\n").unwrap();
    assert!(crate::store::forget(tmp.path(), &root).is_err());
    assert!(root.exists());
}

#[tokio::test]
async fn upkeep_keeps_every_saved_point() {
    need_git!();
    let f = Fixture::new();
    let mut ids = Vec::new();
    for i in 0..5 {
        f.write("a.txt", format!("version {i}\n"));
        f.write(&format!("f{i}.txt"), "x\n");
        ids.push(f.cps.take(&f.ws, &format!("v{i}")).await.unwrap().id);
    }
    // Some objects nothing reaches (a staging of the folder, never saved).
    f.write("a.txt", "never saved\n");
    f.cps
        .diff(
            &f.ws,
            &Side::Checkpoint(ids[0].clone()),
            &Side::Working,
            None,
            true,
        )
        .await
        .unwrap();
    let git = crate::git::Git::new(f.store(), f.ws.clone());
    let _ = std::fs::remove_file(f.store().join(crate::UPKEEP_STAMP));
    assert!(crate::upkeep(&git).await.unwrap(), "upkeep was due and ran");
    assert!(
        !crate::upkeep(&git).await.unwrap(),
        "not again within the hour"
    );
    for (i, id) in ids.iter().enumerate() {
        f.cps.restore(&f.ws, id, None).await.unwrap();
        assert_eq!(f.read("a.txt"), format!("version {i}\n").into_bytes());
    }
    let fsck = git
        .run(
            &["fsck", "--no-dangling", "--connectivity-only"],
            None,
            crate::git::LIMIT,
        )
        .await
        .unwrap();
    assert!(fsck.ok(), "{}", fsck.why());
}

#[tokio::test]
async fn a_path_from_outside_is_refused_for_a_diff() {
    need_git!();
    let f = Fixture::new();
    f.write("a.txt", "a\n");
    let a = f.cps.take(&f.ws, "a").await.unwrap();
    for bad in ["../x", "/etc/passwd", "C:/Windows", "a\0b"] {
        assert!(
            f.cps
                .diff(
                    &f.ws,
                    &Side::Checkpoint(a.id.clone()),
                    &Side::Working,
                    Some(bad),
                    true
                )
                .await
                .is_err(),
            "{bad}"
        );
    }
}

#[tokio::test]
async fn a_workspace_holding_the_data_folder_or_a_drive_is_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let cps = crate::Checkpoints::open(&tmp.path().join("data"));
    std::fs::create_dir_all(tmp.path().join("data")).unwrap();
    assert!(cps.take(tmp.path(), "x").await.is_err());
    assert!(cps.take(&tmp.path().join("data"), "x").await.is_err());
    let missing = tmp.path().join("missing");
    assert_eq!(cps.take(&missing, "x").await.unwrap_err().code, "not_found");
    #[cfg(unix)]
    assert!(cps.take(std::path::Path::new("/"), "x").await.is_err());
    #[cfg(windows)]
    assert!(cps.take(std::path::Path::new("C:\\"), "x").await.is_err());
}

#[test]
fn git_missing_is_said_plainly() {
    let mut cmd = tokio::process::Command::new("pp-there-is-no-such-git-program");
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let e = rt.block_on(async { crate::git::spawn(&mut cmd).err().expect("no such program") });
    assert!(e.message.contains("git isn't installed"), "{}", e.message);
}

#[tokio::test]
async fn one_operation_at_a_time_per_store() {
    need_git!();
    let f = Fixture::new();
    for i in 0..50 {
        f.write(&format!("d/{i}.txt"), format!("{i}\n"));
    }
    // Many at once on one store: every one finishes and the branch holds them in a line.
    let mut tasks = Vec::new();
    for i in 0..8 {
        let cps = f.cps.clone();
        let ws = f.ws.clone();
        let path = f.path(&format!("d/{i}.txt"));
        tasks.push(tokio::spawn(async move {
            std::fs::write(path, format!("changed {i}\n")).unwrap();
            cps.take(&ws, &format!("t{i}")).await.unwrap()
        }));
    }
    let mut ids = Vec::new();
    for t in tasks {
        ids.push(t.await.unwrap().id);
    }
    let git = crate::git::Git::new(f.store(), f.ws.clone());
    for id in &ids {
        let on = git
            .run(
                &["merge-base", "--is-ancestor", id, crate::store::BRANCH],
                None,
                crate::git::LIMIT,
            )
            .await
            .unwrap();
        assert!(on.ok(), "{id} is not on the branch");
    }
}
