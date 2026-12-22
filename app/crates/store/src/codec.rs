//! How protocol values become columns and back.
//!
//! A unit enum (`ThreadStatus`, `Mode`, ...) is kept as the string serde gives it
//! (`"needs_you"`); a shape is kept as its JSON.

use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;

use crate::{Result, StoreError};

/// A unit enum as its serde name.
pub(crate) fn name<T: Serialize>(value: &T) -> Result<String> {
    match serde_json::to_value(value) {
        Ok(Value::String(s)) => Ok(s),
        Ok(other) => Err(StoreError::Decode(format!("{other} is not a name"))),
        Err(e) => Err(StoreError::Decode(e.to_string())),
    }
}

/// A unit enum back from its serde name.
pub(crate) fn from_name<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_value(Value::String(text.to_owned()))
        .map_err(|e| StoreError::Decode(format!("{text:?}: {e}")))
}

pub(crate) fn opt_name<T: Serialize>(value: &Option<T>) -> Result<Option<String>> {
    value.as_ref().map(name).transpose()
}

pub(crate) fn opt_from_name<T: DeserializeOwned>(text: Option<String>) -> Result<Option<T>> {
    text.as_deref().map(from_name).transpose()
}

pub(crate) fn json<T: Serialize>(value: &T) -> Result<String> {
    serde_json::to_string(value).map_err(|e| StoreError::Decode(e.to_string()))
}

pub(crate) fn from_json<T: DeserializeOwned>(text: &str) -> Result<T> {
    serde_json::from_str(text).map_err(|e| StoreError::Decode(e.to_string()))
}

pub(crate) fn opt_json<T: Serialize>(value: &Option<T>) -> Result<Option<String>> {
    value.as_ref().map(json).transpose()
}

pub(crate) fn opt_from_json<T: DeserializeOwned>(text: Option<String>) -> Result<Option<T>> {
    text.as_deref().map(from_json).transpose()
}
