//! Asking a Mac's web view for a picture of itself. Apart from `capture.rs` so that a test can
//! use it on a real web view (`tests/mac_picture.rs`).

use block2::RcBlock;
use objc2::runtime::AnyObject;
use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSBitmapImageRepPropertyKey, NSImage,
    NSImageCompressionFactor,
};
use objc2_foundation::{NSDictionary, NSError, NSNumber, NSPoint, NSRect, NSSize};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

/// The piece of the page, in the page's own pixels, and how much larger it is drawn.
#[derive(Debug, Clone, Copy)]
pub struct Piece {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
}

/// Takes the picture, as a JPEG, and hands it to `done`; `None` when there is none. All that the
/// view shows without a `piece`. `quality` is out of 100.
pub fn snapshot(
    view: &WKWebView,
    here: MainThreadMarker,
    piece: Option<Piece>,
    quality: f64,
    done: impl Fn(Option<Vec<u8>>) + 'static,
) {
    let took = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
        // SAFETY: the web view gives an image that lives for the length of this call, or null.
        let image = unsafe { image.as_ref() };
        done(image.and_then(|image| jpeg(image, quality / 100.0)));
    });
    // SAFETY: on the main thread, which `here` shows; the web view keeps the block.
    unsafe {
        let how = WKSnapshotConfiguration::new(here);
        if let Some(p) = piece {
            // The view measures in its own points, which a page shown larger has more of.
            let zoom = view.pageZoom();
            how.setRect(NSRect::new(
                NSPoint::new(p.x * zoom, p.y * zoom),
                NSSize::new(p.width * zoom, p.height * zoom),
            ));
            let wide = NSNumber::new_f64((p.width * zoom * p.scale).round());
            how.setSnapshotWidth(Some(&wide));
        }
        view.takeSnapshotWithConfiguration_completionHandler(Some(&how), &took);
    }
}

fn jpeg(image: &NSImage, quality: f64) -> Option<Vec<u8>> {
    let pixels =
        NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &*image.TIFFRepresentation()?)?;
    let quality = NSNumber::new_f64(quality);
    let quality: &AnyObject = &quality;
    // SAFETY: the key is the system's own, and its value is a number, as it wants.
    let data = unsafe {
        let with: &NSBitmapImageRepPropertyKey = NSImageCompressionFactor;
        let with = NSDictionary::from_slices(&[with], &[quality]);
        pixels.representationUsingType_properties(NSBitmapImageFileType::JPEG, &with)
    }?;
    Some(data.to_vec())
}
