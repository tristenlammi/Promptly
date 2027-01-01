//! Ending a shell and everything it started.

use std::ffi::c_void;

/// What is needed to end a whole process tree. Dropping it ends the tree too (Windows: closing
/// the job object, which kills what is in it; Unix: a final SIGKILL to the process group).
pub(crate) struct Tree {
    #[cfg(windows)]
    job: Option<win::Job>,
    #[cfg(unix)]
    pgid: Option<i32>,
}

#[cfg(unix)]
impl Tree {
    /// `pid` is the shell's; it leads its own process group (the pty makes it a session leader).
    pub fn new(pid: Option<u32>, _process_handle: Option<*mut c_void>) -> Self {
        Self {
            pgid: pid.and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 1),
        }
    }

    /// SIGHUP the whole session, then SIGKILL it two seconds later from a thread of its own.
    pub fn terminate(&self) {
        let Some(g) = self.pgid else { return };
        signal_session(g, libc::SIGHUP);
        let _ = std::thread::Builder::new()
            .name("pp-term-reaper".into())
            .spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(2));
                signal_session(g, libc::SIGKILL);
            });
    }

    /// SIGKILL the whole session now.
    pub fn force(&self) {
        if let Some(g) = self.pgid {
            signal_session(g, libc::SIGKILL);
        }
    }
}

/// Signal the shell's process group AND, on Linux and a Mac, every process in the shell's session. An
/// interactive shell does job control: each background job (`npm run dev &`) and each
/// pipeline gets a process group of its own, so signalling the shell's group alone leaves
/// them running. The pty makes the shell a session leader (session id == its pid), and a job
/// stays in the session unless it calls `setsid` on purpose.
#[cfg(unix)]
fn signal_session(sid: i32, sig: i32) {
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        // Never our own session.
        // Safety: getsid(0) only reads.
        let own = unsafe { libc::getsid(0) };
        if sid != own {
            for pid in session_members(sid) {
                // Safety: plain signal delivery to a member of the shell's session.
                unsafe { libc::kill(pid, sig) };
            }
        }
    }
    // Safety: plain signal delivery to a process group the shell leads.
    unsafe { libc::killpg(sid, sig) };
}

/// Pids of the processes whose session id is `sid`, from `/proc/<pid>/stat` (field 6, after
/// the parenthesised name, which may itself contain spaces and parentheses).
#[cfg(target_os = "linux")]
fn session_members(sid: i32) -> Vec<i32> {
    let Ok(dir) = std::fs::read_dir("/proc") else {
        return Vec::new();
    };
    let mut found = Vec::new();
    for entry in dir.flatten() {
        let Some(pid) = entry
            .file_name()
            .to_str()
            .and_then(|n| n.parse::<i32>().ok())
        else {
            continue;
        };
        if pid <= 1 {
            continue;
        }
        let Ok(stat) = std::fs::read_to_string(entry.path().join("stat")) else {
            continue;
        };
        // "pid (comm) S ppid pgrp session ..."
        let Some(rest) = stat.rsplit_once(')').map(|(_, r)| r) else {
            continue;
        };
        let session = rest
            .split_whitespace()
            .nth(3)
            .and_then(|s| s.parse::<i32>().ok());
        if session == Some(sid) {
            found.push(pid);
        }
    }
    found
}

/// Pids of the processes whose session id is `sid`: a Mac lists every process, and says the
/// session of each.
#[cfg(target_os = "macos")]
fn session_members(sid: i32) -> Vec<i32> {
    // Safety: a null buffer only asks how many there are.
    let count = unsafe { libc::proc_listallpids(std::ptr::null_mut(), 0) };
    // Room for those that start in between.
    let mut pids = vec![0i32; usize::try_from(count).unwrap_or(0) + 64];
    let bytes = std::mem::size_of_val(pids.as_slice());
    // Safety: the buffer is ours and as long as is said.
    let count = unsafe { libc::proc_listallpids(pids.as_mut_ptr().cast(), bytes as i32) };
    pids.truncate(usize::try_from(count).unwrap_or(0));
    // Safety: getsid only reads.
    pids.retain(|pid| *pid > 1 && unsafe { libc::getsid(*pid) } == sid);
    pids
}

#[cfg(unix)]
impl Drop for Tree {
    fn drop(&mut self) {
        self.force();
    }
}

#[cfg(windows)]
mod win {
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A job object that kills everything in it when closed.
    pub struct Job(HANDLE);

    // A job handle may be used from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn with_process(process: HANDLE) -> Option<Job> {
            // Safety: plain Win32 calls; the handle is closed in Drop.
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if handle.is_null() {
                    return None;
                }
                let job = Job(handle);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const _,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 || AssignProcessToJobObject(job.0, process) == 0 {
                    return None;
                }
                Some(job)
            }
        }

        pub fn terminate(&self) {
            // Safety: the handle is valid until Drop.
            unsafe { TerminateJobObject(self.0, 1) };
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // Safety: closing our own handle once; kill-on-close ends what is left.
            unsafe { CloseHandle(self.0) };
        }
    }
}

#[cfg(windows)]
impl Tree {
    /// `process_handle` is the shell's process handle.
    pub fn new(_pid: Option<u32>, process_handle: Option<*mut c_void>) -> Self {
        let job = process_handle.and_then(win::Job::with_process);
        if job.is_none() {
            tracing::warn!("a terminal's programs could not be put in a job object");
        }
        Self { job }
    }

    pub fn terminate(&self) {
        self.force();
    }

    pub fn force(&self) {
        if let Some(j) = &self.job {
            j.terminate();
        }
    }
}
