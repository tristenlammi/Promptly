//! A small program for the tests of `pp_proc` to start. It does one thing, chosen by its
//! first argument, and gives up by itself after two minutes so a failed test never leaves it
//! running.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("");
    let arg2 = args.get(2).cloned().unwrap_or_default();
    match mode {
        // Copy standard input to standard output, then say something on standard error and
        // exit with the code given.
        "cat" => {
            let mut input = Vec::new();
            let _ = std::io::stdin().read_to_end(&mut input);
            let _ = std::io::stdout().write_all(&input);
            eprintln!("done");
            std::process::exit(arg2.parse().unwrap_or(0));
        }
        // N kilobytes on standard output.
        "flood" => {
            let n: usize = arg2.parse().unwrap_or(0);
            let mut out = std::io::stdout().lock();
            let block = vec![b'y'; 1024];
            for _ in 0..n {
                let _ = out.write_all(&block);
            }
            let _ = out.flush();
        }
        // Start a grandchild that writes a heartbeat to the file named (and keeps this
        // program's output open), then live on.
        "with-grandchild" => {
            grandchild(&args[0], &arg2);
            nap(Duration::from_secs(120));
        }
        // Start the same grandchild and end at once: the grandchild keeps standard output
        // open, as a hook's background process would.
        "leave-grandchild" => {
            grandchild(&args[0], &arg2);
            println!("bye");
        }
        // Rewrite the file named with a growing counter, every 50 ms.
        "heartbeat" => {
            let started = Instant::now();
            let mut n: u64 = 0;
            while started.elapsed() < Duration::from_secs(120) {
                n += 1;
                let _ = std::fs::write(&arg2, n.to_string());
                std::thread::sleep(Duration::from_millis(50));
            }
        }
        // Stand in for the engine: start `with-grandchild <file>` as a tree the way the app
        // starts agents (a `setsid` argument adds a heartbeat that leaves the group on
        // purpose, `<file>.sid`), say "ready", and wait to be killed. For the
        // parent-death tests of Linux and Mac.
        "engine" => engine(
            &args[0],
            &arg2,
            args.get(3).map(String::as_str) == Some("setsid"),
        ),
        _ => {
            eprintln!("pp-proc-testchild: unknown mode {mode:?}");
            std::process::exit(64);
        }
    }
}

/// Start `heartbeat <file>`, inheriting standard output, and wait until it has beaten once.
fn grandchild(me: &str, file: &str) {
    let spawned = std::process::Command::new(me)
        .arg("heartbeat")
        .arg(file)
        .stdin(std::process::Stdio::null())
        .spawn();
    if spawned.is_err() {
        std::process::exit(9);
    }
    let started = Instant::now();
    while std::fs::metadata(file).is_err() && started.elapsed() < Duration::from_secs(10) {
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// The "engine" of the parent-death tests: a tree of its own, started the way the app starts
/// agents, then nothing but waiting for `kill -9`.
fn engine(me: &str, file: &str, with_setsid: bool) {
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("runtime");
    rt.block_on(async {
        let mut cmd = tokio::process::Command::new(me);
        cmd.args(["with-grandchild", file])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null());
        let _tree = pp_proc::Tree::spawn(&mut cmd).expect("spawn");
        if with_setsid {
            // A descendant in a session of its own: the one thing the watchdog cannot reach.
            let sid_file = format!("{file}.sid");
            let _ = std::process::Command::new("setsid")
                .args([me, "heartbeat", &sid_file])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
        }
        let started = Instant::now();
        while std::fs::metadata(file).is_err() && started.elapsed() < Duration::from_secs(10) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        println!("ready");
        let _ = std::io::stdout().flush();
        tokio::time::sleep(Duration::from_secs(120)).await;
    });
}

fn nap(total: Duration) {
    let started = Instant::now();
    while started.elapsed() < total {
        std::thread::sleep(Duration::from_millis(100));
    }
}
