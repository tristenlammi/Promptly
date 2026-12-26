//! How large a site is shown. It is kept by site (`zoom.json`), and holds for all its pages.

use std::collections::HashMap;

use tauri::Manager;
use url::Url;
use webview2_com::ZoomFactorChangedEventHandler;
use windows_core::Interface;

use super::{change, dir, label, load, site_of, with, Space};

const FILE: &str = "zoom.json";
const STEPS: [f64; 16] = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0,
];
const MOST: usize = 500;

fn same(a: f64, b: f64) -> bool {
    (a - b).abs() < 0.005
}

/// The next step up or down.
fn step(now: f64, up: bool) -> f64 {
    let next = match up {
        true => STEPS.iter().find(|s| **s > now + 0.005),
        false => STEPS.iter().rev().find(|s| **s < now - 0.005),
    };
    next.copied().unwrap_or(now)
}

fn kept<T>(app: &Space, f: impl FnOnce(&mut HashMap<String, f64>) -> T) -> T {
    if with(app, |i| i.zooms.is_none()) {
        let had = load(app, FILE).unwrap_or_default();
        with(app, |i| i.zooms.get_or_insert(had).len());
    }
    with(app, |i| f(i.zooms.get_or_insert_default()))
}

fn site(app: &Space, id: u32) -> Option<String> {
    let url = with(app, |i| i.book.get(id).map(|t| t.url.clone()))?;
    site_of(&Url::parse(&url).ok()?)
}

/// How large the site in this tab is to be shown.
fn wanted(app: &Space, id: u32) -> f64 {
    site(app, id).map_or(1.0, |s| kept(app, |z| z.get(&s).copied().unwrap_or(1.0)))
}

/// Follows a tab's web view: Ctrl and the wheel change it without a word. Called on its thread.
///
/// # Safety
/// `controller` must be that of tab `id`, on the thread it was made on.
pub unsafe fn follow(
    app: &Space,
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    id: u32,
) -> windows_core::Result<()> {
    let at = app.clone();
    let mut token = 0i64;
    controller.add_ZoomFactorChanged(
        &ZoomFactorChangedEventHandler::create(Box::new(move |controller, _| {
            let Some(controller) = controller else {
                return Ok(());
            };
            let controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller =
                controller.cast()?;
            let mut now = 1.0;
            controller.ZoomFactor(&mut now)?;
            // Between two pages the engine goes back to what it had, which nobody chose.
            if with(&at, |i| i.book.get(id).is_none_or(|t| t.loading)) {
                return Ok(());
            }
            keep(&at, id, now);
            Ok(())
        })),
        &mut token,
    )
}

/// This is how large that site is from now on.
fn keep(app: &Space, id: u32, now: f64) {
    if !same(wanted(app, id), now) {
        if let Some(site) = site(app, id) {
            kept(app, |z| {
                if z.len() >= MOST {
                    z.clear();
                }
                match same(now, 1.0) {
                    true => z.remove(&site),
                    false => z.insert(site, now),
                }
            });
            if let Some(at) = dir(app) {
                let part = at.join("zoom.part");
                let text = kept(app, |z| serde_json::to_vec(z).unwrap_or_default());
                let _ = std::fs::create_dir_all(&at)
                    .and_then(|()| std::fs::write(&part, text))
                    .and_then(|()| std::fs::rename(&part, at.join(FILE)));
            }
        }
    }
    if with(app, |i| i.book.get(id).is_some_and(|t| !same(t.zoom, now))) {
        change(app, id, |t| t.zoom = now);
    }
}

/// Another page is there: it is shown as large as its site is.
pub fn settle(app: &Space, id: u32) {
    let to = wanted(app, id);
    set(app, id, to);
    if with(app, |i| i.book.get(id).is_some_and(|t| !same(t.zoom, to))) {
        change(app, id, |t| t.zoom = to);
    }
}

fn set(app: &Space, id: u32, to: f64) {
    if let Some(v) = app.get_webview(&label(id)) {
        let _ = v.with_webview(move |v| {
            // SAFETY: on the web view's own thread.
            unsafe {
                let mut had = 1.0;
                let controller = v.controller();
                if controller.ZoomFactor(&mut had).is_ok() && !same(had, to) {
                    let _ = controller.SetZoomFactor(to);
                }
            }
        });
    }
}

/// Larger, smaller, or as it is by itself (`None`).
pub fn change_by(app: &Space, id: u32, up: Option<bool>) {
    let to = up.map_or(1.0, |up| step(wanted(app, id), up));
    set(app, id, to);
    keep(app, id, to);
    // Its other tabs too, as they are to be seen again.
    let site_here = site(app, id);
    let others: Vec<u32> = with(app, |i| i.book.tabs.iter().map(|t| t.id).collect());
    for other in others {
        if other != id && site_here.is_some() && site(app, other) == site_here {
            settle(app, other);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::step;

    #[test]
    fn it_goes_by_steps_and_stops_at_the_ends() {
        assert_eq!(step(1.0, true), 1.1);
        assert_eq!(step(1.0, false), 0.9);
        // Ctrl and the wheel stop in between.
        assert_eq!(step(1.05, true), 1.1);
        assert_eq!(step(1.05, false), 1.0);
        assert_eq!(step(4.0, true), 4.0);
        assert_eq!(step(0.25, false), 0.25);
    }
}
