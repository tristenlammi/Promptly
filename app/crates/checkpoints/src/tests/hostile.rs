//! Nothing of the project's or the person's setup runs: no filter, no hook, no textconv, no
//! external diff, no fsmonitor. Each is set up to make a marker file if it ever ran.

use super::{hash_tree, need_git, project_git, Fixture};
use crate::Side;

/// A shell command (git runs these through its `sh`) that makes `marker`.
fn touch(marker: &std::path::Path) -> String {
    let m = marker.to_string_lossy().replace('\\', "/");
    format!("sh -c 'echo ran >> \"{m}\"; cat'")
}

#[tokio::test]
async fn no_filter_hook_or_helper_of_the_project_or_the_person_ever_runs() {
    need_git!();
    let f = Fixture::new();
    let marker = f.tmp.path().join("RAN.txt");
    let cmd = touch(&marker);

    // The project: a repository whose own configuration defines a filter, a textconv and
    // hooks for everything git might do, and whose .gitattributes asks for them all.
    project_git(&f.ws, &["init", "-q"]);
    for (key, value) in [
        ("filter.evil.clean", cmd.as_str()),
        ("filter.evil.smudge", cmd.as_str()),
        ("filter.evil.process", cmd.as_str()),
        ("filter.evil.required", "true"),
        ("diff.evil.textconv", cmd.as_str()),
        ("diff.external", cmd.as_str()),
        ("core.fsmonitor", cmd.as_str()),
    ] {
        project_git(&f.ws, &["config", key, value]);
    }
    let hooks = f.path(".git/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    for hook in [
        "pre-commit",
        "post-commit",
        "post-index-change",
        "reference-transaction",
        "post-checkout",
        "pre-auto-gc",
    ] {
        let script = format!("#!/bin/sh\n{cmd} < /dev/null\n");
        std::fs::write(hooks.join(hook), script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(hooks.join(hook), std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
    }
    f.write(
        ".gitattributes",
        "* filter=evil diff=evil text eol=crlf ident\n",
    );
    let lfs_pointer = b"version https://git-lfs.github.com/spec/v1\noid sha256:abc\nsize 12\n";
    f.write("model.bin", lfs_pointer);
    f.write("lf.txt", "unix\nline endings\n$Id$\n");
    let crlf = b"windows\r\nline endings\r\n".to_vec();
    f.write("crlf.txt", &crlf);
    let project_git_before = hash_tree(&f.path(".git"));

    // The person's side: what a global configuration and a shell environment could hold.
    // Settings come before this crate's own (as a global file's would); variables are put
    // in the environment before it is cleaned.
    crate::git::HOSTILE.lock().unwrap().insert(
        f.ws.clone(),
        (
            vec![
                format!("filter.evil.clean={cmd}"),
                format!("filter.evil.smudge={cmd}"),
                "filter.evil.required=true".into(),
                format!("diff.evil.textconv={cmd}"),
                format!("diff.external={cmd}"),
                format!("core.fsmonitor={cmd}"),
                format!(
                    "core.hooksPath={}",
                    hooks.to_string_lossy().replace('\\', "/")
                ),
                format!("core.pager={cmd}"),
                "core.autocrlf=true".into(),
                "commit.gpgSign=true".into(),
                format!("gpg.program={cmd}"),
            ],
            vec![
                (
                    "GIT_CONFIG_PARAMETERS".into(),
                    format!(
                        "'core.hookspath'='{}'",
                        hooks.to_string_lossy().replace('\\', "/")
                    ),
                ),
                ("GIT_CONFIG_COUNT".into(), "1".into()),
                ("GIT_CONFIG_KEY_0".into(), "core.fsmonitor".into()),
                ("GIT_CONFIG_VALUE_0".into(), cmd.clone()),
                ("GIT_EXTERNAL_DIFF".into(), cmd.clone()),
                ("GIT_PAGER".into(), cmd.clone()),
                (
                    "GIT_DIR".into(),
                    f.path(".git").to_string_lossy().to_string(),
                ),
                (
                    "GIT_INDEX_FILE".into(),
                    f.path(".git/index").to_string_lossy().to_string(),
                ),
            ],
        ),
    );

    let a = f.cps.take(&f.ws, "a").await.unwrap();
    f.write("lf.txt", "changed\n");
    f.write("new.txt", "new\n");
    let b = f.cps.take(&f.ws, "b").await.unwrap();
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
    let r = f.cps.restore(&f.ws, &a.id, None).await.unwrap();
    assert!(r.not_restored.is_empty(), "{:?}", r.not_restored);
    crate::git::HOSTILE.lock().unwrap().remove(&f.ws);

    assert!(
        !marker.exists(),
        "something of the project or the person ran"
    );
    assert_eq!(
        hash_tree(&f.path(".git")),
        project_git_before,
        "the project's .git changed"
    );
    // Stored and restored as the bytes on disk: no filter, no line ending change, no $Id$.
    assert_eq!(f.read("model.bin"), lfs_pointer);
    assert_eq!(f.read("lf.txt"), b"unix\nline endings\n$Id$\n");
    assert_eq!(f.read("crlf.txt"), crlf);
    assert!(!f.exists("new.txt"));
    let git = crate::git::Git::new(f.store(), f.ws.clone());
    let stored = git
        .ok(
            "show",
            &["cat-file", "blob", &format!("{}:crlf.txt", a.id)],
            None,
        )
        .await
        .unwrap();
    assert_eq!(stored.out, crlf, "the store holds the bytes on disk");
}
