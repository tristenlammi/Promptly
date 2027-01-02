//! Extensions in WebKit: the Passwords one and the ad blocker. Each space has a controller of its
//! own, that keeps what its extensions keep apart from what sites do. Extensions know tabs and a
//! window only as the app tells of them here. They need macOS 15.4; before that the browser goes
//! without them.

use std::cell::{Cell, RefCell};
use std::path::{Path, PathBuf};
use std::ptr::NonNull;

use block2::{DynBlock, RcBlock};
use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyClass, AnyObject, ProtocolObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
use objc2_foundation::{
    NSArray, NSDate, NSError, NSObject, NSObjectProtocol, NSRect, NSSet, NSString, NSURLRequest,
    NSURL, NSUUID,
};
use objc2_web_kit::{
    WKContentRuleList, WKContentRuleListStore, WKUserContentController, WKWebExtension,
    WKWebExtensionContext, WKWebExtensionContextPermissionStatus, WKWebExtensionController,
    WKWebExtensionControllerConfiguration, WKWebExtensionControllerDelegate,
    WKWebExtensionMatchPattern, WKWebExtensionPermission, WKWebExtensionTab,
    WKWebExtensionTabChangedProperties, WKWebExtensionTabConfiguration, WKWebExtensionWindow,
    WKWebExtensionWindowConfiguration, WKWebExtensionWindowType, WKWebView, WKWebViewConfiguration,
    WKWebsiteDataStore,
};
use tauri::webview::WebviewBuilder;
use tauri::{AppHandle, Manager, Webview};
use url::Url;

use super::super::{close_tab, open_tab, passwords, select, view, with, Space};
use super::{asked, asked_here, can, made, on_main, place, text, Held};
use crate::state::Shell;

/// Whether this Mac's WebKit has them.
pub fn there() -> bool {
    AnyClass::get(c"WKWebExtensionController").is_some()
}

fn no(why: &str) -> Retained<NSError> {
    let domain = text("org.promptly.app");
    let about: Retained<objc2_foundation::NSDictionary<NSString, AnyObject>> =
        objc2_foundation::NSDictionary::from_slices(
            &[&*text("NSLocalizedDescription")],
            &[text(why).as_ref()],
        );
    // SAFETY: the one value is text, as its key says.
    unsafe { NSError::errorWithDomain_code_userInfo(&domain, 1, Some(&about)) }
}

// ---- a tab and the window, as an extension sees them ---------------------------------------------

pub struct TabIvars {
    app: Space,
    id: u32,
    view: Weak<WKWebView>,
    window: Weak<Window>,
}

