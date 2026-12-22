//! The app's settings (mode, access, model, effort) and approval decisions, against what one
//! ACP session offers. Pure functions: what to ask the agent to change, and which of its
//! permission options answers a decision.
//!
//! The specification has two ways for an agent to offer modes: the newer session config
//! options (`configOptions`, a `select` with `category: "mode"`, changed with
//! `session/set_config_option`) and the older session modes (`modes`, changed with
//! `session/set_mode`). Config options win when both are there, as the specification asks.
//! Models come only from a config option with `category: "model"`; as a fallback the
//! older unstable `models` field with `session/set_model` (not in the current specification,
//! still sent by Gemini CLI) is used. Effort is a config option with
//! `category: "thought_level"`.

use pp_protocol::api::providers::ModelInfo;
use pp_protocol::timeline::ApprovalDecision;
use pp_protocol::{Access, Effort, Mode};
use serde_json::{json, Value};

use crate::agents::ModeTable;
use crate::wire::{
    ConfigOption, LegacyModels, PermissionKind, PermissionOption, SessionModeState, SessionSetup,
};

/// What one session offers to be set, as last reported by the agent.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SessionOptions {
    pub config: Vec<ConfigOption>,
    pub modes: Option<SessionModeState>,
    pub models: Option<LegacyModels>,
}

impl SessionOptions {
    /// Take what a `session/new`, `session/load` or `session/resume` answer reported.
    pub fn apply_setup(&mut self, setup: &SessionSetup) {
        if let Some(config) = &setup.config_options {
            self.config = config.clone();
        }
        if setup.modes.is_some() {
            self.modes = setup.modes.clone();
        }
        if setup.models.is_some() {
            self.models = setup.models.clone();
        }
    }

    fn select(&self, category: &str) -> Option<&ConfigOption> {
        self.config
            .iter()
            .find(|o| o.is_select() && o.category_is(category))
    }

    /// The mode ids the agent offers.
    pub fn mode_ids(&self) -> Vec<String> {
        if let Some(o) = self.select("mode") {
            return o.values().into_iter().map(|v| v.value).collect();
        }
        self.modes
            .as_ref()
            .map(|m| m.available_modes.iter().map(|m| m.id.clone()).collect())
            .unwrap_or_default()
    }

    pub fn current_mode(&self) -> Option<String> {
        if let Some(o) = self.select("mode") {
            return o.current().map(str::to_owned);
        }
        self.modes
            .as_ref()
            .map(|m| m.current_mode_id.clone())
            .filter(|m| !m.is_empty())
    }

    /// A mode's display name, or its id.
    pub fn mode_name(&self, id: &str) -> String {
        if let Some(o) = self.select("mode") {
            if let Some(v) = o.values().into_iter().find(|v| v.value == id) {
                if !v.name.is_empty() {
                    return v.name;
                }
            }
        }
        if let Some(m) = &self.modes {
            if let Some(m) = m.available_modes.iter().find(|m| m.id == id) {
                if !m.name.is_empty() {
                    return m.name.clone();
                }
            }
        }
        id.to_owned()
    }

    /// Set the current mode as the agent reported it (`current_mode_update`).
    pub fn set_current_mode(&mut self, id: &str) {
        if let Some(m) = &mut self.modes {
            m.current_mode_id = id.to_owned();
        }
        if let Some(o) = self
            .config
            .iter_mut()
            .find(|o| o.is_select() && o.category_is("mode"))
        {
            o.current_value = Value::String(id.to_owned());
        }
    }

    pub fn current_model(&self) -> Option<String> {
        if let Some(o) = self.select("model") {
            return o.current().map(str::to_owned);
        }
        self.models
            .as_ref()
            .and_then(|m| m.current_model_id.clone())
            .filter(|m| !m.is_empty())
    }

