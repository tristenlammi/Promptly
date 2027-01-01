//! A picture of a real web view on a Mac. A program of its own: a web view lives on the main
//! thread, where the usual tests do not run.

#[cfg(target_os = "macos")]
#[path = "../src/capture_mac.rs"]
mod capture_mac;

#[cfg(not(target_os = "macos"))]
fn main() {}

#[cfg(target_os = "macos")]
fn main() {
    use std::cell::RefCell;
    use std::rc::Rc;
    use std::time::{Duration, Instant};

    use capture_mac::{snapshot, Piece};
    use objc2::{AnyThread, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{NSApplication, NSBitmapImageRep};
    use objc2_foundation::{
        NSData, NSDate, NSDefaultRunLoopMode, NSPoint, NSRect, NSRunLoop, NSSize, NSString,
    };
    use objc2_web_kit::{WKWebView, WKWebViewConfiguration};

    /// Lets the system work until `over`, or gives up.
    fn wait(what: &str, over: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(30);
        while !over() {
            assert!(Instant::now() < end, "{what} took too long");
            let soon = NSDate::dateWithTimeIntervalSinceNow(0.05);
            // SAFETY: the mode is the system's own.
            unsafe { NSRunLoop::currentRunLoop().runMode_beforeDate(NSDefaultRunLoopMode, &soon) };
        }
    }

    let here = MainThreadMarker::new().expect("the main thread");
    let _app = NSApplication::sharedApplication(here);
    let frame = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(400.0, 300.0));
    // SAFETY: on the main thread.
    let view = unsafe {
        let how = WKWebViewConfiguration::new(here);
        WKWebView::initWithFrame_configuration(WKWebView::alloc(here), frame, &how)
    };
    // Red, with a blue piece of 100 by 50 that is 40 from the left and 20 from the top.
    let page = NSString::from_str(
        "<body style='margin:0;background:#f00'><div style='position:absolute;left:40px;top:20px;\
         width:100px;height:50px;background:#00f'></div>",
    );
    // SAFETY: on the main thread.
    unsafe { view.loadHTMLString_baseURL(&page, None) };
    wait("the page", || unsafe {
        !view.isLoading() && view.estimatedProgress() >= 1.0
    });

    let picture = |piece: Option<Piece>| {
        let got = Rc::new(RefCell::new(None));
        let give = got.clone();
        snapshot(&view, here, piece, 85.0, move |p| {
            *give.borrow_mut() = Some(p)
        });
        wait("the picture", || got.borrow().is_some());
        let bytes = got.borrow_mut().take().flatten().expect("a picture");
        assert_eq!(bytes[..3], [0xff, 0xd8, 0xff], "a JPEG");
        NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &NSData::with_bytes(&bytes))
            .expect("a picture that opens")
    };
    let blue = |p: &NSBitmapImageRep, x: isize, y: isize| {
        let c = p.colorAtX_y(x, y).expect("a colour");
        c.blueComponent() > 0.7 && c.redComponent() < 0.4
    };

    let all = picture(None);
    // A sharp screen has two pixels for each of the page's.
    let sharp = all.pixelsWide() / 400;
    assert!(sharp >= 1, "{} wide", all.pixelsWide());
    assert!(!blue(&all, 10 * sharp, 10 * sharp));
    assert!(blue(&all, 90 * sharp, 45 * sharp));

    let piece = Piece {
        x: 40.0,
        y: 20.0,
        width: 100.0,
        height: 50.0,
        scale: 2.0,
    };
    for zoom in [1.0, 1.5] {
        // SAFETY: on the main thread.
        unsafe { view.setPageZoom(zoom) };
        let end = Instant::now() + Duration::from_millis(500);
        wait("the new size", || Instant::now() > end);
        let part = picture(Some(piece));
        let (wide, high) = (part.pixelsWide(), part.pixelsHigh());
        assert_eq!(wide, (200.0 * zoom) as isize * sharp, "at {zoom}");
        assert!((high - wide / 2).abs() <= 2, "{wide} by {high}");
        for (x, y) in [(6, 6), (wide - 7, 6), (6, high - 7), (wide - 7, high - 7)] {
            assert!(blue(&part, x, y), "at {zoom}: {x}, {y} of {wide} by {high}");
        }
    }
    println!("test a_picture_shows_the_piece_asked_for ... ok");
}
