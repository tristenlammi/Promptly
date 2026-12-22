//! A small program for the tests of `pp_provider::process` to start. It does one thing,
//! chosen by its first argument, and gives up by itself after two minutes so a failed test
//! never leaves it running.

use std::io::{BufRead, Write};
use std::time::{Duration, Instant};

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("");
    let arg2 = args.get(2).cloned().unwrap_or_default();
    match mode {
        // Answer every line of input with `echo:<line>`, until the input ends.
        "echo" => {
            let stdin = std::io::stdin();
            let mut out = std::io::stdout();
            for line in stdin.lock().lines().map_while(Result::ok) {
                let _ = writeln!(out, "echo:{line}");
                let _ = out.flush();
            }
        }
        // One line of N bytes, then a short one.
        "long-line" => {
            let n: usize = arg2.parse().unwrap_or(0);
            let mut out = std::io::stdout().lock();
            let chunk = vec![b'x'; 64 * 1024];
            let mut left = n;
            while left > 0 {
                let k = left.min(chunk.len());
                let _ = out.write_all(&chunk[..k]);
                left -= k;
            }
            let _ = out.write_all(b"\nafter\n");
            let _ = out.flush();
        }
        // Windows line endings, blank lines.
        "crlf" => {
            let mut out = std::io::stdout().lock();
            let _ = out.write_all(b"{\"a\":1}\r\n\r\n   \r\nnot json\r\n{\"b\":2}\r\n");
            let _ = out.flush();
        }
        // N bytes of noise on standard error, then a marker, then exit with code 3.
        "stderr" => {
            let n: usize = arg2.parse().unwrap_or(0);
            let mut err = std::io::stderr().lock();
            let line = vec![b'e'; 99];
            let mut written = 0;
            while written < n {
                let _ = err.write_all(&line);
                let _ = err.write_all(b"\n");
                written += 100;
            }
            let _ = err.write_all(b"END-OF-STDERR\n");
            let _ = err.flush();
            std::process::exit(3);
        }
        // Say something on each stream, exit with the code given.
        "say" => {
            println!("hello out");
            eprintln!("hello err");
            std::process::exit(args.get(3).and_then(|c| c.parse().ok()).unwrap_or(0));
        }
        // Print the working directory.
        "cwd" => {
            if let Ok(dir) = std::env::current_dir() {
                println!("{}", dir.display());
            }
        }
        // Print the value of the environment variable named (or "unset").
        "env" => {
            println!(
                "{}",
                std::env::var(&arg2).unwrap_or_else(|_| "unset".into())
            );
        }
        // Print each argument after the mode on its own line, as `arg:<value>`.
        "args" => {
            for a in &args[2..] {
                println!("arg:{a}");
            }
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
        // Say "ready", then ignore standard input closing and live on.
        "stubborn" => {
            ready();
            nap(Duration::from_secs(120));
        }
        // Like "stubborn", and also ignore SIGTERM.
        "ignore-term" => {
            #[cfg(unix)]
            // SAFETY: setting a signal to be ignored.
            unsafe {
                libc::signal(libc::SIGTERM, libc::SIG_IGN);
            }
            ready();
            nap(Duration::from_secs(120));
        }
        // Start a grandchild that writes a heartbeat to the file named, say "ready", live on.
        "with-grandchild" => {
            let spawned = std::process::Command::new(&args[0])
                .arg("heartbeat")
                .arg(&arg2)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn();
            if spawned.is_err() {
                std::process::exit(9);
            }
            ready();
            nap(Duration::from_secs(120));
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
        _ => {
            eprintln!("pp-testchild: unknown mode {mode:?}");
            std::process::exit(64);
        }
    }
}

fn ready() {
    let mut out = std::io::stdout();
    let _ = writeln!(out, "ready");
    let _ = out.flush();
}

fn nap(total: Duration) {
    let started = Instant::now();
    while started.elapsed() < total {
        std::thread::sleep(Duration::from_millis(100));
    }
}
