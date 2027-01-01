//! Notifications. The person is asked whether Promptly may send any when the first one comes, or
//! the first number for the Dock, which needs the same yes; after that the system answers by itself.

use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AnyThread};
use objc2_foundation::{NSBundle, NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse,
    UNNotificationSound, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};

/// How long the person is waited for when the system asks them.
const ASKED: Duration = Duration::from_secs(120);

type Clicked = Box<dyn Fn(String) + Send + Sync>;
static CLICKED: OnceLock<Clicked> = OnceLock::new();

define_class!(
    // SAFETY: NSObject asks nothing of a subclass, and there is no `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "PromptlyNotes"]
    struct Notes;

    unsafe impl NSObjectProtocol for Notes {}

    unsafe impl UNUserNotificationCenterDelegate for Notes {
        // Without this nothing shows while the app is in front. Whether the person needs to be told
        // is settled before a notification is made.
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _: &UNUserNotificationCenter,
            _: &UNNotification,
            done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((UNNotificationPresentationOptions::Banner
                | UNNotificationPresentationOptions::List
                | UNNotificationPresentationOptions::Sound,));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn clicked(
            &self,
            _: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            done: &block2::DynBlock<dyn Fn()>,
        ) {
            if let Some(clicked) = CLICKED.get() {
                clicked(response.notification().request().identifier().to_string());
            }
            done.call(());
        }
    }
);

/// The system's centre, or `None` for a copy that is not in an app (one run from a build folder):
/// there the system ends the program for asking.
fn centre() -> Option<Retained<UNUserNotificationCenter>> {
    NSBundle::mainBundle().bundleIdentifier()?;
    Some(UNUserNotificationCenter::currentNotificationCenter())
}

/// `clicked` gets the name of a notification that was clicked. Called once, as the app starts:
/// a click may be what started it.
pub fn start(clicked: impl Fn(String) + Send + Sync + 'static) {
    let Some(centre) = centre() else { return };
    if CLICKED.set(Box::new(clicked)).is_err() {
        return;
    }
    // SAFETY: `init` of NSObject.
    let notes: Retained<Notes> = unsafe { msg_send![Notes::alloc(), init] };
    centre.setDelegate(Some(ProtocolObject::from_ref(&*notes)));
    // The centre does not keep it.
    std::mem::forget(notes);
}

const FAILED: &str = "The notification could not be shown.";

/// May the app send any? Blocking, and for as long as the person is being asked.
pub fn allowed() -> Result<(), String> {
    let centre = centre().ok_or(FAILED)?;
    let (tx, rx) = channel::<Result<(), String>>();
    let answer = once(tx);
    let asked = RcBlock::new(move |yes: Bool, error: *mut NSError| {
        // SAFETY: an error that lives for the length of this call, or null.
        if let Some(e) = unsafe { error.as_ref() } {
            tracing::warn!("notifications are not allowed: {e}");
        }
        answer(match yes.as_bool() {
            true => Ok(()),
            false => Err(
                "Notifications are off for Promptly. Turn them on in System Settings, Notifications."
                    .to_owned(),
            ),
        });
    });
    centre.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert
            | UNAuthorizationOptions::Sound
            | UNAuthorizationOptions::Badge,
        &asked,
    );
    rx.recv_timeout(ASKED).map_err(|_| FAILED)?
}

/// Shows one. Blocking, as [`allowed`] is.
pub fn show(name: &str, title: &str, body: &str, silent: bool) -> Result<(), String> {
    allowed()?;
    let centre = centre().ok_or(FAILED)?;

    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    if !silent {
        content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(name),
        &content,
        None,
    );
    let (tx, rx) = channel::<Result<(), String>>();
    let answer = once(tx);
    let shown = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: as above.
        answer(match unsafe { error.as_ref() } {
            None => Ok(()),
            Some(e) => {
                tracing::warn!("notification failed: {e}");
                Err(FAILED.to_owned())
            }
        });
    });
    centre.addNotificationRequest_withCompletionHandler(&request, Some(&shown));
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| FAILED)?
}

/// The system calls back on a thread of its own.
fn once<T: 'static>(tx: Sender<T>) -> impl Fn(T) {
    let tx = Mutex::new(Some(tx));
    move |answer| {
        let tx = tx
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .take();
        if let Some(tx) = tx {
            let _ = tx.send(answer);
        }
    }
}
