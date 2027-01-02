//! What `view.rs` needs of the engine, on a Mac.

use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::Rc;
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::{Retained, Weak};
use objc2::{msg_send, sel, MainThreadMarker, Message};
use objc2_app_kit::{
    NSAppearance, NSAppearanceCustomization, NSAppearanceNameAqua, NSAppearanceNameDarkAqua,
    NSEvent, NSEventMask, NSEventModifierFlags, NSEventType, NSView,
};
use objc2_web_kit::{WKFullscreenState, WKWebView};
use tauri::webview::WebviewBuilder;
use tauri::{Manager, Webview};
use url::Url;

use super::super::mac::tab::{self, Failed, Follows, Held as Keys, Way};
use super::super::mac::{self, ask, can, extend, native, on_main, page, save, tools, Held};
use super::super::tabs::{self, Life};
use super::super::{
    agent, arrange, change, close_tab, history, open_tab, peek, playing, select, shield, sites,
    tell, trouble, with, zoom, Space,
};
use super::{is_promptly, may_visit, waits_behind};

/// What every web view of the browser has in common. None takes the keyboard by being made.
pub fn profile(app: &Space, builder: WebviewBuilder<tauri::Wry>) -> WebviewBuilder<tauri::Wry> {
    let at = app.clone();
    let how = on_main(app, move |here| Held::new(mac::setting(&at, here)));
    let builder = builder.focused(false);
    match how {
        Some(how) => builder.with_webview_configuration(how.take()),
        None => builder,
    }
}

pub async fn cdp_within(
    view: &Webview,
    method: &'static str,
    params: serde_json::Value,
    seconds: u64,
) -> Option<serde_json::Value> {
    tools::run(view, method, params, seconds).await
}

thread_local! {
    /// What was held as a link of this tab was pressed. Counts once.
    static HELD: Cell<Option<(u32, Keys)>> = const { Cell::new(None) };
}

fn held(from: Option<u32>) -> Keys {
    let said = HELD.take().filter(|(id, _)| Some(*id) == from);
    said.map(|(_, k)| k).unwrap_or_default()
}

/// Was the link opened with ⌘ or the middle button? Then the tab opens behind this one.
pub fn in_the_back(app: &Space, from: Option<u32>) -> bool {
    let said = with(app, |i| i.pressed.take())
        .filter(|(id, _)| Some(*id) == from)
        .map(|(_, button)| button);
    let keys = held(from);
    waits_behind(keys.command, keys.shift, said, keys.middle)
}

/// Shift alone is held: a quick look at the link.
pub fn looks_only(from: Option<u32>) -> bool {
    let keys = held(from);
    if let Some(from) = from {
        HELD.set(Some((from, keys)));
    }
    keys.shift && !keys.command && !keys.middle
}

pub(super) fn middle_since() -> bool {
    false
}

/// WebKit keeps sites from following somebody from one to another by itself, in a private window
/// as everywhere. It is asked for all the same.
pub fn stop_trackers(v: &Webview) {
    native(v, |view, _| {
        // SAFETY: on the main thread, and only where it is there.
        unsafe {
            let store = view.configuration().websiteDataStore();
            if can(&store, sel!(_setResourceLoadStatisticsEnabled:)) {
                let _: () = msg_send![&store, _setResourceLoadStatisticsEnabled: true];
            }
        }
    });
}

pub fn look(v: &Webview, dark: bool) {
    native(v, move |view, _| {
        // SAFETY: the names are the system's own.
        let name = unsafe {
            match dark {
                true => NSAppearanceNameDarkAqua,
                false => NSAppearanceNameAqua,
            }
        };
        view.setAppearance(NSAppearance::appearanceNamed(name).as_deref());
    });
}

/// WebKit slows a page down by itself once it is out of sight. Here it is only written down.
pub fn pause(app: &Space, _: &Webview, id: u32) {
    let changed = with(app, |i| {
        let shown = i.visible.contains(&id);
        let t = i.book.get_mut(id).filter(|_| !shown);
        t.map(|t| t.life = Life::Paused).is_some()
    });
    if changed {
        tell(app);
    }
}

pub fn mute(view: &Webview, on: bool) {
    native(view, move |view, _| {
        if can(view, sel!(_setPageMuted:)) {
            // SAFETY: on the main thread. The first bit: what it plays.
            let _: () = unsafe { msg_send![view, _setPageMuted: usize::from(on)] };
        }
    });
}