define_class!(
    // SAFETY: nothing of `NSObject` is done differently here.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = TabIvars]
    pub struct Tab;

    unsafe impl NSObjectProtocol for Tab {}

    unsafe impl WKWebExtensionTab for Tab {
        #[unsafe(method_id(windowForWebExtensionContext:))]
        unsafe fn window(
            &self,
            _: &WKWebExtensionContext,
        ) -> Option<Retained<ProtocolObject<dyn WKWebExtensionWindow>>> {
            self.ivars()
                .window
                .load()
                .map(ProtocolObject::from_retained)
        }

        #[unsafe(method(indexInWindowForWebExtensionContext:))]
        unsafe fn index(&self, _: &WKWebExtensionContext) -> usize {
            let at = self.ivars();
            let all = at.window.load().map(|w| w.order()).unwrap_or_default();
            all.iter().position(|t| t.ivars().id == at.id).unwrap_or(0)
        }

        #[unsafe(method_id(webViewForWebExtensionContext:))]
        unsafe fn view(&self, _: &WKWebExtensionContext) -> Option<Retained<WKWebView>> {
            self.ivars().view.load()
        }

        #[unsafe(method_id(titleForWebExtensionContext:))]
        unsafe fn title(&self, _: &WKWebExtensionContext) -> Option<Retained<NSString>> {
            self.ivars().view.load().and_then(|v| unsafe { v.title() })
        }

        #[unsafe(method_id(urlForWebExtensionContext:))]
        unsafe fn url(&self, _: &WKWebExtensionContext) -> Option<Retained<NSURL>> {
            self.ivars().view.load().and_then(|v| unsafe { v.URL() })
        }

        #[unsafe(method(isLoadingCompleteForWebExtensionContext:))]
        unsafe fn done(&self, _: &WKWebExtensionContext) -> bool {
            unsafe { self.ivars().view.load().is_none_or(|v| !v.isLoading()) }
        }

        #[unsafe(method(isPinnedForWebExtensionContext:))]
        unsafe fn pinned(&self, _: &WKWebExtensionContext) -> bool {
            let at = self.ivars();
            with(&at.app, |i| i.book.get(at.id).is_some_and(|t| t.pinned))
        }

        #[unsafe(method(isSelectedForWebExtensionContext:))]
        unsafe fn selected(&self, _: &WKWebExtensionContext) -> bool {
            let at = self.ivars();
            with(&at.app, |i| i.book.active == Some(at.id))
        }

        // The Passwords extension goes by the address of a page, and it may have it for each.
        #[unsafe(method(shouldGrantPermissionsOnUserGestureForWebExtensionContext:))]
        unsafe fn grants(&self, _: &WKWebExtensionContext) -> bool {
            true
        }

        #[unsafe(method(loadURL:forWebExtensionContext:completionHandler:))]
        unsafe fn load(
            &self,
            url: &NSURL,
            _: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut NSError)>,
        ) {
            let to = url
                .absoluteString()
                .and_then(|u| Url::parse(&u.to_string()).ok());
            let to = to.filter(|u| {
                matches!(u.scheme(), "http" | "https") && view::may_visit(&self.ivars().app, u)
            });
            match (self.ivars().view.load(), to) {
                (Some(v), Some(to)) => {
                    if let Some(to) = NSURL::URLWithString(&text(to.as_str())) {
                        unsafe { v.loadRequest(&NSURLRequest::requestWithURL(&to)) };
                    }
                    done.call((std::ptr::null_mut(),));
                }
                _ => done.call((Retained::as_ptr(&no("That cannot be opened.")).cast_mut(),)),
            }
        }

        #[unsafe(method(activateForWebExtensionContext:completionHandler:))]
        unsafe fn activate(
            &self,
            _: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut NSError)>,
        ) {
            let (app, id) = (self.ivars().app.clone(), self.ivars().id);
            tauri::async_runtime::spawn(async move {
                let _ = select(&app, id, true).await;
            });
            done.call((std::ptr::null_mut(),));
        }

        #[unsafe(method(closeForWebExtensionContext:completionHandler:))]
        unsafe fn close(&self, _: &WKWebExtensionContext, done: &DynBlock<dyn Fn(*mut NSError)>) {
            let (app, id) = (self.ivars().app.clone(), self.ivars().id);
            tauri::async_runtime::spawn(async move {
                let _ = close_tab(&app, id).await;
            });
            done.call((std::ptr::null_mut(),));
        }
    }
);

pub struct WindowIvars {
    app: Space,
    tabs: RefCell<Vec<Retained<Tab>>>,
    /// The one the extensions were last told is in front.
    active: Cell<Option<u32>>,
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = WindowIvars]
    pub struct Window;

    unsafe impl NSObjectProtocol for Window {}

    unsafe impl WKWebExtensionWindow for Window {
        #[unsafe(method_id(tabsForWebExtensionContext:))]
        unsafe fn tabs(
            &self,
            _: &WKWebExtensionContext,
        ) -> Retained<NSArray<ProtocolObject<dyn WKWebExtensionTab>>> {
            let all: Vec<_> = self
                .order()
                .into_iter()
                .map(ProtocolObject::from_retained)
                .collect();
            NSArray::from_retained_slice(&all)
        }

        #[unsafe(method_id(activeTabForWebExtensionContext:))]
        unsafe fn active(
            &self,
            _: &WKWebExtensionContext,
        ) -> Option<Retained<ProtocolObject<dyn WKWebExtensionTab>>> {
            let id = with(&self.ivars().app, |i| i.book.active);
            id.and_then(|id| self.tab(id))
                .map(ProtocolObject::from_retained)
        }

        #[unsafe(method(windowTypeForWebExtensionContext:))]
        unsafe fn kind(&self, _: &WKWebExtensionContext) -> WKWebExtensionWindowType {
            WKWebExtensionWindowType::Normal
        }

        #[unsafe(method(isPrivateForWebExtensionContext:))]
        unsafe fn private(&self, _: &WKWebExtensionContext) -> bool {
            self.ivars().app.is_private()
        }

        #[unsafe(method(frameForWebExtensionContext:))]
        unsafe fn frame(&self, _: &WKWebExtensionContext) -> NSRect {
            self.native().map_or(NSRect::ZERO, |w| w.frame())
        }

        #[unsafe(method(screenFrameForWebExtensionContext:))]
        unsafe fn screen(&self, _: &WKWebExtensionContext) -> NSRect {
            self.native()
                .and_then(|w| w.screen())
                .map_or(NSRect::ZERO, |s| s.frame())
        }

        #[unsafe(method(focusForWebExtensionContext:completionHandler:))]
        unsafe fn focus(&self, _: &WKWebExtensionContext, done: &DynBlock<dyn Fn(*mut NSError)>) {
            done.call((std::ptr::null_mut(),));
        }
    }
);

