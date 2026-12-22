//! How much of the person's subscriptions is used: what each agent said of it, last and best.
//!
//! An agent tells a little with its turns (Claude Code only the counters that turn counted
//! against, Antigravity nothing at all). Some can also be asked, which costs nothing and
//! gives every counter: at the start, when the person looks, after work, and before a job.

use std::sync::Arc;
use std::time::{Duration, Instant};

use pp_protocol::api::providers::{AuthStatus, ProvidersLimits, RateLimits, RateWindow};

use crate::core::Engine;
use crate::util::now_ms;

/// After work an agent is not asked more often than this.
pub const AFTER_WORK: Duration = Duration::from_secs(120);
/// Nor when the person looks.
pub const LOOKED_AT: Duration = Duration::from_secs(60);

const FILE: &str = "limits.json";
const DAY_MIN: u32 = 24 * 60;

/// By agent, with the time it was said.
pub type Limits = std::collections::HashMap<String, (RateLimits, i64)>;

/// What was known when the app last ran. Nothing when it cannot be read.
pub fn kept(data_dir: &std::path::Path) -> Limits {
    std::fs::read(data_dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Limits>(&bytes).ok())
        .unwrap_or_default()
}

/// What is known once an agent said `new`: the windows it did not speak of stay as they were,
/// until they reset.
fn with(known: &RateLimits, new: &RateLimits, now: i64) -> RateLimits {
    let mut windows: Vec<RateWindow> = known
        .windows
        .iter()
        .filter_map(
            |old| match new.windows.iter().find(|w| w.label == old.label) {
                Some(w) => Some(w.clone()),
                None => old
                    .resets_at
                    .is_some_and(|at| at > now)
                    .then(|| old.clone()),
            },
        )
        .collect();
    for w in &new.windows {
        if !windows.iter().any(|k| k.label == w.label) {
            windows.push(w.clone());
        }
    }
    RateLimits {
        provider_id: new.provider_id.clone(),
        windows,
    }
}

/// An agent said how much is used: remembered, kept in the file, and told to the windows.
/// `all`: it was asked and gave every counter it has, not only some.
pub async fn said(engine: &Engine, limits: &RateLimits, all: bool) {
    engine.jobs.limits_said(limits);
    let now = now_ms();
    let (merged, bytes) = {
        let mut known = engine.limits.lock().unwrap_or_else(|p| p.into_inner());
        let merged = match known.get(&limits.provider_id) {
            Some((old, _)) if !all => with(old, limits, now),
            _ => limits.clone(),
        };
        known.insert(limits.provider_id.clone(), (merged.clone(), now));
        (merged, serde_json::to_vec(&*known))
    };
    engine.events.emit::<ProvidersLimits>(&merged);
    let Ok(bytes) = bytes else { return };
    // Written beside and moved over, so a stop mid-write leaves the old file whole. One at a
    // time: two would write to the same file beside it.
    let _one = engine.limits_file.lock().await;
    let (file, part) = (
        engine.data_dir.join(FILE),
        engine.data_dir.join(format!("{FILE}.part")),
    );
    let kept = async {
        tokio::fs::write(&part, bytes).await?;
        tokio::fs::rename(&part, &file).await
    };
    if let Err(e) = kept.await {
        tracing::warn!("what the agents said of the limits was not kept: {e}");
    }
}

/// Ask an agent's own program how much is used, unless it was asked less than `within` ago.
pub async fn ask(engine: &Engine, provider_id: &str, within: Duration) {
    let Some(provider) = engine.providers.get(provider_id) else {
        return;
    };
    if engine.is_stopping() {
        return;
    }
    {
        let mut asked = engine
            .limits_asked
            .lock()
            .unwrap_or_else(|p| p.into_inner());
        if asked.get(provider_id).is_some_and(|t| t.elapsed() < within) {
            return;
        }
        asked.insert(provider_id.to_owned(), Instant::now());
    }
    if let Some(limits) = provider.usage().await {
        said(engine, &limits, true).await;
    }
}

/// [`ask`] without waiting for it.
pub fn ask_soon(engine: &Arc<Engine>, provider_id: &str, within: Duration) {
    let (engine, id) = (engine.clone(), provider_id.to_owned());
    tokio::spawn(async move { ask(&engine, &id, within).await });
}

/// Ask every agent that is here and signed in, without waiting for it.
pub fn ask_all(engine: &Arc<Engine>, within: Duration) {
    for p in engine.providers.cached() {
        if p.installed && p.auth.status != AuthStatus::SignedOut {
            ask_soon(engine, &p.id, within);
        }
    }
}

