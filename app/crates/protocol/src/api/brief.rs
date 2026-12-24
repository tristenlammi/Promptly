//! What every agent of a project's team is given to go by, beside the map: how the person
//! likes things done (preferences), the reference files they put there for the team to read
//! (the shelf), and the ways of working they wrote down for jobs that come up again
//! (playbooks).
//!
//! Preferences are written by the coordinating agent when the person says how they want
//! something done, and by the person. The shelf and the playbooks are the person's alone.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::methods;

pub const MAX_PREFERENCE_CHARS: usize = 600;
pub const MAX_PREFERENCES: usize = 100;
pub const MAX_SHELF_ITEMS: usize = 40;
pub const MAX_SHELF_NOTE_CHARS: usize = 300;
pub const MAX_PLAYBOOKS: usize = 30;
pub const MAX_PLAYBOOK_CHARS: usize = 8_000;
pub const MAX_PLAYBOOK_WHEN_CHARS: usize = 300;
pub const MAX_CONNECTORS: usize = 20;

/// Something the person wants done a certain way, every time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Preference {
    /// When it was written down; also what it is known by.
    #[ts(type = "number")]
    pub at: i64,
    pub text: String,
    /// It holds in every project of this person, not only in this one.
    #[serde(default)]
    pub everywhere: bool,
}

/// A file or folder the person put on the project's shelf for the team to read: a spec, a
/// design, notes. It may lie anywhere on this computer; agents can read it, never change it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct ShelfItem {
    /// Absolute.
    pub path: String,
    /// What it is, in the person's words. May be empty.
    #[serde(default)]
    pub note: String,
    /// Filled in by the engine when the shelf is read; ignored when it is set.
    #[serde(default)]
    pub exists: bool,
    #[serde(default)]
    pub is_dir: bool,
    /// A file's size. A folder's is not counted.
    #[serde(default)]
    #[ts(type = "number")]
    pub bytes: u64,
}

/// A way of working the person wrote down for a kind of job (a review checklist, how a
/// release is cut), which any helper on any agent can be told to follow.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Playbook {
    /// Lower-case letters, digits and dashes: "review-checklist".
    pub name: String,
    /// When to use it, in a sentence: agents decide by this.
    pub when: String,
    pub text: String,
}

/// A connector the person set up for a project: a program on this computer that gives
/// agents tools (an MCP server talked to over its standard input and output). The app hands
/// it to every helper it starts, whichever agent the helper runs on.
///
/// What it needs from the environment (a key, a token) is named, never held: the app keeps
/// the variables' names and each agent's program reads their values from the environment
/// the app was started in. Nothing secret is written down here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct Connector {
    /// Letters, digits, `-` and `_`. Its tools are named after it.
    pub name: String,
    /// The program to start.
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    /// The names of the environment variables it is to be given.
    #[serde(default)]
    pub env: Vec<String>,
    /// Handed to this project's agents. Off: kept, not handed out.
    #[serde(default = "yes")]
    pub on: bool,
}

fn yes() -> bool {
    true
}

/// Names the app's own tool servers go by, which a connector cannot take.
pub const RESERVED_CONNECTORS: &[&str] = &["team", "project", "preview", "browser"];