/// Something in the page said that it began to sound, or stopped. The engine knows a moment later.
pub fn sounds(app: &Space, view: &WKWebView, id: u32) {
    let (app, view) = (app.clone(), Held::new(Weak::from_retained(&view.retain())));
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let at = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(view) = view.take().load() {
                hear(&at, &view, id);
            }
        });
    });
}

fn hear(app: &Space, view: &WKWebView, id: u32) {
    if !can(view, sel!(_isPlayingAudio)) {
        return;
    }
    // SAFETY: on the main thread.
    let on: bool = unsafe { msg_send![view, _isPlayingAudio] };
    if with(app, |i| i.book.get(id).is_some_and(|t| t.sound != on)) {
        change(app, id, |t| t.sound = on);
        playing::heard(app, on);
    }
}

/// Follows what Tauri does not pass on.
pub(super) fn watch(app: &Space, view: &Webview, id: u32, own: bool) {
    let app = app.clone();
    native(view, move |view, here| {
        page::follow(&app, view, here, id);
        // The Promptly apps are not for extensions, whose ways are all to the rest of the web.
        if !own {
            extend::opened(&app, view, here, id);
        }
        zoom::follow(&app, view, id);
        keys(&app, view, here, Some(id));
        tab::follow(
            view,
            here,
            Tab {
                app,
                id,
                own,
                url: RefCell::default(),
                title: RefCell::default(),
                busy: Cell::default(),
                full: Cell::default(),
            },
        );
    });
}

struct Tab {
    app: Space,
    id: u32,
    own: bool,
    /// The address the tab was last told of.
    url: RefCell<String>,
    title: RefCell<String>,
    busy: Cell<bool>,
    full: Cell<bool>,
}

impl Tab {
    fn kept(&self, view: &WKWebView) -> String {
        // SAFETY: on the main thread, where web views live.
        let title = unsafe { view.title() };
        crate::checks::clamp_text(&title.map(|t| t.to_string()).unwrap_or_default(), 200)
    }

    /// The page is over the whole screen, which WebKit does by itself: it lends the web view to a
    /// window of its own. Until it is back nothing of ours touches it.
    fn full(&self, view: &WKWebView) {
        // SAFETY: on the main thread.
        let on = unsafe { view.fullscreenState() } != WKFullscreenState::NotInFullscreen;
        if self.full.replace(on) == on {
            return;
        }
        with(&self.app, |i| match on {
            true => i.full = Some(self.id),
            false => i.full = i.full.filter(|id| *id != self.id),
        });
        tell(&self.app);
        if !on {
            let app = self.app.clone();
            tauri::async_runtime::spawn(async move { arrange(&app) });
        }
    }
}

impl Follows for Tab {
    fn elsewhere(&self, to: &Url, way: &Way) -> bool {
        let (app, id) = (&self.app, self.id);
        if !may_visit(app, to) {
            return false;
        }
        HELD.set(Some((id, way.held)));
        if agent::takes(app, id, to) {
            return true;
        }
        opens(app, Some(id), to.clone());
        true
    }

    /// A pinned tab stays on its site: what leads elsewhere opens in a tab of its own. So does
    /// one of the Promptly apps, whose profile is not for the rest of the web.
    fn goes(&self, view: &WKWebView, to: &Url, way: &Way) -> bool {
        let (app, id) = (&self.app, self.id);
        if trouble::no_port(to) {
            // SAFETY: on the main thread, where web views live.
            let held = unsafe { view.backForwardList().currentItem() }.is_some();
            trouble::no_way(app, id, to, held);
            return false;
        }
        let pin = with(app, |i| {
            i.book.get(id).and_then(|t| match &t.home {
                Some(home) if t.pinned => Some((home.clone(), t.url.clone())),
                _ => self.own.then(|| (t.url.clone(), t.url.clone())),
            })
        });
        let Some((home, now)) = pin else { return true };
        if !tabs::leaves_pin(&home, &now, to, way.by_hand, way.posts) {
            return true;
        }
        if agent::takes(app, id, to) {
            return false;
        }
        HELD.set(Some((id, way.held)));
        let front = !in_the_back(app, Some(id));
        let (at, to) = (app.clone(), to.clone());
        tauri::async_runtime::spawn(async move {
            let _ = open_tab(&at, Some(to), front).await;
        });
        false
    }

    fn left_alone(&self, to: &Url) -> bool {
        shield::left_alone(&self.app, to)
    }

