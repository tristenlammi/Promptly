//! The order of the web views in the window, on a Mac.
//!
//! As on Windows the app's page is on top while the browser shows, see-through where the tabs
//! are. A Mac has no windows cut to shape for that: instead a click is asked where it belongs
//! (`hitTest:`), and one that is not on what the page draws goes on to what lies under it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use objc2::ffi;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{class, msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSView, NSWindowOrderingMode};
use objc2_core_foundation::{CGPoint, CGRect, CGSize};
use objc2_foundation::{NSNumber, NSPoint, NSString};
use objc2_web_kit::WKWebView;
use tauri::{Manager, Webview};

use super::mac::native;

/// In the window's own pixels: left, top, right, bottom.
pub type Area = [i32; 4];

#[derive(Default)]
struct How {
    /// Clicks count only here, in points from the upper left corner. `None`: everywhere.
    own: Option<Vec<[f64; 4]>>,
    /// None counts until then.
    rests: Option<Instant>,
}

thread_local! {
    /// By the address of the web view. Only asked about, never followed.
    static ALL: RefCell<HashMap<usize, How>> = RefCell::default();
}

fn how(view: &WKWebView, f: impl FnOnce(&mut How)) {
    listen(view);
    ALL.with_borrow_mut(|all| {
        if all.len() > 200 {
            all.retain(|_, h| h.own.is_some());
        }
        f(all.entry(std::ptr::from_ref(view) as usize).or_default());
    });
}

type Hit = unsafe extern "C-unwind" fn(&NSView, Sel, NSPoint) -> *mut NSView;
static BEFORE: OnceLock<Hit> = OnceLock::new();

/// Gives the class of our web views a say in whether a click is theirs. Once.
fn listen(view: &WKWebView) {
    static DONE: OnceLock<()> = OnceLock::new();
    DONE.get_or_init(|| {
        // It has the library's version in its name. Asked for this way it is that class also when
        // somebody observes the view, for which the system slips one of its own in between.
        // SAFETY: every object answers this, with a class that is never given up.
        let class: &'static AnyClass = unsafe { msg_send![view, class] };
        let name = sel!(hitTest:);
        let Some(had) = class.instance_method(name) else {
            return;
        };
        // SAFETY: the method has this shape in every view; ours has it too, and is put only on
        // the web view library's own class, whose parent keeps its own.
        unsafe {
            let _ = BEFORE.set(std::mem::transmute::<Imp, Hit>(had.implementation()));
            let ours = std::mem::transmute::<Hit, Imp>(hit);
            let kind = ffi::method_getTypeEncoding(had);
            if !ffi::class_addMethod(std::ptr::from_ref(class).cast_mut(), name, ours, kind)
                .as_bool()
            {
                tracing::warn!("the app's page takes every click");
            }
        }
    });
}

/// Is a point, from the upper left corner, one of its own?
fn takes(own: Option<&[[f64; 4]]>, x: f64, y: f64) -> bool {
    own.is_none_or(|all| {
        all.iter()
            .any(|[l, t, r, b]| (*l..*r).contains(&x) && (*t..*b).contains(&y))
    })
}

unsafe extern "C-unwind" fn hit(view: &NSView, name: Sel, at: NSPoint) -> *mut NSView {
    let ours = ALL.with_borrow_mut(|all| {
        let Some(how) = all.get_mut(&(std::ptr::from_ref(view) as usize)) else {
            return true;
        };
        if how.rests.is_some_and(|until| until > Instant::now()) {
            return false;
        }
        how.rests = None;
        // `at` is in what it lies in. Ours is from above, whichever way this view counts.
        let p = unsafe { view.convertPoint_fromView(at, view.superview().as_deref()) };
        let y = match view.isFlipped() {
            true => p.y,
            false => view.bounds().size.height - p.y,
        };
        takes(how.own.as_deref(), p.x, y)
    });
    match BEFORE.get() {
        // SAFETY: the method this stands before, with what it was given.
        Some(before) if ours => unsafe { before(view, name, at) },
        _ => std::ptr::null_mut(),
    }
}

/// Puts one above the others, or under them, without taking it out of the window: what is under
/// the keyboard stays so.
fn order(view: &WKWebView, top: bool) {
    // SAFETY: on the main thread, with views that are there for the length of this call.
    unsafe {
        let Some(parent) = view.superview() else {
            return;
        };
        let all = parent.subviews();
        let last = match top {
            true => all.lastObject(),
            false => all.firstObject(),
        };
        if last.is_some_and(|l| std::ptr::eq(&*l, std::ptr::from_ref(view).cast::<NSView>())) {
            return;
        }
        let place = match top {
            true => NSWindowOrderingMode::Above,
            false => NSWindowOrderingMode::Below,
        };
        let first = view.window().and_then(|w| w.firstResponder());
        parent.addSubview_positioned_relativeTo(view, place, None);
        if let (Some(w), Some(first)) = (view.window(), first) {
            if w.firstResponder().is_none_or(|now| now != first) {
                w.makeFirstResponder(Some(&first));
            }
        }
    }
}