/// Why these connectors cannot be kept, in words for the person; None when they can.
pub fn connectors_fault(all: &[Connector]) -> Option<String> {
    if all.len() > MAX_CONNECTORS {
        return Some(format!(
            "That is too many connectors: {MAX_CONNECTORS} at most."
        ));
    }
    let word = |s: &str| {
        !s.is_empty()
            && s.len() <= 60
            && s.chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    };
    for (i, c) in all.iter().enumerate() {
        if !word(&c.name) {
            return Some(
                "A connector's name is letters, digits, dashes and underscores, like \"github\"."
                    .into(),
            );
        }
        if RESERVED_CONNECTORS.contains(&c.name.as_str()) || c.name.starts_with("pp_") {
            return Some(format!(
                "\"{}\" is a name the app uses itself. Pick another.",
                c.name
            ));
        }
        if all[..i].iter().any(|d| d.name == c.name) {
            return Some(format!("Two connectors are called \"{}\".", c.name));
        }
        if c.command.trim().is_empty() {
            return Some(format!("Say which program \"{}\" starts.", c.name));
        }
        let long = c.command.chars().count() > 500
            || c.args.len() > 40
            || c.args.iter().any(|a| a.chars().count() > 1000);
        if long || c.command.contains('\0') || c.args.iter().any(|a| a.contains('\0')) {
            return Some(format!("The command of \"{}\" is too long.", c.name));
        }
        if c.env.len() > 30 {
            return Some(format!(
                "\"{}\" names too many environment variables.",
                c.name
            ));
        }
        for name in &c.env {
            let ok = !name.is_empty()
                && name.len() <= 100
                && !name.starts_with(|ch: char| ch.is_ascii_digit())
                && name
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '_');
            if !ok {
                return Some(format!(
                    "\"{}\" is not the name of an environment variable. Give the variable's name, like GITHUB_TOKEN, not its value.",
                    name.chars().take(40).collect::<String>()
                ));
            }
        }
    }
    None
}