    fn starts(&self, nav: u64, way: &Way) {
        let (app, id) = (&self.app, self.id);
        if !self.own {
            let kind = match way {
                w if w.reload => history::Kind::Reload,
                w if w.back_or_forward => history::Kind::BackOrForward,
                _ => history::Kind::New,
            };
            let starts = history::Step::Starts {
                nav,
                url: way.to.clone(),
                kind,
                by_hand: way.by_hand,
                redirected: way.redirected,
                agent: agent::acts_in(app, id),
            };
            history::step(app, id, starts);
        }
        trouble::begins(app, id, nav, way.to.clone(), way.posts, false);
    }

    fn comes(&self, _: u64, url: String) {
        let url = shield::plain(url);
        if url != "about:blank" && !url.is_empty() {
            self.url.replace(url.clone());
            change(&self.app, self.id, |t| t.url = url);
        }
        trouble::comes(&self.app, self.id);
    }

    fn ends(&self, nav: u64, http: i32, empty: bool) {
        let blank = http >= 400 && empty;
        if http >= 400 && !self.own {
            history::step(&self.app, self.id, history::Step::Failed { nav });
        }
        if blank {
            with(&self.app, |i| i.failed.insert(self.id));
        }
        trouble::ended(&self.app, self.id, nav, !blank, 0, http, |_| false);
    }

    fn fails(&self, nav: u64, how: Failed) {
        let (app, id) = (&self.app, self.id);
        if how.broke {
            if !self.own {
                history::step(app, id, history::Step::Failed { nav });
            }
            with(app, |i| i.failed.insert(id));
        }
        trouble::ended(app, id, nav, false, how.status, 0, |_| how.held);
    }

    fn changed(&self, view: &WKWebView, under_way: bool) {
        let (app, id) = (&self.app, self.id);
        // While another page is on its way the web view says where it is going.
        let url = shield::plain(tab::address(view));
        let mut told = false;
        if !under_way && !url.is_empty() && url != "about:blank" && *self.url.borrow() != url {
            let first = self.url.replace(url.clone()).is_empty();
            change(app, id, |t| t.url = url.clone());
            told = true;
            if !self.own && !first {
                let moved = history::Step::Moved {
                    url,
                    title: self.kept(view),
                    agent: agent::acts_in(app, id),
                };
                history::step(app, id, moved);
            }
        }
        let title = self.kept(view);
        if !under_way && *self.title.borrow() != title {
            self.title.replace(title.clone());
            told = true;
            if !self.own {
                history::step(app, id, history::Step::Title(title));
            }
        }
        // SAFETY: on the main thread.
        let busy = unsafe { view.isLoading() };
        if self.busy.replace(busy) != busy || told {
            if let Some(here) = MainThreadMarker::new() {
                extend::changed(app, here, id);
            }
        }
        // SAFETY: on the main thread.
        let (back, forward) = unsafe { (view.canGoBack(), view.canGoForward()) };
        if with(app, |i| {
            i.book
                .get(id)
                .is_some_and(|t| (t.back, t.forward) != (back, forward))
        }) {
            change(app, id, |t| (t.back, t.forward) = (back, forward));
        }
        hear(app, view, id);
        self.full(view);
    }

    fn crashed(&self) {
        trouble::crashes(&self.app, self.id);
    }

    fn closes(&self) {
        let (app, id) = (self.app.clone(), self.id);
        tauri::async_runtime::spawn(async move {
            let _ = close_tab(&app, id).await;
        });
    }

    fn window_asked(&self, to: &str, way: &Way) {
        HELD.set(Some((self.id, way.held)));
        shield::window_asked(&self.app, self.id, to.to_owned(), way.by_hand);
    }

    fn trusts(&self, site: &str, print: &dyn Fn() -> Option<String>) -> bool {
        trouble::trusts(&self.app, site, print)
    }

    fn distrusts(&self, site: &str, print: Option<String>) {
        if let Some(print) = print {
            with(&self.app, |i| i.refused.insert(site.to_owned(), print));
        }
    }

    fn listens(
        &self,
        view: &WKWebView,
        here: MainThreadMarker,
        site: &str,
        camera: bool,
        microphone: bool,
        done: Rc<dyn Fn(bool)>,
    ) {
        let (app, id) = (self.app.clone(), self.id);
        let done = move |yes: bool| {
            if yes {
                change(&app, id, |t| t.calling = true);
            }
            done(yes);
        };
        let kinds: Vec<&'static str> = [("camera", camera), ("microphone", microphone)]
            .into_iter()
            .filter_map(|(name, on)| on.then_some(name))
            .collect();
        permit(&self.app, view, here, site, kinds, done);
    }

