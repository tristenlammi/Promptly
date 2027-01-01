//! How large each side is shown: Promptly, Projects and the browser's pages each have a size of
//! their own, in percent, kept until the person changes it (with Ctrl and the wheel, or Ctrl and
//! plus or minus). They are in the app's settings (`promptly::settings`).
//!
//! The app's own page is as large as the side it shows. The row with the switch is a part of it and
//! would grow along; the page takes the size out of it again (`ui/src/features/promptly/size.tsx`),
//! for which it is told the screen's own scale.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::apart::{self, Side};
use crate::promptly;
use crate::state::{lock, Shell};

/// What Ctrl and plus or minus go by, as in every browser.
const STEPS: [u16; 17] = [
    25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sizes {
    pub promptly: u16,
    pub projects: u16,
    pub browser: u16,
}

impl Default for Sizes {
    fn default() -> Self {
        Self {
            promptly: 100,
            projects: 100,
            browser: 100,
        }
    }
}

impl Sizes {
    fn of(self, side: Side) -> u16 {
        match side {
            Side::Promptly => self.promptly,
            Side::Projects => self.projects,
            Side::Browser => self.browser,
        }
    }

    fn of_mut(&mut self, side: Side) -> &mut u16 {
        match side {
            Side::Promptly => &mut self.promptly,
            Side::Projects => &mut self.projects,
            Side::Browser => &mut self.browser,
        }
    }

    /// As it may be: a file edited by hand cannot make a side too small to see.
    pub fn sound(self) -> Self {
        let sound = |n: u16| match n {
            25..=500 => n,
            _ => 100,
        };
        Self {
            promptly: sound(self.promptly),
            projects: sound(self.projects),
            browser: sound(self.browser),
        }
    }
}

/// The next step up or down.
fn step(now: u16, up: bool) -> u16 {
    let next = match up {
        true => STEPS.iter().find(|s| **s > now),
        false => STEPS.iter().rev().find(|s| **s < now),
    };
    next.copied().unwrap_or(now)
}

/// As the engine counts it. Its own steps have thirds, and from 0.33 the next one up would be a
/// third: a turn of the wheel at which nothing happens.
pub fn factor(percent: u16) -> f64 {
    match percent {
        33 => 1.0 / 3.0,
        67 => 2.0 / 3.0,
        n => f64::from(n) / 100.0,
    }
}

pub fn all(app: &AppHandle) -> Sizes {
    lock(&app.state::<Shell>().promptly.settings).sizes
}

pub fn of(app: &AppHandle, side: Side) -> u16 {
    all(app).of(side)
}

/// From now on that side is this large. True when that is new.
fn note(app: &AppHandle, side: Side, percent: u16) -> bool {
    let shell = app.state::<Shell>();
    let mut s = lock(&shell.promptly.settings);
    let at = s.sizes.of_mut(side);
    std::mem::replace(at, percent.clamp(25, 500)) != percent.clamp(25, 500)
}

/// Shows that side as large as it is to be, writes it down and tells the app's pages.
/// `by`: the web view in which the person did it, which has that size.
fn follow_up(app: &AppHandle, side: Side, by: Option<&str>) {
    promptly::save(app);
    match side {
        Side::Promptly => {
            if let Some(pane) = promptly::pane(app).filter(|p| Some(p.label()) != by) {
                put(&pane, app, |app| of(app, Side::Promptly));
            }
            crate::web::vault_sized(app);
        }
        Side::Projects => {}
        Side::Browser => crate::web::sized(app, by),
    }
    // Which also sets the app's own pages.
    promptly::tell(app);
}

/// Larger, smaller, or as it is by itself (`None`).
pub fn change(app: &AppHandle, side: Side, up: Option<bool>) {
    let to = up.map_or(100, |up| step(of(app, side), up));
    if note(app, side, to) {
        follow_up(app, side, None);
    }
}

/// Whose size this page of the app's has now. Around the browser's pages it has none: there the
/// pages are larger or smaller, and not what lies around them.
fn side_of(app: &AppHandle, page: &str) -> Option<Side> {
    if crate::web::showing(app) && apart::label_of(app, Side::Browser) == page {
        return None;
    }
    // Under the server's page is what there is to say while that is not there.
    Some(match promptly::shows(app, page) {
        true => Side::Promptly,
        false => Side::Projects,
    })
}

fn of_page(app: &AppHandle, page: &str) -> u16 {
    side_of(app, page).map_or(100, |side| of(app, side))
}

/// Another side may show in the app's windows.
pub fn pages(app: &AppHandle) {
    for page in apart::pages(app) {
        let label = page.label().to_owned();
        keep(&page, app, move |app| of_page(app, &label));
    }
}

/// What was last set where it goes by what is shown. Asked for often, and set only when it is
/// another: in between the person may be at the wheel.
static LAST: std::sync::Mutex<Vec<(String, u16)>> = std::sync::Mutex::new(Vec::new());

/// As `put`, when that is something new.
pub fn keep(
    view: &tauri::Webview,
    app: &AppHandle,
    percent: impl Fn(&AppHandle) -> u16 + Send + 'static,
) {
    let (now, label) = (percent(app), view.label());
    {
        let mut last = lock(&LAST);
        match last.iter_mut().find(|(l, _)| l == label) {
            Some((_, had)) if *had == now => return,
            Some((_, had)) => *had = now,
            None => last.push((label.to_owned(), now)),
        }
    }
    put(view, app, percent);
}

/// The person made it this large themselves, which `keep` need not do again.
#[cfg(windows)]
fn made(label: &str, percent: u16) {
    let mut last = lock(&LAST);
    last.retain(|(l, _)| l != label);
    last.push((label.to_owned(), percent));
}

/// Sets it here too once the wheel is still: only what is set from here stays when another page
/// is loaded, and set in between it would undo a step the engine has yet to tell of.
#[cfg(windows)]
async fn settle(app: &AppHandle, label: &str, side: Side) {
    use std::sync::atomic::{AtomicU64, Ordering};
    static TURNS: AtomicU64 = AtomicU64::new(0);
    let turn = TURNS.fetch_add(1, Ordering::Relaxed) + 1;
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    if TURNS.load(Ordering::Relaxed) == turn {
        if let Some(view) = app.get_webview(label) {
            put(&view, app, move |app| of(app, side));
        }
    }
}

/// A new web view has this name, or none any more: nothing was set in it yet.
pub fn begins(label: &str) {
    lock(&LAST).retain(|(l, _)| l != label);
}

/// The app's own page in the window that is in front.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn page_in_front(app: &AppHandle) -> Option<tauri::Webview> {
    apart::pages(app)
        .into_iter()
        .find(|p| p.window().is_focused().unwrap_or(false))
}

