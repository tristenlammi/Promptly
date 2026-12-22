//! What is different about each ACP agent: its program, the arguments that put it in ACP
//! mode, how a person installs it and signs in, and the few switches where agents differ.

use pp_protocol::api::providers::Hint;
use pp_protocol::{Access, Mode};

/// What is different about one ACP agent: what it is called and how it is started.
///
/// Build one with [`AcpAgent::new`] and change the fields that differ; every field added
/// after the first four has a default there.
#[derive(Debug, Clone)]
pub struct AcpAgent {
    /// "gemini", "opencode", "copilot".
    pub id: &'static str,
    pub name: &'static str,
    /// The program to look for on the PATH (or a path to it).
    pub program: &'static str,
    /// The arguments that put it in ACP mode.
    pub args: &'static [&'static str],
    /// The arguments that make it print its version and exit. Default `--version`.
    pub version_args: &'static [&'static str],
    /// A sentence and a command for someone who does not have it.
    pub install_text: Option<&'static str>,
    pub install_command: Option<&'static str>,
    /// What the person runs in a terminal to sign in (never run by the app).
    pub sign_in_command: Option<&'static str>,
    /// A sentence saying how to sign in, shown with `sign_in_command`.
    pub sign_in_text: Option<&'static str>,
    pub docs_url: Option<&'static str>,
    /// Which of the agent's own session modes stand for the app's mode and access settings.
    pub modes: ModeTable,
    /// Advertise the client file system (`fs.readTextFile`, `fs.writeTextFile`) and serve
    /// those requests inside the session's folder. Off by default: the agent then uses its
    /// own file tools, and the app is not a file proxy. Only for an agent that turns out not
    /// to work without it.
    pub client_fs: bool,
    /// The file in a project's folder it reads its standing instructions from.
    pub instructions_file: &'static str,
}

impl AcpAgent {
    /// An agent with every optional field at its default.
    pub const fn new(
        id: &'static str,
        name: &'static str,
        program: &'static str,
        args: &'static [&'static str],
    ) -> AcpAgent {
        AcpAgent {
            id,
            name,
            program,
            args,
            version_args: &["--version"],
            install_text: None,
            install_command: None,
            sign_in_command: None,
            sign_in_text: None,
            docs_url: None,
            modes: ModeTable::WELL_KNOWN,
            client_fs: false,
            instructions_file: "AGENTS.md",
        }
    }

    /// What to tell someone who does not have the program.
    pub fn install_hint(&self) -> Hint {
        Hint {
            text: self
                .install_text
                .map(str::to_owned)
                .unwrap_or_else(|| format!("{} isn't installed on this computer.", self.name)),
            command: self.install_command.map(str::to_owned),
            url: self.docs_url.map(str::to_owned),
        }
    }

    /// What to tell someone who is not signed in. `from_agent` is a sign-in command the agent
    /// itself advertised (a terminal sign-in method), preferred when there is one.
    pub fn sign_in_hint(&self, from_agent: Option<String>) -> Hint {
        let command = from_agent.or_else(|| self.sign_in_command.map(str::to_owned));
        let text = match (self.sign_in_text, &command) {
            (Some(t), _) => t.to_owned(),
            (None, Some(c)) => format!(
                "Sign in to {}: run `{c}` in a terminal, then try again.",
                self.name
            ),
            (None, None) => format!(
                "Sign in to {} in a terminal the way its documentation says, then try again.",
                self.name
            ),
        };
        Hint {
            text,
            command,
            url: self.docs_url.map(str::to_owned),
        }
    }

    /// The sentence for "this agent is not signed in", naming the command to run.
    pub fn not_signed_in_message(&self, from_agent: Option<String>) -> String {
        let hint = self.sign_in_hint(from_agent);
        match hint.command {
            Some(c) => format!(
                "{} isn't signed in. Run `{c}` in a terminal and sign in, then try again.",
                self.name
            ),
            None => format!("{} isn't signed in. {}", self.name, hint.text),
        }
    }
}

