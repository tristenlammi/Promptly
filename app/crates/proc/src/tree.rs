//! Making a child and everything it starts die together.
//!
//! Windows: the child is put in a job object that kills its members when the last handle to
//! it closes, and the job can be terminated on request. A grandchild joins its parent's job
//! when it is created, so it cannot get away.
//!
//! Unix: the child is made the leader of a new process group (done where the command is
//! built: [`crate::prepare`]) and the group as a whole is signalled.

/// What holds a child's tree together. Dropping it ends the tree on Windows (job handle
/// closed); on Unix dropping does nothing and [`TreeGuard::kill`] must be called.
pub struct TreeGuard {
    #[cfg(windows)]
    job: Option<win::Job>,
    #[cfg(unix)]
    pgid: i32,
}

impl TreeGuard {
    /// Take hold of a freshly spawned child.
    ///
    /// On Windows there is a gap between the system creating the process and this call
    /// putting it into its job; a program that starts a child of its own in its first
    /// microseconds could escape. The programs started through this module are agent CLIs
    /// that spend their first milliseconds loading, and git, which starts hooks and helpers
    /// well after it has begun.
    pub fn attach(child: &tokio::process::Child) -> TreeGuard {
        #[cfg(windows)]
        {
            let job = child.raw_handle().and_then(|h| match win::Job::new(h) {
                Ok(job) => Some(job),
                Err(e) => {
                    tracing::warn!(
                        "could not put a child process in a job object ({e}); \
                         its own children may outlive it"
                    );
                    None
                }
            });
            TreeGuard { job }
        }
        #[cfg(unix)]
        {
            TreeGuard {
                pgid: child.id().map(|p| p as i32).unwrap_or(0),
            }
        }
    }

    /// Ask the whole tree to stop (Unix: SIGTERM to the group). Returns `false` where there
    /// is no polite signal (Windows), so the caller can skip the wait.
    pub fn request_stop(&self) -> bool {
        #[cfg(unix)]
        {
            self.signal(libc::SIGTERM)
        }
        #[cfg(windows)]
        {
            false
        }
    }

    /// End the whole tree now (Unix: SIGKILL to the group; Windows: terminate the job).
    pub fn kill(&self) {
        #[cfg(unix)]
        {
            self.signal(libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            if let Some(job) = &self.job {
                job.terminate();
            }
        }
    }

    #[cfg(unix)]
    fn signal(&self, sig: i32) -> bool {
        if self.pgid <= 1 {
            return false;
        }
        // SAFETY: killpg only sends a signal to the group we created for this child.
        unsafe { libc::killpg(self.pgid, sig) == 0 }
    }
}

#[cfg(windows)]
mod win {
    use std::ffi::c_void;
    use std::os::windows::io::RawHandle;

    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
        SetInformationJobObject, TerminateJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    /// A job object with "kill everything when the last handle closes".
    pub(super) struct Job(HANDLE);

    // SAFETY: a job handle may be used and closed from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub(super) fn new(process: RawHandle) -> Result<Job, String> {
            // SAFETY: plain Win32 calls with valid arguments; the handle is closed in Drop
            // (or right here on failure).
            unsafe {
                let job = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if job.is_null() {
                    return Err(format!(
                        "CreateJobObject failed: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    job,
                    JobObjectExtendedLimitInformation,
                    &info as *const _ as *const c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                );
                if ok == 0 {
                    let e = std::io::Error::last_os_error();
                    CloseHandle(job);
                    return Err(format!("SetInformationJobObject failed: {e}"));
                }
                if AssignProcessToJobObject(job, process as HANDLE) == 0 {
                    let e = std::io::Error::last_os_error();
                    CloseHandle(job);
                    return Err(format!("AssignProcessToJobObject failed: {e}"));
                }
                Ok(Job(job))
            }
        }

        pub(super) fn terminate(&self) {
            // SAFETY: the handle is valid until Drop.
            unsafe {
                TerminateJobObject(self.0, 1);
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: closing the handle we own; with kill-on-close this ends the tree.
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
}
