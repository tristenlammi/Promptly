//! What an area needs to serve its part of the API without knowing the engine.
//!
//! An area crate (`pp-git`, `pp-files`, `pp-terminal`, ...) exposes one function,
//!
//! ```ignore
//! pub fn register(router: &mut Router, ctx: &Ctx) { router.add::<GitStatusGet, _, _>(...); }
//! ```
//!
//! and the engine calls it at start (`pp-engine`, `wire_areas`). The area never sees the
//! socket, the store or another area: it gets a [`Ctx`] with the three things it may use.
//!
//! * [`Router`]: method name to handler, with the params and result types checked by the
//!   compiler against `pp-protocol`.
//! * [`Events`]: tell every connected UI something.
//! * [`Workspaces`]: turn a `WorkspaceRef` into a directory.
//! * [`paths`]: the one place a relative path from the UI is joined to a workspace.

pub mod paths;

use std::collections::HashMap;
use std::future::Future;
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use pp_protocol::{codes, ApiError, EventFrame, EventKind, Method, WorkspaceRef};
use serde_json::Value;
use tokio::sync::broadcast;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send>>;
type Handler = Arc<dyn Fn(Value) -> BoxFuture<Result<Value, ApiError>> + Send + Sync>;

/// Method name to handler.
#[derive(Default, Clone)]
pub struct Router {
    handlers: HashMap<&'static str, Handler>,
}

impl Router {
    pub fn new() -> Self {
        Self::default()
    }

    /// Serve `M`. The closure gets the decoded params and answers with the result type; a
    /// handler usually clones what it needs out of a shared state first:
    ///
    /// ```ignore
    /// let state = state.clone();
    /// router.add::<ProjectsList, _, _>(move |_| { let state = state.clone(); async move { state.list().await } });
    /// ```
    ///
    /// Panics if `M` already has a handler: two areas claiming one method is a bug.
    pub fn add<M, F, Fut>(&mut self, handler: F)
    where
        M: Method,
        F: Fn(M::Params) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<M::Result, ApiError>> + Send + 'static,
    {
        let boxed: Handler = Arc::new(move |params: Value| {
            // `params` may be left out by a caller of a method that takes `Empty`.
            let params = if params.is_null() {
                Value::Object(Default::default())
            } else {
                params
            };
            let decoded = serde_json::from_value::<M::Params>(params);
            let fut = decoded.map(&handler);
            Box::pin(async move {
                let fut = fut.map_err(|e| ApiError::invalid(format!("{}: {e}", M::NAME)))?;
                let result = fut.await?;
                serde_json::to_value(result)
                    .map_err(|e| ApiError::internal(format!("{}: {e}", M::NAME)))
            })
        });
        let old = self.handlers.insert(M::NAME, boxed);
        assert!(old.is_none(), "{} has two handlers", M::NAME);
    }

    /// Run the handler for `method`. Never panics on bad input: it answers with an error.
    pub async fn dispatch(&self, method: &str, params: Value) -> Result<Value, ApiError> {
        match self.handlers.get(method) {
            Some(handler) => handler(params).await,
            None => Err(ApiError::new(
                codes::UNKNOWN_METHOD,
                format!("There is no method called {method}."),
            )),
        }
    }

    pub fn has(&self, method: &str) -> bool {
        self.handlers.contains_key(method)
    }

    /// The protocol's methods that nobody serves yet. The engine's tests keep this empty.
    pub fn missing(&self) -> Vec<&'static str> {
        pp_protocol::all_methods()
            .into_iter()
            .map(|m| m.name)
            .filter(|name| !self.has(name))
            .collect()
    }
}

/// Tell every connected UI something. Cheap to clone; sending never blocks and never fails
/// (with nobody connected the event is simply dropped).
#[derive(Clone)]
pub struct Events {
    tx: broadcast::Sender<EventFrame>,
}

impl Default for Events {
    fn default() -> Self {
        Self::new()
    }
}

impl Events {
    pub fn new() -> Self {
        Self {
            tx: broadcast::channel(4096).0,
        }
    }