    /// The models this session offers, with the thinking levels of the current one.
    pub fn models(&self, images: bool) -> Vec<ModelInfo> {
        let (efforts, default_effort) = match self.select("thought_level") {
            Some(o) => (
                o.values()
                    .iter()
                    .filter_map(|v| effort_of(&v.value).or_else(|| effort_of(&v.name)))
                    .collect::<Vec<_>>(),
                o.current().and_then(effort_of),
            ),
            None => (Vec::new(), None),
        };
        if let Some(o) = self.select("model") {
            let current = o.current().unwrap_or("");
            return o
                .values()
                .into_iter()
                .map(|v| ModelInfo {
                    is_default: v.value == current,
                    name: if v.name.is_empty() {
                        v.value.clone()
                    } else {
                        v.name
                    },
                    id: v.value,
                    description: v.description,
                    efforts: efforts.clone(),
                    default_effort,
                    images,
                })
                .collect();
        }
        let Some(m) = &self.models else {
            return Vec::new();
        };
        let current = m.current_model_id.clone().unwrap_or_default();
        m.available_models
            .iter()
            .filter(|x| !x.model_id.is_empty())
            .map(|x| ModelInfo {
                id: x.model_id.clone(),
                name: if x.name.is_empty() {
                    x.model_id.clone()
                } else {
                    x.name.clone()
                },
                description: x.description.clone(),
                is_default: x.model_id == current,
                efforts: efforts.clone(),
                default_effort,
                images,
            })
            .collect()
    }

    /// Take a complete config option list the agent reported (`config_option_update`, or the
    /// answer to `session/set_config_option`).
    pub fn replace_config(&mut self, config: Vec<ConfigOption>) {
        self.config = config;
    }
}

/// One change to ask the agent for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    ConfigOption {
        config_id: String,
        value: String,
    },
    /// `session/set_mode` (older session modes).
    SetMode {
        mode_id: String,
    },
    /// `session/set_model` (older unstable session models; not in the current specification).
    SetModel {
        model_id: String,
    },
}

impl Change {
    /// The method and parameters for this change in session `session_id`.
    pub fn request(&self, session_id: &str) -> (&'static str, Value) {
        match self {
            Change::ConfigOption { config_id, value } => (
                "session/set_config_option",
                json!({ "sessionId": session_id, "configId": config_id, "value": value }),
            ),
            Change::SetMode { mode_id } => (
                "session/set_mode",
                json!({ "sessionId": session_id, "modeId": mode_id }),
            ),
            Change::SetModel { model_id } => (
                "session/set_model",
                json!({ "sessionId": session_id, "modelId": model_id }),
            ),
        }
    }
}

/// A setting the agent has no mode for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Missing {
    Plan,
    Access(Access),
}

impl Missing {
    /// The sentence for a notice.
    pub fn sentence(&self, agent: &str) -> String {
        match self {
            Missing::Plan => format!(
                "{agent} doesn't offer a plan mode, so this message runs in its usual mode."
            ),
            Missing::Access(access) => {
                let what = match access {
                    Access::Supervised => "asking before every edit and command",
                    Access::AutoEdit => "editing files without asking",
                    Access::FullAccess => "full access without asking",
                };
                format!(
                    "{agent} doesn't offer a mode for {what}, so it follows its own permission settings."
                )
            }
        }
    }
}

/// Which mode to be in for `mode` and `access`, and which settings have no mode.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ModeChoice {
    /// The agent's mode id to switch to, when it is not the current one.
    pub target: Option<String>,
    pub missing: Vec<Missing>,
}

fn find(available: &[String], wanted: &[&str]) -> Option<String> {
    wanted.iter().find_map(|w| {
        available
            .iter()
            .find(|a| a.eq_ignore_ascii_case(w))
            .cloned()
    })
}

/// Decide the mode for this turn. Plan mode wins when the agent has one; otherwise the
/// access level picks the mode; when nothing matches, a plan mode we are in is left for the
/// table's `build` mode, and the setting is reported missing.
pub fn choose_mode(
    table: &ModeTable,
    opts: &SessionOptions,
    mode: Mode,
    access: Access,
) -> ModeChoice {
    let available = opts.mode_ids();
    let current = opts.current_mode();
    let mut missing = Vec::new();
    let mut target = None;
    if mode == Mode::Plan {
        target = find(&available, table.plan);
        if target.is_none() {
            missing.push(Missing::Plan);
        }
    }
    if target.is_none() {
        target = find(&available, table.for_access(access));
        if target.is_none() {
            missing.push(Missing::Access(access));
            let in_plan = current
                .as_deref()
                .map(|c| table.plan.iter().any(|p| p.eq_ignore_ascii_case(c)))
                .unwrap_or(false);
            if in_plan && mode == Mode::Build {
                target = find(&available, table.for_mode(Mode::Build));
            }
        }
    }
    if target.is_some() && target == current {
        target = None;
    }
    ModeChoice { target, missing }
}

