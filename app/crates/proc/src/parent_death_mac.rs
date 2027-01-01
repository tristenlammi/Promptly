//! A Mac: the child's whole tree dies when the process that started it dies, as
//! `parent_death.rs` does it on Linux. Its death signal does not exist here, but the system
//! tells whoever asks that a process has ended (`kqueue`), so the watchdog asks about two: the
//! app, and the child it was made by. When either ends it ends the child's process group, which
//! it is in itself.
//!
//! Before it executes, the child forks once more; that fork is the watchdog. It lets go of every
//! file, ignores a polite stop meant for the group, and waits. What left the group on purpose is
//! out of its reach, as on Linux.
//!
//! The functions here run between `fork` and `exec` and so use plain system calls only.

use tokio::process::Command;

/// See the module comment. Call before spawning, after the command's process group is set up
/// (the child must lead its own group, [`crate::prepare`] does that).
pub fn die_with_parent(cmd: &mut Command) {
    let parent = std::process::id() as libc::pid_t;
    // SAFETY: the closure uses only async-signal-safe calls.
    unsafe {
        cmd.pre_exec(move || {
            arm(parent);
            Ok(())
        });
    }
}

/// Runs in the child, after fork, before exec. A failure leaves the child without a watchdog,
/// which is not worth failing the start for.
unsafe fn arm(parent: libc::pid_t) {
    let me = libc::getpid();
    if libc::getpgrp() != me {
        return; // not the leader of its own group: nothing safe to signal
    }
    if libc::fork() == 0 {
        watchdog(parent, me);
    }
}

/// The forked watchdog. Does not return.
unsafe fn watchdog(app: libc::pid_t, leader: libc::pid_t) -> ! {
    // Above all the pipe that reports a failed exec to the app, which would wait on it.
    let most = libc::getdtablesize().clamp(256, 10_240);
    for fd in 3..most {
        libc::close(fd);
    }
    let null = libc::open(c"/dev/null".as_ptr(), libc::O_RDWR);
    if null >= 0 {
        libc::dup2(null, 0);
        libc::dup2(null, 1);
        libc::dup2(null, 2);
        if null > 2 {
            libc::close(null);
        }
    }
    // A polite stop of the whole group must not end it before its work is done.
    libc::signal(libc::SIGTERM, libc::SIG_IGN);
    libc::signal(libc::SIGHUP, libc::SIG_IGN);
    libc::signal(libc::SIGINT, libc::SIG_IGN);

    let queue = libc::kqueue();
    if queue < 0 {
        libc::_exit(0);
    }
    for pid in [app, leader] {
        let ask = libc::kevent {
            ident: pid as libc::uintptr_t,
            filter: libc::EVFILT_PROC,
            flags: libc::EV_ADD | libc::EV_ONESHOT,
            fflags: libc::NOTE_EXIT,
            data: 0,
            udata: std::ptr::null_mut(),
        };
        if libc::kevent(queue, &ask, 1, std::ptr::null_mut(), 0, std::ptr::null()) < 0 {
            end_group(); // it has ended already
        }
    }
    loop {
        let mut said: libc::kevent = std::mem::zeroed();
        if libc::kevent(queue, std::ptr::null(), 0, &mut said, 1, std::ptr::null()) > 0 {
            end_group();
        }
    }
}

unsafe fn end_group() -> ! {
    // The group is the leader's for as long as this process is in it, whoever else has ended.
    libc::killpg(libc::getpgrp(), libc::SIGKILL);
    libc::_exit(0);
}
