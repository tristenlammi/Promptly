//! How much of the person's plan is used, for the agent that can say so: Antigravity CLI's
//! own `agy usage`. ACP has no message for it.

use std::path::Path;
use std::time::Duration;

use pp_protocol::api::providers::{RateLimits, RateWindow};
use pp_provider::process::{run_capture_with, SpawnOptions};
use serde_json::Value;

use crate::agents::AcpAgent;

/// Measured at 4 s.
const LIMIT: Duration = Duration::from_secs(20);

/// Ask the agent's own program. No turn is run and nothing is spent.
pub(crate) async fn usage(agent: &AcpAgent, program: &Path) -> Option<RateLimits> {
    let args = agent.usage_args?;
    let opts = SpawnOptions::new(program)
        .args(args.iter().map(|a| (*a).to_owned()))
        .cwd(std::env::temp_dir());
    let out = run_capture_with(opts, LIMIT).await.ok()?;
    let answer: Value = serde_json::from_str(out.stdout.trim()).ok()?;
    parse(agent.id, &answer)
}

/// Read `agy usage --output-format json` (recorded from 1.5.30, see the test): groups of
/// models that share limits, each with its windows and the fraction that **remains**.
fn parse(provider_id: &str, answer: &Value) -> Option<RateLimits> {
    let groups = answer
        .pointer("/command/data/groups")
        .and_then(Value::as_array)?;
    let mut windows = Vec::new();
    for group in groups.iter().take(5) {
        let name = group.get("name").and_then(Value::as_str).unwrap_or("");
        // "Gemini Models", "Claude and GPT models".
        let short = match name.to_lowercase().strip_suffix(" models") {
            Some(rest) => name[..rest.len()].to_owned(),
            None => name.to_owned(),
        };
        // "Models within this group: Gemini Neon, Gemini Carbon, Orchestrator (Neon)".
        let models: Vec<String> = group
            .get("description")
            .and_then(Value::as_str)
            .and_then(|d| d.split_once("group:"))
            .map(|(_, list)| {
                list.split(',')
                    .map(|m| m.trim().trim_end_matches('.').to_owned())
                    .filter(|m| !m.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let mut of_group = Vec::new();
        for b in group
            .get("buckets")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .take(5)
        {
            let (long, minutes) = match b.get("window").and_then(Value::as_str) {
                Some("weekly") => ("week".to_owned(), Some(7 * 24 * 60)),
                Some("5h") => ("5 hours".to_owned(), Some(5 * 60)),
                Some(other) => (other.to_owned(), None),
                None => continue,
            };
            let Some(left) = b.get("remaining_fraction").and_then(Value::as_f64) else {
                continue;
            };
            of_group.push(RateWindow {
                label: if short.is_empty() {
                    long
                } else {
                    format!("{long} ({short})")
                },
                used_percent: Some(((1.0 - left) * 1000.0).round().clamp(0.0, 1000.0) / 10.0),
                status: (left <= 0.0).then(|| "rejected".to_owned()),
                resets_at: b
                    .get("reset_time")
                    .and_then(Value::as_str)
                    .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
                    .map(|t| t.timestamp_millis()),
                minutes,
                // Without the names of its models nobody could tell which count.
                group: (!models.is_empty() && !short.is_empty()).then(|| short.clone()),
                models: models.clone(),
            });
        }
        // The shortest first, as everywhere.
        of_group.sort_by_key(|w: &RateWindow| w.minutes);
        windows.extend(of_group);
    }
    (!windows.is_empty()).then(|| RateLimits {
        provider_id: provider_id.to_owned(),
        windows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// `agy usage --output-format json`, Antigravity CLI 1.5.30, 2026-12-22, cut to what is
    /// read, with some of the second group used.
    #[test]
    fn what_is_left_is_read_as_what_is_used_group_by_group() {
        let answer = json!({"status": "SUCCESS", "command": {"name": "usage", "data": {"groups": [
            {"name": "Gemini Models",
             "description": "Models within this group: Gemini Neon, Gemini Carbon, Orchestrator (Neon)",
             "buckets": [
                {"id": "gemini-weekly", "window": "weekly", "remaining_fraction": 0.9982021450996399, "reset_time": "2026-12-27T00:19:36Z"},
                {"id": "gemini-5h", "window": "5h", "remaining_fraction": 1, "reset_time": "2026-12-22T15:47:45Z"}]},
            {"name": "Claude and GPT models",
             "description": "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
             "buckets": [
                {"id": "3p-weekly", "window": "weekly", "remaining_fraction": 0},
                {"id": "3p-5h", "window": "5h"}]}]}}});
        let r = parse("antigravity", &answer).unwrap();
        let short: Vec<_> = r
            .windows
            .iter()
            .map(|w| (w.label.as_str(), w.used_percent, w.resets_at.is_some()))
            .collect();
        assert_eq!(
            short,
            [
                ("5 hours (Gemini)", Some(0.0), true),
                ("week (Gemini)", Some(0.2), true),
                ("week (Claude and GPT)", Some(100.0), false),
            ]
        );
        assert_eq!(r.windows[2].status.as_deref(), Some("rejected"));
        let labels = |m: &str| r.windows_of(m).len();
        assert_eq!(labels("gemini-4-neon-high Gemini Neon (High)"), 2);
        assert_eq!(labels("claude-opus-5-5-low Claude Opus 5.5 (Low)"), 1);
        // One it does not name: all of them, to be on the safe side.
        assert_eq!(labels("something new"), 3);

        assert!(parse("antigravity", &json!({"status": "ERROR"})).is_none());
    }
}
