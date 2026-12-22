//! Helpers for testing an adapter (and the engine) against the rules of this crate.
//!
//! * [`check_stream`] and [`check_stream_turns`] take the [`AgentEvent`]s a session sent and
//!   say which rule they break, if any. Run every recorded transcript an adapter translates
//!   through it.
//! * [`collect_turn`], [`collect_until`] and [`collect_all`] read events from the sink with a
//!   time limit, so a test that waits for a turn that never ends fails instead of hanging.
//! * The functions in [`build`] make the common [`crate::AgentItem`]s, so a test or a fake
//!   does not spell out every field.
//! * [`text_of`], [`outcomes`] and [`items_of`] read what a stream said.

mod build;
mod check;
mod collect;

pub use build::*;
pub use check::{check_stream, check_stream_turns};
pub use collect::{collect_all, collect_turn, collect_until, items_of, outcomes, text_of};
