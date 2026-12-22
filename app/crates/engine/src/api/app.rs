//! `app.info`, `settings.get`, `settings.update`.

use std::sync::Arc;

use pp_protocol::api::app::{
    AppInfo, AppInfoGet, PreviewAnswer, PreviewAnswerParams, PreviewOpen, PreviewOpenParams,
    PreviewOpenResult,
};
use pp_protocol::api::settings::{
    Settings, SettingsChanged, SettingsGet, SettingsUpdate, SettingsUpdateParams,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;
use crate::merge_patch;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, AppInfoGet, info);
    serve!(router, engine, SettingsGet, get);
    serve!(router, engine, SettingsUpdate, update);
    serve!(router, engine, PreviewOpen, preview_open);
    serve!(router, engine, PreviewAnswer, preview_answer);
}

async fn preview_answer(engine: &Arc<Engine>, p: PreviewAnswerParams) -> Result<Empty, ApiError> {
    let result = if p.ok { Ok(p.text) } else { Err(p.text) };
    // An answer nobody waits for (it came too late, or another window answered first) is
    // not an error worth telling a window about.
    engine.agent_preview.answer(&p.request_id, result);
    Ok(Empty {})
}

async fn preview_open(
    engine: &Arc<Engine>,
    params: PreviewOpenParams,
) -> Result<PreviewOpenResult, ApiError> {
    let (url, origin) = engine.previews.open(&params.url).await?;
    Ok(PreviewOpenResult { url, origin })
}

async fn info(engine: &Arc<Engine>, _: Empty) -> Result<AppInfo, ApiError> {
    let home = if cfg!(windows) {
        std::env::var_os("USERPROFILE")
    } else {
        std::env::var_os("HOME")
    };
    Ok(AppInfo {
        version: env!("CARGO_PKG_VERSION").to_owned(),
        platform: std::env::consts::OS.to_owned(),
        data_dir: engine.data_dir.display().to_string(),
        home_dir: home
            .filter(|h| !h.is_empty())
            .map(|h| std::path::PathBuf::from(h).display().to_string()),
    })
}

async fn get(engine: &Arc<Engine>, _: Empty) -> Result<Settings, ApiError> {
    Ok(engine.store.settings().await?)
}

async fn update(engine: &Arc<Engine>, params: SettingsUpdateParams) -> Result<Settings, ApiError> {
    // One change at a time, so two patches sent together both land.
    let _guard = engine.settings_lock.lock().await;
    let current = engine.store.settings().await?;
    let mut doc = serde_json::to_value(&current).map_err(|e| ApiError::internal(e.to_string()))?;
    merge_patch::apply(&mut doc, &params.patch);
    let settings: Settings = serde_json::from_value(doc)
        .map_err(|e| ApiError::invalid(format!("Those settings can't be used: {e}.")))?;
    crate::util::check_rules(&settings.permission_rules)?;
    crate::util::check_team(engine, &settings.team)?;
    if let Some(fault) = pp_protocol::hooks_fault(&settings.hooks) {
        return Err(ApiError::invalid(fault));
    }
    engine.store.put_settings(&settings).await?;
    engine.events.emit::<SettingsChanged>(&settings);
    if settings.team != current.team {
        crate::team::team_changed(engine, None).await;
    }
    Ok(settings)
}
