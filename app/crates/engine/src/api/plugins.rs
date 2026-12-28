//! `plugins.*`: the connectors every agent gets, kept by the app.

use std::sync::Arc;

use pp_protocol::api::plugins::{
    Plugin, PluginRef, PluginSignInResult, PluginsAdd, PluginsConnect, PluginsList,
    PluginsListResult, PluginsRemove, PluginsSignIn, PluginsUpdate,
};
use pp_protocol::{ApiError, Empty};
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;
use crate::plugins;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, PluginsList, list);
    serve!(router, engine, PluginsAdd, plugins::add);
    serve!(router, engine, PluginsConnect, connect);
    serve!(router, engine, PluginsSignIn, sign_in);
    serve!(router, engine, PluginsUpdate, plugins::update);
    serve!(router, engine, PluginsRemove, remove);
}

async fn list(engine: &Arc<Engine>, _: Empty) -> Result<PluginsListResult, ApiError> {
    Ok(engine.plugins.list())
}

async fn connect(engine: &Arc<Engine>, p: PluginRef) -> Result<Plugin, ApiError> {
    plugins::connect(engine, &p.id).await
}

async fn sign_in(engine: &Arc<Engine>, p: PluginRef) -> Result<PluginSignInResult, ApiError> {
    plugins::sign_in(engine, &p.id).await
}

async fn remove(engine: &Arc<Engine>, p: PluginRef) -> Result<PluginsListResult, ApiError> {
    plugins::remove(engine, &p.id).await
}
