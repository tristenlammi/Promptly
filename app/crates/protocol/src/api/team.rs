//! The team: helpers the agent of a thread can hand work to, each run by an agent and a
//! model of the person's choosing (Claude leading, Gemini and Codex helping, or several
//! models of one agent).
//!
//! A helper is not the leading agent's own sub-agent: the app runs it, as a conversation of
//! its own with the helper's agent in the same folder, and gives the leader a tool to hand
//! it a task and get its answer back. So a helper can be any agent the person has, signed
//! in with their own plan, and everything it does is shown and asked about like any other
//! thread's work.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::api::turns::TurnsStartResult;
use crate::common::{Effort, Empty};
use crate::methods;

pub const MAX_HELPERS: usize = 24;
pub const MAX_HELPER_NAME_CHARS: usize = 40;
pub const MAX_HELPER_DESCRIPTION_CHARS: usize = 600;
pub const MAX_HELPER_INSTRUCTIONS_CHARS: usize = 20_000;
/// The longest task a leader may hand over.
pub const MAX_TASK_CHARS: usize = 100_000;

/// One member of a team.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Helper {
    /// Lower-case letters, digits and `-`: what the leader calls it by.
    pub name: String,
    /// The agent that runs it ("claude", "antigravity", "codex").
    pub provider_id: String,
    /// That agent's model. None: the agent's own default.
    pub model: Option<String>,
    pub effort: Option<Effort>,
    /// What it is good for: the leader reads this to decide what to hand it.
    pub description: String,
    /// What it is told before every task. May be empty.
    #[serde(default)]
    pub instructions: String,
    /// It works in a copy of the project of its own (a git worktree on a branch of its
    /// own, made from the leader's last commit), so several helpers can change files at the
    /// same time. The leader merges the branch. Off: it works in the leader's folder.
    #[serde(default)]
    pub own_copy: bool,
}

/// On a thread that is a helper's run: whose it is and what it was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ThreadHelper {
    /// The thread whose agent handed the task over.
    pub of: String,
    /// The helper's name in the team.
    pub name: String,
    /// The first task it was handed (cut short).
    pub task: String,
    /// When its work was last brought into the leader's folder. `None` while what it did
    /// last has not been merged (or it works in the leader's folder, where nothing is).
    #[serde(default)]
    #[ts(optional, type = "number | null")]
    pub merged_at: Option<i64>,
    /// How its work is to be read when it finishes, as its leader said with the task.
    #[serde(default)]
    pub review: ReviewDepth,
    /// On a reviewer's run: the run whose work it reads.
    #[serde(default)]
    #[ts(optional, type = "string | null")]
    pub reviews: Option<String>,
    /// It has finished, and the app is having its work checked and read before its leader
    /// goes on.
    #[serde(default)]
    pub in_review: bool,
    /// The step of a plan this is the work of.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub plan: Option<PlanRef>,
}

/// One step of one plan.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PlanRef {
    /// The timeline item that holds the plan.
    pub item_id: String,
    /// The step's number, counted from 1.
    pub step: u32,
}

/// How closely a helper's work is read before it is merged.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum ReviewDepth {
    /// Not by the app: its leader looks at it.
    #[default]
    None,
    /// Everyday work: on a cheaper model.
    Light,
    /// Work that must not be wrong: on the leader's own model.
    Full,
}

/// The helpers the app sends by itself: they only look, and are known by these names.
pub const OWN_HELPERS: [&str; 3] = ["reviewer", "checker", "memory"];

/// Why this helper cannot be kept, in words for the person; None when it can.
pub fn helper_fault(h: &Helper) -> Option<String> {
    let name_ok = !h.name.is_empty()
        && h.name.len() <= MAX_HELPER_NAME_CHARS
        && h.name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !h.name.starts_with('-')
        && !h.name.ends_with('-');
    if !name_ok {
        return Some(
            "A helper's name is lower-case letters, digits and dashes, like \"gemini-reader\"."
                .into(),
        );
    }
    if OWN_HELPERS.contains(&h.name.as_str()) {
        return Some(format!(
            "\"{}\" is the name of a helper of the app's own. Choose another one.",
            h.name
        ));
    }
    if h.provider_id.trim().is_empty() {
        return Some(format!("Pick the agent that runs \"{}\".", h.name));
    }
    if h.description.trim().is_empty() {
        return Some(format!(
            "Say what \"{}\" is good for: the leading agent decides by that.",
            h.name
        ));
    }
    if h.description.chars().count() > MAX_HELPER_DESCRIPTION_CHARS {
        return Some(format!(
            "The description of \"{}\" is too long (at most {MAX_HELPER_DESCRIPTION_CHARS} characters).",
            h.name
        ));
    }
    if h.instructions.chars().count() > MAX_HELPER_INSTRUCTIONS_CHARS {
        return Some(format!(
            "The instructions of \"{}\" are too long (at most {MAX_HELPER_INSTRUCTIONS_CHARS} characters).",
            h.name
        ));
    }
    if let Some(m) = &h.model {
        let ok = !m.is_empty()
            && m.len() <= 100
            && m.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '-' | '_' | '.' | '[' | ']' | ':' | '/' | '@')
            });
        if !ok {
            return Some(format!(
                "The model of \"{}\" has characters a model name can't have.",
                h.name
            ));
        }
    }
    None
}

