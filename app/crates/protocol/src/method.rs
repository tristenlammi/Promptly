//! How methods and events are declared.
//!
//! ```ignore
//! methods! {
//!     /// What it does.
//!     ProjectsList = "projects.list": ProjectsListParams => ProjectsListResult;
//! }
//! events! {
//!     ProjectsChanged = "projects.changed": ProjectsChangedEvent;
//! }
//! ```
//!
//! Each line makes a marker type that carries the name and the two shapes, so a handler and a
//! caller cannot disagree about them, and adds the line to the area's `methods()` / `events()`
//! list that the TypeScript is generated from.

use serde::{de::DeserializeOwned, Serialize};

/// A request the UI makes and the engine answers.
pub trait Method: 'static {
    const NAME: &'static str;
    type Params: Serialize + DeserializeOwned + Send + 'static;
    type Result: Serialize + DeserializeOwned + Send + 'static;
}

/// Something the engine tells every connected UI.
pub trait EventKind: 'static {
    const NAME: &'static str;
    type Data: Serialize + DeserializeOwned + Clone + Send + 'static;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MethodInfo {
    pub name: &'static str,
    /// The names of the two shapes, which are also their TypeScript names.
    pub params: &'static str,
    pub result: &'static str,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EventInfo {
    pub name: &'static str,
    pub data: &'static str,
}

#[macro_export]
macro_rules! methods {
    ($( $(#[$meta:meta])* $marker:ident = $name:literal : $params:ident => $result:ident ; )*) => {
        $(
            $(#[$meta])*
            pub struct $marker;
            impl $crate::method::Method for $marker {
                const NAME: &'static str = $name;
                type Params = $params;
                type Result = $result;
            }
        )*
        pub fn methods() -> Vec<$crate::method::MethodInfo> {
            vec![ $( $crate::method::MethodInfo { name: $name, params: stringify!($params), result: stringify!($result) } ),* ]
        }
    };
}

#[macro_export]
macro_rules! events {
    ($( $(#[$meta:meta])* $marker:ident = $name:literal : $data:ident ; )*) => {
        $(
            $(#[$meta])*
            pub struct $marker;
            impl $crate::method::EventKind for $marker {
                const NAME: &'static str = $name;
                type Data = $data;
            }
        )*
        pub fn events() -> Vec<$crate::method::EventInfo> {
            vec![ $( $crate::method::EventInfo { name: $name, data: stringify!($data) } ),* ]
        }
    };
}
