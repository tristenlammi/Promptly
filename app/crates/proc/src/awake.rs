//! Keeping the computer from going to sleep by itself while work is running.
//!
//! Only the automatic sleep after a time without input is held off: the screen may still
//! turn off, and closing the lid or choosing Sleep still works. Windows: the thread's
//! execution state (`SetThreadExecutionState`), which belongs to the thread that set it, so
//! one thread is kept for it. Linux: an idle inhibitor from `systemd-inhibit`, held by a
//! small child that ends by itself when this program is gone. Elsewhere, and where
//! `systemd-inhibit` is missing, nothing happens.

use std::sync::mpsc::{channel, Sender};

/// The hold on the computer's sleep. Dropping it lets the computer sleep again.
pub struct Awake {
    tx: Sender<bool>,
}

impl Default for Awake {
    fn default() -> Self {
        Self::new()
    }
}

impl Awake {
    pub fn new() -> Self {
        let (tx, rx) = channel::<bool>();
        let made = std::thread::Builder::new()
            .name("keep-awake".into())
            .spawn(move || {
                let mut hold = imp::Hold::default();
                while let Ok(on) = rx.recv() {
                    hold.set(on);
                }
                hold.set(false);
            });
        if let Err(e) = made {
            tracing::warn!("the keep-awake thread could not be started: {e}");
        }
        Self { tx }
    }

    /// Hold off sleep (`true`) or allow it again (`false`). Saying the same twice is fine.
    pub fn set(&self, on: bool) {
        let _ = self.tx.send(on);
    }
}

#[cfg(windows)]
mod imp {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_SYSTEM_REQUIRED,
    };

    #[derive(Default)]
    pub struct Hold {
        on: bool,
    }

    impl Hold {
        pub fn set(&mut self, on: bool) {
            if on == self.on {
                return;
            }
            let flags = if on {
                ES_CONTINUOUS | ES_SYSTEM_REQUIRED
            } else {
                ES_CONTINUOUS
            };
            // SAFETY: takes flags only and changes nothing but this thread's request to the
            // power manager, which ends with the thread.
            let before = unsafe { SetThreadExecutionState(flags) };
            if before == 0 {
                tracing::warn!("Windows refused the keep-awake request");
                return;
            }
            self.on = on;
        }
    }
}

#[cfg(target_os = "linux")]
mod imp {
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command, Stdio};

    #[derive(Default)]
    pub struct Hold {
        child: Option<Child>,
        /// `systemd-inhibit` could not be started: do not try again.
        missing: bool,
    }

    impl Hold {
        pub fn set(&mut self, on: bool) {
            if !on {
                if let Some(mut child) = self.child.take() {
                    // The whole group: `systemd-inhibit` and the watcher it started.
                    // SAFETY: signals a process group this program made and still owns
                    // (the child has not been waited for, so its id is not reused).
                    unsafe { libc::killpg(child.id() as libc::pid_t, libc::SIGKILL) };
                    let _ = child.kill();
                    let _ = child.wait();
                }
                return;
            }
            if self.missing {
                return;
            }
            if let Some(child) = &mut self.child {
                if matches!(child.try_wait(), Ok(None)) {
                    return;
                }
                self.child = None;
            }
            // The child watches this program and ends when it is gone, so a crash never
            // leaves the inhibitor behind.
            let watch = format!(
                "while kill -0 {} 2>/dev/null; do sleep 20; done",
                std::process::id()
            );
            let started = Command::new("systemd-inhibit")
                .args([
                    "--what=idle",
                    "--who=Promptly Projects",
                    "--why=An agent is working",
                    "--mode=block",
                    "sh",
                    "-c",
                    &watch,
                ])
                .process_group(0)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn();
            match started {
                Ok(child) => self.child = Some(child),
                Err(e) => {
                    tracing::info!("the computer is not kept awake: systemd-inhibit: {e}");
                    self.missing = true;
                }
            }
        }
    }
}

#[cfg(not(any(windows, target_os = "linux")))]
mod imp {
    #[derive(Default)]
    pub struct Hold;

    impl Hold {
        pub fn set(&mut self, _on: bool) {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn holding_and_letting_go_do_not_fail() {
        let awake = Awake::new();
        awake.set(true);
        awake.set(true);
        awake.set(false);
        drop(awake);
    }
}
