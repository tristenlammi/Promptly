//! Plugins: connectors to other programs and services, kept by the app itself and handed to
//! every agent it starts, whichever one that is.
//!
//! The app is the one that talks to a connector (an MCP server): agents reach it through the
//! app, so what a connector needs to sign in with stays here, is kept sealed, and is in no
//! answer and no event. What is told of a key is only that there is one.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use crate::common::Empty;
use crate::{events, methods};

pub const MAX_PLUGINS: usize = 60;

/// Names the app's own tool servers go by, and others an agent may have of its own.
pub const RESERVED_PLUGINS: &[&str] = &[
    "team", "project", "preview", "browser", "tabs", "promptly", "claude", "plugin", "ide",
];

/// What the person said about one tool.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PluginSay {
    /// The agent asks first, unless its chat has full access.
    #[default]
    Ask,
    Allow,
    /// No agent is told of it, and none can use it.
    Block,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PluginTool {
    /// What the connector calls it.
    pub name: String,
    /// A name for people, when it gives one.
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub about: String,
    /// The connector says that it only looks. Its own word: nothing is allowed for it.
    #[serde(default)]
    pub reads_only: bool,
    #[serde(default)]
    pub say: PluginSay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PluginStatus {
    /// Not reached since the app was opened. It is when an agent needs it.
    Ready,
    Connecting,
    Connected,
    NeedsSignIn,
    Failed,
}

/// Where a connector is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(tag = "type", rename_all = "snake_case")]
#[ts(export)]
pub enum PluginServer {
    /// A program on this computer, talked to over its standard input and output.
    Program {
        command: String,
        #[serde(default)]
        args: Vec<String>,
    },
    Address {
        url: String,
    },
    /// The person's own Promptly, reached through the Promptly page of the desktop app, which
    /// is signed in there. No key is kept for it.
    Promptly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct Plugin {
    /// Lower-case letters, digits and dashes. Its tools are named after it.
    pub id: String,
    pub name: String,
    /// The offer it was made from; none for one the person put together.
    #[serde(default)]
    pub offer: Option<String>,
    pub server: PluginServer,
    pub on: bool,
    /// Every project has it, less `projects`. Otherwise only `projects` do.
    pub everywhere: bool,
    #[serde(default)]
    pub projects: Vec<String>,
    pub status: PluginStatus,
    /// Why it does not work, in words for the person.
    #[serde(default)]
    pub trouble: Option<String>,
    /// The address the person gave of their own server, where one is asked for.
    #[serde(default)]
    pub address: Option<String>,
    /// The names of what is kept for it (a key, a header). Never what they hold.
    #[serde(default)]
    pub keeps: Vec<String>,
    /// The person signed in to it in the browser.
    #[serde(default)]
    pub signed_in: bool,
    #[serde(default)]
    pub tools: Vec<PluginTool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PluginCategory {
    /// The person's own Promptly.
    Yours,
    Games,
    Design,
    Code,
    Work,
    /// What runs in the person's home.
    Home,
    Docs,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export)]
pub enum PluginFieldKind {
    /// Kept sealed, and never shown again.
    #[default]
    Secret,
    Text,
    /// Where the person's own server is. Told in `Plugin::address`.
    Address,
}

/// Something the person fills in to connect.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PluginField {
    pub key: String,
    pub label: String,
    /// Where it is found.
    pub hint: String,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub optional: bool,
    #[serde(default)]
    pub kind: PluginFieldKind,
    /// What one looks like.
    #[serde(default)]
    pub example: Option<String>,
}

/// A program a connector is started with, that has to be on this computer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginNeeds {
    pub name: String,
    pub found: bool,
    /// Where to get it.
    pub link: String,
}

/// A connector the app knows how to set up.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PluginOffer {
    pub id: String,
    pub name: String,
    pub about: String,
    pub category: PluginCategory,
    pub server: PluginServer,
    /// The person signs in on its own site, in the browser.
    pub sign_in: bool,
    /// What to do in the other program first, in order.
    #[serde(default)]
    pub steps: Vec<String>,
    #[serde(default)]
    pub fields: Vec<PluginField>,
    #[serde(default)]
    pub needs: Option<PluginNeeds>,
    /// Something to know before connecting.
    #[serde(default)]
    pub note: Option<String>,
    /// Its maker's own page about it.
    pub site: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginsListResult {
    pub plugins: Vec<Plugin>,
    pub offers: Vec<PluginOffer>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PluginAddParams {
    /// One the app knows. Otherwise `name` and `server` say what it is.
    pub offer: Option<String>,
    pub name: Option<String>,
    pub server: Option<PluginServer>,
    /// What was filled in, by field. For one of the person's own: environment variables of a
    /// program, headers for an address. Kept sealed.
    #[serde(default)]
    pub values: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginRef {
    pub id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export, optional_fields = nullable)]
pub struct PluginUpdateParams {
    pub id: String,
    pub on: Option<bool>,
    pub everywhere: Option<bool>,
    pub projects: Option<Vec<String>>,
    /// By tool; the ones not named stay as they are.
    #[serde(default)]
    pub says: BTreeMap<String, PluginSay>,
    /// New keys, by name; the ones not named stay as they are.
    #[serde(default)]
    pub values: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginSignInResult {
    /// The page to sign in on.
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginsChangedEvent {
    pub plugins: Vec<Plugin>,
}

/// Something for the person's own Promptly, which only the desktop app's page can reach.
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct PluginsAskedEvent {
    pub request_id: String,
    /// One of the server's tools for projects; empty to hear which there are.
    pub tool: String,
    #[ts(type = "Record<string, unknown>")]
    pub args: Value,
    /// The person said yes to it. Set by the app, never by an agent.
    pub allowed: bool,
}

events! {
    PluginsChanged = "plugins.changed": PluginsChangedEvent;
    /// Answered with `preview.answer`: what the server said, as JSON.
    PluginsAsked = "plugins.asked": PluginsAskedEvent;
}

methods! {
    PluginsList = "plugins.list": Empty => PluginsListResult;
    /// Keeps it and starts to connect. How that went comes with `plugins.changed`.
    PluginsAdd = "plugins.add": PluginAddParams => Plugin;
    /// Connects again, now.
    PluginsConnect = "plugins.connect": PluginRef => Plugin;
    /// Begins a sign-in in the browser. That it is done comes with `plugins.changed`.
    PluginsSignIn = "plugins.sign_in": PluginRef => PluginSignInResult;
    PluginsUpdate = "plugins.update": PluginUpdateParams => Plugin;
    /// Forgets it, and everything kept for it.
    PluginsRemove = "plugins.remove": PluginRef => PluginsListResult;
}
