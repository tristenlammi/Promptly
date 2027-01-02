//! What a page asks the person: its own little messages, a name and password for a site, the
//! camera. WebView2 draws these itself; WebKit leaves them to the app. They hang from the window
//! the page is in.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::{MainThreadMarker, MainThreadOnly};
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSControlStateValueOn, NSModalResponse, NSSecureTextField,
    NSTextField, NSView,
};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use objc2_web_kit::WKWebView;

use super::text;
use crate::checks::clamp_text;

/// A page that goes on asking can be told to stop, from this many on.
const PATIENCE: u32 = 3;

/// How often a page has asked, and whether it may still.
#[derive(Default)]
pub struct Asks {
    count: Cell<u32>,
    quiet: Cell<bool>,
}

impl Asks {
    /// Another page is there.
    pub fn over(&self) {
        self.count.set(0);
        self.quiet.set(false);
    }
}

pub struct Question<'a> {
    /// Who asks, as `example.org says`.
    pub title: String,
    pub text: String,
    pub yes: &'a str,
    pub no: Option<&'a str>,
}

fn field(here: MainThreadMarker, y: f64, hint: &str, secret: bool) -> Retained<NSTextField> {
    let at = NSRect::new(NSPoint::new(0.0, y), NSSize::new(280.0, 24.0));
    let field: Retained<NSTextField> = match secret {
        true => Retained::into_super(NSSecureTextField::initWithFrame(
            NSSecureTextField::alloc(here),
            at,
        )),
        false => NSTextField::initWithFrame(NSTextField::alloc(here), at),
    };
    field.setPlaceholderString(Some(&text(hint)));
    field
}

fn alert(here: MainThreadMarker, q: &Question<'_>) -> Retained<NSAlert> {
    let alert = NSAlert::new(here);
    alert.setMessageText(&text(&clamp_text(&q.title, 200)));
    alert.setInformativeText(&text(&clamp_text(&q.text, 4000)));
    alert.addButtonWithTitle(&text(q.yes));
    if let Some(no) = q.no {
        // Escape is this one too.
        let button = alert.addButtonWithTitle(&text(no));
        button.setKeyEquivalent(&text("\u{1b}"));
    }
    alert
}

/// Hangs it from the page's window. Without one nobody can be asked, which is a no.
fn hang(view: &WKWebView, alert: &NSAlert, done: impl Fn(bool) + 'static) {
    let Some(window) = view.window() else {
        return done(false);
    };
    let done = RcBlock::new(move |said: NSModalResponse| done(said == NSAlertFirstButtonReturn));
    alert.beginSheetModalForWindow_completionHandler(&window, Some(&done));
}

/// A yes or a no.
pub fn ask(
    view: &WKWebView,
    here: MainThreadMarker,
    asks: &Rc<Asks>,
    q: Question<'_>,
    done: impl Fn(bool) + 'static,
) {
    if asks.quiet.get() {
        return done(false);
    }
    asks.count.set(asks.count.get() + 1);
    let alert = alert(here, &q);
    let often = asks.count.get() > PATIENCE;
    if often {
        alert.setShowsSuppressionButton(true);
        if let Some(b) = alert.suppressionButton() {
            b.setTitle(&text("Don't let this page ask again"));
        }
    }
    let (asks, box_) = (asks.clone(), alert.suppressionButton().filter(|_| often));
    hang(view, &alert, move |yes| {
        if box_
            .as_ref()
            .is_some_and(|b| b.state() == NSControlStateValueOn)
        {
            asks.quiet.set(true);
        }
        done(yes)
    });
}

/// A line of text. `None`: nothing was given.
pub fn line(
    view: &WKWebView,
    here: MainThreadMarker,
    asks: &Rc<Asks>,
    q: Question<'_>,
    at_first: &str,
    done: impl Fn(Option<String>) + 'static,
) {
    if asks.quiet.get() {
        return done(None);
    }
    asks.count.set(asks.count.get() + 1);
    let alert = alert(here, &q);
    let field = field(here, 0.0, "", false);
    field.setStringValue(&text(at_first));
    alert.setAccessoryView(Some(&field));
    alert.window().setInitialFirstResponder(Some(&field));
    hang(view, &alert, move |yes| {
        done(yes.then(|| field.stringValue().to_string()))
    });
}

/// A name and a password, for a site that asks by itself and not on a page.
pub fn sign_in(
    view: &WKWebView,
    here: MainThreadMarker,
    site: &str,
    safe: bool,
    again: bool,
    done: impl Fn(Option<(String, String)>) + 'static,
) {
    let mut says = match again {
        true => "That name and password were not right. Try again.".to_owned(),
        false => "This site asks for a name and a password.".to_owned(),
    };
    if !safe {
        says.push_str(" Your connection to this site is not private.");
    }
    let alert = alert(
        here,
        &Question {
            title: format!("Sign in to {site}"),
            text: says,
            yes: "Sign In",
            no: Some("Cancel"),
        },
    );
    let (name, secret) = (
        field(here, 32.0, "Name", false),
        field(here, 0.0, "Password", true),
    );
    let both = NSView::initWithFrame(
        NSView::alloc(here),
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(280.0, 56.0)),
    );
    both.addSubview(&name);
    both.addSubview(&secret);
    // SAFETY: both live as long as the view they are in.
    unsafe { name.setNextKeyView(Some(&secret)) };
    alert.setAccessoryView(Some(&both));
    alert.window().setInitialFirstResponder(Some(&name));
    hang(view, &alert, move |yes| {
        done(yes.then(|| {
            let of = |f: &NSTextField| f.stringValue().to_string();
            (of(&name), of(&secret))
        }))
    });
}

thread_local! {
    /// What waits for the answer to the same question of the same site.
    static WAITING: RefCell<Vec<(String, Vec<Box<dyn Fn(bool)>>)>> = const { RefCell::new(Vec::new()) };
}

/// Asks once, however often the site asks meanwhile.
pub fn once(
    view: &WKWebView,
    here: MainThreadMarker,
    key: String,
    q: Question<'_>,
    done: impl Fn(bool) + 'static,
    keep: impl Fn(bool) + 'static,
) {
    let first = WAITING.with_borrow_mut(|all| match all.iter_mut().find(|(k, _)| *k == key) {
        Some((_, waiting)) => {
            waiting.push(Box::new(done) as Box<dyn Fn(bool)>);
            false
        }
        None => {
            all.push((key.clone(), vec![Box::new(done)]));
            true
        }
    });
    if !first {
        return;
    }
    let alert = alert(here, &q);
    hang(view, &alert, move |yes| {
        keep(yes);
        let waiting = WAITING.with_borrow_mut(|all| {
            let at = all.iter().position(|(k, _)| *k == key);
            at.map(|at| all.remove(at).1).unwrap_or_default()
        });
        for done in waiting {
            done(yes);
        }
    });
}
