//! Repeat jobs: work an agent does in a project by itself, on the days and at the time the
//! person set (a security audit every night).
//!
//! A job is done by a helper in a worktree of its own, never in the project's folder, and
//! what it changed is only ever proposed: the person merges it. Nobody is there to answer
//! while it works, so it never waits for a yes: what it was not allowed beforehand is
//! refused, and named in its report.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::{Effort, Usage};
use crate::{events, methods};

/// An agent chosen for a job: whose subscription it uses, and which model.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobAgent {
    pub provider_id: String,
    /// `None`: the agent's own default.
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub effort: Option<Effort>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Job {
    pub id: String,
    pub project_id: String,
    pub name: String,
    /// What is to be done, in the person's words.
    pub task: String,
    /// The days it is done on: 0 is Monday, 6 is Sunday.
    pub days: Vec<u8>,
    /// When, in minutes after midnight, by this computer's clock.
    pub at_minute: u32,
    /// Instead of on those days: this many hours before the weekly limit of the subscription
    /// it is done with resets, so that it uses what would be lost.
    #[serde(default)]
    pub before_reset: Option<u32>,
    pub enabled: bool,
    /// The helper that does it, by its name in the team. `None`: the first helper, or the
    /// orchestrator's own agent when the team has none.
    pub helper: Option<String>,
    /// The subscription and model it is done with. Goes before `helper`.
    #[serde(default)]
    pub agent: Option<JobAgent>,
    /// What the second agent runs on. `None`: the same as the one that does the work.
    #[serde(default)]
    pub reviewer: Option<JobAgent>,
    /// It may look things up: search the web, and open pages of the places known faults and
    /// documentation are published.
    pub web: bool,
    /// Sites it may open pages of besides those, each as a host. What is below one counts too.
    #[serde(default)]
    pub sites: Vec<String>,
    /// It may install the project's packages and move them to other versions.
    pub packages: bool,
    /// A second agent reads the work before it is proposed.
    pub review: bool,
    /// It only finds something out: it changes nothing, and its answer is what the person gets.
    #[serde(default)]
    pub report: bool,
    #[ts(type = "number")]
    pub created_at: i64,
    /// When it is next due. In the past: it is due, and starts when it can.
    #[ts(type = "number | null")]
    pub next_at: Option<i64>,
    /// The reset it is next done before, when that is known.
    #[ts(type = "number | null")]
    #[serde(default)]
    pub reset_at: Option<i64>,
    /// Kept by the engine: when it was set to be done before a reset, last done or last
    /// passed over.
    #[ts(type = "number | null")]
    #[serde(default)]
    pub since: Option<i64>,
    /// Why it did not start when it was last due.
    #[serde(default)]
    pub held: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum JobRunState {
    /// The helper is at work, or its work is being checked.
    Working,
    /// A second agent reads the work.
    Reviewing,
    /// The work is ready and waits for the person to merge it.
    Proposed,
    /// Done, and nothing needed changing (or there was nothing new to tell). `note` is the report.
    Nothing,
    /// What it was to find out is there to read, in `note`.
    Reported,
    /// The person has read it.
    Read,
    Merged,
    /// The person set it aside.
    Dismissed,
    /// Nothing came of it; `note` says why.
    Failed,
}

/// What one of a run's agents used.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobUse {
    pub provider_id: String,
    pub model: Option<String>,
    /// The second agent's, not that of the one that did the work.
    pub review: bool,
    /// `None`: the agent did not say.
    pub usage: Option<Usage>,
}

/// How far a window of a subscription was used at the start and at the end of a run, as the
/// agent said. Whatever else used the subscription meanwhile is in it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobLimit {
    pub provider_id: String,
    /// "5 hours", "week".
    pub label: String,
    pub from_percent: f64,
    pub to_percent: f64,
}

