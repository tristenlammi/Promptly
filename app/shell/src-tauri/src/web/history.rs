//! A stand-in, so that the import compiles by itself: the history of the browser is built
//! elsewhere, and that file takes this one's place.

use tauri::AppHandle;

/// One time a page was opened.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Visit {
    pub url: String,
    pub title: String,
    pub at_ms: i64,
}

/// Adds visits from elsewhere. Says how many are taken in: the oldest may be left out.
pub fn add_many(_app: &AppHandle, visits: Vec<Visit>) -> usize {
    let newest = visits.iter().map(|v| v.at_ms).max();
    let named = visits.iter().filter(|v| !v.title.is_empty()).count();
    let secure = (visits.iter()).filter(|v| v.url.starts_with("https:"));
    tracing::debug!(
        n = visits.len(),
        named,
        secure = secure.count(),
        ?newest,
        "visits for the history, which is not there yet"
    );
    visits.len()
}
