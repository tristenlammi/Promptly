//! Plugins: connectors the person adds once, for every agent.
//!
//! The app keeps them, signs in to them and talks to them; an agent is given each as one more
//! of the app's own tool servers, at its thread's own address with its thread's own secret
//! (see `agent_preview`). So a key never leaves the app, every agent gets the same tools
//! whichever maker's it is, and what the person blocked is out of reach of all of them.
//!
//! A connector is reached when it is needed, not when the app opens: agents are told of its
//! tools as it last listed them, and a program that is not open yet is only missed when a
//! tool of it is used.

pub mod client;
mod keep;
#[cfg(target_os = "macos")]
mod keychain;
pub mod offers;
mod promptly;
mod signin;

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use axum::extract::{Path as UrlPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::Json;
use pp_protocol::api::plugins::{
    Plugin, PluginAddParams, PluginSay, PluginServer, PluginSignInResult, PluginStatus, PluginTool,
    PluginUpdateParams, PluginsChanged, PluginsChangedEvent, PluginsListResult, MAX_PLUGINS,
    RESERVED_PLUGINS,
};
use pp_protocol::api::threads::Thread;
use pp_protocol::timeline::ApprovalRequest;
use pp_protocol::ApiError;
use serde_json::{json, Value};

use self::client::{Client, Trouble};
use self::keep::{Kept, Secrets};
use crate::core::Engine;
use crate::util::clip;

/// A program nobody asked anything of for this long is ended; it starts again when needed.
const IDLE: Duration = Duration::from_secs(60 * 60);
/// What stands between a plugin's name and its tool's for an agent that asks by name alone.
const BETWEEN: &str = "__";

#[derive(Default)]
struct Live {
    status: Option<PluginStatus>,
    trouble: Option<String>,
    client: Option<Arc<Client>>,
    /// What it said about where to sign in.
    challenge: Option<String>,
    /// Goes up when what it is reached with changes: a connection made before is not used.
    round: u64,
}

pub struct Plugins {
    data: PathBuf,
    kept: Mutex<Vec<Kept>>,
    live: Mutex<HashMap<String, Live>>,
    /// One for each plugin: held while it is connected to.
    doors: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    begun: Mutex<HashMap<String, signin::Begun>>,
    /// The tools of the person's Promptly they said yes to for a whole thread.
    agreed: Mutex<HashSet<(String, String)>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

fn missing() -> ApiError {
    ApiError::not_found("That plugin is not here any more.")
}

/// Lower-case letters, digits and dashes, as agents take in a tool's name everywhere.
pub fn id_ok(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !id.starts_with('-')
        && !RESERVED_PLUGINS.contains(&id)
}

/// An id made of a name, that none of `taken` has.
fn id_from(name: &str, taken: &[Kept]) -> String {
    let mut id = String::new();
    for c in name.to_lowercase().chars() {
        match c {
            c if c.is_ascii_alphanumeric() => id.push(c),
            _ if !id.is_empty() && !id.ends_with('-') => id.push('-'),
            _ => {}
        }
        if id.len() >= 26 {
            break;
        }
    }
    let id = match id.trim_matches('-') {
        "" => "plugin-1".to_owned(),
        id => id.to_owned(),
    };
    let free = |id: &str| id_ok(id) && taken.iter().all(|k| k.id != id);
    if free(&id) {
        return id;
    }
    (2..)
        .map(|n| format!("{id}-{n}"))
        .find(|id| free(id))
        .unwrap_or(id)
}

/// Why a server cannot be kept, in words for the person.
pub fn server_fault(server: &PluginServer) -> Option<String> {
    match server {
        PluginServer::Program { command, args } => {
            if command.trim().is_empty() {
                return Some("Say which program it starts.".into());
            }
            let long = command.len() > 1_000
                || args.len() > 60
                || args.iter().any(|a| a.len() > 4_000)
                || command.contains('\0')
                || args.iter().any(|a| a.contains('\0'));
            long.then(|| "That command is too long.".into())
        }
        PluginServer::Address { url } => {
            let Ok(u) = reqwest::Url::parse(url) else {
                return Some("That is not a web address. It starts with https://".into());
            };
            if !matches!(u.scheme(), "http" | "https") || u.host_str().is_none() {
                return Some("That is not a web address. It starts with https://".into());
            }
            if !u.username().is_empty() || u.password().is_some() {
                return Some(
                    "Leave the name and password out of the address, and add them as a header."
                        .into(),
                );
            }
            if u.scheme() == "http" && !nearby(u.host_str().unwrap_or("")) {
                return Some("Use https:// for this address. Over http:// anyone on the way could read your key.".into());
            }
            None
        }
        PluginServer::Promptly => None,
    }
}

/// On this computer or in the person's own network.
pub(crate) fn nearby(host: &str) -> bool {
    let bare = host.trim_matches(['[', ']']);
    if let Ok(ip) = bare.parse::<std::net::IpAddr>() {
        return match ip {
            std::net::IpAddr::V4(v) => v.is_loopback() || v.is_private() || v.is_link_local(),
            std::net::IpAddr::V6(v) => {
                v.is_loopback() || v.is_unique_local() || v.is_unicast_link_local()
            }
        };
    }
    !bare.contains('.')
        || [
            ".local",
            ".lan",
            ".home",
            ".internal",
            ".test",
            ".localhost",
            ".home.arpa",
        ]
        .iter()
        .any(|end| bare.ends_with(end))
}

fn values_fault(server: &PluginServer, values: &BTreeMap<String, String>) -> Option<String> {
    if values.len() > 40
        || values
            .iter()
            .any(|(k, v)| k.len() > 200 || v.len() > 16_000)
    {
        return Some("That is more than can be kept.".into());
    }
    for (k, v) in values {
        let ok = match server {
            PluginServer::Program { .. } => {
                k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_')
                    && !k.is_empty()
                    && !k.as_bytes()[0].is_ascii_digit()
            }
            PluginServer::Address { .. } => {
                reqwest::header::HeaderName::from_bytes(k.as_bytes()).is_ok()
            }
            PluginServer::Promptly => false,
        };
        if !ok {
            return Some(format!("“{}” can't be a name here.", clip(k, 40)));
        }
        if v.contains(['\0', '\n', '\r']) {
            return Some(format!("What you gave for “{k}” has a line break in it."));
        }
    }
    None
}

fn tool_name(tool: &Value) -> &str {
    tool["name"].as_str().unwrap_or("")
}

impl Kept {
    fn says_of(&self, tool: &str) -> PluginSay {
        self.says.get(tool).copied().unwrap_or_default()
    }

    fn for_project(&self, project_id: &str) -> bool {
        self.on && (self.everywhere != self.projects.iter().any(|p| p == project_id))
    }

    fn shown(&self, live: Option<&Live>) -> Plugin {
        Plugin {
            id: self.id.clone(),
            name: self.name.clone(),
            offer: self.offer.clone(),
            server: self.server.clone(),
            address: self.address.clone(),
            on: self.on,
            everywhere: self.everywhere,
            projects: self.projects.clone(),
            status: live.and_then(|l| l.status).unwrap_or(PluginStatus::Ready),
            trouble: live.and_then(|l| l.trouble.clone()),
            keeps: self.keeps.clone(),
            signed_in: self.signed_in,
            tools: self
                .tools
                .iter()
                .map(|t| PluginTool {
                    name: tool_name(t).to_owned(),
                    title: t["title"]
                        .as_str()
                        .or(t["annotations"]["title"].as_str())
                        .map(|s| clip(s, 80)),
                    about: clip(t["description"].as_str().unwrap_or("").trim(), 400),
                    reads_only: t["annotations"]["readOnlyHint"].as_bool() == Some(true),
                    say: self.says_of(tool_name(t)),
                })
                .collect(),
        }
    }
}

impl Plugins {
    pub fn new(data: &std::path::Path) -> Self {
        Self {
            data: data.to_owned(),
            kept: Mutex::new(keep::read(data)),
            live: Default::default(),
            doors: Default::default(),
            begun: Default::default(),
            agreed: Default::default(),
        }
    }

    fn one(&self, id: &str) -> Option<Kept> {
        lock(&self.kept).iter().find(|k| k.id == id).cloned()
    }

    pub fn all(&self) -> Vec<Plugin> {
        let kept = lock(&self.kept);
        let live = lock(&self.live);
        kept.iter().map(|k| k.shown(live.get(&k.id))).collect()
    }

    pub fn list(&self) -> PluginsListResult {
        PluginsListResult {
            plugins: self.all(),
            offers: offers::OFFERS.iter().map(|o| o.shown()).collect(),
        }
    }

    fn shown(&self, id: &str) -> Result<Plugin, ApiError> {
        let k = self.one(id).ok_or_else(missing)?;
        let live = lock(&self.live);
        Ok(k.shown(live.get(id)))
    }

    /// Changes one and writes the list down; as it was when it could not be.
    fn change<T>(&self, id: &str, f: impl FnOnce(&mut Kept) -> T) -> Result<T, ApiError> {
        let mut kept = lock(&self.kept);
        let k = kept.iter_mut().find(|k| k.id == id).ok_or_else(missing)?;
        let before = k.clone();
        let out = f(k);
        if let Err(e) = keep::write(&self.data, &kept) {
            if let Some(k) = kept.iter_mut().find(|k| k.id == id) {
                *k = before;
            }
            return Err(ApiError::internal(e));
        }
        Ok(out)
    }

    fn set_live(&self, id: &str, f: impl FnOnce(&mut Live)) {
        f(lock(&self.live).entry(id.to_owned()).or_default());
    }

    /// Lets go of its connection: what it is reached with has changed.
    fn let_go(&self, id: &str) {
        self.set_live(id, |l| {
            *l = Live {
                round: l.round + 1,
                ..Live::default()
            }
        });
    }

    fn door(&self, id: &str) -> Arc<tokio::sync::Mutex<()>> {
        lock(&self.doors).entry(id.to_owned()).or_default().clone()
    }

    /// The plugins an agent of this thread is given.
    pub fn given(&self, thread: &Thread) -> Vec<String> {
        if thread.side_of.is_some() || crate::web_chat::is_chat(thread) {
            return Vec::new();
        }
        lock(&self.kept)
            .iter()
            .filter(|k| k.for_project(&thread.project_id))
            .filter(|k| {
                k.tools
                    .iter()
                    .any(|t| k.says_of(tool_name(t)) != PluginSay::Block)
            })
            .map(|k| k.id.clone())
            .collect()
    }

    /// What an agent may use of them without asking, as its rules say it.
    pub fn no_ask(&self, thread: &Thread) -> Vec<String> {
        let given = self.given(thread);
        lock(&self.kept)
            .iter()
            .filter(|k| given.contains(&k.id))
            .flat_map(|k| {
                // The person's Promptly asks at its own door, in its own words: the agent's
                // question would be the same one twice.
                let own = k.server == PluginServer::Promptly;
                k.tools
                    .iter()
                    .map(tool_name)
                    .filter(move |t| match k.says_of(t) {
                        PluginSay::Allow => true,
                        PluginSay::Ask => own,
                        PluginSay::Block => false,
                    })
                    .map(|t| format!("mcp__{}__{t}", k.id))
            })
            .collect()
    }

    /// Whether a request is for a tool the person said yes to once and for all: for an agent
    /// that takes no rules and asks by the tool's name.
    pub fn allowed(&self, thread: &Thread, request: &ApprovalRequest) -> bool {
        self.no_ask(thread).iter().any(|rule| {
            rule.strip_prefix("mcp__")
                .and_then(|r| r.split_once(BETWEEN))
                .is_some_and(|(id, tool)| is_for(request, id, tool))
        })
    }

    /// A line of them for what an agent is told of the project.
    pub fn words(&self, thread: &Thread) -> String {
        let given = self.given(thread);
        if given.is_empty() {
            return String::new();
        }
        let named: Vec<String> = lock(&self.kept)
            .iter()
            .filter(|k| given.contains(&k.id))
            .map(|k| format!("{} (server \"{}\")", k.name, k.id))
            .collect();
        format!(
            "\nPlugins the person connected (their tools are among yours; use them where they fit the task, and say so when one does not answer rather than work around it): {}.\n",
            named.join(", ")
        )
    }
}

/// Whether what an agent asks about is this tool of this plugin, however it names it
/// ("MCP Tool blender__look", "blender:blender__look", "look" of the server "blender").
fn is_for(request: &ApprovalRequest, id: &str, tool: &str) -> bool {
    let (named, server) = match request {
        ApprovalRequest::Command { command, .. } => {
            match command.trim().strip_prefix("MCP Tool ") {
                Some(n) => (n.trim(), None),
                None => return false,
            }
        }
        ApprovalRequest::Tool { name, server, .. } => (name.trim(), server.as_deref()),
        _ => return false,
    };
    if server.is_some_and(|s| s != id) {
        return false;
    }
    let full = format!("{id}{BETWEEN}{tool}");
    let plain = named.strip_prefix("mcp__").unwrap_or(named);
    plain == full
        || (server.is_some() && plain == tool)
        || plain
            .strip_prefix(id)
            .is_some_and(|r| r.trim_start_matches([':', '.', '/', '_', ' ']) == full)
}

/// Tell whoever shows them.
fn changed(engine: &Engine) {
    engine.events.emit::<PluginsChanged>(&PluginsChangedEvent {
        plugins: engine.plugins.all(),
    });
}

/// Agents at work get their tools anew before their next turn.
async fn tools_changed(engine: &Engine) {
    for tx in engine.all_actors() {
        let _ = tx.send(crate::actor::Cmd::ToolsChanged).await;
    }
}

/// The connection to one, made when there is none.
async fn reach(engine: &Engine, id: &str) -> Result<Arc<Client>, Trouble> {
    let plugins = &engine.plugins;
    let door = plugins.door(id);
    let _held = door.lock().await;
    let gone = || Trouble::Said("That plugin is not here any more.".into());
    let kept = plugins.one(id).ok_or_else(gone)?;
    let (there, round) = {
        let live = lock(&plugins.live);
        let l = live.get(id);
        let there = l.and_then(|l| l.client.clone()).filter(|c| c.alive());
        (there, l.map_or(0, |l| l.round))
    };
    if let Some(c) = there {
        return Ok(c);
    }
    plugins.set_live(id, |l| {
        l.client = None;
        l.status = Some(PluginStatus::Connecting);
        l.trouble = None;
    });
    changed(engine);
    let opened = open(engine, &kept).await;
    let mut news = false;
    let out = {
        let same = lock(&plugins.live).get(id).map_or(0, |l| l.round) == round;
        if !same || engine.is_stopping() {
            // It was changed, turned off or removed in the meantime.
            return Err(gone());
        }
        match opened {
            Ok((client, hello)) => {
                let client = Arc::new(client);
                let tools: Vec<Value> = hello.tools.iter().filter_map(tidied).collect();
                let instructions = hello.instructions.map(|i| clip(i.trim(), 4_000));
                let kept = plugins.change(id, |k| {
                    news = k.tools != tools || k.instructions != instructions;
                    k.tools = tools;
                    k.instructions = instructions;
                });
                if let Err(e) = kept {
                    tracing::warn!("the tools of plugin {id} were not kept: {}", e.message);
                }
                plugins.set_live(id, |l| {
                    l.client = Some(client.clone());
                    l.status = Some(PluginStatus::Connected);
                    l.challenge = None;
                });
                Ok(client)
            }
            Err(t) => {
                plugins.set_live(id, |l| {
                    if let Trouble::SignIn(c) = &t {
                        l.status = Some(PluginStatus::NeedsSignIn);
                        l.challenge = c.clone().or(l.challenge.take());
                    } else {
                        l.status = Some(PluginStatus::Failed);
                        l.trouble = Some(t.words(&kept.name));
                    }
                });
                Err(t)
            }
        }
    };
    changed(engine);
    if news {
        tools_changed(engine).await;
    }
    out
}

/// What is told of a tool, without what only a page could show.
fn tidied(tool: &Value) -> Option<Value> {
    let name = tool_name(tool);
    let ok = !name.is_empty()
        && name.len() <= 128
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.' | b'/'));
    if !ok {
        return None;
    }
    let mut out = serde_json::Map::new();
    for key in ["name", "title", "description", "inputSchema", "annotations"] {
        if let Some(v) = tool.get(key).filter(|v| !v.is_null()) {
            out.insert(key.to_owned(), v.clone());
        }
    }
    out.entry("inputSchema")
        .or_insert_with(|| json!({"type": "object"}));
    Some(Value::Object(out))
}

/// Of what the person filled in, where it is: the rest is kept sealed.
fn place(
    offer: Option<&offers::Offer>,
    values: &mut BTreeMap<String, String>,
) -> Result<Option<String>, String> {
    let Some((o, f)) = offer.and_then(|o| Some((o, o.place()?))) else {
        return Ok(None);
    };
    let at = f.address(&values.remove(f.key).unwrap_or_default())?;
    if !o.takes_a_key() && at.starts_with("http://") && !client::is_here(&at) {
        return Err("Signing in works over https:// only. Use that address of it.".into());
    }
    Ok(Some(at))
}

fn unescaped(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let two = s.get(i + 1..i + 3).filter(|_| b[i] == b'%');
        match two.and_then(|h| u8::from_str_radix(h, 16).ok()) {
            Some(byte) => {
                out.push(byte);
                i += 3;
            }
            None => {
                out.push(b[i]);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// What must not come back from a server in any words: the keys it was given, and the
/// password in a connection string.
fn in_confidence(offer: Option<&offers::Offer>, secrets: &Secrets) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for (k, v) in &secrets.values {
        let secret = match offer.and_then(|o| o.fields.iter().find(|f| f.key == k)) {
            Some(f) => f.secret(),
            None => crate::redact::names_a_secret(k),
        };
        if !secret {
            continue;
        }
        out.push(v.clone());
        // "Bearer abc"
        out.extend(v.split_once(' ').map(|(_, key)| key.to_owned()));
        let who = v
            .split_once("://")
            .and_then(|(_, rest)| rest.rsplit_once('@'))
            .map(|(who, _)| who);
        if let Some(who) = who {
            out.push(format!("{who}@"));
            if let Some((_, password)) = who.split_once(':') {
                out.push(password.to_owned());
                out.push(unescaped(password));
            }
        }
    }
    if let Some(t) = &secrets.token {
        out.push(t.access.clone());
        out.extend(t.refresh.clone());
    }
    // As they are inside JSON that is itself text.
    let quoted: Vec<String> = out
        .iter()
        .filter(|s| s.contains(['"', '\\']))
        .map(|s| s.replace('\\', "\\\\").replace('"', "\\\""))
        .collect();
    out.extend(quoted);
    // A word this short is in everything, and hides nothing.
    out.retain(|s| s.len() >= 6);
    // The longest first: one may be a part of another.
    out.sort_by_key(|s| std::cmp::Reverse(s.len()));
    out.dedup();
    out
}

/// Why the Node.js on this computer will not do.
async fn node_fault(name: &str, (major, minor): (u32, u32)) -> Option<String> {
    let node = client::program("node")?;
    let mut cmd = pp_provider::process::command_for(&node, &["--version"]).ok()?;
    cmd.kill_on_drop(true);
    let out = tokio::time::timeout(Duration::from_secs(10), cmd.output());
    let out = out.await.ok()?.ok()?;
    let said = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    let mut parts = said
        .trim_start_matches('v')
        .split('.')
        .map(str::parse::<u32>);
    let has = (parts.next()?.ok()?, parts.next()?.ok()?);
    (has < (major, minor)).then(|| {
        format!("{name} needs Node.js {major}.{minor} or newer, and this computer has {}. Get it on nodejs.org.", clip(&said, 20))
    })
}

async fn open(engine: &Engine, kept: &Kept) -> Result<(Client, client::Hello), Trouble> {
    if kept.server == PluginServer::Promptly {
        return Ok((Client::promptly(), promptly::hello(engine).await?));
    }
    let data = &engine.plugins.data;
    let mut secrets = keep::secrets(data, &kept.id);
    let mut values = secrets.values.clone();
    let offer = kept.offer.as_deref().and_then(offers::find);
    let mut server = kept.server.clone();
    if let Some(offer) = offer {
        if let PluginServer::Program { command, args } = &mut server {
            // As this version of the app starts it, not as the one did that added it.
            if let PluginServer::Program {
                command: c,
                args: a,
            } = offer.server()
            {
                (*command, *args) = (c, a);
            }
            if let (Some(f), Some(address)) = (offer.place(), &kept.address) {
                values.insert(f.key.to_owned(), address.clone());
            }
            if let Some(s) = &offer.settings {
                if let Some(fault) = node_fault(&kept.name, s.node).await {
                    return Err(Trouble::Said(fault));
                }
                let text = (s.file)(&values).map_err(Trouble::Said)?;
                let at = keep::settings(data, &kept.id, &text).map_err(Trouble::Said)?;
                for a in args.iter_mut().filter(|a| *a == offers::SETTINGS) {
                    a.clone_from(&at);
                }
            }
        }
        for (k, v) in offer.env {
            values.insert((*k).to_owned(), (*v).to_owned());
        }
        for f in offer.fields {
            let offers::Kind::Secret { before } = f.kind else {
                continue;
            };
            if let Some(v) = values.get_mut(f.key).filter(|v| !v.starts_with(before)) {
                *v = format!("{before}{v}");
            }
        }
    }
    if let Some(t) = secrets.token.clone().filter(|t| t.old()) {
        renew(data, &kept.id, &mut secrets, &t).await?;
    }
    let with = |s: &Secrets| s.token.as_ref().map(|t| t.access.clone());
    let hide = in_confidence(offer, &secrets);
    let first = Client::open(&server, &values, with(&secrets).as_deref(), hide).await;
    match (first, secrets.token.clone()) {
        // It may have been taken back before its time.
        (Err(Trouble::SignIn(_)), Some(t)) => {
            renew(data, &kept.id, &mut secrets, &t).await?;
            let hide = in_confidence(offer, &secrets);
            Client::open(&server, &values, with(&secrets).as_deref(), hide).await
        }
        (Err(Trouble::SignIn(_)), None) if offer.is_some_and(|o| o.takes_a_key()) => {
            Err(Trouble::Said(
                "It did not take the key. Check that you copied all of it and that it still holds, then give it again under Plugins.".into(),
            ))
        }
        (first, _) => first,
    }
}

async fn renew(
    data: &std::path::Path,
    id: &str,
    secrets: &mut Secrets,
    token: &signin::Token,
) -> Result<(), Trouble> {
    let new = token.renewed().await?;
    secrets.token = Some(new);
    // Written at once: the old one may be good for nothing now.
    keep::seal(data, id, secrets).map_err(Trouble::Said)
}

/// Connects in the background; what comes of it is told as it changes.
fn connect_soon(engine: &Arc<Engine>, id: &str) {
    let (engine, id) = (engine.clone(), id.to_owned());
    tokio::spawn(async move {
        if let Err(t) = reach(&engine, &id).await {
            // Its own words can quote what it was given.
            let kind = match t {
                Trouble::SignIn(_) => "it wants a sign-in",
                _ => "it could not be reached",
            };
            tracing::info!("plugin {id}: {kind}");
        }
    });
}

pub async fn add(engine: &Arc<Engine>, p: PluginAddParams) -> Result<Plugin, ApiError> {
    let plugins = &engine.plugins;
    let offer = match &p.offer {
        Some(id) => Some(
            offers::find(id)
                .ok_or_else(|| ApiError::invalid("That is not a plugin this app knows."))?,
        ),
        None => None,
    };
    let (name, mut server) = match offer {
        Some(o) => (o.name().to_owned(), o.server()),
        None => {
            let name = clip(p.name.as_deref().unwrap_or("").trim(), 60);
            if name.is_empty() {
                return Err(ApiError::invalid("Give it a name."));
            }
            let server = p
                .server
                .ok_or_else(|| ApiError::invalid("Say where it is."))?;
            (name, server)
        }
    };
    let mut values: BTreeMap<String, String> = p
        .values
        .into_iter()
        .map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned()))
        .filter(|(_, v)| !v.is_empty())
        .collect();
    let address = place(offer, &mut values).map_err(ApiError::invalid)?;
    if let (PluginServer::Address { url }, Some(address)) = (&mut server, &address) {
        url.clone_from(address);
    }
    if let Some(f) = server_fault(&server).or_else(|| values_fault(&server, &values)) {
        return Err(ApiError::invalid(f));
    }
    if let Some(f) = offer
        .iter()
        .flat_map(|o| o.fields)
        .filter(|f| !matches!(f.kind, offers::Kind::Address { .. }))
        .find(|f| !f.optional && !values.contains_key(f.key))
    {
        return Err(ApiError::invalid(format!("Fill in “{}”.", f.label)));
    }
    if let Some(s) = offer.and_then(|o| o.settings.as_ref()) {
        (s.file)(&values).map_err(ApiError::invalid)?;
    }
    let id = {
        let mut kept = lock(&plugins.kept);
        if kept.len() >= MAX_PLUGINS {
            return Err(ApiError::conflict("That is as many plugins as fit."));
        }
        if offer.is_some_and(|o| kept.iter().any(|k| k.offer.as_deref() == Some(o.id))) {
            return Err(ApiError::conflict(format!("{name} is added already.")));
        }
        let id = id_from(offer.map_or(name.as_str(), |o| o.id), &kept);
        let secrets = Secrets {
            values: values.clone(),
            token: None,
        };
        keep::seal(&plugins.data, &id, &secrets).map_err(ApiError::internal)?;
        kept.push(Kept {
            id: id.clone(),
            name,
            offer: offer.map(|o| o.id.to_owned()),
            server,
            address,
            on: true,
            everywhere: true,
            projects: Vec::new(),
            says: BTreeMap::new(),
            tools: Vec::new(),
            instructions: None,
            keeps: values.into_keys().collect(),
            signed_in: false,
        });
        if let Err(e) = keep::write(&plugins.data, &kept) {
            kept.pop();
            let _ = keep::forget(&plugins.data, &id);
            return Err(ApiError::internal(e));
        }
        id
    };
    plugins.set_live(&id, |l| l.status = Some(PluginStatus::Connecting));
    changed(engine);
    connect_soon(engine, &id);
    plugins.shown(&id)
}

pub async fn connect(engine: &Arc<Engine>, id: &str) -> Result<Plugin, ApiError> {
    let kept = engine.plugins.one(id).ok_or_else(missing)?;
    if !kept.on {
        return Err(ApiError::conflict("It is turned off."));
    }
    // Asked for by the person: afresh, whatever there was.
    engine.plugins.let_go(id);
    engine
        .plugins
        .set_live(id, |l| l.status = Some(PluginStatus::Connecting));
    changed(engine);
    connect_soon(engine, id);
    engine.plugins.shown(id)
}

pub async fn update(engine: &Arc<Engine>, p: PluginUpdateParams) -> Result<Plugin, ApiError> {
    let plugins = &engine.plugins;
    let before = plugins.one(&p.id).ok_or_else(missing)?;
    let mut again = false;
    let mut keeps = before.keeps.clone();
    let (mut server, mut address) = (before.server.clone(), before.address.clone());
    let mut signed_in = before.signed_in;
    if !p.values.is_empty() {
        let mut new: BTreeMap<String, String> = p
            .values
            .iter()
            .map(|(k, v)| (k.trim().to_owned(), v.trim().to_owned()))
            .collect();
        let offer = before.offer.as_deref().and_then(offers::find);
        if offer
            .and_then(|o| o.place())
            .is_some_and(|f| new.contains_key(f.key))
        {
            address = place(offer, &mut new).map_err(ApiError::invalid)?;
        }
        if let Some(f) = values_fault(&before.server, &new) {
            return Err(ApiError::invalid(f));
        }
        let mut secrets = keep::secrets(&plugins.data, &p.id);
        if address != before.address {
            if let (PluginServer::Address { url }, Some(address)) = (&mut server, &address) {
                url.clone_from(address);
            }
            // Signed in at one server is not signed in at another, which must not get it.
            secrets.token = None;
            signed_in = false;
        }
        // An empty one takes it away.
        for (k, v) in new {
            match v.is_empty() {
                true => secrets.values.remove(&k),
                false => secrets.values.insert(k, v),
            };
        }
        if let Some(s) = offer.and_then(|o| o.settings.as_ref()) {
            (s.file)(&secrets.values).map_err(ApiError::invalid)?;
        }
        keep::seal(&plugins.data, &p.id, &secrets).map_err(ApiError::internal)?;
        keeps = secrets.values.into_keys().collect();
        again = true;
    }
    plugins.change(&p.id, |k| {
        k.keeps = keeps;
        k.server = server;
        k.address = address;
        k.signed_in = signed_in;
        k.on = p.on.unwrap_or(k.on);
        k.everywhere = p.everywhere.unwrap_or(k.everywhere);
        if let Some(mut projects) = p.projects {
            projects.sort();
            projects.dedup();
            projects.truncate(500);
            k.projects = projects;
        }
        for (tool, say) in p.says {
            // Only what it has: the list does not grow by itself.
            if !k.tools.iter().any(|t| tool_name(t) == tool) {
                continue;
            }
            match say {
                PluginSay::Ask => k.says.remove(&tool),
                say => k.says.insert(tool, say),
            };
        }
    })?;
    let now = plugins.one(&p.id).ok_or_else(missing)?;
    if again || now.on != before.on {
        plugins.let_go(&p.id);
        if now.on {
            connect_soon(engine, &p.id);
        }
    }
    changed(engine);
    let given = |k: &Kept| (k.on, k.everywhere, k.projects.clone(), k.says.clone());
    if given(&before) != given(&now) {
        tools_changed(engine).await;
    }
    plugins.shown(&p.id)
}

pub async fn remove(engine: &Arc<Engine>, id: &str) -> Result<PluginsListResult, ApiError> {
    let plugins = &engine.plugins;
    let was_promptly = {
        let mut kept = lock(&plugins.kept);
        let at = kept.iter().position(|k| k.id == id).ok_or_else(missing)?;
        // The key first: one must not be left behind for something that is not shown.
        keep::forget(&plugins.data, id).map_err(ApiError::internal)?;
        let was = kept.remove(at);
        let promptly = was.server == PluginServer::Promptly;
        if let Err(e) = keep::write(&plugins.data, &kept) {
            kept.insert(at, was);
            return Err(ApiError::internal(e));
        }
        promptly
    };
    plugins.let_go(id);
    lock(&plugins.begun).retain(|_, b| b.plugin != id);
    if was_promptly {
        lock(&plugins.agreed).clear();
    }
    changed(engine);
    tools_changed(engine).await;
    Ok(plugins.list())
}

pub async fn sign_in(engine: &Arc<Engine>, id: &str) -> Result<PluginSignInResult, ApiError> {
    let plugins = &engine.plugins;
    let kept = plugins.one(id).ok_or_else(missing)?;
    let PluginServer::Address { url } = &kept.server else {
        return Err(ApiError::invalid(
            "A program on this computer has no page to sign in on.",
        ));
    };
    let challenge = lock(&plugins.live)
        .get(id)
        .and_then(|l| l.challenge.clone());
    let (page, state, begun) = signin::begin(id, url, challenge.as_deref(), engine.port())
        .await
        .map_err(|t| ApiError::conflict(t.words(&kept.name)))?;
    let mut all = lock(&plugins.begun);
    all.retain(|_, b| b.at.elapsed() < signin::PATIENCE);
    if all.len() >= 20 {
        return Err(ApiError::conflict(
            "Too many sign-ins are open. Finish one, or wait a while.",
        ));
    }
    all.insert(state, begun);
    Ok(PluginSignInResult { url: page })
}

/// The browser, back from a sign-in.
async fn signed_in(
    State(engine): State<Arc<Engine>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let get = |k: &str| q.get(k).map(String::as_str);
    // Its state is good once, and only this app and that page knew it.
    let begun = get("state")
        .and_then(|s| lock(&engine.plugins.begun).remove(s))
        .filter(|b| b.at.elapsed() < signin::PATIENCE);
    let Some(begun) = begun else {
        return page(
            "This sign-in has run out",
            "Go back to Promptly and start it again.",
        );
    };
    let id = begun.plugin.clone();
    let Some(kept) = engine.plugins.one(&id) else {
        return page(
            "That plugin is not there any more",
            "You can close this tab.",
        );
    };
    let code = get("code").filter(|_| begun.from(get("iss")));
    let done = match code {
        Some(code) => begun.finish(code).await,
        None => Err(Trouble::SignIn(None)),
    };
    let token = match done {
        Ok(t) => t,
        Err(_) => {
            return page(
                "You are not signed in",
                "It was refused or cancelled. Go back to Promptly to try again.",
            )
        }
    };
    let mut secrets = keep::secrets(&engine.plugins.data, &id);
    secrets.token = Some(token);
    let saved = keep::seal(&engine.plugins.data, &id, &secrets).and_then(|()| {
        engine
            .plugins
            .change(&id, |k| k.signed_in = true)
            .map_err(|e| e.message)
    });
    if let Err(e) = saved {
        tracing::warn!("a sign-in was not kept: {e}");
        return page(
            "The sign-in could not be kept",
            "Go back to Promptly to try again.",
        );
    }
    engine.plugins.let_go(&id);
    if kept.on {
        connect_soon(&engine, &id);
    }
    changed(&engine);
    page(
        "You are signed in",
        "Close this tab and go back to Promptly.",
    )
}

/// Only words of the app's own go on it.
fn page(title: &str, line: &str) -> Response {
    let html = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>{title}</title>\
<style>:root{{color-scheme:light dark}}body{{font:16px/1.5 system-ui,sans-serif;display:grid;place-content:center;min-height:90vh;margin:0;padding:24px;text-align:center;background:light-dark(#faf9f5,#262624);color:light-dark(#29261b,#f5f4ef)}}h1{{font-size:22px;font-weight:600;margin:0 0 4px}}p{{margin:0;opacity:.7}}</style>\
<h1>{title}</h1><p>{line}</p></html>"
    );
    (
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::REFERRER_POLICY, "no-referrer"),
            (
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
            ),
        ],
        Html(html),
    )
        .into_response()
}

pub fn routes(engine: Arc<Engine>) -> axum::Router {
    axum::Router::new()
        .route(
            "/agent/plugin/{plugin}/{thread_id}",
            axum::routing::post(serve),
        )
        .route(signin::BACK, axum::routing::get(signed_in))
        .with_state(engine)
}

/// End the programs nobody uses, every now and then.
pub fn watch(engine: &Arc<Engine>) {
    let weak = Arc::downgrade(engine);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(300)).await;
            let Some(engine) = weak.upgrade() else { return };
            if engine.is_stopping() {
                return;
            }
            let mut any = false;
            for l in lock(&engine.plugins.live).values_mut() {
                if l.client.as_ref().is_some_and(|c| c.idle(IDLE)) {
                    l.client = None;
                    l.status = Some(PluginStatus::Ready);
                    any = true;
                }
            }
            if any {
                changed(&engine);
            }
        }
    });
}

