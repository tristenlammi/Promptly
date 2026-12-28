//! The app's log: one file for each time the app is run, in `<data folder>/shell/logs/`, or in
//! the folder `PP_LOG_DIR` names (`scripts/run.ps1` sets it to `app/.logs`, beside the source,
//! so whoever works on the app reads the log of the app as it is used).
//!
//! A release build on Windows has no console, so without this a failure leaves nothing to
//! look at. A file is `run-<when, in UTC>-<process>.log`, a name never used twice; at 5 MB the
//! run goes on in `….2.log`. The newest 12 files are kept, the rest deleted. Its last line is
//! [`END`]: a file without it is a run that crashed, was killed or is still going, and the
//! next run says so ([`cut_short`]).
//!
//! What goes in it: what the engine and the shell log at `info` and above (start, stop, ports,
//! turns beginning and ending, refused requests, failures) and the errors of the page
//! (`commands::shell_report`). Never prompts, answers, file contents or tokens: the text of an
//! error goes through `pp_engine::redact` first, and the one place that would print an agent's
//! output (the provider's "skipped a line that is not JSON" warning) is switched off by
//! [`FILTER_DEFAULT`]. A release build ignores `RUST_LOG` so the level cannot be raised to one
//! that records more.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::EnvFilter;

/// The size at which the current file is set aside.
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;
/// How many files are kept, the current one included.
pub const KEEP: usize = 12;
/// What a run that ended as it should says last.
pub const END: &str = "the app ended";

/// `info` and above, and not the provider crate's warning that prints a whole line of an
/// agent's output.
pub const FILTER_DEFAULT: &str = "info,pp_provider::process::lines=off";

/// The folder the log files live in.
pub fn dir(shell_dir: &Path) -> PathBuf {
    std::env::var_os("PP_LOG_DIR")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| shell_dir.join("logs"))
}

/// `20261222-133854` for a moment in seconds since 1970, in UTC.
fn stamp(secs: u64) -> String {
    let (days, day) = ((secs / 86_400) as i64, secs % 86_400);
    // Days to a date, by Howard Hinnant's `civil_from_days`, for days after 1970.
    let z = days + 719_468;
    let era = z / 146_097;
    let doe = z % 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        day / 3600,
        day / 60 % 60,
        day % 60
    )
}

/// This run's name: `run-<when>-<process>`.
fn run_name() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("run-{}-{}", stamp(secs), std::process::id())
}

/// The log files in `dir`, newest first (those of the versions that wrote `shell.log` too).
fn files(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<_> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            (name.starts_with("run-") && name.ends_with(".log")) || name.starts_with("shell.log")
        })
        .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
        .collect();
    found.sort_by(|a, b| b.cmp(a));
    found.into_iter().map(|(_, p)| p).collect()
}

/// The file of the run before this one, when that run did not end as it should.
pub fn cut_short(dir: &Path) -> Option<PathBuf> {
    let this = format!("-{}.", std::process::id());
    let last = files(dir).into_iter().find(|p| {
        let name = p.file_name().unwrap_or_default().to_string_lossy();
        name.starts_with("run-") && !name.contains(&this)
    })?;
    let text = fs::read(&last).ok()?;
    let tail = String::from_utf8_lossy(&text[text.len().saturating_sub(400)..]).into_owned();
    (!tail.contains(END)).then_some(last)
}

/// The level filter: [`FILTER_DEFAULT`], or in a debug build `RUST_LOG` when it is set.
pub fn filter(rust_log: Option<&str>, release: bool) -> EnvFilter {
    match rust_log.filter(|v| !release && !v.trim().is_empty()) {
        Some(v) => EnvFilter::try_new(v).unwrap_or_else(|_| EnvFilter::new(FILTER_DEFAULT)),
        None => EnvFilter::new(FILTER_DEFAULT),
    }
}

struct Inner {
    dir: PathBuf,
    /// The files' name, up to the part's number.
    run: String,
    part: usize,
    max: u64,
    keep: usize,
    file: Option<File>,
    written: u64,
}

impl Inner {
    fn path(&self) -> PathBuf {
        match self.part {
            1 => self.dir.join(format!("{}.log", self.run)),
            n => self.dir.join(format!("{}.{n}.log", self.run)),
        }
    }

    /// Opens the current file, and deletes the oldest ones over the number kept.
    fn open(&mut self) {
        let _ = fs::create_dir_all(&self.dir);
        match OpenOptions::new()
            .create(true)
            .append(true)
            .open(self.path())
        {
            Ok(f) => {
                self.written = f.metadata().map(|m| m.len()).unwrap_or(0);
                self.file = Some(f);
                let current = self.path();
                for old in files(&self.dir)
                    .into_iter()
                    .filter(|p| *p != current)
                    .skip(self.keep - 1)
                {
                    let _ = fs::remove_file(old);
                }
            }
            Err(_) => self.file = None,
        }
    }