    fn stopped(&self, url: &str) {
        shield::heard_stopped(&self.app, self.id, url);
    }

    fn saves(&self, name: &str, data: Vec<u8>) {
        let from = self.url.borrow().clone();
        save::keep(&self.app, name, data, &from);
    }
}

/// A link that was pressed to be opened somewhere else.
fn opens(app: &Space, from: Option<u32>, url: Url) {
    let app_ = app.clone();
    if peek::asked(app, from) {
        tauri::async_runtime::spawn(async move {
            if let Err(e) = peek::begin(&app_, url).await {
                tracing::warn!("a link could not be looked at: {e}");
            }
        });
        return;
    }
    let front = !in_the_back(app, from);
    tauri::async_runtime::spawn(async move {
        let _ = open_tab(&app_, Some(url), front).await;
    });
}

/// Whether a site may use the camera or the microphone: as the person said before, or asked now.
fn permit(
    app: &Space,
    view: &WKWebView,
    here: MainThreadMarker,
    site: &str,
    kinds: Vec<&'static str>,
    done: impl Fn(bool) + 'static,
) {
    if Url::parse(site).is_ok_and(|u| is_promptly(app, &u)) {
        return done(true);
    }
    let said: Vec<Option<bool>> = kinds.iter().map(|k| sites::said(app, site, k)).collect();
    if said.contains(&Some(false)) {
        return done(false);
    }
    let open: Vec<&'static str> = (kinds.iter().zip(&said))
        .filter(|(_, said)| said.is_none())
        .map(|(k, _)| *k)
        .collect();
    if open.iter().any(|k| sites::refuses(app, site, k)) {
        return done(false);
    }
    if open.is_empty() {
        return done(true);
    }
    let host = site.split_once("://").map_or(site, |(_, host)| host);
    let q = ask::Question {
        title: format!("{host} wants to use your {}", open.join(" and ")),
        text: "You can change this later in the browser's settings.".into(),
        yes: "Allow",
        no: Some("Don't Allow"),
    };
    let (app, site) = (app.clone(), site.to_owned());
    let key = format!("{}|{site}|{}", app.no(), open.join("+"));
    ask::once(view, here, key, q, done, move |yes| {
        for kind in &open {
            sites::keep(&app, &site, kind, Some(yes));
        }
    });
}

// ---- windows of a page's own -------------------------------------------------------------------------

struct Popup {
    app: Space,
    window: String,
}

impl Follows for Popup {
    fn closes(&self) {
        if let Some(w) = self.app.get_webview_window(&self.window) {
            let _ = w.destroy();
        }
    }

    fn left_alone(&self, to: &Url) -> bool {
        shield::left_alone(&self.app, to)
    }

    fn trusts(&self, site: &str, print: &dyn Fn() -> Option<String>) -> bool {
        trouble::trusts(&self.app, site, print)
    }

    fn listens(
        &self,
        view: &WKWebView,
        here: MainThreadMarker,
        site: &str,
        camera: bool,
        microphone: bool,
        done: Rc<dyn Fn(bool)>,
    ) {
        let kinds: Vec<&'static str> = [("camera", camera), ("microphone", microphone)]
            .into_iter()
            .filter_map(|(name, on)| on.then_some(name))
            .collect();
        permit(&self.app, view, here, site, kinds, move |yes| done(yes));
    }

    fn saves(&self, name: &str, data: Vec<u8>) {
        save::keep(&self.app, name, data, "about:blank");
    }
}

/// A small window that a page opened: it can say something, ask, and close itself.
pub(super) fn follow_popup(app: &Space, window: &tauri::WebviewWindow) {
    let (app, name) = (app.clone(), window.label().to_owned());
    native(window.as_ref(), move |view, here| {
        tab::follow(view, here, Popup { app, window: name });
    });
}

// ---- keys ---------------------------------------------------------------------------------------------

struct Listens {
    view: Weak<WKWebView>,
    app: Space,
    id: Option<u32>,
}

thread_local! {
    static LISTENS: RefCell<Vec<Listens>> = const { RefCell::new(Vec::new()) };
}

