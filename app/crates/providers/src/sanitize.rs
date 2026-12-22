//! A probe result comes from another crate that parses another program's output, so its
//! sizes are not trusted: every string is cut and every list is capped.

use pp_protocol::api::providers::{Hint, ProviderInfo};

const SHORT: usize = 200;
const LONG: usize = 1000;
const MAX_MODELS: usize = 200;
const MAX_EFFORTS: usize = 10;
const MAX_SLASH_COMMANDS: usize = 500;

fn cut(s: &mut String, max: usize) {
    if s.chars().count() > max {
        let end = s.char_indices().nth(max).map_or(s.len(), |(i, _)| i);
        s.truncate(end);
    }
}

fn cut_opt(s: &mut Option<String>, max: usize) {
    if let Some(s) = s {
        cut(s, max);
    }
}

fn cut_hint(h: &mut Option<Hint>) {
    if let Some(h) = h {
        cut(&mut h.text, LONG);
        cut_opt(&mut h.command, LONG);
        cut_opt(&mut h.url, LONG);
    }
}

/// Bound `info` and pin its id to the provider that gave it.
pub fn bound(mut info: ProviderInfo, id: &str) -> ProviderInfo {
    info.id = id.to_owned();
    cut(&mut info.name, SHORT);
    cut_opt(&mut info.version, SHORT);
    cut_opt(&mut info.path, LONG);
    cut_opt(&mut info.problem, LONG);
    cut_opt(&mut info.auth.account, SHORT);
    cut_opt(&mut info.auth.plan, SHORT);
    cut_opt(&mut info.auth.method, SHORT);
    cut_hint(&mut info.install_hint);
    cut_hint(&mut info.sign_in_hint);
    info.models.truncate(MAX_MODELS);
    for m in &mut info.models {
        cut(&mut m.id, SHORT);
        cut(&mut m.name, SHORT);
        cut_opt(&mut m.description, LONG);
        m.efforts.truncate(MAX_EFFORTS);
    }
    info.capabilities
        .slash_commands
        .truncate(MAX_SLASH_COMMANDS);
    for c in &mut info.capabilities.slash_commands {
        cut(&mut c.name, SHORT);
        cut_opt(&mut c.description, LONG);
    }
    info
}