/// Which session mode ids of an agent stand for the app's settings. Each list is tried in
/// order against the modes the agent offers in the session (compared without regard to
/// letter case); the first one offered wins.
#[derive(Debug, Clone, Copy)]
pub struct ModeTable {
    /// `Mode::Plan`.
    pub plan: &'static [&'static str],
    /// `Mode::Build` when no access-level mode matched (leaving plan mode).
    pub build: &'static [&'static str],
    pub supervised: &'static [&'static str],
    pub auto_edit: &'static [&'static str],
    pub full_access: &'static [&'static str],
}

impl ModeTable {
    /// Mode ids seen in the specification's examples and in agents' own code: `plan`,
    /// `default`/`ask`, `autoEdit`/`acceptEdits`, `yolo`/`bypassPermissions`.
    pub const WELL_KNOWN: ModeTable = ModeTable {
        plan: &["plan", "architect"],
        build: &["build", "code", "default", "agent"],
        supervised: &["default", "ask", "manual"],
        auto_edit: &[
            "auto_edit",
            "autoEdit",
            "auto-edit",
            "acceptEdits",
            "accept_edits",
        ],
        full_access: &[
            "yolo",
            "bypassPermissions",
            "bypass",
            "full_access",
            "full-access",
        ],
    };

    /// The ids that stand for this access level.
    pub fn for_access(&self, access: Access) -> &'static [&'static str] {
        match access {
            Access::Supervised => self.supervised,
            Access::AutoEdit => self.auto_edit,
            Access::FullAccess => self.full_access,
        }
    }

    /// The ids that stand for this mode, when it is not decided by access.
    pub fn for_mode(&self, mode: Mode) -> &'static [&'static str] {
        match mode {
            Mode::Plan => self.plan,
            Mode::Build => self.build,
        }
    }
}