/// The browser's shortcuts, while the keyboard is in this web view. `id`: the tab it is.
pub fn keys(app: &Space, view: &WKWebView, here: MainThreadMarker, id: Option<u32>) {
    LISTENS.with_borrow_mut(|all| {
        all.retain(|l| l.view.load().is_some());
        all.push(Listens {
            view: Weak::from_retained(&view.retain()),
            app: app.clone(),
            id,
        });
    });
    listen(here);
}

/// Once for the whole app: every key and click goes by here before a page or a menu has it.
fn listen(_: MainThreadMarker) {
    thread_local! {
        static ON: Cell<bool> = const { Cell::new(false) };
    }
    if ON.replace(true) {
        return;
    }
    let sees = RcBlock::new(|event: NonNull<NSEvent>| -> *mut NSEvent {
        // SAFETY: the system hands over an event that lives for the length of this call.
        let e = unsafe { event.as_ref() };
        let taken = match e.r#type() {
            NSEventType::KeyDown => pressed(e),
            _ => {
                clicked(e);
                false
            }
        };
        match taken {
            true => std::ptr::null_mut(),
            false => event.as_ptr(),
        }
    });
    // SAFETY: the block lives as long as the app, as nobody takes it away again.
    let kept = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::KeyDown | NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown,
            &sees,
        )
    };
    match kept {
        Some(kept) => std::mem::forget(kept),
        None => tracing::warn!("the browser's keys are not heard"),
    }
}

/// The web view this view is, or lies in, when it is one that listens.
fn whose(view: Option<Retained<NSView>>) -> Option<(Retained<WKWebView>, Space, Option<u32>)> {
    let mut now = view;
    while let Some(v) = now {
        let found = LISTENS.with_borrow(|all| {
            all.iter().find_map(|l| {
                let web = l.view.load()?;
                let same = std::ptr::eq(Retained::as_ptr(&web).cast::<NSView>(), &*v);
                same.then(|| (web, l.app.clone(), l.id))
            })
        });
        if found.is_some() {
            return found;
        }
        // SAFETY: on the main thread, where views live.
        now = unsafe { v.superview() };
    }
    None
}

/// The page of a split that is clicked in is the one the address box is about.
fn clicked(e: &NSEvent) {
    let here = MainThreadMarker::new();
    let under = here
        .and_then(|here| e.window(here))
        .and_then(|w| w.contentView())
        .and_then(|v| v.hitTest(e.locationInWindow()));
    let Some((_, app, Some(id))) = whose(under) else {
        return;
    };
    if with(&app, |i| {
        i.book.active != Some(id) && i.book.shown().contains(&id)
    }) {
        tauri::async_runtime::spawn(async move {
            let _ = select(&app, id, false).await;
        });
    }
}

