//! Files and pictures that come out of a page by the app's own hand: "save as", a PDF the page
//! shows, its icon.

use std::path::{Path, PathBuf};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{
    define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message,
};
use objc2_app_kit::{
    NSBitmapImageFileType, NSBitmapImageRep, NSCompositingOperation, NSGraphicsContext, NSImage,
    NSModalResponseOK, NSSavePanel,
};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize, NSString,
    NSURLRequest, NSURLResponse, NSURL,
};
use objc2_web_kit::{WKDownload, WKDownloadDelegate, WKWebView};
use std::cell::RefCell;
use tauri::webview::DownloadEvent;
use tauri::Webview;

use super::super::{view, Space};
use super::text;

struct Ivars {
    app: Space,
    url: String,
    to: RefCell<Option<PathBuf>>,
    /// Itself, for as long as it saves: the download holds on to nobody.
    own: RefCell<Option<Retained<Saving>>>,
}

define_class!(
    // SAFETY: nothing of `NSObject` is done differently here.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Ivars]
    struct Saving;

    unsafe impl NSObjectProtocol for Saving {}

    unsafe impl WKDownloadDelegate for Saving {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        unsafe fn where_to(
            &self,
            download: &WKDownload,
            _: &NSURLResponse,
            name: &NSString,
            answer: &DynBlock<dyn Fn(*mut NSURL)>,
        ) {
            let panel = NSSavePanel::savePanel(self.mtm());
            panel.setNameFieldStringValue(name);
            panel.setCanCreateDirectories(true);
            let (answer, panel_, own) = (answer.copy(), panel.clone(), self.retain());
            let done = RcBlock::new(move |said: isize| {
                let url = panel_.URL().filter(|_| said == NSModalResponseOK);
                let path = url
                    .as_ref()
                    .and_then(|u| u.path())
                    .map(|p| PathBuf::from(p.to_string()));
                let Some((url, mut path)) = url.zip(path) else {
                    answer.call((std::ptr::null_mut(),));
                    own.ivars().own.take();
                    return;
                };
                // The person said yes to writing over it.
                let _ = std::fs::remove_file(&path);
                let at = own.ivars();
                if let Ok(from) = at.url.parse() {
                    view::downloaded(
                        &at.app,
                        DownloadEvent::Requested {
                            url: from,
                            destination: &mut path,
                        },
                    );
                }
                at.to.replace(Some(path));
                answer.call((Retained::as_ptr(&url).cast_mut(),));
            });
            match unsafe { download.webView() }.and_then(|v| v.window()) {
                Some(w) => panel.beginSheetModalForWindow_completionHandler(&w, &done),
                None => panel.beginWithCompletionHandler(&done),
            }
        }

        #[unsafe(method(downloadDidFinish:))]
        unsafe fn done(&self, _: &WKDownload) {
            self.over(true);
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        unsafe fn failed(&self, _: &WKDownload, _: &NSError, _: Option<&NSData>) {
            self.over(false);
        }
    }
);

impl Saving {
    fn over(&self, success: bool) {
        let at = self.ivars();
        if let (Some(path), Ok(url)) = (at.to.take(), at.url.parse()) {
            let path = Some(path);
            view::downloaded(&at.app, DownloadEvent::Finished { url, path, success });
        }
        at.own.take();
    }
}

/// Saves what lies at an address, where the person says.
pub fn ask(app: &Space, view: &WKWebView, here: MainThreadMarker, url: &str) {
    let Some(at) = NSURL::URLWithString(&text(url)) else {
        return;
    };
    let new = Saving::alloc(here).set_ivars(Ivars {
        app: app.clone(),
        url: url.to_owned(),
        to: RefCell::default(),
        own: RefCell::default(),
    });
    // SAFETY: on the main thread. It keeps itself until the file is there, or is not.
    unsafe {
        let new: Retained<Saving> = msg_send![super(new), init];
        new.ivars().own.replace(Some(new.clone()));
        let begun = RcBlock::new(move |download: std::ptr::NonNull<WKDownload>| {
            download
                .as_ref()
                .setDelegate(Some(ProtocolObject::from_ref(&*new)));
        });
        view.startDownloadUsingRequest_completionHandler(
            &NSURLRequest::requestWithURL(&at),
            &begun,
        );
    }
}

/// A file the page handed over, into Downloads, beside one of the same name.
pub fn keep(app: &Space, name: &str, data: Vec<u8>, from: &str) {
    use tauri::Manager;
    let Ok(folder) = app.path().download_dir() else {
        return;
    };
    let name = Path::new(name)
        .file_name()
        .map_or_else(|| "A file".into(), |n| n.to_string_lossy().into_owned());
    let (app, from) = (app.clone(), from.to_owned());
    tauri::async_runtime::spawn_blocking(move || {
        let mut path = free(&folder, &name);
        let Ok(url) = from.parse::<url::Url>() else {
            return;
        };
        let asked = DownloadEvent::Requested {
            url: url.clone(),
            destination: &mut path,
        };
        view::downloaded(&app, asked);
        let success = std::fs::write(&path, data).is_ok();
        let path = Some(path);
        view::downloaded(&app, DownloadEvent::Finished { url, path, success });
    });
}

fn free(folder: &Path, name: &str) -> PathBuf {
    let (stem, end) = match name.rsplit_once('.') {
        Some((stem, end)) if !stem.is_empty() => (stem, format!(".{end}")),
        _ => (name, String::new()),
    };
    (0..1000)
        .map(|n| match n {
            0 => folder.join(name),
            n => folder.join(format!("{stem} ({n}){end}")),
        })
        .find(|p| !p.exists())
        .unwrap_or_else(|| folder.join(name))
}

/// Says that a file came from the web, as the system asks of every browser: a program among them
/// is looked at before it is opened for the first time.
pub fn from_the_web(path: &Path) {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn setxattr(
            path: *const std::ffi::c_char,
            name: *const std::ffi::c_char,
            value: *const std::ffi::c_void,
            size: usize,
            position: u32,
            options: i32,
        ) -> i32;
    }
    let Ok(at) = CString::new(path.as_os_str().as_bytes()) else {
        return;
    };
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_secs());
    let says = format!("0081;{now:x};Promptly;");
    // SAFETY: both texts end with a zero, and the value is as long as it is said to be.
    let done = unsafe {
        setxattr(
            at.as_ptr(),
            c"com.apple.quarantine".as_ptr(),
            says.as_ptr().cast(),
            says.len(),
            0,
            0,
        )
    };
    if done != 0 {
        tracing::warn!("a download could not be marked as one");
    }
}