    pub fn emit<E: EventKind>(&self, data: &E::Data) {
        match serde_json::to_value(data) {
            Ok(data) => {
                let _ = self.tx.send(EventFrame {
                    event: E::NAME.to_owned(),
                    data,
                });
            }
            Err(e) => tracing::error!("event {} could not be encoded: {e}", E::NAME),
        }
    }

    /// For the socket server (one per connection) and for tests. A receiver that falls 4096
    /// events behind is told it lagged; the server then closes that connection and the UI
    /// reconnects and asks again for what it shows.
    pub fn subscribe(&self) -> broadcast::Receiver<EventFrame> {
        self.tx.subscribe()
    }
}

/// Turns a [`WorkspaceRef`] into the directory it means. Implemented by the engine (it knows
/// projects and threads); a test uses [`FixedWorkspaces`].
#[async_trait::async_trait]
pub trait Workspaces: Send + Sync {
    /// The directory, absolute. `not_found` if the project or thread is unknown or its
    /// folder is gone.
    async fn resolve(&self, workspace: &WorkspaceRef) -> Result<PathBuf, ApiError>;
}

/// A fixed table, for tests.
#[derive(Default)]
pub struct FixedWorkspaces(pub HashMap<WorkspaceRef, PathBuf>);

impl FixedWorkspaces {
    /// One project, with the id `"p"`.
    pub fn project(dir: impl Into<PathBuf>) -> (Arc<dyn Workspaces>, WorkspaceRef) {
        let ws = WorkspaceRef::Project {
            project_id: "p".into(),
        };
        let mut map = HashMap::new();
        map.insert(ws.clone(), dir.into());
        (Arc::new(Self(map)), ws)
    }
}

#[async_trait::async_trait]
impl Workspaces for FixedWorkspaces {
    async fn resolve(&self, workspace: &WorkspaceRef) -> Result<PathBuf, ApiError> {
        self.0
            .get(workspace)
            .cloned()
            .ok_or_else(|| ApiError::not_found("That workspace isn't known."))
    }
}

/// What an area is handed when it registers. Clone it into handlers.
#[derive(Clone)]
pub struct Ctx {
    pub events: Events,
    pub workspaces: Arc<dyn Workspaces>,
    /// The engine's data folder. An area keeps its own things in a sub-folder named after
    /// itself (`<data_dir>/terminal`, `<data_dir>/checkpoints`) and touches no other.
    pub data_dir: PathBuf,
}

#[cfg(test)]
mod tests {
    use super::*;
    use pp_protocol::api::app::{AppInfo, AppInfoGet};
    use pp_protocol::api::settings::{Settings, SettingsChanged};

    fn info() -> AppInfo {
        AppInfo {
            version: "1".into(),
            platform: "test".into(),
            data_dir: "/d".into(),
            home_dir: None,
        }
    }

    #[tokio::test]
    async fn dispatches_and_refuses() {
        let mut router = Router::new();
        router.add::<AppInfoGet, _, _>(|_| async { Ok(info()) });
        // params left out entirely
        let got = router.dispatch("app.info", Value::Null).await.unwrap();
        assert_eq!(got["version"], "1");
        let err = router
            .dispatch("nope.nothing", Value::Null)
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::UNKNOWN_METHOD);
        assert!(router.missing().contains(&"projects.list"));
        assert!(!router.missing().contains(&"app.info"));
    }

    #[tokio::test]
    async fn bad_params_are_an_error_not_a_panic() {
        use pp_protocol::api::projects::{ProjectRef, ProjectsRemove};
        let mut router = Router::new();
        router.add::<ProjectsRemove, _, _>(|_: ProjectRef| async {
            Ok(pp_protocol::api::projects::ProjectsRemoveResult::default())
        });
        let err = router
            .dispatch("projects.remove", serde_json::json!({"project_id": 7}))
            .await
            .unwrap_err();
        assert_eq!(err.code, codes::INVALID);
    }

    #[tokio::test]
    async fn events_reach_subscribers() {
        let events = Events::new();
        events.emit::<SettingsChanged>(&Settings::default()); // nobody listening: dropped
        let mut rx = events.subscribe();
        events.emit::<SettingsChanged>(&Settings::default());
        let frame = rx.recv().await.unwrap();
        assert_eq!(frame.event, "settings.changed");
        assert_eq!(frame.data["theme"], "system");
    }
}