impl Window {
    fn tab(&self, id: u32) -> Option<Retained<Tab>> {
        let all = self.ivars().tabs.borrow();
        all.iter().find(|t| t.ivars().id == id).cloned()
    }

    /// As they stand in the list of tabs.
    fn order(&self) -> Vec<Retained<Tab>> {
        let ids: Vec<u32> = with(&self.ivars().app, |i| {
            i.book.tabs.iter().map(|t| t.id).collect()
        });
        let mut all = self.ivars().tabs.borrow().clone();
        all.sort_by_key(|t| {
            ids.iter()
                .position(|id| *id == t.ivars().id)
                .unwrap_or(usize::MAX)
        });
        all
    }

    fn native(&self) -> Option<Retained<objc2_app_kit::NSWindow>> {
        let all = self.ivars().tabs.borrow();
        all.iter().find_map(|t| t.ivars().view.load()?.window())
    }
}

// ---- what an extension asks of the browser --------------------------------------------------------

pub struct HostIvars {
    /// `None`: of a web view outside of the person's tabs, which has no tabs to tell of.
    window: Option<Retained<Window>>,
}

define_class!(
    // SAFETY: as above.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = HostIvars]
    pub struct Host;

    unsafe impl NSObjectProtocol for Host {}

    unsafe impl WKWebExtensionControllerDelegate for Host {
        #[unsafe(method_id(webExtensionController:openWindowsForExtensionContext:))]
        unsafe fn windows(
            &self,
            _: &WKWebExtensionController,
            _: &WKWebExtensionContext,
        ) -> Retained<NSArray<ProtocolObject<dyn WKWebExtensionWindow>>> {
            let all: Vec<_> = self
                .ivars()
                .window
                .iter()
                .cloned()
                .map(ProtocolObject::from_retained)
                .collect();
            NSArray::from_retained_slice(&all)
        }

        #[unsafe(method_id(webExtensionController:focusedWindowForExtensionContext:))]
        unsafe fn focused(
            &self,
            _: &WKWebExtensionController,
            _: &WKWebExtensionContext,
        ) -> Option<Retained<ProtocolObject<dyn WKWebExtensionWindow>>> {
            self.ivars()
                .window
                .clone()
                .map(ProtocolObject::from_retained)
        }

        #[unsafe(method(webExtensionController:openNewTabUsingConfiguration:forExtensionContext:completionHandler:))]
        unsafe fn new_tab(
            &self,
            _: &WKWebExtensionController,
            how: &WKWebExtensionTabConfiguration,
            from: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut ProtocolObject<dyn WKWebExtensionTab>, *mut NSError)>,
        ) {
            let url = unsafe { how.url() }
                .and_then(|u| u.absoluteString())
                .map(|u| u.to_string());
            match self.opens(from, url.as_deref(), unsafe { how.shouldBeActive() }) {
                true => done.call((std::ptr::null_mut(), std::ptr::null_mut())),
                false => done.call((
                    std::ptr::null_mut(),
                    Retained::as_ptr(&no("That cannot be opened.")).cast_mut(),
                )),
            }
        }

        // There are no windows of an extension's own here. What it would show in one it asks the
        // app for (`bridge.rs`).
        #[unsafe(method(webExtensionController:openNewWindowUsingConfiguration:forExtensionContext:completionHandler:))]
        unsafe fn new_window(
            &self,
            _: &WKWebExtensionController,
            how: &WKWebExtensionWindowConfiguration,
            from: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(*mut ProtocolObject<dyn WKWebExtensionWindow>, *mut NSError)>,
        ) {
            let url = unsafe { how.tabURLs() }
                .firstObject()
                .and_then(|u| u.absoluteString())
                .map(|u| u.to_string());
            let web = url.as_deref().is_some_and(|u| u.starts_with("http"));
            match web && self.opens(from, url.as_deref(), true) {
                true => done.call((std::ptr::null_mut(), std::ptr::null_mut())),
                false => done.call((
                    std::ptr::null_mut(),
                    Retained::as_ptr(&no("There are no such windows.")).cast_mut(),
                )),
            }
        }

        // Everything it says it needs it was given as it was loaded.
        #[unsafe(method(webExtensionController:promptForPermissions:inTab:forExtensionContext:completionHandler:))]
        unsafe fn may(
            &self,
            _: &WKWebExtensionController,
            what: &NSSet<WKWebExtensionPermission>,
            _: Option<&ProtocolObject<dyn WKWebExtensionTab>>,
            _: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<WKWebExtensionPermission>>, *mut NSDate)>,
        ) {
            done.call((NonNull::from(what), std::ptr::null_mut()));
        }

        #[unsafe(method(webExtensionController:promptForPermissionToAccessURLs:inTab:forExtensionContext:completionHandler:))]
        unsafe fn may_visit(
            &self,
            _: &WKWebExtensionController,
            what: &NSSet<NSURL>,
            _: Option<&ProtocolObject<dyn WKWebExtensionTab>>,
            _: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<NSURL>>, *mut NSDate)>,
        ) {
            done.call((NonNull::from(what), std::ptr::null_mut()));
        }

        #[unsafe(method(webExtensionController:promptForPermissionMatchPatterns:inTab:forExtensionContext:completionHandler:))]
        unsafe fn may_match(
            &self,
            _: &WKWebExtensionController,
            what: &NSSet<WKWebExtensionMatchPattern>,
            _: Option<&ProtocolObject<dyn WKWebExtensionTab>>,
            _: &WKWebExtensionContext,
            done: &DynBlock<dyn Fn(NonNull<NSSet<WKWebExtensionMatchPattern>>, *mut NSDate)>,
        ) {
            done.call((NonNull::from(what), std::ptr::null_mut()));
        }

        // What WebKit has no part for: the browser's bookmarks and history (`extras.rs`).
        #[unsafe(method(webExtensionController:sendMessage:toApplicationWithIdentifier:forExtensionContext:replyHandler:))]
        unsafe fn said(
            &self,
            _: &WKWebExtensionController,
            what: &AnyObject,
            _: Option<&NSString>,
            from: &WKWebExtensionContext,
            reply: &DynBlock<dyn Fn(*mut AnyObject, *mut NSError)>,
        ) {
            let app = self.ivars().window.as_ref().map(|w| w.ivars().app.clone());
            let said = what.downcast_ref::<NSString>().map(|s| s.to_string());
            let (Some(app), Some(said), true) = (app, said, is_vault(from)) else {
                return reply.call((
                    std::ptr::null_mut(),
                    Retained::as_ptr(&no("Nobody is there.")).cast_mut(),
                ));
            };
            let reply = Held::new(reply.copy());
            tauri::async_runtime::spawn(async move {
                let answer = super::extras::ask(&app, &said).await;
                let _ = app.run_on_main_thread(move || {
                    let answer = text(&answer);
                    reply.take().call((
                        Retained::as_ptr(&answer).cast_mut().cast(),
                        std::ptr::null_mut(),
                    ));
                });
            });
        }
    }
);

