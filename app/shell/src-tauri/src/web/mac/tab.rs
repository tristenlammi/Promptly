//! Following one web view: where it goes and whether it gets there, and what it asks for.
//!
//! The web view library (wry) has delegates of its own, which the browser still needs: they ask
//! whether a page may be gone to, and bring downloads. These stand in front of them, and hand on
//! what is theirs.

use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::ptr::NonNull;
use std::rc::Rc;

use block2::{DynBlock, RcBlock};
use objc2::rc::{Retained, Weak};
use objc2::runtime::{AnyObject, Bool, ProtocolObject};
use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_app_kit::{NSEventModifierFlags, NSView, NSWindow};
use objc2_foundation::{
    NSArray, NSData, NSDictionary, NSError, NSHTTPURLResponse, NSKeyValueObservingOptions,
    NSObject, NSObjectNSKeyValueObserverRegistration, NSObjectProtocol, NSString,
    NSURLAuthenticationChallenge, NSURLCredential, NSURLCredentialPersistence, NSURLErrorDomain,
    NSURLSessionAuthChallengeDisposition, NSURL,
};
use objc2_web_kit::{
    WKDownload, WKFrameInfo, WKMediaCaptureType, WKNavigation, WKNavigationAction,
    WKNavigationActionPolicy, WKNavigationDelegate, WKNavigationResponse,
    WKNavigationResponsePolicy, WKNavigationType, WKOpenPanelParameters, WKPermissionDecision,
    WKSecurityOrigin, WKUIDelegate, WKWebView, WKWebViewConfiguration, WKWebpagePreferences,
    WKWindowFeatures,
};
use url::Url;

use super::ask::{self, Asks, Question};
use super::{can, text};

/// How somebody, or the page, means to go somewhere.
#[derive(Debug, Clone, Default)]
pub struct Way {
    pub to: String,
    pub reload: bool,
    pub back_or_forward: bool,
    /// A link that was pressed.
    pub link: bool,
    /// A click or a key on the page, or the app itself.
    pub by_hand: bool,
    pub posts: bool,
    /// The server sent it on.
    pub redirected: bool,
    pub held: Held,
}

/// What was held while a link was pressed.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Held {
    pub command: bool,
    pub shift: bool,
    pub middle: bool,
}

impl Held {
    pub fn any(self) -> bool {
        self.command || self.shift || self.middle
    }
}

/// How a load ended that did not bring the page.
#[derive(Debug, Clone, Copy)]
pub struct Failed {
    /// In the numbers of `trouble::kind_of`.
    pub status: i32,
    /// The network or the server did it, and not the app or the person.
    pub broke: bool,
    /// The page before it is still there.
    pub held: bool,
}

/// What is done with one kind of page. What is not said here is as in any browser.
#[allow(unused_variables)]
pub trait Follows {
    /// A link that is to open somewhere else: with ⌘, with Shift or with the middle button. True
    /// when it was taken.
    fn elsewhere(&self, to: &Url, way: &Way) -> bool {
        false
    }
    /// Whether the whole page may go there.
    fn goes(&self, view: &WKWebView, to: &Url, way: &Way) -> bool {
        true
    }
    /// Whether nothing is to be stopped on that page.
    fn left_alone(&self, to: &Url) -> bool {
        false
    }
    /// It is on its way there.
    fn starts(&self, nav: u64, way: &Way) {}
    /// The first of it is there.
    fn comes(&self, nav: u64, url: String) {}
    /// All of it. `http`: what the server said; `empty`: and nothing with it.
    fn ends(&self, nav: u64, http: i32, empty: bool) {}
    fn fails(&self, nav: u64, how: Failed) {}
    /// Something of it is different: its address without a load, back and forward, its sound.
    fn changed(&self, view: &WKWebView, under_way: bool) {}
    fn crashed(&self) {}
    fn closes(&self) {}
    /// It asks for a window.
    fn window_asked(&self, to: &str, way: &Way) {}
    /// Whether this certificate, which the system does not trust, was let pass by the person.
    fn trusts(&self, site: &str, print: &dyn Fn() -> Option<String>) -> bool {
        false
    }
    /// The system did not trust one. `status` as in `Failed`.
    fn distrusts(&self, site: &str, print: Option<String>) {}
    /// Whether it may use these. `done` is told once.
    fn listens(
        &self,
        view: &WKWebView,
        here: MainThreadMarker,
        site: &str,
        camera: bool,
        microphone: bool,
        done: Rc<dyn Fn(bool)>,
    ) {
        done(false)
    }
    /// Whether it may put anything else before the person: a sign-in, a box to choose files in.
    fn may_speak(&self) -> bool {
        true
    }
    /// The answer to one of its messages when the person is not to see it. `asks`: it wants a yes
    /// or a no.
    fn answers(&self, asks: bool, said: &str) -> Option<bool> {
        None
    }
    /// A part of it was stopped by the ad blocker.
    fn stopped(&self, url: &str) {}
    /// A file it holds itself, to be kept.
    fn saves(&self, name: &str, data: Vec<u8>) {}
}

