//! Which page the app bundles: the real UI (`app/ui/dist`) when it has been built, the shell's
//! own fallback page (`app/shell/fallback`) when it has not.
//!
//! Used by `build.rs` (which includes this file) and unit-tested from the crate. The choice
//! reaches Tauri through `TAURI_CONFIG`, the JSON that Tauri merges over `tauri.conf.json`:
//! nothing is written when the UI is there, and `build.frontendDist` is pointed at the
//! fallback when it is not. Whatever `TAURI_CONFIG` the Tauri CLI already set is kept.

use std::path::Path;

/// `build.frontendDist` for the real UI, relative to `src-tauri` (as in `tauri.conf.json`).
pub const UI_DIST: &str = "../../ui/dist";
/// `build.frontendDist` for the fallback page, relative to `src-tauri`.
pub const FALLBACK: &str = "../fallback";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Frontend {
    /// `ui/dist/index.html` exists.
    Ui,
    /// It does not: bundle the fallback page.
    Fallback,
}

/// The built UI counts as there when its `index.html` is.
pub fn choose(ui_dist: &Path) -> Frontend {
    if ui_dist.join("index.html").is_file() {
        Frontend::Ui
    } else {
        Frontend::Fallback
    }
}

/// The `TAURI_CONFIG` to compile with, given the one already set (if any). `None` leaves it
/// as it is. An existing value that is not a JSON object is an error: Tauri would refuse it.
pub fn tauri_config(choice: Frontend, existing: Option<&str>) -> Result<Option<String>, String> {
    if choice == Frontend::Ui {
        return Ok(None);
    }
    let mut config = match existing.map(str::trim).filter(|s| !s.is_empty()) {
        Some(text) => serde_json::from_str::<serde_json::Value>(text)
            .map_err(|e| format!("TAURI_CONFIG is not JSON: {e}"))?,
        None => serde_json::json!({}),
    };
    let root = config
        .as_object_mut()
        .ok_or_else(|| "TAURI_CONFIG is not a JSON object".to_string())?;
    let build = root.entry("build").or_insert_with(|| serde_json::json!({}));
    let build = build
        .as_object_mut()
        .ok_or_else(|| "TAURI_CONFIG's \"build\" is not a JSON object".to_string())?;
    build.insert("frontendDist".into(), FALLBACK.into());
    Ok(Some(config.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_built_ui_is_used_when_its_index_is_there() {
        let dir = tempfile::tempdir().unwrap();
        let dist = dir.path().join("dist");
        assert_eq!(choose(&dist), Frontend::Fallback);
        std::fs::create_dir_all(&dist).unwrap();
        assert_eq!(
            choose(&dist),
            Frontend::Fallback,
            "an empty dist is not a UI"
        );
        std::fs::create_dir_all(dist.join("index.html")).unwrap();
        assert_eq!(
            choose(&dist),
            Frontend::Fallback,
            "a folder is not an index"
        );
        std::fs::remove_dir(dist.join("index.html")).unwrap();
        std::fs::write(dist.join("index.html"), "<!doctype html>").unwrap();
        assert_eq!(choose(&dist), Frontend::Ui);
    }

    #[test]
    fn the_ui_leaves_tauri_config_alone() {
        assert_eq!(tauri_config(Frontend::Ui, None), Ok(None));
        assert_eq!(tauri_config(Frontend::Ui, Some("{\"x\":1}")), Ok(None));
    }

    #[test]
    fn the_fallback_points_frontend_dist_at_it_and_keeps_the_rest() {
        let parse =
            |s: Option<String>| -> serde_json::Value { serde_json::from_str(&s.unwrap()).unwrap() };
        let alone = parse(tauri_config(Frontend::Fallback, None).unwrap());
        assert_eq!(
            alone,
            serde_json::json!({ "build": { "frontendDist": FALLBACK } })
        );
        let merged = parse(
            tauri_config(
                Frontend::Fallback,
                Some(r#"{"build":{"beforeBuildCommand":""},"identifier":"x"}"#),
            )
            .unwrap(),
        );
        assert_eq!(
            merged,
            serde_json::json!({
                "build": { "beforeBuildCommand": "", "frontendDist": FALLBACK },
                "identifier": "x"
            })
        );
        assert_eq!(
            parse(tauri_config(Frontend::Fallback, Some("  ")).unwrap()),
            alone
        );
        assert!(tauri_config(Frontend::Fallback, Some("[1]")).is_err());
        assert!(tauri_config(Frontend::Fallback, Some("{\"build\":3}")).is_err());
        assert!(tauri_config(Frontend::Fallback, Some("{oops")).is_err());
    }

    #[test]
    fn the_paths_match_the_config() {
        let conf: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(conf["build"]["frontendDist"], UI_DIST);
        let here = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        assert!(here.join(FALLBACK).join("index.html").is_file());
    }
}
