//! Linux: the child's whole tree dies when the process that started it dies (review item L4).
//!
//! Windows has a job object with kill-on-close: whatever happens to the app, its agents go.
//! On Linux nothing does that by itself, so a crash or `kill -9` of the engine used to leave
//! every agent (and what it started) running. [`die_with_parent`] makes the command, before it
//! executes, do two things in the child:
//!
//! 1. `prctl(PR_SET_PDEATHSIG, SIGKILL)`: the kernel kills the direct child when its parent
//!    dies. The classic race is handled: if the parent died between the fork and the prctl,
//!    the child sees a different parent pid and kills itself at once.
//! 2. A **watchdog**, because the death signal reaches only the direct child, never its
//!    children (an agent that runs a shell that runs a build would keep going). Before the
//!    exec the child forks once more; the fork stays in the child's process group, closes
//!    every file descriptor, renames itself `pp-watchdog`, ignores SIGTERM (so a polite
//!    group-wide stop does not trigger it), and asks the kernel for SIGUSR2 when *its*
//!    parent (the agent) dies. On that signal it SIGKILLs the whole process group and exits.
//!    So: engine dies -> the kernel kills the agent -> the kernel signals the watchdog -> the
//!    watchdog kills the group, grandchildren included. The same happens when the agent ends
//!    by itself and leaves things running, which is what the callers already do on exit.
//!
//! What this does NOT cover, honestly:
//!
//! * A descendant that left the group on purpose (`setsid`, `setpgid`: a shell with job
//!   control puts each job in its own group) survives the watchdog. Terminals have their own
//!   handling (the pty hangup, `pp-terminal`); agents are not shells.
//! * The kernel delivers the death signal when the *thread* that spawned the child exits, not
//!   the process. Spawn from a thread that lives as long as the child (a tokio worker does; a
//!   `spawn_blocking` thread may be retired when idle).
//! * An agent that is itself multithreaded and whose first thread calls `pthread_exit` early
//!   would trigger the watchdog early. Nothing the app runs does that.
//! * The microseconds between the engine's `fork` and the child's `prctl` are covered by the
//!   pid check (the child kills itself if its parent is already gone), and the same check
//!   covers the watchdog against its leader having died before it armed its signal.
//!
//! The functions here run between `fork` and `exec` and so use raw system calls only.

use tokio::process::Command;

/// See the module comment. Call before spawning, after the command's process group is set up
/// (the child must lead its own group, [`crate::prepare`] does that).
pub fn die_with_parent(cmd: &mut Command) {
    let parent = std::process::id() as libc::pid_t;
    // SAFETY: the closure uses only async-signal-safe calls (prctl, getppid, getpid, getpgrp,
    // fork, close_range/close, open, dup2, sigaction, killpg, pause, _exit, kill).
    unsafe {
        cmd.pre_exec(move || {
            arm(parent);
            Ok(())
        });
    }
}

/// Runs in the child, after fork, before exec. Never returns an error: a failure to arm
/// leaves the child as it was before this feature, which is not worth failing the spawn for.
unsafe fn arm(parent: libc::pid_t) {
    // 1. Die with the parent.
    if libc::prctl(
        libc::PR_SET_PDEATHSIG,
        libc::SIGKILL as libc::c_ulong,
        0,
        0,
        0,
    ) == 0
        && libc::getppid() != parent
    {
        // The parent is already gone (we were re-parented before the prctl took effect).
        libc::kill(libc::getpid(), libc::SIGKILL);
        libc::_exit(137);
    }

    // 2. A watchdog in the same group that kills the group when this process ends.
    let me = libc::getpid();
    let pgid = libc::getpgrp();
    if pgid != me {
        return; // not the leader of its own group: nothing safe to signal
    }
    let pid = libc::fork();
    if pid != 0 {
        return; // the child (to be exec'd), or fork failed
    }
    watchdog(me);
}

/// The forked watchdog. Does not return.
unsafe fn watchdog(leader: libc::pid_t) -> ! {
    // Let go of everything the engine had open; above all the pipe that reports an exec
    // failure to the spawner, which would otherwise block the spawn until we die.
    if libc::syscall(
        libc::SYS_close_range,
        3 as libc::c_uint,
        !0 as libc::c_uint,
        0,
    ) != 0
    {
        for fd in 3..4096 {
            libc::close(fd);
        }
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
    libc::prctl(
        libc::PR_SET_NAME,
        c"pp-watchdog".as_ptr() as libc::c_ulong,
        0,
        0,
        0,
    );

    // A group-wide SIGTERM (a polite stop) must not set it off.
    libc::signal(libc::SIGTERM, libc::SIG_IGN);
    libc::signal(libc::SIGHUP, libc::SIG_IGN);
    libc::signal(libc::SIGINT, libc::SIG_IGN);
    let mut act: libc::sigaction = std::mem::zeroed();
    act.sa_sigaction = on_leader_death as extern "C" fn(libc::c_int) as usize;
    libc::sigemptyset(&mut act.sa_mask);
    libc::sigaction(libc::SIGUSR2, &act, std::ptr::null_mut());
    let mut set: libc::sigset_t = std::mem::zeroed();
    libc::sigemptyset(&mut set);
    libc::sigaddset(&mut set, libc::SIGUSR2);
    libc::sigprocmask(libc::SIG_UNBLOCK, &set, std::ptr::null_mut());

    libc::prctl(
        libc::PR_SET_PDEATHSIG,
        libc::SIGUSR2 as libc::c_ulong,
        0,
        0,
        0,
    );
    if libc::getppid() != leader {
        // The leader ended before the signal was armed.
        on_leader_death(0);
    }
    loop {
        libc::pause();
    }
}

extern "C" fn on_leader_death(_: libc::c_int) {
    // SAFETY: killpg and _exit are async-signal-safe. The watchdog is a member of the group
    // it ends, so the SIGKILL ends it too; _exit is for a failed killpg.
    unsafe {
        libc::killpg(libc::getpgrp(), libc::SIGKILL);
        libc::_exit(0);
    }
}