/// Ask once at the start, as soon as it is known which agents are here.
pub fn watch(engine: &Arc<Engine>) {
    let engine = Arc::downgrade(engine);
    tokio::spawn(async move {
        for _ in 0..60 {
            tokio::time::sleep(Duration::from_secs(1)).await;
            let Some(engine) = engine.upgrade() else {
                return;
            };
            if !engine.providers.cached().is_empty() {
                ask_all(&engine, LOOKED_AT);
                return;
            }
        }
    });
}

/// What a model is called, for [`RateWindow::counts`]: its id and its name, and for an
/// agent's own default the model it says that is ("Opus 5.5 · Best for everyday tasks").
pub fn model_words(engine: &Engine, provider_id: &str, model: Option<&str>) -> String {
    let id = model.unwrap_or("default");
    let found = engine.providers.info(provider_id).and_then(|p| {
        p.models
            .iter()
            .find(|m| m.id == id)
            .or_else(|| {
                (id == "default")
                    .then(|| p.models.iter().find(|m| m.is_default))
                    .flatten()
            })
            .cloned()
    });
    let Some(m) = found else {
        return id.to_owned();
    };
    let which = (m.id == "default")
        .then(|| m.description.as_deref().and_then(|d| d.split('·').next()))
        .flatten()
        .unwrap_or("");
    format!("{} {} {which}", m.id, m.name)
}

/// The windows work on a model counts against, as they are now: one that has reset since it
/// was spoken of is not what it was.
pub fn now_for(engine: &Engine, provider_id: &str, model: Option<&str>) -> Vec<RateWindow> {
    let words = model_words(engine, provider_id, model);
    let limits = engine.limits.lock().unwrap_or_else(|p| p.into_inner());
    let Some((known, _)) = limits.get(provider_id) else {
        return Vec::new();
    };
    let now = now_ms();
    known
        .windows_of(&words)
        .into_iter()
        .filter(|w| w.resets_at.is_none_or(|at| at > now))
        .cloned()
        .collect()
}

/// How far the most used of those is used, when the agent said.
pub fn used(engine: &Engine, provider_id: &str, model: Option<&str>) -> Option<f64> {
    now_for(engine, provider_id, model)
        .iter()
        .filter_map(|w| w.used_percent)
        .reduce(f64::max)
}

/// The long window (a week) of those: what is not used of it by its end is lost. The one of
/// the model's own kind goes before the one of all models.
pub fn long(engine: &Engine, provider_id: &str, model: Option<&str>) -> Option<RateWindow> {
    let windows: Vec<_> = now_for(engine, provider_id, model)
        .into_iter()
        .filter(|w| w.minutes.is_some_and(|m| m >= DAY_MIN))
        .collect();
    windows
        .iter()
        .find(|w| w.group.is_some())
        .or(windows.first())
        .cloned()
}

/// A window's label before the word "limit": "5-hour", "weekly", "weekly Fable".
pub fn spoken(label: &str) -> String {
    let (long, group) = match label.split_once(" (") {
        Some((long, rest)) => (long, Some(rest.trim_end_matches(')'))),
        None => (label, None),
    };
    let long = match long {
        "5 hours" => "5-hour",
        "week" => "weekly",
        other => other,
    };
    match group {
        Some(g) => format!("{long} {g}"),
        None => long.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(label: &str, used: f64, resets_at: Option<i64>) -> RateWindow {
        RateWindow {
            label: label.into(),
            used_percent: Some(used),
            resets_at,
            ..RateWindow::default()
        }
    }

    #[test]
    fn a_counter_a_turn_does_not_speak_of_is_not_lost() {
        let limits = |windows| RateLimits {
            provider_id: "claude".into(),
            windows,
        };
        let known = limits(vec![
            w("5 hours", 60.0, Some(50)),
            w("week", 27.0, Some(900)),
            w("week (Fable)", 43.0, Some(900)),
        ]);
        let got = with(&known, &limits(vec![w("week", 28.0, Some(900))]), 100);
        let short: Vec<_> = got
            .windows
            .iter()
            .map(|w| (w.label.as_str(), w.used_percent.unwrap()))
            .collect();
        // The five hours are over; the week is the new figure, in its old place.
        assert_eq!(short, [("week", 28.0), ("week (Fable)", 43.0)]);
    }

    #[test]
    fn a_limit_has_a_name_people_use() {
        assert_eq!(spoken("5 hours"), "5-hour");
        assert_eq!(spoken("week (Fable)"), "weekly Fable");
        assert_eq!(spoken("day"), "day");
    }
}