/// How to switch to mode `id`.
pub fn mode_change(opts: &SessionOptions, id: &str) -> Option<Change> {
    if let Some(o) = opts.select("mode") {
        return o
            .values()
            .iter()
            .any(|v| v.value == id)
            .then(|| Change::ConfigOption {
                config_id: o.id.clone(),
                value: id.to_owned(),
            });
    }
    opts.modes
        .as_ref()
        .filter(|m| m.available_modes.iter().any(|m| m.id == id))
        .map(|_| Change::SetMode {
            mode_id: id.to_owned(),
        })
}

/// How to switch to `model`, if this session offers it and it is not already chosen.
pub fn model_change(opts: &SessionOptions, model: &str) -> Option<Change> {
    if opts.current_model().as_deref() == Some(model) {
        return None;
    }
    if let Some(o) = opts.select("model") {
        return o
            .values()
            .iter()
            .any(|v| v.value == model)
            .then(|| Change::ConfigOption {
                config_id: o.id.clone(),
                value: model.to_owned(),
            });
    }
    opts.models
        .as_ref()
        .filter(|m| m.available_models.iter().any(|x| x.model_id == model))
        .map(|_| Change::SetModel {
            model_id: model.to_owned(),
        })
}

/// How to switch to `effort`, if this session has a thinking-level option with that level.
pub fn effort_change(opts: &SessionOptions, effort: Effort) -> Option<Change> {
    let o = opts.select("thought_level")?;
    if o.current().and_then(effort_of) == Some(effort) {
        return None;
    }
    o.values()
        .into_iter()
        .find(|v| effort_of(&v.value) == Some(effort) || effort_of(&v.name) == Some(effort))
        .map(|v| Change::ConfigOption {
            config_id: o.id.clone(),
            value: v.value,
        })
}

/// The app's thinking level for an agent's value or name, by its usual words.
pub fn effort_of(s: &str) -> Option<Effort> {
    let s = s.trim().to_ascii_lowercase().replace(['-', '_', ' '], "");
    Some(match s.as_str() {
        "minimal" | "min" => Effort::Minimal,
        "low" => Effort::Low,
        "medium" | "med" => Effort::Medium,
        "high" => Effort::High,
        "xhigh" | "extrahigh" | "veryhigh" => Effort::XHigh,
        "max" | "maximum" => Effort::Max,
        _ => return None,
    })
}

/// How to answer a permission request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PermissionAnswer {
    Selected(String),
    /// No option fits (only used for a denial when the agent offered no way to reject).
    Cancelled,
}

