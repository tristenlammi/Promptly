//! How long a saved point takes on a folder of 20,000 small files. The numbers are printed
//! (run with `--nocapture` to see them); only very loose limits are asserted.

use std::time::{Duration, Instant};

use super::{need_git, Fixture};
use crate::Side;

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn twenty_thousand_small_files() {
    need_git!();
    let f = Fixture::new();
    f.write(".gitignore", "node_modules/\n");
    let made = Instant::now();
    for d in 0..200 {
        for i in 0..100 {
            f.write(
                &format!("src/m{d:03}/f{i:03}.rs"),
                format!("// file {d} {i}\nfn f() {{}}\n"),
            );
        }
    }
    // An ignored folder with many files: never walked.
    for i in 0..5000 {
        f.write(&format!("node_modules/pkg{}/i{i}.js", i % 50), "x");
    }
    let made = made.elapsed();

    let t = Instant::now();
    let first = f.cps.take(&f.ws, "first").await.unwrap();
    let first_time = t.elapsed();

    let t = Instant::now();
    let same = f.cps.take(&f.ws, "nothing changed").await.unwrap();
    let same_time = t.elapsed();
    assert_eq!(same.id, first.id);

    f.write("src/m100/f050.rs", "// changed\n");
    f.write("src/m100/new.rs", "// new\n");
    let t = Instant::now();
    let one = f.cps.take(&f.ws, "two files changed").await.unwrap();
    let one_time = t.elapsed();
    assert_ne!(one.id, first.id);

    let t = Instant::now();
    let diff = f
        .cps
        .diff(
            &f.ws,
            &Side::Checkpoint(first.id.clone()),
            &Side::Working,
            None,
            false,
        )
        .await
        .unwrap();
    let diff_time = t.elapsed();
    assert_eq!(diff.len(), 2);

    let t = Instant::now();
    let r = f.cps.restore(&f.ws, &first.id, None).await.unwrap();
    let restore_time = t.elapsed();
    assert_eq!(r.restored, 2);

    println!(
        "TIMING (20,000 files + 5,000 ignored): writing them {made:?}; first saved point \
         {first_time:?}; nothing changed {same_time:?}; two files changed {one_time:?}; \
         diff against the folder {diff_time:?}; restore of two files {restore_time:?}"
    );
    // Loose: only to catch something gone badly wrong.
    assert!(same_time < Duration::from_secs(60));
    assert!(one_time < Duration::from_secs(60));
}