/// Why this team cannot be kept; None when it can.
pub fn team_fault(team: &[Helper]) -> Option<String> {
    if team.len() > MAX_HELPERS {
        return Some(format!("A team holds {MAX_HELPERS} helpers at most."));
    }
    for (i, h) in team.iter().enumerate() {
        if let Some(f) = helper_fault(h) {
            return Some(f);
        }
        if team[..i].iter().any(|o| o.name == h.name) {
            return Some(format!("Two helpers are called \"{}\".", h.name));
        }
    }
    None
}

/// The team a thread's agent has: the helpers for every project, and the project's own. A
/// project's helper takes the place of one for every project with the same name.
pub fn merged(all: &[Helper], project: &[Helper]) -> Vec<Helper> {
    let mut out: Vec<Helper> = all
        .iter()
        .filter(|h| !project.iter().any(|p| p.name == h.name))
        .cloned()
        .collect();
    out.extend(project.iter().cloned());
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn helper(name: &str) -> Helper {
        Helper {
            name: name.into(),
            provider_id: "gemini".into(),
            model: Some("gemini-2.5-pro".into()),
            effort: None,
            description: "Reads a lot of code quickly.".into(),
            instructions: String::new(),
            own_copy: false,
        }
    }

    #[test]
    fn a_team_is_checked_before_it_is_kept() {
        assert_eq!(team_fault(&[helper("reader"), helper("writer")]), None);
        assert!(team_fault(&[helper("reader"), helper("reader")])
            .unwrap()
            .contains("Two helpers"));
        for bad in ["", "Reader", "a b", "-a", "a-"] {
            assert!(helper_fault(&helper(bad)).is_some(), "{bad}");
        }
        let mut h = helper("x");
        h.description = " ".into();
        assert!(helper_fault(&h).is_some());
        let mut h = helper("x");
        h.provider_id = String::new();
        assert!(helper_fault(&h).is_some());
        let mut h = helper("x");
        h.model = Some("a b".into());
        assert!(helper_fault(&h).is_some());
        let many: Vec<_> = (0..25).map(|i| helper(&format!("h{i}"))).collect();
        assert!(team_fault(&many).is_some());
    }

    #[test]
    fn a_projects_helper_replaces_the_one_for_every_project() {
        let mut mine = helper("reader");
        mine.provider_id = "codex".into();
        let team = merged(&[helper("reader"), helper("writer")], &[mine.clone()]);
        assert_eq!(team.len(), 2);
        assert_eq!(team[0].name, "writer");
        assert_eq!(team[1], mine);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TeamHandParams {
    /// The thread the helper works for.
    pub thread_id: String,
    /// The helper's name in the thread's team.
    pub helper: String,
    pub task: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamGrantsParams {
    /// The thread the person talks in (a helper's own run answers for its thread).
    pub thread_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamGrant {
    /// The grant as it is kept: `cmd:git commit`, `edits`, `tool:server/name`.
    pub key: String,
    /// The same in words for the person: `git commit`, "changing files".
    pub words: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamGrantsResult {
    pub grants: Vec<TeamGrant>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct TeamRevokeParams {
    pub thread_id: String,
    /// The grant to take back, by its key. None: all of them.
    pub key: Option<String>,
}

/// The person's answer to a plan the coordinating agent showed them.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamPlanAnswerParams {
    pub thread_id: String,
    /// The timeline item that holds the plan.
    pub item_id: String,
    pub answer: PlanAnswer,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum PlanAnswer {
    /// Start it, with the steps as the person left them.
    Start {
        steps: Vec<crate::timeline::PlanStep>,
    },
    /// Make another plan, with this in mind.
    Changes {
        text: String,
    },
    Drop,
    /// The plan stopped at the person's limit for one plan: let it use as much again.
    GoOn,
}

/// The person's choice among the versions a coordinating agent had made.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamVariantAnswerParams {
    pub thread_id: String,
    /// The timeline item that holds the versions.
    pub item_id: String,
    pub answer: VariantAnswer,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export)]
pub enum VariantAnswer {
    /// Take this one. The others are put away.
    Pick { run: String },
    /// Put parts of several together, as said here.
    Mix { text: String },
    /// None of them.
    Drop,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamVariantPictureParams {
    pub thread_id: String,
    /// A picture's id, from the versions' item.
    pub picture_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TeamVariantPictureResult {
    pub mime: String,
    /// The picture, as base64.
    pub data: String,
}

methods! {
    /// Choose among the versions. The agent is told at once and carries on from there.
    TeamVariantAnswer = "team.variant_answer": TeamVariantAnswerParams => Empty;
    /// One picture of a version.
    TeamVariantPicture = "team.variant_picture": TeamVariantPictureParams => TeamVariantPictureResult;
    /// Answer a plan. The agent is told at once and carries on from there.
    TeamPlanAnswer = "team.plan_answer": TeamPlanAnswerParams => Empty;
    /// What the team of a thread may do without asking.
    TeamGrants = "team.grants": TeamGrantsParams => TeamGrantsResult;
    /// Take a grant back: the team asks about that again.
    TeamRevoke = "team.revoke": TeamRevokeParams => TeamGrantsResult;
    /// The person hands a task straight to a helper: a turn of the thread that its own
    /// agent takes no part in. Refused while the thread is working.
    TeamHand = "team.hand": TeamHandParams => TurnsStartResult;
}