/// The side that is to be seen there.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn in_front(app: &AppHandle) -> Option<Side> {
    side_of(app, page_in_front(app)?.label())
}

/// The screen's own scale, where this page of the app is. A Mac's pages always say that of the
/// screen, whatever their size; what the page's row at the top is to undo is taken out of it here.
#[cfg(target_os = "macos")]
pub fn scale(app: &AppHandle, page: &str) -> Option<f64> {
    let screen = app.get_window(page)?.scale_factor().ok()?;
    Some(screen / factor(of_page(app, page)))
}

/// The screen's own scale, where this page of the app is.
#[cfg(not(target_os = "macos"))]
pub fn scale(_: &AppHandle, page: &str) -> Option<f64> {
    let all = lock(&SCALES);
    all.iter().find(|(l, _)| l == page).map(|(_, s)| *s)
}

#[cfg(not(target_os = "macos"))]
static SCALES: std::sync::Mutex<Vec<(String, f64)>> = std::sync::Mutex::new(Vec::new());

/// `percent` is asked once it is the web view's turn, so that a quick second change is not undone
/// by the first.
#[cfg(windows)]
pub fn put(
    view: &tauri::Webview,
    app: &AppHandle,
    percent: impl Fn(&AppHandle) -> u16 + Send + 'static,
) {
    let app = app.clone();
    let _ = view.with_webview(move |v| {
        let to = factor(percent(&app));
        // SAFETY: on the web view's own thread.
        if let Err(e) = unsafe { v.controller().SetZoomFactor(to) } {
            tracing::warn!("a page kept its size: {e}");
        }
    });
}

