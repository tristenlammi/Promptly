//! The engine's own part of the API: `app.*`, `settings.*`, `projects.*`, `threads.*`,
//! `turns.*` and `checkpoints.*`.

mod agents;
mod app;
mod brief;
mod checkpoints;
mod issues;
mod map;
mod mcp;
mod memory;
mod projects;
mod running;
mod team;
mod threads;
pub(crate) mod turns;

use std::sync::Arc;

use pp_rpc::Router;

use crate::core::Engine;

/// Serve method `$m` with `async fn $f(&Arc<Engine>, Params) -> Result<Result, ApiError>`.
macro_rules! serve {
    ($router:expr, $engine:expr, $m:ty, $f:path) => {{
        let engine = $engine.clone();
        $router.add::<$m, _, _>(move |params| {
            let engine = engine.clone();
            async move { $f(&engine, params).await }
        });
    }};
}
pub(crate) use serve;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    app::register(router, engine);
    projects::register(router, engine);
    threads::register(router, engine);
    turns::register(router, engine);
    checkpoints::register(router, engine);
    mcp::register(router, engine);
    agents::register(router, engine);
    team::register(router, engine);
    memory::register(router, engine);
    map::register(router, engine);
    brief::register(router, engine);
    issues::register(router, engine);
    running::register(router, engine);
}