fn pressed(e: &NSEvent) -> bool {
    let at = MainThreadMarker::new()
        .and_then(|here| e.window(here))
        .and_then(|w| w.firstResponder())
        .and_then(|r| r.downcast::<NSView>().ok());
    let Some((view, app, id)) = whose(at) else {
        return false;
    };
    let code = e.keyCode();
    if code == 53 && peek::escape(&app, id) {
        return true;
    }
    let flags = e.modifierFlags();
    let down = |f: NSEventModifierFlags| flags.contains(f);
    let held = Down {
        command: down(NSEventModifierFlags::Command),
        shift: down(NSEventModifierFlags::Shift),
        option: down(NSEventModifierFlags::Option),
        control: down(NSEventModifierFlags::Control),
    };
    let letter = e
        .charactersIgnoringModifiers()
        .map(|s| s.to_string().to_lowercase())
        .unwrap_or_default();
    if let (Some(what), true) = (own(&letter, code, held), id.is_some()) {
        // SAFETY: on the main thread, with the web view that has the keyboard.
        unsafe {
            match what {
                Own::Back => drop(view.goBack()),
                Own::Forward => drop(view.goForward()),
                Own::Anew => drop(view.reloadFromOrigin()),
                Own::Again => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = super::super::once_more(&app, id).await;
                    });
                }
                Own::Print => tab::print(&view),
            }
        }
        return true;
    }
    match shortcut(&letter, code, held).filter(|w| super::there(&app, w)) {
        Some(what) => {
            super::does(&app, id, &what);
            true
        }
        None => false,
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct Down {
    command: bool,
    shift: bool,
    option: bool,
    control: bool,
}

/// What WebView2 does by itself, and WebKit leaves to the browser.
#[derive(Debug, PartialEq)]
enum Own {
    Back,
    Forward,
    Again,
    Anew,
    Print,
}

fn own(letter: &str, _: u16, d: Down) -> Option<Own> {
    if !d.command || d.option || d.control {
        return None;
    }
    Some(match (letter, d.shift) {
        ("[", false) => Own::Back,
        ("]", false) => Own::Forward,
        ("r", false) => Own::Again,
        ("r", true) => Own::Anew,
        ("p", false) => Own::Print,
        _ => return None,
    })
}

/// The browser's shortcuts as they are on a Mac. The page's side of them is in `keys.ts`.
fn shortcut(letter: &str, code: u16, d: Down) -> Option<String> {
    /// The keys above the letters and at the side, in the system's own numbers: a digit's sign
    /// is another one with Shift, and in other countries.
    const DIGITS: [u16; 9] = [18, 19, 20, 21, 23, 22, 26, 28, 25];
    const AT_THE_SIDE: [u16; 9] = [83, 84, 85, 86, 87, 88, 89, 91, 92];
    const TAB: u16 = 48;
    const DELETE: u16 = 51;
    const F3: u16 = 99;
    if code == TAB && d.control && !d.command && !d.option {
        return Some(if d.shift { "previous" } else { "next" }.into());
    }
    if code == F3 && !d.command && !d.option && !d.control {
        return Some(if d.shift { "find-back" } else { "find-on" }.into());
    }
    if !d.command || d.control {
        return None;
    }
    let digit = (DIGITS.iter().chain(&AT_THE_SIDE))
        .position(|k| *k == code)
        .map(|n| n % 9 + 1);
    if let (Some(n), false) = (digit, d.shift) {
        // With ⌘ and Shift some of them take a picture of the screen.
        return Some(match d.option {
            true => format!("profile-{n}"),
            false => format!("tab-{n}"),
        });
    }
    let what = match (letter, d.shift, d.option) {
        ("t", false, false) => "new",
        ("t", true, false) => "reopen",
        ("w", false, false) => "close",
        ("l", false, false) => "address",
        ("d", false, false) => "bookmark",
        ("j", _, false) => "downloads",
        ("f", false, false) => "find",
        ("g", false, false) => "find-on",
        ("g", true, false) => "find-back",
        ("=" | "+", _, false) => "zoom-in",
        ("-" | "_", _, false) => "zoom-out",
        ("0", false, false) => "zoom-reset",
        // ⌘H hides the app.
        ("y", false, false) => "history",
        ("y", true, false) => "vault:open-menu",
        ("e", true, false) => "chat",
        ("l", true, false) => "vault:fill-last",
        ("g", false, true) => "vault:generate",
        ("n", true, false) => "private",
        ("m", true, false) => "profiles",
        ("}" | "]", true, false) => "next",
        ("{" | "[", true, false) => "previous",
        _ if code == DELETE && d.shift && !d.option => "clear-data",
        // ⌥⌘ and an arrow.
        _ if code == 124 && d.option && !d.shift => "next",
        _ if code == 123 && d.option && !d.shift => "previous",
        _ => return None,
    };
    Some(what.to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    const COMMAND: Down = Down {
        command: true,
        shift: false,
        option: false,
        control: false,
    };

    #[test]
    fn the_keys_are_those_of_a_mac() {
        let of = |l: &str, code, d| shortcut(l, code, d);
        let shift = Down {
            shift: true,
            ..COMMAND
        };
        let option = Down {
            option: true,
            ..COMMAND
        };
        let control = Down {
            control: true,
            ..Down::default()
        };
        assert_eq!(of("t", 17, COMMAND).as_deref(), Some("new"));
        assert_eq!(of("t", 17, control), None);
        assert_eq!(of("c", 8, COMMAND), None);
        assert_eq!(of("3", 20, COMMAND).as_deref(), Some("tab-3"));
        assert_eq!(of("3", 20, option).as_deref(), Some("profile-3"));
        // A picture of the screen.
        assert_eq!(of("#", 20, shift), None);
        assert_eq!(of("0", 29, COMMAND).as_deref(), Some("zoom-reset"));
        assert_eq!(of("\t", 48, control).as_deref(), Some("next"));
        assert_eq!(of("h", 4, COMMAND), None);
        assert_eq!(own("r", 15, COMMAND), Some(Own::Again));
        assert_eq!(own("r", 15, shift), Some(Own::Anew));
    }
}
