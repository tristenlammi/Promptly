//! The wire contract between the UI and the engine, and the shapes every crate shares.
//!
//! **This crate is the single source of truth.** The TypeScript the UI uses is generated from
//! it (`scripts/gen-protocol.sh`), never written by hand.
//!
//! * [`wire`]: the three frames that travel on the socket.
//! * [`method`]: how a method and an event are declared ([`methods!`], [`events!`]).
//! * [`common`]: small shapes used everywhere.
//! * [`timeline`]: a thread's content: turns and items. Providers produce these, the store
//!   keeps them, the UI draws them.
//! * [`api`]: one module per area, each declaring its methods, events and shapes.
//!
//! Rules for changing it: add, never rename or remove; every params and result type is a
//! named struct (no bare `Vec`, no unit); a new field on an existing struct is `Option` or has
//! `#[serde(default)]`; work inside your own area's module.

pub mod common;
pub mod method;
pub mod timeline;
pub mod wire;

pub mod api {
    pub mod agents;
    pub mod app;
    pub mod brief;
    pub mod browser;
    pub mod checkpoints;
    pub mod files;
    pub mod git;
    pub mod issues;
    pub mod jobs;
    pub mod map;
    pub mod mcp;
    pub mod memory;
    pub mod plugins;
    pub mod projects;
    pub mod providers;
    pub mod running;
    pub mod settings;
    pub mod team;
    pub mod terminal;
    pub mod threads;
    pub mod turns;
}

pub use common::*;
pub use method::{EventInfo, EventKind, Method, MethodInfo};
pub use wire::*;

/// Every method the engine answers, for the generated TypeScript and for a test that checks
/// the engine has a handler for each.
pub fn all_methods() -> Vec<MethodInfo> {
    let mut all = Vec::new();
    all.extend(api::app::methods());
    all.extend(api::settings::methods());
    all.extend(api::providers::methods());
    all.extend(api::projects::methods());
    all.extend(api::threads::methods());
    all.extend(api::turns::methods());
    all.extend(api::checkpoints::methods());
    all.extend(api::git::methods());
    all.extend(api::files::methods());
    all.extend(api::terminal::methods());
    all.extend(api::mcp::methods());
    all.extend(api::agents::methods());
    all.extend(api::team::methods());
    all.extend(api::memory::methods());
    all.extend(api::map::methods());
    all.extend(api::brief::methods());
    all.extend(api::browser::methods());
    all.extend(api::issues::methods());
    all.extend(api::jobs::methods());
    all.extend(api::running::methods());
    all.extend(api::plugins::methods());
    all
}

/// Every event the engine pushes.
pub fn all_events() -> Vec<EventInfo> {
    let mut all = Vec::new();
    all.extend(api::app::events());
    all.extend(api::browser::events());
    all.extend(api::settings::events());
    all.extend(api::providers::events());
    all.extend(api::projects::events());
    all.extend(api::threads::events());
    all.extend(api::git::events());
    all.extend(api::files::events());
    all.extend(api::terminal::events());
    all.extend(api::issues::events());
    all.extend(api::jobs::events());
    all.extend(api::plugins::events());
    all
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    #[test]
    fn names_are_unique_and_namespaced() {
        let mut seen = HashSet::new();
        for m in super::all_methods() {
            assert!(m.name.contains('.'), "{} has no area", m.name);
            assert!(seen.insert(m.name), "{} declared twice", m.name);
        }
        let mut seen = HashSet::new();
        for e in super::all_events() {
            assert!(e.name.contains('.'), "{} has no area", e.name);
            assert!(seen.insert(e.name), "{} declared twice", e.name);
        }
    }
}