/// Why these playbooks cannot be kept, in words for the person; None when they can.
pub fn playbooks_fault(all: &[Playbook]) -> Option<String> {
    if all.len() > MAX_PLAYBOOKS {
        return Some(format!(
            "That is too many playbooks: {MAX_PLAYBOOKS} at most."
        ));
    }
    for (i, p) in all.iter().enumerate() {
        let ok = !p.name.is_empty()
            && p.name.len() <= 40
            && p.name
                .chars()
                .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            && !p.name.starts_with('-')
            && !p.name.ends_with('-');
        if !ok {
            return Some(
                "A playbook's name is lower-case letters, digits and dashes, like \"review-checklist\"."
                    .into(),
            );
        }
        if all[..i].iter().any(|q| q.name == p.name) {
            return Some(format!("Two playbooks are called \"{}\".", p.name));
        }
        if p.when.trim().is_empty() {
            return Some(format!(
                "Say when \"{}\" is to be used: agents decide by that.",
                p.name
            ));
        }
        if p.when.chars().count() > MAX_PLAYBOOK_WHEN_CHARS {
            return Some(format!(
                "When to use \"{}\" is at most {MAX_PLAYBOOK_WHEN_CHARS} characters.",
                p.name
            ));
        }
        if p.text.trim().is_empty() {
            return Some(format!("The playbook \"{}\" is empty.", p.name));
        }
        if p.text.chars().count() > MAX_PLAYBOOK_CHARS {
            return Some(format!(
                "The playbook \"{}\" is too long ({MAX_PLAYBOOK_CHARS} characters at most).",
                p.name
            ));
        }
    }
    None
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefRef {
    pub project_id: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProjectBrief {
    /// This project's and the ones for every project, the newest first.
    pub preferences: Vec<Preference>,
    pub shelf: Vec<ShelfItem>,
    pub playbooks: Vec<Playbook>,
    /// The skills found for this project, shared with the team or not.
    #[serde(default)]
    pub skills: Vec<SkillInfo>,
    #[serde(default)]
    pub connectors: Vec<Connector>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefConnectorsParams {
    pub project_id: String,
    /// The connectors, whole.
    pub connectors: Vec<Connector>,
}

/// Where a skill was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum SkillSource {
    /// In the project's folder, shared with everyone who works on it.
    Project,
    /// In the person's home folder, for every project.
    User,
}

/// A skill on this computer: a folder with a `SKILL.md` that says what it is for and how a
/// kind of job is done, as agents' own programs keep them. The app reads them where they
/// are and offers them to every helper, also one whose own program does not know them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SkillInfo {
    pub name: String,
    /// What it is for and when to use it, in the skill's own words.
    pub description: String,
    pub source: SkillSource,
    /// The skill's folder, absolute.
    pub path: String,
    /// The agents whose own program already loads this skill; the app offers it to the
    /// others.
    pub native_to: Vec<String>,
    /// Offered to this project's helpers. The person can turn one off.
    pub on: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefSkillParams {
    pub project_id: String,
    pub name: String,
    pub on: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefRememberParams {
    pub project_id: String,
    pub text: String,
    /// Keep it for every project.
    #[serde(default)]
    pub everywhere: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefForgetParams {
    pub project_id: String,
    /// The preference, by when it was written down.
    #[ts(type = "number")]
    pub at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefShelfParams {
    pub project_id: String,
    /// The shelf, whole. Only each item's path and note are read.
    pub shelf: Vec<ShelfItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefPlaybooksParams {
    pub project_id: String,
    /// The playbooks, whole.
    pub playbooks: Vec<Playbook>,
}

/// A piece of a page the person wants their project to have. It becomes a file in a "clips"
/// folder of the app's own, which stands on the project's shelf.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct BriefClipParams {
    pub project_id: String,
    pub title: String,
    /// Markdown.
    pub text: String,
    /// The page it is from.
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct BriefClipped {
    /// Where the file is.
    pub path: String,
    pub name: String,
}

methods! {
    BriefClip = "brief.clip": BriefClipParams => BriefClipped;
    BriefGet = "brief.get": BriefRef => ProjectBrief;
    /// Write a preference down, as the person.
    BriefRemember = "brief.remember": BriefRememberParams => ProjectBrief;
    BriefForget = "brief.forget": BriefForgetParams => ProjectBrief;
    BriefSetShelf = "brief.set_shelf": BriefShelfParams => ProjectBrief;
    BriefSetPlaybooks = "brief.set_playbooks": BriefPlaybooksParams => ProjectBrief;
    BriefSetConnectors = "brief.set_connectors": BriefConnectorsParams => ProjectBrief;
    /// Offer a skill to this project's helpers, or stop offering it.
    BriefSetSkill = "brief.set_skill": BriefSkillParams => ProjectBrief;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(name: &str, when: &str, text: &str) -> Playbook {
        Playbook {
            name: name.into(),
            when: when.into(),
            text: text.into(),
        }
    }

    #[test]
    fn playbooks_are_checked_before_they_are_kept() {
        assert_eq!(
            playbooks_fault(&[book(
                "review-checklist",
                "Before a merge.",
                "1. Read the diff."
            )]),
            None
        );
        assert!(playbooks_fault(&[book("Review", "x", "y")]).is_some());
        assert!(playbooks_fault(&[book("a", " ", "y")]).is_some());
        assert!(playbooks_fault(&[book("a", "x", " ")]).is_some());
        assert!(playbooks_fault(&[book("a", "x", "y"), book("a", "x", "y")]).is_some());
    }

    #[test]
    fn connectors_are_checked_before_they_are_kept() {
        let c = |name: &str, command: &str, env: &[&str]| Connector {
            name: name.into(),
            command: command.into(),
            args: vec!["-y".into()],
            env: env.iter().map(|e| (*e).to_owned()).collect(),
            on: true,
        };
        assert_eq!(
            connectors_fault(&[c("github", "npx", &["GITHUB_TOKEN"])]),
            None
        );
        assert!(connectors_fault(&[c("git hub", "npx", &[])]).is_some());
        assert!(connectors_fault(&[c("team", "npx", &[])]).is_some());
        assert!(connectors_fault(&[c("a", " ", &[])]).is_some());
        assert!(connectors_fault(&[c("a", "x", &[]), c("a", "x", &[])]).is_some());
        // A value where a name belongs is refused: the app keeps no secrets.
        assert!(connectors_fault(&[c("a", "x", &["ghp_abc=123"])]).is_some());
        assert!(connectors_fault(&[c("a", "x", &["sk-live-abc"])]).is_some());
    }
}