/// The agents the app knows how to start.
///
/// Command lines were checked on 2026-12-10 against each project's own documentation and
/// the ACP registry (`agentclientprotocol/registry`):
///
/// * Gemini CLI: `gemini --acp` (geminicli.com/docs/cli/acp-mode; registry `--acp`).
/// * Antigravity CLI: `agy acp`. Google's successor to Gemini CLI for personal accounts
///   (Gemini CLI stopped taking Google sign-in for individuals on 2026-06-18 and now needs
///   an API key or a cloud project). Run for real on 2026-12-13 against 1.5.30: a plain
///   turn, a file read as a helper of another agent's thread, and its list of modes.
/// * OpenCode: `opencode acp` (opencode.ai/docs/acp; registry `acp`).
/// * GitHub Copilot CLI: `copilot --acp --stdio` (docs.github.com ACP server reference;
///   stdio is the default, `--stdio` only makes it explicit).
/// * Qwen Code: `qwen --acp` (qwen-code docs, Zed integration page; registry `--acp`).
/// * Goose: `goose acp` (registry only: the Goose page on ACP clients answered 404).
///
/// Cursor's CLI agent is left out: its documentation page redirected elsewhere and its
/// command line could not be confirmed from Cursor's own docs.
pub fn known_agents() -> Vec<AcpAgent> {
    vec![
        AcpAgent {
            install_text: Some("Gemini CLI isn't installed. Install it with npm, then sign in once in a terminal."),
            install_command: Some("npm install -g @google/gemini-cli"),
            sign_in_command: Some("gemini"),
            sign_in_text: Some(
                "Run `gemini` in a terminal and set it up with a Gemini API key or a Google Cloud project (it no longer takes a personal Google sign-in; for that, use Antigravity CLI), then try again.",
            ),
            docs_url: Some("https://geminicli.com/docs/cli/acp-mode/"),
            instructions_file: "GEMINI.md",
            // Gemini's approval modes: default, autoEdit, yolo, plan (its acpUtils.ts).
            ..AcpAgent::new("gemini", "Gemini CLI", "gemini", &["--acp"])
        },
        AcpAgent {
            install_text: Some("OpenCode isn't installed. Install it, then sign in to a model provider in a terminal."),
            install_command: Some("npm install -g opencode-ai"),
            sign_in_command: Some("opencode auth login"),
            docs_url: Some("https://opencode.ai/docs/acp/"),
            // OpenCode's modes are its primary agents ("build", "plan"); how much it may do
            // without asking is its own permission configuration, not a mode.
            modes: ModeTable {
                plan: &["plan"],
                build: &["build"],
                supervised: &[],
                auto_edit: &[],
                full_access: &[],
            },
            ..AcpAgent::new("opencode", "OpenCode", "opencode", &["acp"])
        },
        AcpAgent {
            install_text: Some("GitHub Copilot CLI isn't installed. Install it with npm, then sign in once in a terminal."),
            install_command: Some("npm install -g @github/copilot"),
            sign_in_command: Some("copilot login"),
            docs_url: Some(
                "https://docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server",
            ),
            ..AcpAgent::new("copilot", "GitHub Copilot CLI", "copilot", &["--acp", "--stdio"])
        },
        AcpAgent {
            install_text: Some("Qwen Code isn't installed. Install it with npm, then sign in once in a terminal."),
            install_command: Some("npm install -g @qwen-code/qwen-code"),
            sign_in_command: Some("qwen"),
            sign_in_text: Some("Run `qwen` in a terminal and sign in (or set up a provider), then try again."),
            docs_url: Some("https://qwenlm.github.io/qwen-code-docs/en/users/integration-zed/"),
            ..AcpAgent::new("qwen", "Qwen Code", "qwen", &["--acp"])
        },
        AcpAgent {
            install_text: Some("Goose isn't installed. Install it from its documentation, then configure a provider in a terminal."),
            sign_in_command: Some("goose configure"),
            sign_in_text: Some("Run `goose configure` in a terminal to choose a provider and sign in, then try again."),
            docs_url: Some("https://block.github.io/goose/"),
            ..AcpAgent::new("goose", "Goose", "goose", &["acp"])
        },
        AcpAgent {
            install_text: Some("Antigravity CLI isn't installed. Get it from antigravity.google, then sign in once in a terminal."),
            sign_in_command: Some("agy"),
            sign_in_text: Some(
                "Run `agy` in a terminal and sign in with your Google account, then try again.",
            ),
            docs_url: Some("https://antigravity.google"),
            // Its own modes, as the program (1.5.30) lists them in a session: default,
            // accept-edits, auto, plan. It has no mode that never asks: "auto" approves edits
            // and safe commands and still asks before what cannot be undone, which is the
            // nearest it has to full access and errs on the side of asking.
            modes: ModeTable {
                plan: &["plan"],
                build: &["default"],
                supervised: &["default"],
                auto_edit: &["accept-edits"],
                full_access: &["auto"],
            },
            ..AcpAgent::new("antigravity", "Antigravity CLI", "agy", &["acp"])
        },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn ids_are_unique_and_programs_are_set() {
        let agents = known_agents();
        assert!(agents.len() >= 3);
        let mut ids = HashSet::new();
        for a in &agents {
            assert!(ids.insert(a.id), "duplicate id {}", a.id);
            assert!(!a.id.is_empty());
            assert!(!a.name.is_empty());
            assert!(!a.program.trim().is_empty(), "{} has no program", a.id);
            assert!(!a.args.is_empty(), "{} has no ACP arguments", a.id);
            assert!(!a.client_fs, "{} must not proxy files by default", a.id);
            assert!(
                a.sign_in_command.is_some(),
                "{} has no sign-in command",
                a.id
            );
            // The app ids the registry and the UI use.
            assert!(a.id.chars().all(|c| c.is_ascii_lowercase()), "{}", a.id);
        }
        for want in ["gemini", "opencode", "copilot"] {
            assert!(ids.contains(want), "{want} is missing");
        }
    }

    #[test]
    fn arguments_are_safe_for_a_cmd_shim() {
        // On Windows npm-installed agents are .cmd files; the process helper refuses
        // arguments it cannot quote, so the known ones must be plain.
        for a in known_agents() {
            for arg in a.args.iter().chain(a.version_args) {
                assert!(!arg.contains(['"', '%', '\n', '\r']), "{}: {arg:?}", a.id);
            }
        }
    }

    #[test]
    fn hints_name_the_command() {
        let a = &known_agents()[1];
        let h = a.sign_in_hint(None);
        assert_eq!(h.command.as_deref(), Some("opencode auth login"));
        assert!(h.text.contains("opencode auth login"));
        let msg = a.not_signed_in_message(Some("opencode acp --login".into()));
        assert!(msg.contains("`opencode acp --login`"), "{msg}");
        assert!(a.install_hint().command.is_some());
    }
}