/// Puts a web view above the others, with its corners cut off when `round` has its width, its
/// height and how round they are.
pub fn raise(view: &Webview, round: Option<[i32; 3]>) {
    native(view, move |view, _| {
        let by = view.window().map_or(2.0, |w| w.backingScaleFactor());
        let r = round.map_or(0.0, |[_, _, r]| f64::from(r) / by);
        view.setWantsLayer(true);
        // SAFETY: the layer of a view that has one, with a number and a yes or no.
        unsafe {
            let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
            if let Some(layer) = layer {
                let _: () = msg_send![&layer, setCornerRadius: r];
                let _: () = msg_send![&layer, setMasksToBounds: r > 0.0];
            }
        }
        order(view, true);
    });
}

/// Lets no click or key into a web view for a moment.
pub fn rest(view: &Webview, moment: Duration) {
    native(view, move |view, _| {
        how(view, |h| h.rests = Some(Instant::now() + moment));
    });
}

/// Puts a web view under all the others, the app's page too.
pub fn lower(view: &Webview) {
    native(view, |view, _| order(view, false));
}

/// Puts the app's page on top, taking clicks only in `own` (`None`: everywhere), or at the
/// bottom again.
pub fn set(page: &Webview, on_top: bool, own: Option<Vec<Area>>) {
    let app = page.app_handle().clone();
    native(page, move |view, here| {
        let _ = (app, here);
        let by = view.window().map_or(2.0, |w| w.backingScaleFactor());
        let own = own.filter(|_| on_top).map(|all| {
            all.into_iter()
                .map(|a| a.map(|n| f64::from(n) / by))
                .collect::<Vec<_>>()
        });
        how(view, |h| h.own = own);
        see_through(view, on_top, here);
        order(view, on_top);
    });
}

/// Cuts the app's page to `own`, as it is on Windows, or leaves it whole. Only for what lies in a
/// card that the page draws (the vault's small window, a page that is looked at): the card would
/// hide it. What is cut off is lost also of a shadow, so it is not always cut.
pub fn cut(page: &Webview, own: Option<Vec<Area>>) {
    native(page, move |view, _| {
        let by = view.window().map_or(2.0, |w| w.backingScaleFactor());
        let (wide, high) = (view.bounds().size.width, view.bounds().size.height);
        // SAFETY: on the main thread, with the layer of a view that is there.
        unsafe {
            view.setWantsLayer(true);
            let layer: Option<Retained<AnyObject>> = msg_send![view, layer];
            let Some(layer) = layer else { return };
            let mask: Option<Retained<AnyObject>> = own.map(|all| {
                let mask: Retained<AnyObject> = msg_send![class!(CAShapeLayer), layer];
                // Layers count from below, unless the view has them counting from above.
                let above: bool = msg_send![&layer, contentsAreFlipped];
                let path = objc2_app_kit::NSBezierPath::bezierPath();
                for [l, t, r, b] in all.into_iter().map(|a| a.map(|n| f64::from(n) / by)) {
                    // Until the page has said where things lie in a window that grew.
                    let r = if r >= wide - 1.0 { r + 4000.0 } else { r };
                    let b = if b >= high - 1.0 { b + 4000.0 } else { b };
                    let y = if above { t } else { high - b };
                    let at = CGRect::new(CGPoint::new(l, y), CGSize::new(r - l, b - t));
                    path.appendBezierPathWithRect(at);
                }
                let _: () = msg_send![&mask, setPath: &*path.CGPath()];
                mask
            });
            let _: () = msg_send![class!(CATransaction), begin];
            let _: () = msg_send![class!(CATransaction), setDisableActions: true];
            let _: () = msg_send![&layer, setMask: mask.as_deref()];
            let _: () = msg_send![class!(CATransaction), commit];
        }
    });
}

/// What the page does not draw shows what lies under it.
fn see_through(view: &WKWebView, on: bool, _: MainThreadMarker) {
    // SAFETY: a setting of the web view that the library itself sets for see-through windows.
    unsafe {
        let _: () = msg_send![
            view,
            setValue: &*NSNumber::new_bool(!on),
            forKey: &*NSString::from_str("drawsBackground")
        ];
    }
    let _ = CGRect::ZERO;
}

#[cfg(test)]
mod tests {
    use super::takes;

    #[test]
    fn a_click_is_the_pages_only_where_it_draws() {
        let own = [[0.0, 0.0, 200.0, 40.0], [0.0, 40.0, 50.0, 300.0]];
        assert!(takes(Some(&own), 120.0, 10.0));
        assert!(takes(Some(&own), 10.0, 250.0));
        assert!(!takes(Some(&own), 120.0, 250.0));
        assert!(takes(None, 120.0, 250.0));
        assert!(!takes(Some(&[]), 0.0, 0.0));
    }
}
