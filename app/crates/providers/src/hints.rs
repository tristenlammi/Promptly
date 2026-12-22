//! The words to show when a provider is missing or signed out and its adapter gave none (its
//! check could not run, or timed out).
//!
//! There is no table of our own: the hints are the adapters' own (`pp-provider-claude`,
//! `pp-provider-codex`, and for every ACP agent `pp_provider_acp::known_agents`, whose
//! commands were checked against each project's documentation), so the registry and the
//! adapters can never disagree.

use pp_protocol::api::providers::Hint;
use pp_provider_acp::{known_agents, AcpAgent};

fn acp(id: &str) -> Option<AcpAgent> {
    known_agents().into_iter().find(|a| a.id == id)
}

/// The name to show for a provider whose check could not run at all.
pub fn display_name(id: &str) -> String {
    match id {
        "claude" => "Claude Code".to_owned(),
        "codex" => "Codex".to_owned(),
        other => acp(other)
            .map(|a| a.name.to_owned())
            .unwrap_or_else(|| other.to_owned()),
    }
}

/// How to install the program behind `id`, if it is one we know.
pub fn default_install(id: &str) -> Option<Hint> {
    match id {
        "claude" => Some(pp_provider_claude::probe::install_hint()),
        "codex" => Some(pp_provider_codex::probe::install_hint()),
        other => acp(other).map(|a| a.install_hint()),
    }
}

/// How to sign in to the program behind `id`, if it is one we know.
pub fn default_sign_in(id: &str) -> Option<Hint> {
    match id {
        "claude" => Some(pp_provider_claude::probe::sign_in_hint()),
        "codex" => Some(pp_provider_codex::probe::sign_in_hint()),
        other => acp(other).map(|a| a.sign_in_hint(None)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_acp_agent_has_the_adapters_hints() {
        for a in known_agents() {
            assert_eq!(display_name(a.id), a.name);
            let install = default_install(a.id).unwrap();
            assert_eq!(install.command.as_deref(), a.install_command, "{}", a.id);
            let sign_in = default_sign_in(a.id).unwrap();
            assert_eq!(sign_in.command.as_deref(), a.sign_in_command, "{}", a.id);
        }
        // Qwen Code and Goose, which the registry's own table never had.
        assert_eq!(
            default_install("qwen").unwrap().command.as_deref(),
            Some("npm install -g @qwen-code/qwen-code")
        );
        assert_eq!(
            default_sign_in("goose").unwrap().command.as_deref(),
            Some("goose configure")
        );
        assert_eq!(
            default_sign_in("codex").unwrap().command.as_deref(),
            Some("codex login")
        );
        assert!(default_install("stranger").is_none());
        assert_eq!(display_name("stranger"), "stranger");
    }
}
