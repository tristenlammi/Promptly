//! Usage from a `result` line, and plan limits from a `rate_limit_event`.

use pp_protocol::api::providers::{RateLimits, RateWindow};
use pp_protocol::Usage;
use serde_json::Value;

fn u(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// Tokens in the context after one model reply: everything it read plus what it wrote.
pub fn context_of(usage: &Value) -> Option<u64> {
    if !usage.is_object() {
        return None;
    }
    let total = u(usage, "input_tokens")
        + u(usage, "cache_creation_input_tokens")
        + u(usage, "cache_read_input_tokens")
        + u(usage, "output_tokens");
    (total > 0).then_some(total)
}

/// The usage of one turn from its `result`.
///
/// * Tokens: `usage` of the result is this turn's (main loop). `input_tokens` here counts
///   everything read, cached or not; `cached_input_tokens` is the part read from the cache.
/// * Cost: Claude Code's estimate. `total_cost_usd` adds up over the life of the program, so
///   the turn's cost is the sum of `model_usage_since_last_result[*].costUSD` when given,
///   else the growth of the total since the last result (`last_total`).
/// * Context window: `modelUsage[model].contextWindow` for the model in use (else the largest).
pub fn usage_of(
    result: &Value,
    model: Option<&str>,
    context_used: Option<u64>,
    last_total: Option<f64>,
) -> Usage {
    let usage = result.get("usage").cloned().unwrap_or(Value::Null);
    let cache_read = u(&usage, "cache_read_input_tokens");
    let input = u(&usage, "input_tokens") + u(&usage, "cache_creation_input_tokens") + cache_read;
    let total = result.get("total_cost_usd").and_then(Value::as_f64);
    let since = result
        .get("model_usage_since_last_result")
        .and_then(Value::as_object)
        .map(|m| {
            m.values()
                .filter_map(|v| v.get("costUSD").and_then(Value::as_f64))
                .sum::<f64>()
        });
    let growth = match (total, last_total) {
        (Some(t), Some(l)) if t >= l => Some(t - l),
        (t, _) => t,
    };
    let cost = since.or(growth);
    let model_usage = result.get("modelUsage").and_then(Value::as_object);
    let window = model_usage.and_then(|m| {
        model
            .and_then(|name| m.get(name))
            .and_then(|v| v.get("contextWindow"))
            .and_then(Value::as_u64)
            .or_else(|| {
                m.values()
                    .filter_map(|v| v.get("contextWindow").and_then(Value::as_u64))
                    .max()
            })
    });
    Usage {
        input_tokens: (usage.is_object()).then_some(input),
        output_tokens: usage.get("output_tokens").and_then(Value::as_u64),
        cached_input_tokens: (usage.is_object()).then_some(cache_read),
        context_used,
        context_window: window,
        cost_usd: cost,
    }
}

/// The program's running cost total, to work out the next turn's share.
pub fn cost_total(result: &Value) -> Option<f64> {
    result.get("total_cost_usd").and_then(Value::as_f64)
}

/// The windows of a `rate_limit_event`.
///
/// Recorded from Claude Code 2.1.332 (Max plan):
/// `{"status":"allowed","resetsAt":1797055200,"rateLimitType":"seven_day",...,
///   "unifiedWindows":{"seven_day":{"utilization":0.22,"resetsAt":1797055200,"status":"allowed"}}}`.
/// `utilization` is read as a fraction (0.22 = 22 %); a value above 1.5 is taken to be a
/// percentage already. `resetsAt` above 10^11 is milliseconds, else seconds.
pub fn rate_limits_of(event: &Value) -> Option<RateLimits> {
    let info = event.get("rate_limit_info")?;
    let mut windows = Vec::new();
    if let Some(unified) = info.get("unifiedWindows").and_then(Value::as_object) {
        for (key, w) in unified.iter().take(10) {
            windows.push(RateWindow {
                used_percent: w.get("utilization").and_then(Value::as_f64).map(percent),
                status: w.get("status").and_then(Value::as_str).map(str::to_owned),
                resets_at: w.get("resetsAt").and_then(Value::as_f64).map(millis),
                ..window(key)
            });
        }
    }
    if windows.is_empty() {
        let key = info.get("rateLimitType").and_then(Value::as_str)?;
        windows.push(RateWindow {
            used_percent: info.get("utilization").and_then(Value::as_f64).map(percent),
            status: info
                .get("status")
                .and_then(Value::as_str)
                .map(str::to_owned),
            resets_at: info.get("resetsAt").and_then(Value::as_f64).map(millis),
            ..window(key)
        });
    }
    Some(RateLimits {
        provider_id: "claude".into(),
        windows,
    })
}

fn percent(x: f64) -> f64 {
    let p = if x > 1.5 { x } else { x * 100.0 };
    (p * 10.0).round() / 10.0
}

fn millis(x: f64) -> i64 {
    if x > 1e11 {
        x as i64
    } else {
        (x * 1000.0) as i64
    }
}

/// A window by Claude Code's word for it, without its figures.
fn window(key: &str) -> RateWindow {
    match key {
        "five_hour" => span(FIVE_HOURS, None),
        "seven_day" => span(WEEK, None),
        "seven_day_opus" => span(WEEK, Some("Opus")),
        "seven_day_sonnet" => span(WEEK, Some("Sonnet")),
        // What Claude Code itself calls the "Fable limit".
        "seven_day_overage_included" => span(WEEK, Some("Fable")),
        "overage" => RateWindow {
            label: "extra usage".into(),
            ..RateWindow::default()
        },
        other => RateWindow {
            label: other.replace('_', " "),
            ..RateWindow::default()
        },
    }
}

const FIVE_HOURS: u32 = 5 * 60;
const WEEK: u32 = 7 * 24 * 60;

/// A window of a known length, for every model or only for one kind.
fn span(minutes: u32, group: Option<&str>) -> RateWindow {
    let long = if minutes == WEEK { "week" } else { "5 hours" };
    RateWindow {
        label: match group {
            Some(g) => format!("{long} ({g})"),
            None => long.into(),
        },
        minutes: Some(minutes),
        group: group.map(str::to_owned),
        models: group.map(|g| vec![g.to_owned()]).unwrap_or_default(),
        ..RateWindow::default()
    }
}

/// The windows in Claude Code's answer to `get_usage`.
///
/// Recorded from 2.1.332 (Max plan, see the test): `rate_limits.limits` lists each counter
/// with its `group` ("weekly", "session"), a percentage, the time it resets, and for one that
/// only counts some models, their name in `scope`. The same figures by name (`seven_day`,
/// `five_hour`) are read when that list is missing. `None` when it gave no counter: signed
/// out, or an account that has none.
pub fn limits_of_usage(answer: &Value) -> Option<RateLimits> {
    let given = answer.get("rate_limits")?;
    let at = |v: &Value| {
        v.get("resets_at")
            .and_then(Value::as_str)
            .and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok())
            .map(|t| t.timestamp_millis())
    };
    let used = |v: &Value, precise: &str, plain: &str| {
        v.get(precise)
            .or_else(|| v.get(plain))
            .and_then(Value::as_f64)
    };
    let mut windows: Vec<RateWindow> = Vec::new();
    for l in given
        .get("limits")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .take(10)
    {
        let minutes = match l.get("group").and_then(Value::as_str) {
            Some("weekly") => WEEK,
            Some("session") => FIVE_HOURS,
            _ => continue,
        };
        let group = l
            .pointer("/scope/model/display_name")
            .and_then(Value::as_str);
        // Counted by something else than a model (where it was used): not the app's to judge.
        if group.is_none() && l.get("scope").is_some_and(|s| !s.is_null()) {
            continue;
        }
        let w = RateWindow {
            used_percent: used(l, "percent_precise", "percent"),
            resets_at: at(l),
            ..span(minutes, group)
        };
        if w.used_percent.is_some() && !windows.iter().any(|k| k.label == w.label) {
            windows.push(w);
        }
    }
    if windows.is_empty() {
        for key in [
            "five_hour",
            "seven_day",
            "seven_day_opus",
            "seven_day_sonnet",
        ] {
            let Some(w) = given.get(key).filter(|w| w.is_object()) else {
                continue;
            };
            windows.push(RateWindow {
                used_percent: used(w, "utilization_precise", "utilization"),
                resets_at: at(w),
                ..window(key)
            });
        }
    }
    // The shortest first, as everywhere.
    windows.sort_by_key(|w| w.minutes);
    (!windows.is_empty()).then(|| RateLimits {
        provider_id: "claude".into(),
        windows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_turn_cost_is_its_own_not_the_running_total() {
        // The second result of a recorded two-turn session.
        let r = json!({"total_cost_usd": 0.00484351,
            "usage": {"input_tokens": 2, "cache_creation_input_tokens": 8246,
                      "cache_read_input_tokens": 34596, "output_tokens": 4},
            "modelUsage": {"claude-haiku-5-5": {"contextWindow": 1000000, "costUSD": 0.00484351}},
            "model_usage_since_last_result": {"claude-haiku-5-5": {"costUSD": 0.00199736}}});
        let u = usage_of(&r, Some("claude-haiku-5-5"), Some(42848), Some(0.00284615));
        assert_eq!(u.input_tokens, Some(2 + 8246 + 34596));
        assert_eq!(u.cached_input_tokens, Some(34596));
        assert_eq!(u.output_tokens, Some(4));
        assert_eq!(u.context_window, Some(1_000_000));
        assert!((u.cost_usd.unwrap() - 0.00199736).abs() < 1e-9);

        let mut r2 = r.clone();
        r2.as_object_mut()
            .unwrap()
            .remove("model_usage_since_last_result");
        let u = usage_of(&r2, None, None, Some(0.00284615));
        assert!((u.cost_usd.unwrap() - 0.00199736).abs() < 1e-6);
    }

    /// Claude Code 2.1.332 on a Max plan, 2026-12-22, cut to what is read.
    #[test]
    fn the_answer_to_get_usage_has_the_counter_of_all_models_and_that_of_one() {
        let answer = json!({"subscription_type": "max", "rate_limits_available": true,
        "rate_limits": {
            "five_hour": null,
            "seven_day": {"utilization": 27, "utilization_precise": 26.8, "resets_at": "2026-12-26T06:00:00+00:00"},
            "limits": [
                {"kind": "weekly_all", "group": "weekly", "percent": 27, "percent_precise": 26.8,
                 "resets_at": "2026-12-26T06:00:00+00:00", "scope": null},
                {"kind": "weekly_scoped", "group": "weekly", "percent": 43, "percent_precise": 42.5,
                 "resets_at": "2026-12-26T06:00:00+00:00",
                 "scope": {"model": {"id": null, "display_name": "Fable"}, "surface": null}},
                {"kind": "weekly_scoped", "group": "weekly", "percent": 5,
                 "resets_at": "2026-12-26T06:00:00+00:00", "scope": {"model": null, "surface": "x"}},
                {"kind": "session", "group": "session", "percent": 12, "resets_at": null, "scope": null}
            ]}});
        let r = limits_of_usage(&answer).unwrap();
        let short: Vec<_> = r
            .windows
            .iter()
            .map(|w| (w.label.as_str(), w.used_percent))
            .collect();
        assert_eq!(
            short,
            [
                ("5 hours", Some(12.0)),
                ("week", Some(26.8)),
                ("week (Fable)", Some(42.5))
            ]
        );
        assert_eq!(r.windows[1].resets_at, Some(1_798_264_800_000));
        // Work on Fable counts against both; work on another model only against the first.
        let labels = |m: &str| {
            r.windows_of(m)
                .iter()
                .map(|w| w.label.clone())
                .collect::<Vec<_>>()
        };
        assert_eq!(
            labels("claude-fable-5-2 Fable 5.2"),
            ["5 hours", "week", "week (Fable)"]
        );
        assert_eq!(labels("sonnet Sonnet 5.5"), ["5 hours", "week"]);

        // An older answer, without the list.
        let mut old = answer.clone();
        old["rate_limits"].as_object_mut().unwrap().remove("limits");
        assert_eq!(
            limits_of_usage(&old).unwrap().windows[0].used_percent,
            Some(26.8)
        );
        assert!(limits_of_usage(&json!({"rate_limits": null})).is_none());
        assert!(limits_of_usage(&json!({"rate_limits": {"limits": []}})).is_none());
    }

    #[test]
    fn rate_limits_have_percentages_when_claude_code_gives_them() {
        let e = json!({"type": "rate_limit_event", "rate_limit_info": {"status": "allowed",
            "resetsAt": 1797055200, "rateLimitType": "seven_day",
            "unifiedWindows": {"seven_day": {"utilization": 0.22, "resetsAt": 1797055200, "status": "allowed"}}}});
        let r = rate_limits_of(&e).unwrap();
        assert_eq!(r.windows.len(), 1);
        assert_eq!(r.windows[0].label, "week");
        assert_eq!(r.windows[0].used_percent, Some(22.0));
        assert_eq!(r.windows[0].status.as_deref(), Some("allowed"));
        assert_eq!(r.windows[0].resets_at, Some(1_797_055_200_000));

        let old = json!({"rate_limit_info": {"status": "allowed_warning", "resetsAt": 1790578200000u64,
            "rateLimitType": "five_hour"}});
        let r = rate_limits_of(&old).unwrap();
        assert_eq!(r.windows[0].label, "5 hours");
        assert_eq!(r.windows[0].used_percent, None);
        assert_eq!(r.windows[0].resets_at, Some(1_790_578_200_000));
    }
}
