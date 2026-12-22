//! Token usage and plan limits, from `thread/tokenUsage/updated` and
//! `account/rateLimits/updated` (app-server-protocol `v2/thread_usage.rs`, `v2/account.rs`;
//! shapes from the generated schema `ThreadTokenUsageUpdatedNotification.json` and
//! `AccountRateLimitsUpdatedNotification.json`).

use pp_protocol::api::providers::{RateLimits, RateWindow};
use pp_protocol::Usage;
use serde_json::Value;

/// One `TokenUsageBreakdown`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Breakdown {
    pub input: u64,
    pub cached_input: u64,
    pub output: u64,
    pub total: u64,
}

impl Breakdown {
    pub fn parse(v: &Value) -> Option<Breakdown> {
        let n = |k: &str| v.get(k).and_then(Value::as_u64).unwrap_or(0);
        v.as_object()?;
        Some(Breakdown {
            input: n("inputTokens"),
            cached_input: n("cachedInputTokens"),
            output: n("outputTokens"),
            total: n("totalTokens"),
        })
    }

    pub fn minus(self, other: Breakdown) -> Breakdown {
        Breakdown {
            input: self.input.saturating_sub(other.input),
            cached_input: self.cached_input.saturating_sub(other.cached_input),
            output: self.output.saturating_sub(other.output),
            total: self.total.saturating_sub(other.total),
        }
    }
}

/// What a `thread/tokenUsage/updated` carries: the thread's running total, the last model
/// call, and the context window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TokenUsage {
    pub total: Breakdown,
    pub last: Breakdown,
    pub window: Option<u64>,
}

impl TokenUsage {
    pub fn parse(params: &Value) -> Option<TokenUsage> {
        let u = params.get("tokenUsage")?;
        Some(TokenUsage {
            total: Breakdown::parse(u.get("total")?)?,
            last: u.get("last").and_then(Breakdown::parse).unwrap_or_default(),
            window: u.get("modelContextWindow").and_then(Value::as_u64),
        })
    }

    /// The turn's usage, given the thread's total when the turn began. The context in use is
    /// the size of the last model call (what Codex's own interface shows as context used).
    pub fn for_turn(&self, base: Breakdown) -> Usage {
        let turn = self.total.minus(base);
        Usage {
            input_tokens: Some(turn.input),
            output_tokens: Some(turn.output),
            cached_input_tokens: Some(turn.cached_input),
            context_used: (self.last.total > 0).then_some(self.last.total),
            context_window: self.window,
            cost_usd: None,
        }
    }
}

/// `account/rateLimits/updated` as [`RateLimits`]. `None` when it holds no window.
pub fn rate_limits(params: &Value) -> Option<RateLimits> {
    let snap = params.get("rateLimits")?;
    let limit_name = snap
        .get("limitName")
        .and_then(Value::as_str)
        .filter(|n| !n.is_empty());
    let limit_id = snap
        .get("limitId")
        .and_then(Value::as_str)
        .unwrap_or("codex");
    let mut windows = Vec::new();
    for key in ["primary", "secondary"] {
        let Some(w) = snap.get(key).filter(|w| w.is_object()) else {
            continue;
        };
        let mut label = w
            .get("windowDurationMins")
            .and_then(Value::as_u64)
            .map(window_label)
            .unwrap_or_else(|| {
                if key == "primary" {
                    "Short window".into()
                } else {
                    "Long window".into()
                }
            });
        if let Some(name) = limit_name {
            if limit_id != "codex" {
                label = format!("{label} ({name})");
            }
        }
        let used = w.get("usedPercent").and_then(Value::as_f64);
        windows.push(RateWindow {
            label,
            used_percent: used,
            status: used.filter(|u| *u >= 100.0).map(|_| "rejected".to_owned()),
            resets_at: w.get("resetsAt").and_then(Value::as_i64).map(to_millis),
            minutes: w
                .get("windowDurationMins")
                .and_then(Value::as_u64)
                .and_then(|m| u32::try_from(m).ok()),
            ..RateWindow::default()
        });
    }
    if windows.is_empty() {
        return None;
    }
    Some(RateLimits {
        provider_id: "codex".into(),
        windows,
    })
}

/// "5 hours", "week", ... for a window length in minutes.
pub fn window_label(mins: u64) -> String {
    match mins {
        10080 => "week".into(),
        1440 => "day".into(),
        m if m % 1440 == 0 => format!("{} days", m / 1440),
        60 => "hour".into(),
        m if m % 60 == 0 => format!("{} hours", m / 60),
        m => format!("{m} minutes"),
    }
}

/// `resetsAt` is seconds since 1970 in Codex's own rate-limit code (not stated in the
/// schema); a value already in milliseconds is left alone.
fn to_millis(t: i64) -> i64 {
    if t.abs() < 100_000_000_000 {
        t.saturating_mul(1000)
    } else {
        t
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn turn_usage_is_the_total_minus_where_the_turn_began() {
        let u = TokenUsage::parse(&json!({"threadId": "t", "turnId": "u", "tokenUsage": {
            "total": {"inputTokens": 1500, "cachedInputTokens": 200, "outputTokens": 300, "reasoningOutputTokens": 50, "totalTokens": 1800},
            "last": {"inputTokens": 900, "cachedInputTokens": 200, "outputTokens": 100, "reasoningOutputTokens": 10, "totalTokens": 1000},
            "modelContextWindow": 272000}}))
        .unwrap();
        let usage = u.for_turn(Breakdown {
            input: 500,
            cached_input: 0,
            output: 100,
            total: 600,
        });
        assert_eq!(usage.input_tokens, Some(1000));
        assert_eq!(usage.output_tokens, Some(200));
        assert_eq!(usage.cached_input_tokens, Some(200));
        assert_eq!(usage.context_used, Some(1000));
        assert_eq!(usage.context_window, Some(272000));
        assert_eq!(usage.cost_usd, None);
    }

    #[test]
    fn rate_limit_windows_get_labels_percentages_and_millisecond_resets() {
        let r = rate_limits(&json!({"rateLimits": {
            "limitId": "codex", "limitName": null,
            "primary": {"usedPercent": 42, "windowDurationMins": 300, "resetsAt": 1765400000},
            "secondary": {"usedPercent": 100, "windowDurationMins": 10080, "resetsAt": null},
            "credits": null, "planType": "plus"}}))
        .unwrap();
        assert_eq!(r.provider_id, "codex");
        assert_eq!(r.windows.len(), 2);
        assert_eq!(r.windows[0].label, "5 hours");
        assert_eq!(r.windows[0].used_percent, Some(42.0));
        assert_eq!(r.windows[0].resets_at, Some(1_765_400_000_000));
        assert_eq!(r.windows[0].status, None);
        assert_eq!(r.windows[1].label, "week");
        assert_eq!(r.windows[1].status.as_deref(), Some("rejected"));
        assert_eq!(r.windows[1].resets_at, None);
    }

    #[test]
    fn nothing_to_show_is_none() {
        assert_eq!(rate_limits(&json!({"rateLimits": {"primary": null}})), None);
        assert_eq!(rate_limits(&json!({})), None);
        assert_eq!(TokenUsage::parse(&json!({"tokenUsage": 3})), None);
    }

    #[test]
    fn labels() {
        assert_eq!(window_label(60), "hour");
        assert_eq!(window_label(120), "2 hours");
        assert_eq!(window_label(1440), "day");
        assert_eq!(window_label(43200), "30 days");
        assert_eq!(window_label(45), "45 minutes");
    }
}