/// One time a job was done.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobRun {
    pub id: String,
    pub job_id: String,
    pub project_id: String,
    /// The job's name when it was done.
    pub name: String,
    pub state: JobRunState,
    #[ts(type = "number")]
    pub started_at: i64,
    #[ts(type = "number | null")]
    pub ended_at: Option<i64>,
    /// It was due while the app was closed or the computer off, and was made up for.
    #[serde(default)]
    pub late: bool,
    /// The agent's report, or why nothing came of it.
    pub note: Option<String>,
    /// What the second agent said of the work, and whether it found it sound.
    #[serde(default)]
    pub review: Option<String>,
    #[serde(default)]
    pub sound: Option<bool>,
    /// What it asked to do and was refused, because nobody was there to say yes.
    #[serde(default)]
    pub refused: Vec<String>,
    /// The helper's chat.
    pub run: Option<String>,
    pub branch: Option<String>,
    /// Kept by the engine: the turn it waits for, the reviewer's chat, and how often the
    /// work was sent back.
    #[serde(default)]
    pub turn: Option<String>,
    #[serde(default)]
    pub reviewer: Option<String>,
    #[serde(default)]
    pub rounds: u32,
    /// What it used, agent by agent, and what that did to the person's limits.
    #[serde(default)]
    pub used: Vec<JobUse>,
    #[serde(default)]
    pub limits: Vec<JobLimit>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobsRef {
    pub project_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobRef {
    pub job_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobRunRef {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobsListResult {
    pub jobs: Vec<Job>,
    /// The newest first.
    pub runs: Vec<JobRun>,
    /// Why no job can be done here (not a git repository).
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobSaveParams {
    /// `None`: a new one.
    #[serde(default)]
    pub job_id: Option<String>,
    pub project_id: String,
    pub name: String,
    pub task: String,
    pub days: Vec<u8>,
    pub at_minute: u32,
    #[serde(default)]
    pub before_reset: Option<u32>,
    pub enabled: bool,
    #[serde(default)]
    pub helper: Option<String>,
    #[serde(default)]
    pub agent: Option<JobAgent>,
    #[serde(default)]
    pub reviewer: Option<JobAgent>,
    pub web: bool,
    #[serde(default)]
    pub sites: Vec<String>,
    pub packages: bool,
    pub review: bool,
    #[serde(default)]
    pub report: bool,
}

/// A site as a person writes it ("https://blog.google/products") as its host. `None`: it is none.
pub fn site(written: &str) -> Option<String> {
    let text = written.trim().to_ascii_lowercase();
    let text = text
        .split_once("://")
        .map_or(text.as_str(), |(_, rest)| rest);
    let host = text.split(['/', '?', '#']).next()?.trim_end_matches('.');
    let label = |l: &str| {
        !l.is_empty()
            && l.len() <= 63
            && !l.starts_with('-')
            && !l.ends_with('-')
            && l.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    };
    let labels: Vec<&str> = host.split('.').collect();
    // Neither a whole ending ("com") nor an address in numbers.
    let named = labels.last()?.chars().any(|c| c.is_ascii_alphabetic());
    (labels.len() > 1 && host.len() <= 253 && named && labels.iter().all(|l| label(l)))
        .then(|| host.to_owned())
}

/// The most sites a job can be allowed.
const SITES: usize = 50;

impl JobSaveParams {
    /// What is wrong with it, in words for the person.
    pub fn fault(&self) -> Option<String> {
        let name = self.name.trim();
        if name.is_empty() || name.chars().count() > 80 {
            return Some("Give the job a name of up to 80 characters.".into());
        }
        if self.task.trim().is_empty() {
            return Some("Say what the job is to do.".into());
        }
        if self.task.chars().count() > 20_000 {
            return Some("That is too much text for one job (at most 20,000 characters).".into());
        }
        if let Some(wrong) = self.sites.iter().find(|s| site(s).is_none()) {
            return Some(format!(
                "\"{wrong}\" is not a site. Write it like example.com."
            ));
        }
        if self.sites.len() > SITES {
            return Some(format!("That is more than {SITES} sites."));
        }
        if let Some(hours) = self.before_reset {
            if !(1..=24).contains(&hours) {
                return Some("Choose from 1 to 24 hours before the reset.".into());
            }
            return None;
        }
        if self.days.is_empty() || self.days.iter().any(|d| *d > 6) {
            return Some("Choose at least one day.".into());
        }
        if self.at_minute >= 24 * 60 {
            return Some("Choose a time of day.".into());
        }
        None
    }
}

/// Who would do a job, as in [`JobSaveParams`].
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobLimitParams {
    pub project_id: String,
    #[serde(default)]
    pub helper: Option<String>,
    #[serde(default)]
    pub agent: Option<JobAgent>,
}

/// The weekly limit such a job would count against.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct JobLimitResult {
    /// The agent's name.
    pub agent: String,
    /// "weekly", "weekly Fable". `None`: the agent does not say what it has.
    pub limit: Option<String>,
    pub used_percent: Option<f64>,
    /// `None`: none of it has been used yet, so its time does not run.
    #[ts(type = "number | null")]
    pub resets_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobMergeResult {
    /// What came of the merge, in words.
    pub said: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct JobsChangedEvent {
    pub project_id: String,
}

methods! {
    JobsList = "jobs.list": JobsRef => JobsListResult;
    /// The limit a job would be done before the reset of, asked of the agent now.
    JobsLimit = "jobs.limit": JobLimitParams => JobLimitResult;
    /// Make a job, or change one.
    JobsSave = "jobs.save": JobSaveParams => Job;
    /// Take a job away. One at work is stopped; what it proposed before stays.
    JobsRemove = "jobs.remove": JobRef => JobsListResult;
    /// Do it now, whatever its time.
    JobsRun = "jobs.run": JobRef => JobsListResult;
    /// Set a run's work aside; one at work is stopped. Its branch is kept.
    JobsDismiss = "jobs.dismiss": JobRunRef => JobRun;
    /// Bring a run's work into the project's folder.
    JobsMerge = "jobs.merge": JobRunRef => JobMergeResult;
}

events! {
    JobsChanged = "jobs.changed": JobsChangedEvent;
}