/// Which of the agent's options answers `decision`, by the options' `kind`:
/// `Approve` → `allow_once` (else `allow_always`); `ApproveForThread` → `allow_always` (else
/// `allow_once`); `Deny` → `reject_once` (else `reject_always`, else the `cancelled`
/// outcome, which an agent must not take as approval).
pub fn choose_option(
    options: &[PermissionOption],
    decision: &ApprovalDecision,
) -> PermissionAnswer {
    let first = |kinds: &[PermissionKind]| {
        kinds.iter().find_map(|k| {
            options
                .iter()
                .find(|o| o.kind == *k)
                .map(|o| o.option_id.clone())
        })
    };
    let chosen = match decision {
        ApprovalDecision::Approve | ApprovalDecision::ApproveForTeam => {
            first(&[PermissionKind::AllowOnce, PermissionKind::AllowAlways])
        }
        ApprovalDecision::ApproveForThread => {
            first(&[PermissionKind::AllowAlways, PermissionKind::AllowOnce])
        }
        ApprovalDecision::Deny { .. } => {
            first(&[PermissionKind::RejectOnce, PermissionKind::RejectAlways])
        }
    };
    match chosen {
        Some(id) => PermissionAnswer::Selected(id),
        None => PermissionAnswer::Cancelled,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::wire::{SessionMode, SessionModeState};

    fn legacy_modes(ids: &[&str], current: &str) -> SessionOptions {
        SessionOptions {
            modes: Some(SessionModeState {
                current_mode_id: current.into(),
                available_modes: ids
                    .iter()
                    .map(|i| SessionMode {
                        id: (*i).into(),
                        name: i.to_uppercase(),
                        description: None,
                    })
                    .collect(),
            }),
            ..Default::default()
        }
    }

    fn config(v: Value) -> SessionOptions {
        let mut o = SessionOptions::default();
        o.apply_setup(&serde_json::from_value(v).unwrap());
        o
    }

    fn opt(id: &str, kind: PermissionKind) -> PermissionOption {
        PermissionOption {
            option_id: id.into(),
            name: id.into(),
            kind,
        }
    }

    #[test]
    fn gemini_like_modes_follow_access_and_plan() {
        let t = ModeTable::WELL_KNOWN;
        let o = legacy_modes(&["default", "autoEdit", "yolo", "plan"], "default");
        assert_eq!(
            choose_mode(&t, &o, Mode::Build, Access::AutoEdit),
            ModeChoice {
                target: Some("autoEdit".into()),
                missing: vec![]
            }
        );
        assert_eq!(
            choose_mode(&t, &o, Mode::Build, Access::Supervised),
            ModeChoice {
                target: None,
                missing: vec![]
            },
            "already in default"
        );
        assert_eq!(
            choose_mode(&t, &o, Mode::Build, Access::FullAccess)
                .target
                .as_deref(),
            Some("yolo")
        );
        assert_eq!(
            choose_mode(&t, &o, Mode::Plan, Access::FullAccess)
                .target
                .as_deref(),
            Some("plan")
        );
        assert_eq!(
            mode_change(&o, "yolo"),
            Some(Change::SetMode {
                mode_id: "yolo".into()
            })
        );
    }

    #[test]
    fn opencode_like_modes_report_missing_access_and_leave_plan() {
        let t = crate::known_agents()
            .into_iter()
            .find(|a| a.id == "opencode")
            .unwrap()
            .modes;
        let o = config(json!({"configOptions": [{
            "id": "mode", "name": "Mode", "category": "mode", "type": "select",
            "currentValue": "plan",
            "options": [{"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"}]
        }]}));
        let c = choose_mode(&t, &o, Mode::Build, Access::FullAccess);
        assert_eq!(c.target.as_deref(), Some("build"));
        assert_eq!(c.missing, vec![Missing::Access(Access::FullAccess)]);
        assert_eq!(
            mode_change(&o, "build"),
            Some(Change::ConfigOption {
                config_id: "mode".into(),
                value: "build".into()
            })
        );
        let c = choose_mode(&t, &o, Mode::Plan, Access::FullAccess);
        assert_eq!(
            c,
            ModeChoice {
                target: None,
                missing: vec![]
            }
        );
    }

    #[test]
    fn an_agent_without_modes_reports_each_setting_missing() {
        let o = SessionOptions::default();
        let c = choose_mode(&ModeTable::WELL_KNOWN, &o, Mode::Plan, Access::Supervised);
        assert_eq!(c.target, None);
        assert_eq!(
            c.missing,
            vec![Missing::Plan, Missing::Access(Access::Supervised)]
        );
        assert!(Missing::Plan.sentence("Copilot").contains("plan mode"));
        assert_eq!(mode_change(&o, "plan"), None);
    }

    #[test]
    fn mode_ids_match_without_regard_to_case() {
        let o = legacy_modes(&["Default", "AcceptEdits"], "Default");
        assert_eq!(
            choose_mode(&ModeTable::WELL_KNOWN, &o, Mode::Build, Access::AutoEdit)
                .target
                .as_deref(),
            Some("AcceptEdits")
        );
    }

    #[test]
    fn models_and_efforts_come_from_config_options() {
        let o = config(json!({"configOptions": [
            {"id": "model", "name": "Model", "category": "model", "type": "select",
             "currentValue": "p/fast",
             "options": [{"value": "p/fast", "name": "Fast"}, {"value": "p/smart", "name": "Smart", "description": "Thinks"}]},
            {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select",
             "currentValue": "medium",
             "options": [{"value": "low", "name": "Low"}, {"value": "medium", "name": "Medium"}, {"value": "x-high", "name": "Extra high"}]}
        ]}));
        let models = o.models(true);
        assert_eq!(models.len(), 2);
        assert!(models[0].is_default);
        assert_eq!(models[1].description.as_deref(), Some("Thinks"));
        assert_eq!(
            models[0].efforts,
            vec![Effort::Low, Effort::Medium, Effort::XHigh]
        );
        assert_eq!(models[0].default_effort, Some(Effort::Medium));
        assert_eq!(
            model_change(&o, "p/smart"),
            Some(Change::ConfigOption {
                config_id: "model".into(),
                value: "p/smart".into()
            })
        );
        assert_eq!(model_change(&o, "p/fast"), None, "already chosen");
        assert_eq!(model_change(&o, "other/model"), None, "not offered");
        assert_eq!(
            effort_change(&o, Effort::XHigh),
            Some(Change::ConfigOption {
                config_id: "effort".into(),
                value: "x-high".into()
            })
        );
        assert_eq!(effort_change(&o, Effort::Medium), None);
        assert_eq!(effort_change(&o, Effort::Max), None);
    }

    #[test]
    fn legacy_models_use_set_model() {
        let o = config(json!({"models": {
            "currentModelId": "gemini-pro",
            "availableModels": [{"modelId": "gemini-pro", "name": "Pro"}, {"modelId": "gemini-flash", "name": "Flash"}]
        }}));
        assert_eq!(o.current_model().as_deref(), Some("gemini-pro"));
        assert_eq!(o.models(false).len(), 2);
        let c = model_change(&o, "gemini-flash").unwrap();
        assert_eq!(
            c,
            Change::SetModel {
                model_id: "gemini-flash".into()
            }
        );
        let (method, params) = c.request("s1");
        assert_eq!(method, "session/set_model");
        assert_eq!(
            params,
            json!({"sessionId": "s1", "modelId": "gemini-flash"})
        );
        assert_eq!(effort_change(&o, Effort::High), None);
    }

    #[test]
    fn decisions_map_to_option_kinds_with_fallbacks() {
        let all = vec![
            opt("ao", PermissionKind::AllowOnce),
            opt("aa", PermissionKind::AllowAlways),
            opt("ro", PermissionKind::RejectOnce),
            opt("ra", PermissionKind::RejectAlways),
        ];
        let deny = ApprovalDecision::Deny { message: None };
        assert_eq!(
            choose_option(&all, &ApprovalDecision::Approve),
            PermissionAnswer::Selected("ao".into())
        );
        assert_eq!(
            choose_option(&all, &ApprovalDecision::ApproveForThread),
            PermissionAnswer::Selected("aa".into())
        );
        assert_eq!(
            choose_option(&all, &deny),
            PermissionAnswer::Selected("ro".into())
        );

        let once_only = vec![
            opt("y", PermissionKind::AllowOnce),
            opt("n", PermissionKind::RejectAlways),
        ];
        assert_eq!(
            choose_option(&once_only, &ApprovalDecision::ApproveForThread),
            PermissionAnswer::Selected("y".into())
        );
        assert_eq!(
            choose_option(&once_only, &deny),
            PermissionAnswer::Selected("n".into())
        );

        let allow_only = vec![
            opt("y", PermissionKind::AllowOnce),
            opt("?", PermissionKind::Unknown),
        ];
        assert_eq!(
            choose_option(&allow_only, &deny),
            PermissionAnswer::Cancelled
        );
        let always_only = vec![opt("a", PermissionKind::AllowAlways)];
        assert_eq!(
            choose_option(&always_only, &ApprovalDecision::Approve),
            PermissionAnswer::Selected("a".into())
        );
    }

    #[test]
    fn effort_words() {
        assert_eq!(effort_of("High"), Some(Effort::High));
        assert_eq!(effort_of("x_high"), Some(Effort::XHigh));
        assert_eq!(effort_of("default"), None);
    }
}