/// What lies at an address, got by the app and not by a page.
pub async fn fetch(url: &str, most: usize) -> Option<Vec<u8>> {
    let url = url::Url::parse(url).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let of = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .build()
        .ok()?;
    let r = of.get(url).send().await.ok()?.error_for_status().ok()?;
    if r.content_length().is_some_and(|n| n > most as u64) {
        return None;
    }
    let bytes = r.bytes().await.ok()?;
    (!bytes.is_empty() && bytes.len() <= most).then(|| bytes.to_vec())
}

/// A picture of a page's: from the page, as its site may ask for the sign-in, or else by address.
pub async fn bytes(v: &Webview, source: &str) -> Option<Vec<u8>> {
    use base64::Engine as _;
    const MOST: usize = 60_000_000;
    let script = format!(
        "(async () => {{ try {{ const b = await (await fetch({})).blob(); return await new Promise((done) => Object.assign(new FileReader(), {{ onload: (e) => done(e.target.result) }}).readAsDataURL(b)); }} catch {{ return null; }} }})()",
        serde_json::json!(source)
    );
    let what = serde_json::json!({ "expression": script, "contextId": super::page::WORLD, "returnByValue": true, "awaitPromise": true });
    let said = super::tools::run(v, "Runtime.evaluate", what, 20).await;
    let data = said
        .as_ref()
        .and_then(|s| s.pointer("/result/value"))
        .and_then(|d| d.as_str())
        .and_then(|d| d.split_once(";base64,"))
        .and_then(|(_, d)| base64::engine::general_purpose::STANDARD.decode(d).ok());
    match data {
        Some(data) => Some(data),
        None => fetch(source, MOST).await,
    }
}

pub fn image(bytes: &[u8]) -> Option<Retained<NSImage>> {
    NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(bytes)).filter(|i| i.isValid())
}

/// A picture as a small square PNG, whatever it was.
pub fn small(bytes: &[u8], side: f64) -> Option<Vec<u8>> {
    let image = image(bytes)?;
    // SAFETY: a picture of our own in memory, drawn into and let go again on this thread.
    unsafe {
        let wide = side as isize;
        let rep = NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            wide,
            wide,
            8,
            4,
            true,
            false,
            objc2_app_kit::NSCalibratedRGBColorSpace,
            0,
            0,
        )?;
        let on = NSGraphicsContext::graphicsContextWithBitmapImageRep(&rep)?;
        NSGraphicsContext::saveGraphicsState_class();
        NSGraphicsContext::setCurrentContext(Some(&on));
        let size = image.size();
        let most = size.width.max(size.height).max(1.0);
        let (w, h) = (size.width / most * side, size.height / most * side);
        image.drawInRect_fromRect_operation_fraction(
            NSRect::new(
                NSPoint::new((side - w) / 2.0, (side - h) / 2.0),
                NSSize::new(w, h),
            ),
            NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
            NSCompositingOperation::SourceOver,
            1.0,
        );
        on.flushGraphics();
        NSGraphicsContext::restoreGraphicsState_class();
        let none: Retained<NSDictionary<NSString, AnyObject>> = NSDictionary::new();
        rep.representationUsingType_properties(NSBitmapImageFileType::PNG, &none)
            .map(|d| d.to_vec())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_second_file_of_a_name_stands_beside_the_first() {
        let dir = tempfile::tempdir().unwrap();
        assert!(super::free(dir.path(), "a.b.pdf").ends_with("a.b.pdf"));
        std::fs::write(dir.path().join("a.b.pdf"), "").unwrap();
        assert!(super::free(dir.path(), "a.b.pdf").ends_with("a.b (1).pdf"));
    }
}
