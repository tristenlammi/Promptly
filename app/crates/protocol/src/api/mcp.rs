//! The MCP servers an agent has: the tools it can be given by other programs.
//!
//! The app does not keep these itself and never reads an agent's configuration files. It
//! asks the agent's own program to list, add and remove them, so what is shown is what the
//! agent will really use, and what is added works in the agent's own terminal too.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::common::Empty;
use crate::methods;

/// Where the agent keeps a server.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum McpScope {
    /// For this project, only on this computer.
    Local,
    /// For this project, in a file kept with the project and shared with everyone on it.
    Project,
    /// For every project of this person.
    User,
}

/// How a server stands, as the agent's program says.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum McpStatus {
    Connected,
    /// It answers, but wants a sign-in the agent's own program has to do.
    NeedsSignIn,
    /// It did not start or did not answer.
    Failed,
    /// A project's server the person has not yet said yes to in the agent's program.
    Pending,
    NotConfigured,
    Unknown,
}

/// Who put a server there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum McpOrigin {
    /// Added by the person (here or in the agent's program): it can be removed here.
    Own,
    /// Comes with a plugin of the agent.
    Plugin,
    /// A connector of the person's account with the agent's maker.
    Account,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct McpServer {
    pub name: String,
    /// The command it runs, or the address it is at.
    pub target: String,
    /// "stdio", "http", "sse", when the agent says.
    pub transport: Option<String>,
    pub status: McpStatus,
    /// The status in the agent's own words.
    pub status_text: String,
    pub origin: McpOrigin,
}

/// A server to add.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum McpServerSpec {
    /// A program on this computer, talked to over its standard input and output.
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        /// Environment variables for it. Handed to the agent's program and kept nowhere here.
        #[serde(default)]
        env: BTreeMap<String, String>,
    },
    /// A server at an address.
    Http {
        url: String,
        /// Headers to send. Handed to the agent's program and kept nowhere here.
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
    /// A server at an address, over the older event-stream way.
    Sse {
        url: String,
        #[serde(default)]
        headers: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct McpListParams {
    pub provider_id: String,
    /// The project whose servers to list with the person's own. None: only the person's own.
    pub project_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct McpListResult {
    pub servers: Vec<McpServer>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct McpAddParams {
    pub provider_id: String,
    /// Needed for the `local` and `project` scopes.
    pub project_id: Option<String>,
    pub scope: McpScope,
    /// Letters, digits, `-` and `_`.
    pub name: String,
    pub server: McpServerSpec,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct McpRemoveParams {
    pub provider_id: String,
    pub project_id: Option<String>,
    pub name: String,
}

methods! {
    /// The agent's servers, each checked by the agent's own program (so this takes a few
    /// seconds).
    McpList = "mcp.list": McpListParams => McpListResult;
    McpAdd = "mcp.add": McpAddParams => Empty;
    McpRemove = "mcp.remove": McpRemoveParams => Empty;
}