impl Plugins {
    /// End every program: the app closes.
    pub fn stop(&self) {
        for l in lock(&self.live).values_mut() {
            l.client = None;
            l.round += 1;
        }
    }
}

/// One plugin, for one thread's agent.
async fn serve(
    State(engine): State<Arc<Engine>>,
    UrlPath((plugin, thread_id)): UrlPath<(String, String)>,
    headers: HeaderMap,
    Json(message): Json<Value>,
) -> Response {
    if !engine.agent_preview.secret_ok(&thread_id, &headers) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    let Some(id) = message.get("id").cloned() else {
        return StatusCode::ACCEPTED.into_response();
    };
    let Ok(Some(thread)) = engine.store.thread(&thread_id).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let params = message.get("params").cloned().unwrap_or(Value::Null);
    let method = message.get("method").and_then(Value::as_str).unwrap_or("");
    // Looked at every time: it may have been turned off since the agent was started.
    let kept = engine
        .plugins
        .one(&plugin)
        .filter(|k| k.for_project(&thread.project_id));
    let result = match (method, kept) {
        ("initialize", kept) => json!({
            "protocolVersion": params.get("protocolVersion").cloned().unwrap_or_else(|| json!("2025-06-18")),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": plugin, "version": env!("CARGO_PKG_VERSION")},
            "instructions": kept.and_then(|k| k.instructions).unwrap_or_default(),
        }),
        ("tools/list", kept) => {
            let tools: Vec<Value> = kept
                .map(|k| {
                    let all = k.tools.iter();
                    all.filter(|t| k.says_of(tool_name(t)) != PluginSay::Block)
                        .cloned()
                        .collect()
                })
                .unwrap_or_default();
            json!({ "tools": tools })
        }
        ("tools/call", kept) => {
            let tool = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or(Value::Null);
            let done = match kept {
                None => Err("The person has turned this plugin off for this project.".to_owned()),
                Some(k) if !k.tools.iter().any(|t| tool_name(t) == tool) => {
                    Err(format!("There is no tool called {}.", clip(tool, 80)))
                }
                Some(k) if k.says_of(tool) == PluginSay::Block => {
                    Err("The person has blocked this tool.".to_owned())
                }
                Some(k) if k.server == PluginServer::Promptly => {
                    promptly::call(&engine, &thread, &k, tool, args).await
                }
                Some(k) => use_tool(&engine, &k, tool, args).await,
            };
            done.unwrap_or_else(
                |why| json!({"content": [{"type": "text", "text": why}], "isError": true}),
            )
        }
        _ => json!({}),
    };
    Json(json!({"jsonrpc": "2.0", "id": id, "result": result})).into_response()
}

async fn use_tool(engine: &Engine, kept: &Kept, tool: &str, args: Value) -> Result<Value, String> {
    let words = |t: Trouble| match t {
        Trouble::SignIn(_) => t.words(&kept.name),
        t => format!("{}: {}", kept.name, t.words(&kept.name)),
    };
    let client = reach(engine, &kept.id).await.map_err(words)?;
    let first = client.call(tool, args.clone()).await;
    match first {
        // Nothing was done yet: once more, on a new connection (with a new token, if it is
        // the token that ran out).
        Err(Trouble::Gone(_) | Trouble::SignIn(_)) => {
            engine.plugins.set_live(&kept.id, |l| {
                if l.client.as_ref().is_some_and(|c| Arc::ptr_eq(c, &client)) {
                    l.client = None;
                }
            });
            let client = reach(engine, &kept.id).await.map_err(words)?;
            client.call(tool, args).await.map_err(words)
        }
        other => other.map_err(words),
    }
}

#[cfg(test)]
mod tests;
