//! Looking for words on a page. The app's page has the bar for it (`FindBar.tsx`).

use serde_json::json;
use tauri::Manager;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    FindActiveMatchIndexChangedEventHandler, FindMatchCountChangedEventHandler,
    FindStartCompletedHandler,
};
use windows_core::{Interface, HSTRING};

use super::{event, label, with, Space};

pub enum Step {
    /// These words, from where the page is.
    Look(String),
    Next,
    Previous,
    /// The marks go.
    End,
}

pub fn run(app: &Space, id: u32, step: Step) -> Result<(), String> {
    let v = (app.get_webview(&label(id))).ok_or("There is no page to look on.")?;
    let at = app.clone();
    v.with_webview(move |v| {
        // SAFETY: on the web view's own thread.
        let done = unsafe {
            v.controller()
                .CoreWebView2()
                .and_then(|core| go(&at, &core, id, step))
        };
        if let Err(e) = done {
            tracing::warn!("a page could not be searched: {e}");
        }
    })
    .map_err(|e| e.to_string())
}

/// # Safety
/// `core` must be the web view of tab `id`, on the thread it was made on.
unsafe fn go(app: &Space, core: &ICoreWebView2, id: u32, step: Step) -> windows_core::Result<()> {
    let find = core.cast::<ICoreWebView2_28>()?.Find()?;
    let words = match step {
        Step::Next => return find.FindNext(),
        Step::Previous => return find.FindPrevious(),
        Step::End => return find.Stop(),
        Step::Look(words) => words,
    };
    if with(app, |i| i.searched.insert(id)) {
        let mut token = 0i64;
        let at = app.clone();
        find.add_MatchCountChanged(
            &FindMatchCountChangedEventHandler::create(Box::new(move |find, _| {
                find.map_or(Ok(()), |f| tell(&at, id, &f))
            })),
            &mut token,
        )?;
        let at = app.clone();
        find.add_ActiveMatchIndexChanged(
            &FindActiveMatchIndexChangedEventHandler::create(Box::new(move |find, _| {
                find.map_or(Ok(()), |f| tell(&at, id, &f))
            })),
            &mut token,
        )?;
    }
    find.Stop()?;
    if words.is_empty() {
        return Ok(());
    }
    let options = core
        .cast::<ICoreWebView2_2>()?
        .Environment()?
        .cast::<ICoreWebView2Environment15>()?
        .CreateFindOptions()?;
    options.SetFindTerm(&HSTRING::from(words))?;
    options.SetSuppressDefaultFindDialog(true)?;
    options.SetShouldHighlightAllMatches(true)?;
    let (at, there) = (app.clone(), find.clone());
    find.Start(
        &options,
        &FindStartCompletedHandler::create(Box::new(move |_| tell(&at, id, &there))),
    )
}

/// # Safety
/// As `go`.
unsafe fn tell(app: &Space, id: u32, find: &ICoreWebView2Find) -> windows_core::Result<()> {
    let (mut at, mut of) = (0, 0);
    find.ActiveMatchIndex(&mut at)?;
    find.MatchCount(&mut of)?;
    event(app, "web-find", &json!({ "id": id, "at": at, "of": of }));
    Ok(())
}
