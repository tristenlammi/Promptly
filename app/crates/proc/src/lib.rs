//! Child processes that never outlive their time limit, and never leave their own children
//! behind.
//!
//! Killing a process on Windows leaves everything it started running; on Unix the same is
//! true unless the whole process group is signalled. Every crate that starts a program the
//! person did not start themselves (an agent, `git` and what git starts: hooks, `ssh`,
//! credential helpers, a setup command) goes through here:
//!
//! * [`TreeGuard`] holds a started child's whole tree: a job object with kill-on-close on
//!   Windows, the child's own process group on Unix. [`TreeGuard::kill`] ends all of it.
//! * [`prepare`] makes a [`tokio::process::Command`] ready for that (`kill_on_drop`, its own
//!   process group on Unix, no console window on Windows).
//! * [`Tree`] is a started child with its guard: dropping it ends everything it started.
//! * [`run`] runs a command to its end with its output bounded and a time limit, after which
//!   it and everything it started are killed. When the program ends by itself, whatever it
//!   left running (a hook's background child holding the output pipe open) is ended too, so
//!   reading its output can never hang.
//!
//! * [`die_with_parent`] (Linux) makes a child, and its process group, die when the program
//!   that started it dies, however it dies (review item L4).
//! * [`Awake`] holds off the computer's automatic sleep while work runs.
//!
//! `pp-provider::process` re-exports [`TreeGuard`] for its agent children.

mod awake;
mod idle;
#[cfg(target_os = "linux")]
mod parent_death;
mod run;
mod tree;

#[cfg(target_os = "linux")]
pub use parent_death::die_with_parent;
/// Only Linux needs this (Windows has the job object's kill-on-close); elsewhere it does
/// nothing. See `parent_death.rs`.
#[cfg(not(target_os = "linux"))]
pub fn die_with_parent(_cmd: &mut tokio::process::Command) {}

pub use awake::Awake;
pub use idle::since_input;
pub use run::{prepare, run, Limits, Output, RunError, Tree};
pub use tree::TreeGuard;