#[cfg(not(windows))]
pub fn put(
    view: &tauri::Webview,
    app: &AppHandle,
    percent: impl Fn(&AppHandle) -> u16 + Send + 'static,
) {
    let _ = view.set_zoom(factor(percent(app)));
}

/// Follows a web view the person changes the size of with Ctrl and the wheel, which the engine
/// does by itself. `whose`: which side it shows now, if any; it goes back to 100% where none.
/// `zero`: Ctrl+0 is taken here, for a page that cannot take it itself.
#[cfg(windows)]
pub fn follow(
    app: &AppHandle,
    view: &tauri::Webview,
    zero: bool,
    whose: impl Fn(&AppHandle) -> Option<Side> + Send + 'static,
) {
    let (app, label) = (app.clone(), view.label().to_owned());
    let _ = view.with_webview(move |v| {
        // SAFETY: plain COM calls on the web view's own thread.
        if let Err(e) = unsafe { follow_view(&app, &v.controller(), label, zero, whose) } {
            tracing::warn!("the size of a page is not followed: {e}");
        }
    });
}

#[cfg(not(windows))]
pub fn follow(
    _: &AppHandle,
    _: &tauri::Webview,
    _: bool,
    _: impl Fn(&AppHandle) -> Option<Side> + Send + 'static,
) {
}

/// # Safety
/// On the thread `controller` was made on.
#[cfg(windows)]
pub unsafe fn follow_view(
    app: &AppHandle,
    controller: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    label: String,
    zero: bool,
    whose: impl Fn(&AppHandle) -> Option<Side> + Send + 'static,
) -> windows_core::Result<()> {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{AcceleratorKeyPressedEventHandler, ZoomFactorChangedEventHandler};
    use windows_core::Interface;

    let settings = controller.CoreWebView2()?.Settings()?;
    settings.SetIsZoomControlEnabled(true)?;
    // Two fingers on a touch screen are the page's own.
    if let Ok(more) = settings.cast::<ICoreWebView2Settings5>() {
        more.SetIsPinchZoomEnabled(false)?;
    }
    let mut token = 0i64;
    let at = app.clone();
    let whose = std::sync::Arc::new(whose);
    let asks = whose.clone();
    controller.add_ZoomFactorChanged(
        &ZoomFactorChangedEventHandler::create(Box::new(move |controller, _| {
            let Some(controller) = controller else {
                return Ok(());
            };
            let mut now = 1.0;
            controller
                .cast::<ICoreWebView2Controller>()?
                .ZoomFactor(&mut now)?;
            let now = (now * 100.0).round() as u16;
            let (app, side) = (at.clone(), asks(&at));
            let new = match side {
                Some(side) => note(&at, side, now),
                None => now != 100,
            };
            if new {
                if side.is_some() {
                    made(&label, now);
                }
                // Not from inside the engine's own call.
                let label = label.clone();
                tauri::async_runtime::spawn(async move {
                    match side {
                        Some(side) => {
                            follow_up(&app, side, Some(&label));
                            settle(&app, &label, side).await;
                        }
                        None => {
                            if let Some(v) = app.get_webview(&label) {
                                put(&v, &app, |_| 100);
                            }
                        }
                    }
                });
            }
            Ok(())
        })),
        &mut token,
    )?;
    if zero {
        let at = app.clone();
        controller.add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                use windows::Win32::UI::Input::KeyboardAndMouse::{
                    GetKeyState, VK_CONTROL, VK_MENU,
                };
                let Some(args) = args else { return Ok(()) };
                let (mut kind, mut vk) = (COREWEBVIEW2_KEY_EVENT_KIND::default(), 0u32);
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut vk)?;
                let down = |k: u16| GetKeyState(k.into()) < 0;
                if kind == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN
                    && matches!(vk, 0x30 | 0x60)
                    && down(VK_CONTROL.0)
                    && !down(VK_MENU.0)
                {
                    if let Some(side) = whose(&at) {
                        args.SetHandled(true)?;
                        let app = at.clone();
                        tauri::async_runtime::spawn(async move { change(&app, side, None) });
                    }
                }
                Ok(())
            })),
            &mut token,
        )?;
    }
    Ok(())
}