fn is_vault(x: &WKWebExtensionContext) -> bool {
    // SAFETY: on the main thread, as every message of an extension.
    unsafe { x.uniqueIdentifier() }.to_string() == passwords::NAME
}

impl Host {
    fn opens(&self, from: &WKWebExtensionContext, url: Option<&str>, front: bool) -> bool {
        let Some(app) = self.ivars().window.as_ref().map(|w| w.ivars().app.clone()) else {
            return false;
        };
        let Some(url) = url.and_then(|u| Url::parse(u).ok()) else {
            return false;
        };
        if url.scheme() == view::EXTENSION {
            // SAFETY: on the main thread.
            let base = unsafe { from.baseURL() }.host().map(|h| h.to_string());
            let own = is_vault(from) && url.host_str() == base.as_deref();
            if own && url.path() == "/vault.html" {
                let at = url.fragment().map(|f| format!("#{f}"));
                passwords::show(&app, "vault", at.as_deref());
                return true;
            }
            return false;
        }
        if !matches!(url.scheme(), "http" | "https") || !view::may_visit(&app, &url) {
            return false;
        }
        tauri::async_runtime::spawn(async move {
            let _ = open_tab(&app, Some(url), front).await;
        });
        true
    }
}

impl Host {
    /// The web views of the tabs that are there.
    fn views(&self) -> Vec<Retained<WKWebView>> {
        let window = self.ivars().window.as_ref();
        let tabs = window.map(|w| w.ivars().tabs.borrow());
        let all = tabs.iter().flat_map(|t| t.iter());
        all.filter_map(|t| t.ivars().view.load()).collect()
    }
}

