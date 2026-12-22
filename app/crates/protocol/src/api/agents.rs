//! The helper agents (sub-agents) a person has written for an agent: a name, when to use
//! it, the model it runs on, the tools it may use and its instructions.
//!
//! They are kept where the agent's own program keeps them (for Claude Code, a text file per
//! helper under `.claude/agents/`), so one made here works in the agent's own terminal too,
//! and one made there shows up here. Those files hold instructions, never anything to sign
//! in with.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::methods;

/// The longest name, description and instructions kept.
pub const MAX_AGENT_NAME_CHARS: usize = 64;
pub const MAX_AGENT_DESCRIPTION_CHARS: usize = 2_000;
pub const MAX_AGENT_PROMPT_CHARS: usize = 60_000;
pub const MAX_AGENT_TOOLS: usize = 100;

/// Where a helper agent is kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum AgentScope {
    /// In the project's folder, for everyone who works on the project.
    Project,
    /// For every project of this person.
    User,
}

/// One helper agent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentDef {
    /// Lower-case letters, digits and `-`. Also the name of its file.
    pub name: String,
    /// When the main agent should hand work to it.
    pub description: String,
    /// The model it runs on, in the agent's own words ("haiku", "sonnet", "opus", or a full
    /// model id). None: the same model as the conversation that starts it.
    pub model: Option<String>,
    /// The tools it may use. Empty: every tool the conversation has.
    #[serde(default)]
    pub tools: Vec<String>,
    /// Its instructions.
    pub prompt: String,
}

/// A helper agent as found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentEntry {
    pub scope: AgentScope,
    pub agent: AgentDef,
    /// The file it is kept in.
    pub path: String,
    /// A project's helper of the same name is used instead of this one.
    #[serde(default)]
    pub hidden_by_project: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentsListParams {
    pub provider_id: String,
    /// The project whose helpers to list with the person's own. None: only the person's own.
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct AgentsListResult {
    pub agents: Vec<AgentEntry>,
    /// Files in the helpers' folders that could not be read as a helper, by path.
    pub unreadable: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentsSaveParams {
    pub provider_id: String,
    /// Needed for the `project` scope.
    pub project_id: Option<String>,
    pub scope: AgentScope,
    pub agent: AgentDef,
    /// The name it had, when an existing helper is being changed. None: a new helper, which
    /// is refused when one of that name is already there.
    pub replaces: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct AgentsRemoveParams {
    pub provider_id: String,
    pub project_id: Option<String>,
    pub scope: AgentScope,
    pub name: String,
}

methods! {
    AgentsList = "agents.list": AgentsListParams => AgentsListResult;
    /// Writes the helper where the agent's program keeps them. A conversation already open
    /// sees it from its next start.
    AgentsSave = "agents.save": AgentsSaveParams => AgentEntry;
    AgentsRemove = "agents.remove": AgentsRemoveParams => Empty;
}

/// Why this helper cannot be kept, in words for the person; None when it can.
pub fn agent_fault(a: &AgentDef) -> Option<String> {
    if let Some(f) = agent_name_fault(&a.name) {
        return Some(f);
    }
    let description = a.description.trim();
    if description.is_empty() {
        return Some("Say when this helper should be used: the agent decides by that.".into());
    }
    if description.chars().count() > MAX_AGENT_DESCRIPTION_CHARS {
        return Some(format!(
            "The description is too long (at most {MAX_AGENT_DESCRIPTION_CHARS} characters)."
        ));
    }
    if a.prompt.trim().is_empty() {
        return Some("The helper needs instructions.".into());
    }
    if a.prompt.chars().count() > MAX_AGENT_PROMPT_CHARS {
        return Some(format!(
            "The instructions are too long (at most {MAX_AGENT_PROMPT_CHARS} characters)."
        ));
    }
    if let Some(m) = &a.model {
        let ok = !m.is_empty()
            && m.len() <= 100
            && m.chars().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, '-' | '_' | '.' | '[' | ']' | ':' | '/' | '@')
            });
        if !ok {
            return Some("That model name has characters a model name can't have.".into());
        }
    }
    if a.tools.len() > MAX_AGENT_TOOLS {
        return Some(format!("Too many tools (at most {MAX_AGENT_TOOLS})."));
    }
    for t in &a.tools {
        let ok = !t.is_empty() && t.len() <= 200 && !t.contains(['\n', '\r', ',']) && t.trim() == t;
        if !ok {
            return Some(format!("\"{t}\" is not a tool's name."));
        }
    }
    None
}

/// Why this is not a helper's name; None when it is one.
pub fn agent_name_fault(name: &str) -> Option<String> {
    if name.is_empty() {
        return Some("The helper needs a name.".into());
    }
    if name.len() > MAX_AGENT_NAME_CHARS {
        return Some(format!(
            "The name is too long (at most {MAX_AGENT_NAME_CHARS} characters)."
        ));
    }
    let ok = name
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
        && !name.starts_with('-')
        && !name.ends_with('-');
    if !ok {
        return Some(
            "A helper's name is lower-case letters, digits and dashes, like \"test-runner\"."
                .into(),
        );
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent() -> AgentDef {
        AgentDef {
            name: "test-runner".into(),
            description: "Runs the tests.".into(),
            model: Some("haiku".into()),
            tools: vec!["Read".into(), "Bash(npm test:*)".into()],
            prompt: "Run the tests and say what failed.".into(),
        }
    }

    #[test]
    fn a_plain_helper_is_fine() {
        assert_eq!(agent_fault(&agent()), None);
        let mut a = agent();
        a.model = None;
        a.tools.clear();
        assert_eq!(agent_fault(&a), None);
        a.model = Some("claude-opus-5-5[1m]".into());
        assert_eq!(agent_fault(&a), None);
    }

    #[test]
    fn names_that_would_leave_the_folder_are_refused() {
        for bad in [
            "", "..", "a/b", "a\\b", "Upper", "a b", "-a", "a-", "a.md", "con:",
        ] {
            assert!(agent_name_fault(bad).is_some(), "{bad}");
        }
        assert!(agent_name_fault(&"a".repeat(65)).is_some());
        assert_eq!(agent_name_fault("a1-b2"), None);
    }

    #[test]
    fn what_is_missing_is_said() {
        let mut a = agent();
        a.description = "  ".into();
        assert!(agent_fault(&a).unwrap().contains("when"));
        let mut a = agent();
        a.prompt = String::new();
        assert!(agent_fault(&a).unwrap().contains("instructions"));
        let mut a = agent();
        a.model = Some("haiku\nname: x".into());
        assert!(agent_fault(&a).is_some());
        let mut a = agent();
        a.tools = vec!["Read, Bash".into()];
        assert!(agent_fault(&a).is_some());
    }
}