    fn rotate(&mut self) {
        self.file = None;
        self.part += 1;
        self.open();
    }

    fn write(&mut self, buf: &[u8]) {
        if self.file.is_none() {
            self.open();
        }
        if self.written > 0 && self.written + buf.len() as u64 > self.max {
            self.rotate();
        }
        if let Some(file) = self.file.as_mut() {
            if file.write_all(buf).is_ok() {
                self.written += buf.len() as u64;
            }
        }
    }
}

/// The log file. Writing never fails and never panics: a log that cannot be written to is
/// lost, not an error for the app.
#[derive(Clone)]
pub struct LogFile(Arc<Mutex<Inner>>);

impl LogFile {
    /// A log in `dir` with the app's limits.
    pub fn new(dir: PathBuf) -> Self {
        Self::with_limits(dir, &run_name(), MAX_BYTES, KEEP)
    }

    /// A log with other limits (`keep` of at least 1), for the tests.
    ///
    /// The file is made by the first line written to it: starting the app a second time only
    /// brings the first forward, and leaves no empty log behind.
    pub fn with_limits(dir: PathBuf, run: &str, max: u64, keep: usize) -> Self {
        Self(Arc::new(Mutex::new(Inner {
            dir,
            run: run.to_owned(),
            part: 1,
            max,
            keep: keep.max(1),
            file: None,
            written: 0,
        })))
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Write for LogFile {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.lock().write(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if let Some(f) = self.lock().file.as_mut() {
            let _ = f.flush();
        }
        Ok(())
    }
}

enum Line {
    Text(Vec<u8>),
    Done(SyncSender<()>),
}

/// The log file, written on a thread of its own: while the disk is busy (a big copy) a line can
/// take many seconds, and whoever logs it is often a thread the connections run on.
#[derive(Clone)]
struct Aside(SyncSender<Line>);

static ASIDE: OnceLock<Aside> = OnceLock::new();

impl Aside {
    fn new(mut to: LogFile) -> Self {
        // More lines than this waiting: the rest is lost, not waited for.
        let (say, said) = sync_channel(4096);
        let _ = std::thread::Builder::new()
            .name("log".into())
            .spawn(move || {
                for line in said {
                    match line {
                        Line::Text(t) => drop(to.write_all(&t)),
                        Line::Done(tell) => drop(tell.try_send(())),
                    }
                }
            });
        Self(say)
    }

    fn settle(&self) {
        let (tell, told) = sync_channel(1);
        if self.0.try_send(Line::Done(tell)).is_ok() {
            let _ = told.recv_timeout(Duration::from_secs(2));
        }
    }
}

/// Waits until what was logged is in the file, for whoever ends the app next.
pub fn settle() {
    if let Some(aside) = ASIDE.get() {
        aside.settle();
    }
}

impl Write for Aside {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let _ = self.0.try_send(Line::Text(buf.to_vec()));
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl<'a> MakeWriter<'a> for Aside {
    type Writer = Aside;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl<'a> MakeWriter<'a> for LogFile {
    type Writer = LogFile;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

/// Starts logging: to the file, and in a debug build to standard error as well. Called once,
/// first thing. `shell_dir` is `<data folder>/shell`; with `None` (no data folder could be
/// found) only standard error is used.
pub fn init(shell_dir: Option<&Path>) {
    use tracing_subscriber::layer::SubscriberExt;
    use tracing_subscriber::util::SubscriberInitExt;
    use tracing_subscriber::Layer;

    let release = !cfg!(debug_assertions);
    let rust_log = std::env::var("RUST_LOG").ok();
    let stderr = (!release || shell_dir.is_none()).then(|| {
        tracing_subscriber::fmt::layer()
            .with_writer(io::stderr)
            .with_filter(filter(rust_log.as_deref(), release))
    });
    let file = shell_dir.map(|d| {
        tracing_subscriber::fmt::layer()
            .with_writer(
                ASIDE
                    .get_or_init(|| Aside::new(LogFile::new(dir(d))))
                    .clone(),
            )
            .with_ansi(false)
            .with_filter(filter(rust_log.as_deref(), release))
    });
    let _ = tracing_subscriber::registry()
        .with(stderr)
        .with(file)
        .try_init();

    // A panic is written down too: where it happened and how the code got there. What it said
    // only when that is written in the source itself: a text put together while running can
    // carry whatever the code was holding.
    std::panic::set_hook(Box::new(|info| {
        let at = info
            .location()
            .map(|l| format!("{}:{}", l.file(), l.line()));
        let said = info
            .payload()
            .downcast_ref::<&'static str>()
            .copied()
            .unwrap_or("(not written down)");
        let thread = std::thread::current();
        let mut trace = std::backtrace::Backtrace::force_capture().to_string();
        if let Some((end, _)) = trace.char_indices().nth(6000) {
            trace.truncate(end);
        }
        tracing::error!(
            at = at.as_deref().unwrap_or("unknown"),
            thread = thread.name().unwrap_or("unnamed"),
            "the app panicked: {said}\n{trace}"
        );
        settle();
    }));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn names(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> = fs::read_dir(dir)
            .unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        v.sort();
        v
    }

    #[test]
    fn each_run_has_its_own_file_made_by_its_first_line() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        let mut one = LogFile::with_limits(dir.clone(), "run-1", 1000, 3);
        assert!(!dir.exists());
        one.write_all(b"first\n").unwrap();
        let mut two = LogFile::with_limits(dir.clone(), "run-2", 1000, 3);
        two.write_all(b"second\n").unwrap();
        assert_eq!(names(&dir), vec!["run-1.log", "run-2.log"]);
        assert_eq!(
            fs::read_to_string(dir.join("run-1.log")).unwrap(),
            "first\n"
        );
    }

    #[test]
    fn a_long_run_goes_on_in_another_file_and_the_oldest_are_deleted() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("shell.log"), "of an older version").unwrap();
        fs::write(dir.join("notes.txt"), "not a log").unwrap();
        let mut log = LogFile::with_limits(dir.clone(), "run-1", 100, 3);
        for i in 0..20 {
            log.write_all(format!("line {i:02} {}\n", "x".repeat(32)).as_bytes())
                .unwrap();
            // Newest and oldest are told apart by when they were written.
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        assert_eq!(
            names(&dir),
            vec!["notes.txt", "run-1.10.log", "run-1.8.log", "run-1.9.log"]
        );
        let last = fs::read_to_string(dir.join("run-1.10.log")).unwrap();
        assert!(last.contains("line 19") && last.len() <= 100);
    }

    #[test]
    fn what_was_logged_is_there_once_it_is_settled() {
        let tmp = tempfile::tempdir().unwrap();
        let log = LogFile::with_limits(tmp.path().join("logs"), "run-1", 9000, 3);
        let mut aside = Aside::new(log);
        for i in 0..500 {
            aside.write_all(format!("line {i}\n").as_bytes()).unwrap();
        }
        aside.settle();
        let text = fs::read_to_string(tmp.path().join("logs/run-1.log")).unwrap();
        assert!(text.lines().count() == 500 && text.ends_with("line 499\n"));
    }

    #[test]
    fn a_run_that_did_not_end_as_it_should_is_told_apart() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        assert_eq!(cut_short(dir), None);
        let run = dir.join("run-20260101-000000-1.log");
        fs::write(&run, "INFO engine started\n").unwrap();
        assert_eq!(cut_short(dir), Some(run.clone()));
        fs::write(&run, format!("INFO engine started\nINFO {END}\n")).unwrap();
        assert_eq!(cut_short(dir), None);
    }

    #[test]
    fn a_run_is_named_by_when_it_began() {
        assert_eq!(stamp(0), "19700101-000000");
        assert_eq!(stamp(951_827_696), "20000229-123456");
        assert_eq!(stamp(1_798_675_199), "20261230-235959");
    }

    #[test]
    fn a_log_that_cannot_be_opened_does_not_fail_the_writer() {
        let tmp = tempfile::tempdir().unwrap();
        // The "folder" is a file, so nothing can be created in it.
        let blocker = tmp.path().join("blocker");
        fs::write(&blocker, b"x").unwrap();
        let mut log = LogFile::with_limits(blocker.join("logs"), "run-1", 100, 3);
        assert_eq!(log.write(b"lost\n").unwrap(), 5);
        log.flush().unwrap();
    }

    #[test]
    fn a_release_build_ignores_rust_log() {
        let default = EnvFilter::new(FILTER_DEFAULT).to_string();
        assert_eq!(filter(Some("trace"), true).to_string(), default);
        assert_eq!(filter(None, true).to_string(), default);
        assert_eq!(filter(Some("debug"), false).to_string(), "debug");
        assert_eq!(filter(Some(""), false).to_string(), default);
    }

    #[test]
    fn the_providers_line_warning_never_reaches_the_file() {
        use tracing_subscriber::layer::SubscriberExt;
        use tracing_subscriber::Layer;
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("logs");
        let log = LogFile::new(dir.clone());
        let subscriber = tracing_subscriber::registry().with(
            tracing_subscriber::fmt::layer()
                .with_writer(log)
                .with_ansi(false)
                .with_filter(filter(None, true)),
        );
        tracing::subscriber::with_default(subscriber, || {
            tracing::warn!(target: "pp_provider::process::lines", "claude: skipped a line: SECRET PROMPT");
            tracing::debug!("a debug line");
            tracing::info!("engine started");
        });
        let text = fs::read_to_string(dir.join(&names(&dir)[0])).unwrap();
        assert!(text.contains("engine started"));
        assert!(!text.contains("SECRET"));
        assert!(!text.contains("debug line"));
    }
}