// ---- for a space ------------------------------------------------------------------------------------

/// What one space, or one web view outside of them, has for its extensions.
pub struct Extensions {
    pub controller: Retained<WKWebExtensionController>,
    host: Retained<Host>,
    rules: Rules,
}

/// `app`: whose tabs they see. `number`: what they keep is kept under this.
pub fn begin(
    app: Option<&Space>,
    number: Option<[u8; 16]>,
    store: &WKWebsiteDataStore,
    here: MainThreadMarker,
) -> Option<Extensions> {
    if !there() {
        return None;
    }
    // SAFETY: on the main thread, with values of the kinds these take.
    unsafe {
        let how = match number {
            Some(n) => WKWebExtensionControllerConfiguration::configurationWithIdentifier(
                &NSUUID::from_bytes(n),
                here,
            ),
            None => WKWebExtensionControllerConfiguration::nonPersistentConfiguration(here),
        };
        how.setDefaultWebsiteDataStore(Some(store));
        let controller = WKWebExtensionController::initWithConfiguration(
            WKWebExtensionController::alloc(here),
            &how,
        );
        let window = app.map(|app| {
            let new = Window::alloc(here).set_ivars(WindowIvars {
                app: app.clone(),
                tabs: RefCell::default(),
                active: Cell::default(),
            });
            let new: Retained<Window> = msg_send![super(new), init];
            new
        });
        let host = Host::alloc(here).set_ivars(HostIvars {
            window: window.clone(),
        });
        let host: Retained<Host> = msg_send![super(host), init];
        controller.setDelegate(Some(ProtocolObject::from_ref(&*host)));
        if let Some(w) = window {
            let w = ProtocolObject::from_ref(&*w);
            controller.didOpenWindow(w);
            controller.didFocusWindow(Some(w));
        }
        let at: Option<Retained<NSString>> = match can(&how, sel!(_storageDirectoryPath)) {
            true => msg_send![&how, _storageDirectoryPath],
            false => None,
        };
        let rules = Rules {
            at: at.map(|at| PathBuf::from(at.to_string())),
            had: RefCell::default(),
        };
        Some(Extensions {
            controller,
            host,
            rules,
        })
    }
}

/// Another tab is there. Called before it goes anywhere.
pub fn opened(app: &Space, view: &WKWebView, here: MainThreadMarker, id: u32) {
    let place = place(app, here);
    let Some(x) = &place.extensions else { return };
    let Some(window) = &x.host.ivars().window else {
        return;
    };
    let new = Tab::alloc(here).set_ivars(TabIvars {
        app: app.clone(),
        id,
        view: Weak::from_retained(&objc2::Message::retain(view)),
        window: Weak::from_retained(window),
    });
    // SAFETY: a plain object of our own, and the controller's own message on the main thread.
    let new: Retained<Tab> = unsafe { msg_send![super(new), init] };
    window.ivars().tabs.borrow_mut().push(new.clone());
    unsafe { x.controller.didOpenTab(ProtocolObject::from_ref(&*new)) };
}

/// Its web view goes.
pub fn closed(app: &Space, id: u32) {
    let at = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(here) = MainThreadMarker::new() else {
            return;
        };
        let Some(place) = made(&at, here) else { return };
        let Some(x) = &place.extensions else { return };
        let Some(window) = &x.host.ivars().window else {
            return;
        };
        let gone = {
            let mut all = window.ivars().tabs.borrow_mut();
            let n = all.iter().position(|t| t.ivars().id == id);
            n.map(|n| all.remove(n))
        };
        if let Some(gone) = gone {
            // SAFETY: on the main thread.
            unsafe {
                x.controller
                    .didCloseTab_windowIsClosing(ProtocolObject::from_ref(&*gone), false)
            };
        }
    });
}

