//! Pictures of what a web view shows, as the person sees it: the app's browser window, and the
//! part of the app's own page that holds the preview.

use serde::Deserialize;
use tauri::Webview;

/// A piece of a page as it is on screen, in the page's own pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct Area {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    /// How much larger than on screen it is drawn (a page shown shrunk is then sharp).
    #[serde(default = "one")]
    pub scale: f64,
}

fn one() -> f64 {
    1.0
}

/// The widest or tallest piece a picture is taken of.
const MOST: f64 = 6000.0;

impl Area {
    /// The area as the web view wants it, or `None` when nothing could be on it.
    fn clip(self) -> Option<serde_json::Value> {
        let all = [self.x, self.y, self.width, self.height, self.scale];
        if !all.iter().all(|n| n.is_finite()) {
            return None;
        }
        // What lies off the page's edge is left out.
        let (x, y) = (self.x.max(0.0), self.y.max(0.0));
        let width = (self.x + self.width - x).min(MOST);
        let height = (self.y + self.height - y).min(MOST);
        let scale = self.scale.clamp(1.0, 4.0);
        (width >= 1.0 && height >= 1.0).then(
            || serde_json::json!({"x": x, "y": y, "width": width, "height": height, "scale": scale}),
        )
    }
}

/// A piece of what `w` shows, as a `data:image/jpeg;base64,…` address.
pub async fn area(w: &Webview, area: Area) -> Result<String, String> {
    let clip = area
        .clip()
        .ok_or("There is nothing there to take a picture of.")?;
    take(
        w,
        serde_json::json!({"format": "jpeg", "quality": 85, "clip": clip}),
    )
    .await
}

/// All that `w` shows.
pub async fn all(w: &Webview) -> Result<String, String> {
    take(w, serde_json::json!({"format": "jpeg", "quality": 72})).await
}

#[cfg(windows)]
async fn take(w: &Webview, params: serde_json::Value) -> Result<String, String> {
    use std::sync::{Arc, Mutex};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows_core::{w, HSTRING};

    use crate::state::lock;

    const FAILED: &str = "A picture could not be taken.";
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<String>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    let failed = tx.clone();
    w.with_webview(move |webview| {
        let asked = (|| -> windows_core::Result<()> {
            // SAFETY: on the main thread, where the web view lives; the handler is kept
            // alive by the web view until it has been called.
            unsafe {
                let core = webview.controller().CoreWebView2()?;
                let done = tx.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |status, answer: String| {
                        if let Some(tx) = lock(&done).take() {
                            let _ = tx.send(status.is_ok().then_some(answer));
                        }
                        Ok(())
                    },
                ));
                let params = HSTRING::from(params.to_string());
                core.CallDevToolsProtocolMethod(w!("Page.captureScreenshot"), &params, &handler)
            }
        })();
        if asked.is_err() {
            if let Some(tx) = lock(&failed).take() {
                let _ = tx.send(None);
            }
        }
    })
    .map_err(|_| FAILED.to_owned())?;
    let answer = match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(Some(answer))) => answer,
        _ => return Err(FAILED.into()),
    };
    let data = serde_json::from_str::<serde_json::Value>(&answer)
        .ok()
        .and_then(|v| v.get("data").and_then(|d| d.as_str()).map(str::to_owned))
        .filter(|d| !d.is_empty())
        .ok_or_else(|| FAILED.to_owned())?;
    Ok(format!("data:image/jpeg;base64,{data}"))
}

#[cfg(target_os = "macos")]
async fn take(w: &Webview, params: serde_json::Value) -> Result<String, String> {
    use std::sync::{Arc, Mutex};

    use base64::Engine as _;

    use crate::mac::picture::{snapshot, Piece};
    use crate::state::lock;

    const FAILED: &str = "A picture could not be taken.";
    let quality = params["quality"].as_f64().unwrap_or(80.0);
    let piece = serde_json::from_value::<Area>(params["clip"].clone())
        .ok()
        .map(|a| Piece {
            x: a.x,
            y: a.y,
            width: a.width,
            height: a.height,
            scale: a.scale,
        });
    let (tx, rx) = tokio::sync::oneshot::channel::<Option<Vec<u8>>>();
    let tx = Arc::new(Mutex::new(Some(tx)));
    w.with_webview(move |webview| {
        let Some(here) = objc2::MainThreadMarker::new() else {
            return;
        };
        // SAFETY: on the main thread, where the web view lives; it is there for this call.
        let view = unsafe { &*webview.inner().cast::<objc2_web_kit::WKWebView>() };
        snapshot(view, here, piece, quality, move |picture| {
            if let Some(tx) = lock(&tx).take() {
                let _ = tx.send(picture);
            }
        });
    })
    .map_err(|_| FAILED.to_owned())?;
    match tokio::time::timeout(std::time::Duration::from_secs(10), rx).await {
        Ok(Ok(Some(picture))) => Ok(format!(
            "data:image/jpeg;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(picture)
        )),
        _ => Err(FAILED.into()),
    }
}

#[cfg(not(any(windows, target_os = "macos")))]
async fn take(_w: &Webview, _params: serde_json::Value) -> Result<String, String> {
    Err("Pictures of the page are not available on this system yet.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_area_is_kept_to_the_page() {
        let area = |x, y, width, height| Area {
            x,
            y,
            width,
            height,
            scale: 1.0,
        };
        assert_eq!(
            area(-10.0, 5.0, 100.0, 50.0).clip(),
            Some(
                serde_json::json!({"x": 0.0, "y": 5.0, "width": 90.0, "height": 50.0, "scale": 1.0})
            )
        );
        for nothing in [
            area(0.0, 0.0, 0.0, 10.0),
            area(-50.0, 0.0, 40.0, 40.0),
            area(f64::NAN, 0.0, 10.0, 10.0),
            area(0.0, 0.0, f64::INFINITY, 10.0),
        ] {
            assert_eq!(nothing.clip(), None, "{nothing:?}");
        }
    }
}
