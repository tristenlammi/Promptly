//! When an engine ends by itself.
//!
//! The web views of one folder share one process of WebView2's, the engine. When it crashes, or
//! something ends it, all of them are dead for good: they answer every call with "not in the
//! correct state", and where the page was is black. They have to be made again.
//!
//! Every web view tells of it ([`watch`]), and every half minute they are asked as well, as one
//! that says nothing would leave a black window for the rest of the day.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Manager, Webview};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::ProcessFailedEventHandler;
use windows::Win32::Foundation::ERROR_INVALID_STATE;

use super::tabs::Life;
use super::trouble::Trouble;
use super::{arrange, drop_view, label, space, start, sync, tell, wake, with, Space};
use crate::state::lock;

/// So often in [`WITHIN`], and the pages are made again only when the person asks.
const OFTEN: usize = 3;
const WITHIN: Duration = Duration::from_secs(10 * 60);

static AT_IT: AtomicBool = AtomicBool::new(false);
static FALLS: Mutex<Vec<Instant>> = Mutex::new(Vec::new());

/// Hears when the engine of a web view ends.
pub fn watch(view: &Webview) {
    let app = view.app_handle().clone();
    let _ = view.with_webview(move |v| {
        let set = || -> windows_core::Result<()> {
            let mut token = 0i64;
            // SAFETY: plain COM calls on the web view's own thread, with values it hands over.
            unsafe {
                v.controller().CoreWebView2()?.add_ProcessFailed(
                    &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                        let Some(args) = args else { return Ok(()) };
                        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                        args.ProcessFailedKind(&mut kind)?;
                        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED {
                            let app = app.clone();
                            tauri::async_runtime::spawn(async move { look(&app).await });
                        }
                        Ok(())
                    })),
                    &mut token,
                )
            }
        };
        if let Err(e) = set() {
            tracing::warn!("the end of an engine will not be heard: {e}");
        }
    });
}

/// Has its engine ended? One that does not answer in time is only busy.
async fn dead(view: &Webview) -> bool {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let asked = view.with_webview(move |v| {
        // SAFETY: as in `watch`. It is left as it is.
        let as_it_is = unsafe {
            let c = v.controller();
            let mut on = windows_core::BOOL::default();
            c.IsVisible(&mut on)
                .and_then(|()| c.SetIsVisible(on.into()))
        };
        let _ = tx.send(as_it_is.is_err_and(|e| e.code() == ERROR_INVALID_STATE.to_hresult()));
    });
    asked.is_ok()
        && matches!(
            tokio::time::timeout(Duration::from_secs(5), rx).await,
            Ok(Ok(true))
        )
}

async fn gone(view: Option<Webview>) -> bool {
    match view {
        Some(v) => dead(&v).await,
        None => false,
    }
}

/// Did it happen too often to go on by itself?
fn too_often(falls: &mut Vec<Instant>, now: Instant) -> bool {
    falls.retain(|at| now.duration_since(*at) < WITHIN);
    falls.push(now);
    falls.len() > OFTEN
}

/// Every half minute: one of each engine is enough.
pub async fn check(app: &Space) {
    if gone(app.panel()).await || gone(crate::promptly::pane(app)).await {
        look(app).await;
    }
}

/// Asks all of them, and makes those again whose engine has ended.
pub async fn look(app: &AppHandle) {
    if AT_IT.swap(true, Ordering::SeqCst) {
        return;
    }
    // Every web view of an engine tells of its end, one after another.
    tokio::time::sleep(Duration::from_millis(250)).await;
    mend_all(app).await;
    AT_IT.store(false, Ordering::SeqCst);
}

async fn mend_all(app: &AppHandle) {
    // The app's own page: nothing of the window can be used any more.
    if gone(app.get_webview(crate::window::MAIN)).await {
        return crate::lifecycle::start_again(app);
    }
    if gone(app.get_webview(crate::browser::BROWSER)).await {
        tracing::warn!("the engine of the browser window ended by itself");
        crate::browser::close(app);
    }
    let mut stop = None;
    let mut often = || *stop.get_or_insert_with(|| too_often(&mut lock(&FALLS), Instant::now()));
    if gone(crate::promptly::pane(app)).await {
        tracing::warn!("the engine of the Promptly side ended by itself");
        crate::promptly::lost(app, !often()).await;
    }
    if gone(start::view(app)).await {
        start::lost(app);
    }
    for space in space::all(app) {
        if space.is_private() {
            if gone(app.get_webview(&space.window_name())).await {
                tracing::warn!("the engine of a private window ended by itself");
                if let Some(w) = super::window::main(&space) {
                    let _ = w.destroy();
                }
            }
            continue;
        }
        if lost(&space).await {
            tracing::warn!("the engine of the browser ended by itself");
            mend(&space, !often()).await;
        }
    }
}

/// Takes away what is dead of a profile. False: nothing was.
async fn lost(app: &Space) -> bool {
    let _one = app.one().making.lock().await;
    let ids: Vec<u32> = with(app, |i| {
        (i.book.tabs.iter().chain(&i.book.peek))
            .map(|t| t.id)
            .collect()
    });
    let mut dead_ones = Vec::new();
    for id in ids {
        if gone(app.get_webview(&label(id))).await {
            dead_ones.push(id);
        }
    }
    let panel = gone(app.panel()).await || gone(app.bridge()).await;
    if dead_ones.is_empty() && !panel {
        return false;
    }
    with(app, |i| {
        for t in i.book.tabs.iter_mut().filter(|t| dead_ones.contains(&t.id)) {
            t.life = Life::Resting;
            (t.back, t.forward, t.sound, t.loading, t.calling) =
                (false, false, false, false, false);
        }
        if (i.book.peek.as_ref()).is_some_and(|p| dead_ones.contains(&p.id)) {
            i.book.peek = None;
        }
        i.stacked = None;
        i.full = i.full.filter(|id| !dead_ones.contains(id));
    });
    for id in dead_ones {
        drop_view(app, id);
    }
    if panel {
        with(app, |i| {
            (i.panel_made, i.bridged, i.unlocked, i.linked) = (false, false, false, false);
            (i.extension, i.panel, i.asking) = (None, None, None);
            i.badges.clear();
            // What was coming in came through that engine.
            for d in i.downloads.iter_mut().filter(|d| d.done.is_none()) {
                d.done = Some(false);
            }
        });
        app.close_popups();
        for v in [app.panel(), app.bridge()].into_iter().flatten() {
            let _ = v.close();
        }
        sync::start(app);
    }
    true
}

/// Makes again what is to be seen; the rest comes when it is looked at, as after a start.
async fn mend(app: &Space, again: bool) {
    if again && app.in_front() && with(app, |i| i.started) {
        match wake(app).await {
            Ok(()) => return,
            Err(e) => tracing::warn!("the pages could not be made again: {e}"),
        }
    }
    with(app, |i| {
        for id in i.book.shown() {
            let Some(t) = i.book.get_mut(id) else {
                continue;
            };
            if t.life == Life::Resting && !t.url.is_empty() {
                t.trouble = Some(Trouble::crashed(&t.url));
            }
        }
    });
    arrange(app);
    tell(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_goes_on_by_itself_until_it_happens_too_often() {
        let (mut falls, from) = (Vec::new(), Instant::now());
        for n in 0..OFTEN as u64 {
            assert!(!too_often(&mut falls, from + Duration::from_secs(n * 60)));
        }
        assert!(too_often(&mut falls, from + Duration::from_secs(200)));
        // Long after, it is like the first time.
        assert!(!too_often(&mut falls, from + WITHIN * 3));
    }
}