/// Another tab may be in front.
pub fn shown(app: &Space) {
    let at = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(here) = MainThreadMarker::new() else {
            return;
        };
        let Some(place) = made(&at, here) else { return };
        let Some(x) = &place.extensions else { return };
        let Some(window) = &x.host.ivars().window else {
            return;
        };
        let now = with(&at, |i| i.book.active).filter(|id| window.tab(*id).is_some());
        let had = window.ivars().active.replace(now);
        if had == now {
            return;
        }
        let Some(new) = now.and_then(|id| window.tab(id)) else {
            return;
        };
        let had = had.and_then(|id| window.tab(id));
        // SAFETY: on the main thread.
        unsafe {
            x.controller.didActivateTab_previousActiveTab(
                ProtocolObject::from_ref(&*new),
                had.as_deref().map(ProtocolObject::from_ref),
            )
        };
    });
}

/// The address or the title of a tab is another, or it began or stopped loading.
pub fn changed(app: &Space, here: MainThreadMarker, id: u32) {
    let Some(place) = made(app, here) else { return };
    let Some(x) = &place.extensions else { return };
    let Some(tab) = x.host.ivars().window.as_ref().and_then(|w| w.tab(id)) else {
        return;
    };
    let what = WKWebExtensionTabChangedProperties::URL
        | WKWebExtensionTabChangedProperties::Title
        | WKWebExtensionTabChangedProperties::Loading;
    // SAFETY: on the main thread.
    unsafe {
        x.controller
            .didChangeTabProperties_forTab(what, ProtocolObject::from_ref(&*tab))
    };
}

// ---- one extension ----------------------------------------------------------------------------------

/// Loads the one in `folder` for a space, as `name`, with its pages at `host`. False: it is there
/// already.
pub async fn load(app: &Space, folder: &Path, name: &str, host: &str) -> Result<bool, String> {
    let (at, of) = (app.clone(), What::new(folder, name, host));
    let said = super::asked_here(app, 60, move |here, answer| {
        let place = place(&at, here);
        match &place.extensions {
            Some(x) => of.load(&x.controller, here, answer),
            None => answer.is(Err(OLD.to_owned())),
        }
    });
    said.await.unwrap_or_else(|| Err(SILENT.into()))
}

/// The same, where a web view is that is in no space.
pub async fn load_at(view: &Webview, folder: &Path, name: &str) -> Result<bool, String> {
    let of = What::new(folder, name, name);
    let said = asked(view, 60, move |view, here, answer| {
        // SAFETY: on the main thread, as `asked` says.
        let its = there()
            .then(|| unsafe { view.configuration().webExtensionController() })
            .flatten();
        match its {
            Some(controller) => of.load(&controller, here, answer),
            None => answer.is(Err(OLD.to_owned())),
        }
    });
    said.await.unwrap_or_else(|| Err(SILENT.into()))
}

const OLD: &str = "this Mac's system is too old for it";
const SILENT: &str = "the engine did not answer";

/// Which one, and as what.
struct What {
    folder: String,
    name: String,
    base: String,
}

impl What {
    fn new(folder: &Path, name: &str, host: &str) -> Self {
        Self {
            folder: folder.to_string_lossy().into_owned(),
            name: name.to_owned(),
            base: format!("{}://{host}/", view::EXTENSION),
        }
    }