pub struct Ivars {
    does: Box<dyn Follows>,
    view: Weak<WKWebView>,
    /// wry's own, which these stand in front of. It keeps them for as long as it keeps the web
    /// view, and the first keeps the web view: kept here as well, no closed page would ever end.
    nav: Weak<ProtocolObject<dyn WKNavigationDelegate>>,
    ui: Weak<ProtocolObject<dyn WKUIDelegate>>,
    /// The last loads, the newest last. Held, or another could have its address later.
    loads: RefCell<Vec<(Retained<WKNavigation>, u64)>>,
    next: Cell<u64>,
    /// A load that began and of which nothing is there yet.
    under_way: Cell<bool>,
    http: Cell<(i32, bool)>,
    asks: Rc<Asks>,
}

/// The keys of a web view that are looked at.
const KEYS: [&str; 7] = [
    "URL",
    "title",
    "loading",
    "canGoBack",
    "canGoForward",
    "fullscreenState",
    "_isPlayingAudio",
];

define_class!(
    // SAFETY: nothing of `NSObject` is done differently but what is meant for that.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    pub struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl WKNavigationDelegate for Delegate {
        #[unsafe(method(webView:decidePolicyForNavigationAction:preferences:decisionHandler:))]
        unsafe fn may_go(
            &self,
            view: &WKWebView,
            action: &WKNavigationAction,
            how: &WKWebpagePreferences,
            answer: &DynBlock<dyn Fn(WKNavigationActionPolicy, NonNull<WKWebpagePreferences>)>,
        ) {
            let may = self.decide(view, action);
            let main = action.targetFrame().is_some_and(|f| f.isMainFrame());
            if main && may == WKNavigationActionPolicy::Allow {
                // The ad blocker's own rules for one site take the engine many seconds to learn.
                // This goes for the page that comes now.
                let to = Url::parse(&way_of(action).to).ok();
                let alone = to.is_some_and(|to| self.ivars().does.left_alone(&to));
                if can(how, sel!(_setContentBlockersEnabled:)) {
                    let _: () = msg_send![how, _setContentBlockersEnabled: !alone];
                }
            }
            answer.call((may, NonNull::from(how)));
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        unsafe fn may_come(
            &self,
            view: &WKWebView,
            response: &WKNavigationResponse,
            answer: &DynBlock<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            if response.isForMainFrame() {
                let what = response.response();
                let http = what.downcast_ref::<NSHTTPURLResponse>().map(|r| r.statusCode() as i32);
                self.ivars().http.set((http.unwrap_or(0), what.expectedContentLength() == 0));
            }
            match self.ivars().nav.load() {
                Some(nav) => {
                    let _: () = msg_send![&*nav, webView: view, decidePolicyForNavigationResponse: response, decisionHandler: answer];
                }
                None => answer.call((WKNavigationResponsePolicy::Cancel,)),
            }
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        unsafe fn started(&self, _: &WKWebView, load: Option<&WKNavigation>) {
            let at = self.ivars();
            at.under_way.set(true);
            at.http.set((0, false));
            let mut loads = at.loads.borrow_mut();
            if let Some(load) = load {
                loads.push((load.retain(), at.next.get()));
            }
            if loads.len() > 8 {
                loads.remove(0);
            }
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        unsafe fn came(&self, view: &WKWebView, load: Option<&WKNavigation>) {
            let at = self.ivars();
            at.under_way.set(false);
            at.asks.over();
            at.does.comes(self.number(load), address(view));
            if let Some(nav) = at.nav.load() {
                let _: () = msg_send![&*nav, webView: view, didCommitNavigation: load];
            }
            at.does.changed(view, false);
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        unsafe fn finished(&self, view: &WKWebView, load: Option<&WKNavigation>) {
            let at = self.ivars();
            if let Some(nav) = at.nav.load() {
                let _: () = msg_send![&*nav, webView: view, didFinishNavigation: load];
            }
            let (http, empty) = at.http.get();
            at.does.ends(self.number(load), http, empty);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        unsafe fn did_not_come(&self, view: &WKWebView, load: Option<&WKNavigation>, error: &NSError) {
            self.failed(view, load, error, false);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        unsafe fn broke_off(&self, view: &WKWebView, load: Option<&WKNavigation>, error: &NSError) {
            self.failed(view, load, error, true);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        unsafe fn crashed(&self, _: &WKWebView) {
            self.ivars().under_way.set(false);
            self.ivars().does.crashed();
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        unsafe fn saves_link(&self, view: &WKWebView, action: &WKNavigationAction, download: &WKDownload) {
            if let Some(nav) = self.ivars().nav.load() {
                let _: () = msg_send![&*nav, webView: view, navigationAction: action, didBecomeDownload: download];
            }
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        unsafe fn saves_page(&self, view: &WKWebView, response: &WKNavigationResponse, download: &WKDownload) {
            if let Some(nav) = self.ivars().nav.load() {
                let _: () = msg_send![&*nav, webView: view, navigationResponse: response, didBecomeDownload: download];
            }
        }

        #[unsafe(method(webView:didReceiveAuthenticationChallenge:completionHandler:))]
        unsafe fn challenged(
            &self,
            view: &WKWebView,
            challenge: &NSURLAuthenticationChallenge,
            answer: &DynBlock<dyn Fn(NSURLSessionAuthChallengeDisposition, *mut NSURLCredential)>,
        ) {
            self.challenge(view, challenge, answer);
        }
    }

    unsafe impl WKUIDelegate for Delegate {
        #[unsafe(method_id(webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:))]
        unsafe fn window(
            &self,
            view: &WKWebView,
            how: &WKWebViewConfiguration,
            action: &WKNavigationAction,
            features: &WKWindowFeatures,
        ) -> Option<Retained<WKWebView>> {
            let way = way_of(action);
            // Where there is no address there is nobody to ask whether it may be there.
            let ui = self.ivars().ui.load().filter(|_| !way.to.is_empty());
            ui.and_then(|ui| -> Option<Retained<WKWebView>> {
                self.ivars().does.window_asked(&way.to, &way);
                msg_send![&*ui, webView: view, createWebViewWithConfiguration: how, forNavigationAction: action, windowFeatures: features]
            })
        }

        #[unsafe(method(webViewDidClose:))]
        unsafe fn closed(&self, _: &WKWebView) {
            self.ivars().does.closes();
        }

        #[unsafe(method(webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:))]
        unsafe fn says(&self, view: &WKWebView, said: &NSString, frame: &WKFrameInfo, done: &DynBlock<dyn Fn()>) {
            let done = done.copy();
            self.speak(view, said, frame, None, move |_| done.call(()));
        }

        #[unsafe(method(webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        unsafe fn asks(&self, view: &WKWebView, said: &NSString, frame: &WKFrameInfo, done: &DynBlock<dyn Fn(Bool)>) {
            let done = done.copy();
            self.speak(view, said, frame, Some("Cancel"), move |yes| done.call((Bool::new(yes),)));
        }

        #[unsafe(method(webView:runJavaScriptTextInputPanelWithPrompt:defaultText:initiatedByFrame:completionHandler:))]
        unsafe fn asks_for(
            &self,
            view: &WKWebView,
            said: &NSString,
            at_first: Option<&NSString>,
            frame: &WKFrameInfo,
            done: &DynBlock<dyn Fn(*mut NSString)>,
        ) {
            let done = done.copy();
            // Nobody says what to write.
            if self.ivars().does.answers(true, &said.to_string()).is_some() {
                return done.call((std::ptr::null_mut(),));
            }
            let q = Question {
                title: speaker(frame),
                text: said.to_string(),
                yes: "OK",
                no: Some("Cancel"),
            };
            let first = at_first.map(|t| t.to_string()).unwrap_or_default();
            ask::line(view, self.mtm(), &self.ivars().asks, q, &first, move |line| {
                let line = line.map(|l| text(&l));
                let line = line.as_ref().map_or(std::ptr::null_mut(), |l| Retained::as_ptr(l).cast_mut());
                done.call((line,));
            });
        }

        #[unsafe(method(webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:))]
        unsafe fn listens(
            &self,
            view: &WKWebView,
            origin: &WKSecurityOrigin,
            _: &WKFrameInfo,
            kind: WKMediaCaptureType,
            done: &DynBlock<dyn Fn(WKPermissionDecision)>,
        ) {
            let done = done.copy();
            self.ivars().does.listens(
                view,
                self.mtm(),
                &site(origin),
                kind != WKMediaCaptureType::Microphone,
                kind != WKMediaCaptureType::Camera,
                Rc::new(move |yes| {
                    done.call((if yes { WKPermissionDecision::Grant } else { WKPermissionDecision::Deny },))
                }),
            );
        }

        #[unsafe(method(webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:))]
        unsafe fn picks_files(
            &self,
            view: &WKWebView,
            how: &WKOpenPanelParameters,
            frame: &WKFrameInfo,
            done: &DynBlock<dyn Fn(*mut NSArray<NSURL>)>,
        ) {
            match self.ivars().ui.load() {
                Some(ui) if self.ivars().does.may_speak() => {
                    let _: () = msg_send![&*ui, webView: view, runOpenPanelWithParameters: how, initiatedByFrame: frame, completionHandler: done];
                }
                _ => done.call((std::ptr::null_mut(),)),
            }
        }
    }

    // What WebKit asks as well, without it being in Apple's documents. Where a system no longer
    // does, nothing is called here.
    impl Delegate {
        /// "Leave this page?": something typed on it would be lost.
        #[unsafe(method(_webView:runBeforeUnloadConfirmPanelWithMessage:initiatedByFrame:completionHandler:))]
        unsafe fn leaves(&self, view: &WKWebView, _: &NSString, _: &WKFrameInfo, done: &DynBlock<dyn Fn(Bool)>) {
            let done = done.copy();
            if !self.ivars().does.may_speak() || view.isHiddenOrHasHiddenAncestor() {
                return done.call((Bool::YES,));
            }
            let q = Question {
                title: "Leave this page?".into(),
                text: "What you changed on it may not be saved.".into(),
                yes: "Leave",
                no: Some("Stay"),
            };
            ask::ask(view, self.mtm(), &Rc::default(), q, move |yes| done.call((Bool::new(yes),)));
        }

        /// The page prints itself.
        #[unsafe(method(_webView:printFrame:))]
        unsafe fn prints(&self, view: &WKWebView, _: &AnyObject) {
            if self.ivars().does.may_speak() {
                print(view);
            }
        }

        /// A file the page has in itself, as a PDF that is shown.
        #[unsafe(method(_webView:saveDataToFile:suggestedFilename:mimeType:originatingURL:))]
        unsafe fn saves(&self, _: &WKWebView, data: &NSData, name: &NSString, _: Option<&NSString>, _: Option<&NSURL>) {
            self.ivars().does.saves(&name.to_string(), data.to_vec());
        }

        #[unsafe(method(_webView:contentRuleListWithIdentifier:performedAction:forURL:))]
        unsafe fn stopped(&self, _: &WKWebView, _: &NSString, what: &AnyObject, url: &NSURL) {
            let blocked = can(what, sel!(blockedLoad)) && {
                let b: bool = unsafe { msg_send![what, blockedLoad] };
                b
            };
            if blocked {
                if let Some(url) = url.absoluteString() {
                    self.ivars().does.stopped(&url.to_string());
                }
            }
        }

        #[unsafe(method(observeValueForKeyPath:ofObject:change:context:))]
        unsafe fn observed(&self, _: Option<&NSString>, _: Option<&AnyObject>, _: Option<&NSDictionary>, _: *mut c_void) {
            self.look();
        }
    }
);

/// A view of no size in the web view. It is told when the web view comes into a window and
/// leaves it, and looks at its keys as long as it is in one: looked at any longer, a web view
/// that goes takes the app with it.
pub struct AnchorIvars {
    of: Retained<Delegate>,
    looks: Cell<bool>,
}

define_class!(
    // SAFETY: `NSView` is made to be built on.
    #[unsafe(super(NSView))]
    #[thread_kind = MainThreadOnly]
    #[ivars = AnchorIvars]
    struct Anchor;

    unsafe impl NSObjectProtocol for Anchor {}

    impl Anchor {
        #[unsafe(method(viewWillMoveToWindow:))]
        unsafe fn leaves(&self, to: Option<&NSWindow>) {
            if to.is_none() {
                self.looks(false);
            }
        }

        #[unsafe(method(viewDidMoveToWindow))]
        unsafe fn came(&self) {
            if self.window().is_some() {
                self.looks(true);
                self.ivars().of.look();
            }
        }
    }
);

impl Anchor {
    fn looks(&self, on: bool) {
        if self.ivars().looks.replace(on) == on {
            return;
        }
        let Some(view) = self.ivars().of.ivars().view.load() else {
            return;
        };
        for key in KEYS {
            if key.starts_with('_') && !can(&view, sel!(_isPlayingAudio)) {
                continue;
            }
            // SAFETY: each is taken away again by this same view before the web view goes.
            unsafe {
                match on {
                    true => view.addObserver_forKeyPath_options_context(
                        &self.ivars().of,
                        &text(key),
                        NSKeyValueObservingOptions::empty(),
                        std::ptr::null_mut(),
                    ),
                    false => view.removeObserver_forKeyPath(&self.ivars().of, &text(key)),
                }
            }
        }
    }
}

fn kept<T: objc2::Message>(had: Option<Retained<T>>) -> Weak<T> {
    had.as_ref().map(Weak::from_retained).unwrap_or_default()
}

/// Follows a web view from now on, as long as it is there.
pub fn follow(view: &WKWebView, here: MainThreadMarker, does: impl Follows + 'static) {
    super::tools::keeps_clicks(view);
    // SAFETY: on the main thread. The anchor, which the web view keeps, keeps the delegate.
    unsafe {
        let new = Delegate::alloc(here).set_ivars(Ivars {
            does: Box::new(does),
            view: Weak::from_retained(&Retained::from(view)),
            nav: kept(view.navigationDelegate()),
            ui: kept(view.UIDelegate()),
            loads: RefCell::default(),
            next: Cell::new(1),
            under_way: Cell::new(view.isLoading()),
            http: Cell::default(),
            asks: Rc::default(),
        });
        let new: Retained<Delegate> = msg_send![super(new), init];
        view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*new)));
        view.setUIDelegate(Some(ProtocolObject::from_ref(&*new)));
        let anchor = Anchor::alloc(here).set_ivars(AnchorIvars {
            of: new,
            looks: Cell::new(false),
        });
        let anchor: Retained<Anchor> = msg_send![super(anchor), init];
        anchor.setHidden(true);
        view.addSubview(&anchor);
    }
}

impl Delegate {
    fn look(&self) {
        let at = self.ivars();
        if let Some(view) = at.view.load() {
            at.does.changed(&view, at.under_way.get());
        }
    }

    fn number(&self, load: Option<&WKNavigation>) -> u64 {
        let at = self.ivars();
        let loads = at.loads.borrow();
        loads
            .iter()
            .rev()
            .find(|(l, _)| load.is_some_and(|load| std::ptr::eq(&**l, load)))
            .map_or(at.next.get(), |(_, no)| *no)
    }

    unsafe fn decide(
        &self,
        view: &WKWebView,
        action: &WKNavigationAction,
    ) -> WKNavigationActionPolicy {
        let at = self.ivars();
        let way = way_of(action);
        let main = action.targetFrame().map(|f| f.isMainFrame());
        let to = Url::parse(&way.to).ok();
        if action.shouldPerformDownload() {
            return self.wry_says(view, action);
        }
        if let Some(to) = to
            .as_ref()
            .filter(|_| way.link && way.held.any() && main.is_some())
        {
            if at.does.elsewhere(to, &way) {
                return WKNavigationActionPolicy::Cancel;
            }
        }
        match main {
            // A frame is the page's own affair, but for what is on this computer.
            Some(false) if to.as_ref().is_some_and(|u| u.scheme() == "file") => {
                return WKNavigationActionPolicy::Cancel
            }
            // For a window the app is asked as one is made.
            Some(false) | None => return WKNavigationActionPolicy::Allow,
            Some(true) => {}
        }
        // To a place on the same page: nothing is loaded.
        if !way.posts && !way.reload && !way.back_or_forward && same_page(&address(view), &way.to) {
            return WKNavigationActionPolicy::Allow;
        }
        if to.as_ref().is_some_and(|to| !at.does.goes(view, to, &way)) {
            return WKNavigationActionPolicy::Cancel;
        }
        let said = self.wry_says(view, action);
        if said == WKNavigationActionPolicy::Allow {
            if !way.redirected {
                at.next.set(at.next.get() + 1);
            }
            at.does.starts(at.next.get(), &way);
        }
        said
    }

    unsafe fn wry_says(
        &self,
        view: &WKWebView,
        action: &WKNavigationAction,
    ) -> WKNavigationActionPolicy {
        let Some(nav) = self.ivars().nav.load() else {
            return WKNavigationActionPolicy::Cancel;
        };
        // It answers at once.
        let said = Rc::new(Cell::new(WKNavigationActionPolicy::Cancel));
        let to = said.clone();
        let answer = RcBlock::new(move |p: WKNavigationActionPolicy| to.set(p));
        let _: () = msg_send![&*nav, webView: view, decidePolicyForNavigationAction: action, decisionHandler: &*answer];
        said.get()
    }

    unsafe fn failed(
        &self,
        view: &WKWebView,
        load: Option<&WKNavigation>,
        error: &NSError,
        was_there: bool,
    ) {
        let at = self.ivars();
        let nav = self.number(load);
        if !was_there && nav == at.next.get() {
            at.under_way.set(false);
        }
        // A port that no browser goes to is the web view's own error, and like a network's.
        let code = error.code();
        let port = code == 103 && error.domain().to_string() == "WebKitErrorDomain";
        let network = port || &*error.domain() == NSURLErrorDomain;
        let status = match network {
            true => status_of(code),
            // Refused by the app, or a download.
            false => 9,
        };
        tracing::info!(code, network, was_there, nav, "a load did not end well");
        if matches!(status, 1..=5) && !was_there {
            let info = error.userInfo();
            let at_url = info
                .objectForKey(&text("NSErrorFailingURLKey"))
                .and_then(|u| u.downcast::<NSURL>().ok())
                .and_then(|u| u.absoluteString())
                .and_then(|u| Url::parse(&u.to_string()).ok());
            let trust = info.objectForKey(&text("NSURLErrorFailingURLPeerTrustErrorKey"));
            let site = at_url.and_then(|u| super::super::site_of(&u));
            if let Some(site) = site {
                let print = trust
                    .as_deref()
                    .and_then(|t| print_of(std::ptr::from_ref(t).cast()));
                at.does.distrusts(&site, print);
            }
        }
        let status = match status {
            5 if wrong_name(error) => 1,
            s => s,
        };
        at.does.fails(
            nav,
            Failed {
                status,
                broke: network && code != -999 && !was_there,
                held: was_there || view.backForwardList().currentItem().is_some(),
            },
        );
        at.does.changed(view, at.under_way.get());
    }

    unsafe fn challenge(
        &self,
        view: &WKWebView,
        challenge: &NSURLAuthenticationChallenge,
        answer: &DynBlock<dyn Fn(NSURLSessionAuthChallengeDisposition, *mut NSURLCredential)>,
    ) {
        use NSURLSessionAuthChallengeDisposition as Does;
        let as_usual = || answer.call((Does::PerformDefaultHandling, std::ptr::null_mut()));
        let space = challenge.protectionSpace();
        let method = space.authenticationMethod().to_string();
        let (host, port) = (space.host().to_string(), space.port());
        let site = match port {
            0 | 80 | 443 => host,
            port => format!("{host}:{port}"),
        };
        match method.as_str() {
            "NSURLAuthenticationMethodServerTrust" => {
                let trust: *const c_void = msg_send![&space, serverTrust];
                if trust.is_null() || !self.ivars().does.trusts(&site, &|| print_of(trust)) {
                    return as_usual();
                }
                let fine: Option<Retained<NSURLCredential>> =
                    msg_send![objc2::class!(NSURLCredential), credentialForTrust: trust];
                match fine {
                    Some(fine) => {
                        answer.call((Does::UseCredential, Retained::as_ptr(&fine).cast_mut()))
                    }
                    None => as_usual(),
                }
            }
            "NSURLAuthenticationMethodHTTPBasic"
            | "NSURLAuthenticationMethodHTTPDigest"
            | "NSURLAuthenticationMethodNTLM"
            | "NSURLAuthenticationMethodDefault" => {
                if !self.ivars().does.may_speak() {
                    return as_usual();
                }
                let again = challenge.previousFailureCount() > 0;
                let safe = space.receivesCredentialSecurely();
                let answer = answer.copy();
                ask::sign_in(
                    view,
                    self.mtm(),
                    &site,
                    safe,
                    again,
                    move |said| match said {
                        Some((name, secret)) => {
                            let with = NSURLCredential::credentialWithUser_password_persistence(
                                &text(&name),
                                &text(&secret),
                                NSURLCredentialPersistence::ForSession,
                            );
                            answer.call((Does::UseCredential, Retained::as_ptr(&with).cast_mut()));
                        }
                        // What the site says to somebody without one is shown.
                        None => answer.call((Does::PerformDefaultHandling, std::ptr::null_mut())),
                    },
                );
            }
            _ => as_usual(),
        }
    }

    fn speak(
        &self,
        view: &WKWebView,
        said: &NSString,
        frame: &WKFrameInfo,
        no: Option<&str>,
        done: impl Fn(bool) + 'static,
    ) {
        let said = said.to_string();
        if let Some(answer) = self.ivars().does.answers(no.is_some(), &said) {
            return done(answer);
        }
        let q = Question {
            title: speaker(frame),
            text: said,
            yes: "OK",
            no,
        };
        ask::ask(view, self.mtm(), &self.ivars().asks, q, done);
    }
}

/// Of the page that is there. `URL` is the next one's already while that is only asked for, before
/// anything says that a load began: taken for a move on the same page, neither was in the history.
pub fn address(view: &WKWebView) -> String {
    // SAFETY: on the main thread, where web views live. The engine is asked first whether it says.
    let url: Option<Retained<objc2_foundation::NSURL>> = unsafe {
        match msg_send![view, respondsToSelector: sel!(_committedURL)] {
            true => msg_send![view, _committedURL],
            false => view.URL(),
        }
    };
    url.and_then(|u| u.absoluteString())
        .map(|u| u.to_string())
        .unwrap_or_default()
}

/// Apart from a place on it, and only when there is one to go to.
fn same_page(a: &str, b: &str) -> bool {
    let (now, to) = (a.split('#').next(), b.split_once('#').map(|(page, _)| page));
    to.is_some() && now == to
}

unsafe fn way_of(action: &WKNavigationAction) -> Way {
    let request = action.request();
    let kind = action.navigationType();
    let flags = action.modifierFlags();
    let asks = |name| -> Option<bool> {
        can(action, name).then(|| match name {
            n if n == sel!(_isRedirect) => msg_send![action, _isRedirect],
            _ => msg_send![action, _isUserInitiated],
        })
    };
    let link = kind == WKNavigationType::LinkActivated;
    // The app's own going somewhere has no page it comes from.
    let own = action
        .sourceFrame()
        .and_then(|f| f.request().URL())
        .is_none();
    Way {
        to: request
            .URL()
            .and_then(|u| u.absoluteString())
            .map(|u| u.to_string())
            .unwrap_or_default(),
        reload: kind == WKNavigationType::Reload || kind == WKNavigationType::FormResubmitted,
        back_or_forward: kind == WKNavigationType::BackForward,
        link,
        by_hand: link || own || asks(sel!(_isUserInitiated)).unwrap_or(false),
        posts: request
            .HTTPMethod()
            .is_some_and(|m| m.to_string() == "POST"),
        redirected: asks(sel!(_isRedirect)).unwrap_or(false),
        held: Held {
            command: flags.contains(NSEventModifierFlags::Command),
            shift: flags.contains(NSEventModifierFlags::Shift),
            // WebKit counts the buttons as AppKit does, from one.
            middle: action.buttonNumber() == 4,
        },
    }
}

/// `https://example.org:8443`, and a port only when it is an unusual one.
fn site(origin: &WKSecurityOrigin) -> String {
    // SAFETY: on the main thread.
    let (scheme, host, port) = unsafe { (origin.protocol(), origin.host(), origin.port()) };
    match port {
        0 => format!("{scheme}://{host}"),
        port => format!("{scheme}://{host}:{port}"),
    }
}

fn speaker(frame: &WKFrameInfo) -> String {
    // SAFETY: on the main thread.
    let host = unsafe { frame.securityOrigin().host() }.to_string();
    match host.is_empty() {
        true => "This page says".into(),
        false => format!("{host} says"),
    }
}

/// The system's print window, for this page.
pub fn print(view: &WKWebView) {
    use objc2_app_kit::NSPrintInfo;
    let Some(window) = view.window() else { return };
    // SAFETY: on the main thread. It goes on by itself, so nobody is told of its end.
    unsafe {
        let info = NSPrintInfo::sharedPrintInfo();
        let how = view.printOperationWithPrintInfo(&info);
        how.setCanSpawnSeparateThread(true);
        // Without a size of its own the page is drawn into nothing.
        if let Some(sheet) = how.view() {
            sheet.setFrame(view.bounds());
        }
        how.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
            &window,
            None,
            None,
            std::ptr::null_mut(),
        );
    }
}

// ---- what went wrong ---------------------------------------------------------------------------------

/// A network error of the system's, in the numbers WebView2 has for them (`trouble::kind_of`).
pub fn status_of(code: isize) -> i32 {
    match code {
        -1001 => 7,
        -1003 | -1006 => 13,
        -1004 => 12,
        -1005 | -1009 | -1018 | -1020 | -1200 => 10,
        -1007 => 15,
        -1201 => 2,
        -1206..=-1202 => 5,
        -999 => 14,
        // A bad address, no such file, a server that answers nonsense.
        _ => 16,
    }
}

#[link(name = "Security", kind = "framework")]
extern "C" {
    fn SecTrustCopyCertificateChain(trust: *const c_void) -> *mut NSArray<AnyObject>;
    fn SecCertificateCopyData(certificate: *const c_void) -> *mut NSData;
}

/// What a server's certificate is known by.
///
/// # Safety
/// `trust` must be a `SecTrust`.
unsafe fn print_of(trust: *const c_void) -> Option<String> {
    use sha2::{Digest, Sha256};
    let chain = Retained::from_raw(SecTrustCopyCertificateChain(trust))?;
    let own = chain.firstObject()?;
    let data = Retained::from_raw(SecCertificateCopyData(Retained::as_ptr(&own).cast()))?;
    Some(format!("{:x}", Sha256::digest(data.to_vec())))
}

/// Whether what is wrong with a certificate is the name that is on it.
fn wrong_name(error: &NSError) -> bool {
    const NAME: isize = -67602;
    let mut now: Option<Retained<NSError>> = Some(error.retain());
    for _ in 0..4 {
        let Some(e) = now else { return false };
        if e.code() == NAME {
            return true;
        }
        now = e
            .userInfo()
            .objectForKey(&text("NSUnderlyingError"))
            .and_then(|u| u.downcast::<NSError>().ok());
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_place_on_the_same_page_is_no_load() {
        assert!(same_page("https://a.org/b", "https://a.org/b#c"));
        assert!(same_page("https://a.org/b#d", "https://a.org/b#c"));
        assert!(!same_page("https://a.org/b", "https://a.org/b"));
        assert!(!same_page("https://a.org/b", "https://a.org/#c"));
        assert!(!same_page("", "https://a.org/#c"));
    }

    #[test]
    fn the_numbers_mean_what_they_mean_elsewhere() {
        use super::super::super::trouble;
        let kind = |code| trouble::of(status_of(code), 0, "").map(|t| t.kind);
        assert_eq!(kind(-1003), Some("name"));
        assert_eq!(kind(-1004), Some("refused"));
        assert_eq!(kind(-1001), Some("slow"));
        assert_eq!(kind(-1005), Some("cut"));
        assert_eq!(kind(-1202), Some("unsafe"));
        assert_eq!(kind(-999), None);
        assert_eq!(kind(-1100), Some("other"));
    }
}