/// One of the app's own pages: its size, and the scale of the screen it is on.
pub fn page(app: &AppHandle, view: &tauri::Webview) {
    let label = view.label().to_owned();
    let own = label.clone();
    // The wheel over the browser's rows is for its pages; the page takes it (`browser/keys.ts`).
    follow(app, view, false, move |app| side_of(app, &own));
    #[cfg(windows)]
    {
        let (app, label) = (app.clone(), label.clone());
        let _ = view.with_webview(move |v| {
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller3;
            use webview2_com::RasterizationScaleChangedEventHandler;
            use windows_core::Interface;
            let note = {
                let label = label.clone();
                move |c: &ICoreWebView2Controller3| {
                    let mut now = 1.0;
                    // SAFETY: on the web view's own thread, as is the call below.
                    if unsafe { c.RasterizationScale(&mut now) }.is_ok() {
                        let mut all = lock(&SCALES);
                        all.retain(|(l, _)| *l != label);
                        all.push((label.clone(), now));
                    }
                }
            };
            let Ok(controller) = v.controller().cast::<ICoreWebView2Controller3>() else {
                return;
            };
            note(&controller);
            let mut token = 0i64;
            let _ = unsafe {
                controller.add_RasterizationScaleChanged(
                    &RasterizationScaleChangedEventHandler::create(Box::new(move |c, _| {
                        if let Some(c) = c.and_then(|c| c.cast().ok()) {
                            note(&c);
                        }
                        let app = app.clone();
                        tauri::async_runtime::spawn(async move { promptly::tell(&app) });
                        Ok(())
                    })),
                    &mut token,
                )
            };
        });
    }
    begins(&label);
    let own = label;
    keep(view, app, move |app| of_page(app, &own));
}

/// The vault's page (`web/mod.rs`): as large as Promptly while it lies in that.
#[cfg_attr(not(all(windows, feature = "browser")), allow(dead_code))]
pub fn vault(app: &AppHandle, view: &tauri::Webview) {
    begins(view.label());
    follow(app, view, true, |app| {
        promptly::vault_at(app).map(|_| Side::Promptly)
    });
    crate::web::vault_sized(app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_goes_by_steps_and_stops_at_the_ends() {
        assert_eq!((step(100, true), step(100, false)), (110, 90));
        assert_eq!((step(105, true), step(105, false)), (110, 100));
        assert_eq!((step(500, true), step(25, false)), (500, 25));
    }

    #[test]
    fn the_engine_s_own_steps_are_the_same_ones() {
        // Chromium's `kPresetZoomFactors`, which it goes by with the wheel, within what it takes
        // for the same.
        for (percent, theirs) in [(33, 0.33333), (67, 0.66667), (80, 0.8), (110, 1.1)] {
            assert!((factor(percent) - theirs).abs() < 0.001, "{percent}");
            assert_eq!((factor(percent) * 100.0).round() as u16, percent);
        }
    }

    #[test]
    fn each_side_has_its_own_and_a_bad_number_is_not_taken() {
        let mut s = Sizes::default();
        *s.of_mut(Side::Browser) = 80;
        assert_eq!(
            Side::ALL.map(|side| s.of(side)),
            [100, 80, 100],
            "Promptly, the browser, Projects"
        );
        let had: Sizes = serde_json::from_str(r#"{"projects":3,"browser":80}"#).unwrap();
        assert_eq!(had.sound(), s);
    }
}