    fn load(
        self,
        controller: &Retained<WKWebExtensionController>,
        here: MainThreadMarker,
        answer: super::Answer<Result<bool, String>>,
    ) {
        let Self { folder, name, base } = self;
        // SAFETY: on the main thread, as `here` says, with the engine's own objects.
        unsafe {
            for had in controller.extensionContexts().iter() {
                let same = had.uniqueIdentifier().to_string() == name;
                if same && (had.baseURL().absoluteString()).is_some_and(|u| u.to_string() == base) {
                    return answer.is(Ok(false));
                }
            }
            let controller = controller.clone();
            let read = RcBlock::new(move |x: *mut WKWebExtension, e: *mut NSError| {
                let Some(x) = Retained::retain(x) else {
                    let why = Retained::retain(e).map(|e| e.localizedDescription().to_string());
                    return answer.is(Err(why.unwrap_or_else(|| "it could not be read".into())));
                };
                for e in x.errors().iter() {
                    tracing::info!("of the manifest of {name}: {}", e.localizedDescription());
                }
                let new =
                    WKWebExtensionContext::initForExtension(WKWebExtensionContext::alloc(here), &x);
                new.setUniqueIdentifier(&text(&name));
                if let Some(base) = NSURL::URLWithString(&text(&base)) {
                    new.setBaseURL(&base);
                }
                let yes = WKWebExtensionContextPermissionStatus::GrantedExplicitly;
                for all in [x.requestedPermissions(), x.optionalPermissions()] {
                    for p in all.iter() {
                        new.setPermissionStatus_forPermission(yes, &p);
                    }
                }
                let sites = [
                    x.allRequestedMatchPatterns(),
                    x.optionalPermissionMatchPatterns(),
                ];
                for all in sites {
                    for p in all.iter() {
                        new.setPermissionStatus_forMatchPattern(yes, &p);
                    }
                }
                if let Err(e) = controller.loadExtensionContext_error(&new) {
                    return answer.is(Err(e.localizedDescription().to_string()));
                }
                let (answer, name, at) = (answer.clone(), name.clone(), new.clone());
                new.loadBackgroundContentWithCompletionHandler(&RcBlock::new(
                    move |e: *mut NSError| {
                        for e in at.errors().iter() {
                            tracing::warn!("{name}: {}", e.localizedDescription());
                        }
                        answer.is(match Retained::retain(e) {
                            Some(e) => Err(e.localizedDescription().to_string()),
                            None => Ok(true),
                        });
                    },
                ));
            });
            let at = NSURL::fileURLWithPath_isDirectory(&text(&folder), true);
            WKWebExtension::extensionWithResourceBaseURL_completionHandler(&at, &read, here);
        }
    }
}

// ---- the rules of the ad blocker ---------------------------------------------------------------------

/// What the engine made of an extension's rules for what is not loaded. It puts them in the web
/// views that are there when it is done with that, and until Safari 26.4 in none that is made
/// later: a new tab would be without them. So each gets them from here, before it goes anywhere.
#[derive(Default)]
pub struct Rules {
    /// Where the engine keeps what its extensions keep. `None`: nowhere.
    at: Option<PathBuf>,
    had: RefCell<Option<Had>>,
}

struct Had {
    name: String,
    base: Option<Retained<NSURL>>,
    list: Retained<WKContentRuleList>,
    /// As the engine's file was.
    stamp: Stamp,
}

type Stamp = (Option<std::time::SystemTime>, u64);

impl Rules {
    fn file(&self, name: &str) -> Option<(PathBuf, Stamp)> {
        let file = (self.at.as_ref()?.join(name)).join("DeclarativeNetRequestContentRuleList.data");
        let is = std::fs::metadata(&file).ok()?;
        Some((file, (is.modified().ok(), is.len())))
    }

    fn put(&self, pages: &WKUserContentController) {
        let had = self.had.borrow();
        let Some(had) = had.as_ref() else { return };
        // SAFETY: on the main thread, where these live. What is asked for privately also knows
        // where the extension has what it gives in place of something it stops.
        unsafe {
            match (&had.base, sel!(_addContentRuleList:extensionBaseURL:)) {
                (Some(base), name) if can(pages, name) => {
                    let _: () = msg_send![pages, _addContentRuleList: &*had.list, extensionBaseURL: &**base];
                }
                _ => pages.addContentRuleList(&had.list),
            }
        }
    }
}

/// For a web view that is about to be made.
pub fn ruled(app: &Space, x: &Extensions, how: &WKWebViewConfiguration) {
    // SAFETY: on the main thread, where configurations live.
    x.rules.put(unsafe { &how.userContentController() });
    // Made anew since: for the next ones, and for this one a moment later.
    let old = x.rules.had.borrow().as_ref().and_then(|had| {
        let now = x.rules.file(&had.name)?.1;
        (now != had.stamp).then(|| had.name.clone())
    });
    if let Some(name) = old {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            rules(&app, &name).await;
        });
    }
}

fn own(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join("shield-rules")
}

/// What is kept of them for a profile that is gone.
pub fn forget(app: &AppHandle, number: [u8; 16]) {
    let number = NSUUID::from_bytes(number).UUIDString().to_string();
    let _ = std::fs::remove_dir_all(own(app).join(number));
}

