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
                label: window_label(key),
                used_percent: w.get("utilization").and_then(Value::as_f64).map(percent),
                status: w.get("status").and_then(Value::as_str).map(str::to_owned),
                resets_at: w.get("resetsAt").and_then(Value::as_f64).map(millis),
            });
        }
    }
    if windows.is_empty() {
        let key = info.get("rateLimitType").and_then(Value::as_str)?;
        windows.push(RateWindow {
            label: window_label(key),
            used_percent: info.get("utilization").and_then(Value::as_f64).map(percent),
            status: info
                .get("status")
                .and_then(Value::as_str)
                .map(str::to_owned),
            resets_at: info.get("resetsAt").and_then(Value::as_f64).map(millis),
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

fn window_label(key: &str) -> String {
    match key {
        "five_hour" => "5 hours".into(),
        "seven_day" => "week".into(),
        "seven_day_opus" => "week (Opus)".into(),
        "seven_day_sonnet" => "week (Sonnet)".into(),
        "overage" => "extra usage".into(),
        other => other.replace('_', " "),
    }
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
