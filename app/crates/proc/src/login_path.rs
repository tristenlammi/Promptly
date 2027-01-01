//! A Mac: the `PATH` a person has in their terminal.
//!
//! An app opened from the Dock or the Finder is given `/usr/bin:/bin:/usr/sbin:/sbin` and
//! nothing else. Whatever was installed through a terminal (an agent's program, `node`, all of
//! Homebrew) lies elsewhere, and where is written in the files the person's shell reads when it
//! starts. So that shell is started once, as their terminal starts it, and asked.

use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};

/// Stands before and after the answer: what else the shell's files print is not it.
const MARK: &str = "__promptly_path__";

/// Where programs are put that a shell's files may not name, looked in last.
const USUAL: [&str; 3] = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];
const USUAL_AT_HOME: [&str; 4] = [".local/bin", ".cargo/bin", ".bun/bin", ".npm-global/bin"];

/// The places of all of them in this order, each once.
pub fn joined(asked: Option<&OsStr>, now: Option<&OsStr>, home: Option<&Path>) -> OsString {
    let mut all: Vec<PathBuf> = Vec::new();
    let mut add = |dir: PathBuf| {
        if dir.is_absolute() && !all.contains(&dir) {
            all.push(dir);
        }
    };
    for list in [asked, now].into_iter().flatten() {
        std::env::split_paths(list).for_each(&mut add);
    }
    for dir in USUAL {
        add(dir.into());
    }
    if let Some(home) = home {
        for dir in USUAL_AT_HOME {
            add(home.join(dir));
        }
    }
    std::env::join_paths(all).unwrap_or_else(|_| now.unwrap_or_default().to_owned())
}

/// What stands between the marks, when it looks like a `PATH`.
pub fn answer(printed: &str) -> Option<&str> {
    let (_, rest) = printed.split_once(MARK)?;
    let (path, _) = rest.split_once(MARK)?;
    let path = path.trim();
    path.starts_with('/').then_some(path)
}

/// Makes this program's `PATH` that of the person's terminal, for what it looks for and for what
/// it starts. Call it at the start, while there is one thread. Waits for the shell for at most
/// `most`; without its answer the usual places are added all the same.
#[cfg(target_os = "macos")]
pub fn take_login_path(most: std::time::Duration) {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let asked = ask(most);
    match &asked {
        Some(_) => tracing::info!("the shell said where programs are"),
        None => {
            tracing::warn!("the shell did not say where programs are; the usual places are used")
        }
    }
    let now = std::env::var_os("PATH");
    let path = joined(
        asked.as_deref().map(OsStr::new),
        now.as_deref(),
        home.as_deref(),
    );
    std::env::set_var("PATH", path);
}

#[cfg(target_os = "macos")]
fn ask(most: std::time::Duration) -> Option<String> {
    use std::io::Read;
    use std::os::unix::process::CommandExt;
    use std::process::{Command, Stdio};

    let shell = std::env::var_os("SHELL")
        .map(PathBuf::from)
        .filter(|s| s.is_absolute() && s.is_file())
        .unwrap_or_else(|| "/bin/zsh".into());
    let mut cmd = Command::new(&shell);
    // A login shell and one to type in, as in Terminal: which of its files names a place is the
    // person's choice. `printenv`, as each kind of shell writes the variable its own way.
    cmd.args(["-l", "-i", "-c"])
        .arg(format!("echo {MARK}; /usr/bin/printenv PATH; echo {MARK}"))
        // What some of those files do when they think somebody is looking.
        .env("TERM", "dumb")
        .env("DISABLE_AUTO_UPDATE", "true")
        .env("ZSH_TMUX_AUTOSTART", "false")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    // SAFETY: setsid is async-signal-safe. Away from any terminal, which a shell to type in
    // would otherwise try to take over; and the leader of a group, to end it as one.
    unsafe {
        cmd.pre_exec(|| {
            libc::setsid();
            Ok(())
        });
    }
    let mut child = cmd.spawn().ok()?;
    let group = child.id() as libc::pid_t;
    let mut out = child.stdout.take()?;
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut printed = Vec::new();
        let mut block = [0u8; 4096];
        // Not to the end: something the files started may keep this open.
        while let Ok(n @ 1..) = out.read(&mut block) {
            printed.extend_from_slice(&block[..n]);
            if answer(&String::from_utf8_lossy(&printed)).is_some() {
                break;
            }
        }
        let _ = tx.send(String::from_utf8_lossy(&printed).into_owned());
    });
    let printed = rx.recv_timeout(most).ok();
    // SAFETY: signals the group this made; its leader has not been waited for.
    unsafe { libc::killpg(group, libc::SIGKILL) };
    let _ = child.wait();
    answer(&printed?).map(str::to_owned)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn the_answer_is_what_stands_between_the_marks() {
        let said = format!("Welcome!\n{MARK}\n/opt/x/bin:/usr/bin\n{MARK}\nbye");
        assert_eq!(answer(&said), Some("/opt/x/bin:/usr/bin"));
        for no in [
            "",
            "/usr/bin",
            MARK,
            &format!("{MARK}\n{MARK}"),
            &format!("{MARK}\nprintenv: not found\n{MARK}"),
            &format!("{MARK}\n/usr/bin"),
        ] {
            assert_eq!(answer(no), None, "{no}");
        }
    }

    #[test]
    fn the_terminals_places_come_first_and_each_once() {
        let path = joined(
            Some(OsStr::new(
                "/me/node/bin:/usr/bin:relative:/opt/homebrew/bin",
            )),
            Some(OsStr::new("/usr/bin:/bin")),
            Some(Path::new("/me")),
        );
        let path = path.to_str().unwrap();
        assert!(path.starts_with("/me/node/bin:/usr/bin:/opt/homebrew/bin:/bin:"));
        assert_eq!(path.matches("/opt/homebrew/bin").count(), 1);
        assert!(path.contains(":/usr/local/bin:/me/.local/bin:"));
        assert!(!path.contains("relative"));
        // Nothing was answered: the usual places are there all the same.
        let path = joined(None, Some(OsStr::new("/usr/bin")), None);
        assert!(path
            .to_str()
            .unwrap()
            .starts_with("/usr/bin:/opt/homebrew/bin:"));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn the_persons_shell_answers() {
        let path = ask(std::time::Duration::from_secs(20)).expect("the shell answers");
        assert!(path.split(':').any(|p| p == "/usr/bin"), "{path}");
    }
}