/// Takes what the engine made of the rules of `name`, if it is done. Whether it was.
pub async fn rules(app: &Space, name: &str) -> bool {
    let (at, id) = (app.clone(), name.to_owned());
    let own = own(app);
    let said = asked_here(app, 20, move |here, answer| {
        let place = place(&at, here);
        // The engine does not say where: then it has to do without.
        if (place.extensions.as_ref()).is_some_and(|x| x.rules.at.is_none()) {
            return answer.is(true);
        }
        let found = place.extensions.as_ref().and_then(|x| {
            let (file, stamp) = x.rules.file(&id)?;
            let of = x.rules.at.as_ref()?.file_name()?.to_owned();
            // SAFETY: on the main thread.
            let all = unsafe { x.controller.extensionContexts() };
            let base = (all.iter())
                .find(|c| unsafe { c.uniqueIdentifier() }.to_string() == id)
                .map(|c| unsafe { c.baseURL() });
            Some((file, stamp, own.join(of), base))
        });
        let Some((file, stamp, folder, base)) = found else {
            return answer.is(false);
        };
        let same = (place.extensions.as_ref()).is_some_and(|x| {
            let had = x.rules.had.borrow();
            had.as_ref()
                .is_some_and(|h| h.name == id && h.stamp == stamp)
        });
        if same {
            return answer.is(true);
        }
        // The engine looks for them under a name of its own making, and only in a folder.
        let link = folder.join(format!("ContentRuleList-{id}"));
        let _ = std::fs::create_dir_all(&folder);
        for old in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
            let _ = std::fs::remove_file(old.path());
        }
        if std::fs::hard_link(&file, &link).is_err() && std::fs::copy(&file, &link).is_err() {
            return answer.is(false);
        }
        // SAFETY: on the main thread, with values of the kinds these take.
        unsafe {
            let folder = NSURL::fileURLWithPath_isDirectory(&text(&folder.to_string_lossy()), true);
            let Some(store) = WKContentRuleListStore::storeWithURL(Some(&folder), here) else {
                return answer.is(false);
            };
            let name = text(&id);
            let done = RcBlock::new(move |list: *mut WKContentRuleList, e: *mut NSError| {
                let (Some(list), Some(x)) = (Retained::retain(list), &place.extensions) else {
                    let why = Retained::retain(e).map(|e| e.localizedDescription().to_string());
                    tracing::info!("the rules are not to be had: {}", why.unwrap_or_default());
                    return answer.is(false);
                };
                // Turned off meanwhile.
                let there = x.controller.extensionContexts();
                if !there.iter().any(|c| c.uniqueIdentifier().to_string() == id) {
                    return answer.is(false);
                }
                x.rules.had.replace(Some(Had {
                    name: id.clone(),
                    base: base.clone(),
                    list,
                    stamp,
                }));
                // And for those that were made while it was not known.
                for view in x.host.views() {
                    x.rules.put(&view.configuration().userContentController());
                }
                answer.is(true);
            });
            store.lookUpContentRuleListForIdentifier_completionHandler(Some(&name), Some(&done));
        }
    });
    said.await == Some(true)
}

/// Takes it out again. What it keeps stays.
pub fn unload(app: &Space, name: &str) {
    let (at, name) = (app.clone(), name.to_owned());
    on_main(app, move |here| {
        let place = place(&at, here);
        let Some(x) = &place.extensions else { return };
        let its = (x.rules.had.borrow().as_ref()).is_some_and(|h| h.name == name);
        if its {
            x.rules.had.replace(None);
        }
        // SAFETY: on the main thread.
        unsafe {
            for had in x.controller.extensionContexts().iter() {
                if had.uniqueIdentifier().to_string() != name {
                    continue;
                }
                if let Err(e) = x.controller.unloadExtensionContext_error(&had) {
                    tracing::warn!("{name} stays loaded: {}", e.localizedDescription());
                }
            }
        }
    });
}

/// How a page of an extension's own is made: only such a one is let into it. The extension has
/// to be there first; without it this is a page like any other.
pub fn page(
    app: &Space,
    name: &str,
    builder: WebviewBuilder<tauri::Wry>,
) -> WebviewBuilder<tauri::Wry> {
    let (at, name) = (app.clone(), name.to_owned());
    let how = on_main(app, move |here| {
        let place = place(&at, here);
        let x = place.extensions.as_ref()?;
        // SAFETY: on the main thread.
        unsafe {
            let all = x.controller.extensionContexts();
            let found = all
                .iter()
                .find(|c| c.uniqueIdentifier().to_string() == name)?;
            Some(Held::new(found.webViewConfiguration()?))
        }
    });
    match how.flatten() {
        Some(how) => builder
            .focused(false)
            .with_webview_configuration(how.take()),
        None => view::profile(app, builder),
    }
}
