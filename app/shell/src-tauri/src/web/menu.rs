//! The right mouse button on a page. The engine says what was pressed and what it can do there;
//! the app's page draws the menu (`PageMenu.tsx`) and says what was chosen.

use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, Ordering};

use serde_json::{json, Value};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{take_pwstr, ContextMenuRequestedEventHandler};
use windows::Win32::Foundation::POINT;
use windows_core::{Interface, BOOL, PWSTR};

use super::{event, with, Space};
use crate::checks::clamp_text;

struct Open {
    no: u32,
    args: ICoreWebView2ContextMenuRequestedEventArgs,
    waits: ICoreWebView2Deferral,
}

thread_local! {
    /// The one that is open. Every web view lives on the main thread, and so does this.
    static OPEN: RefCell<Option<Open>> = const { RefCell::new(None) };
}

/// Follows a tab's web view. Called on its own thread.
///
/// # Safety
/// `core` must be the web view of tab `id`, on the thread it was made on.
pub unsafe fn follow(app: &Space, core: &ICoreWebView2, id: u32) -> windows_core::Result<()> {
    let at = app.clone();
    let mut token = 0i64;
    core.cast::<ICoreWebView2_11>()?.add_ContextMenuRequested(
        &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            // Over the whole screen the app's page is not there to draw one.
            if with(&at, |i| !i.showing || i.full.is_some()) || !at.in_front() {
                return Ok(());
            }
            static NEXT: AtomicU32 = AtomicU32::new(1);
            let no = NEXT.fetch_add(1, Ordering::Relaxed);
            let what = read(&args, id, no)?;
            // For a word that is spelt wrong the engine has suggestions, and tells nobody which:
            // there its own menu comes.
            let all = what["items"].as_array();
            if all.is_some_and(|a| a.iter().any(|i| i["name"] == "spellcheck")) {
                return Ok(());
            }
            let waits = args.GetDeferral()?;
            args.SetHandled(true)?;
            close(None, None);
            OPEN.with(|o| *o.borrow_mut() = Some(Open { no, args, waits }));
            event(&at, "web-menu", &what);
            Ok(())
        })),
        &mut token,
    )
}

/// The menu is gone from the screen. `command`: what of the engine's was chosen in it.
pub fn chosen(app: &Space, no: u32, command: Option<i32>) {
    let _ = app.run_on_main_thread(move || close(Some(no), command));
}

fn close(no: Option<u32>, command: Option<i32>) {
    let had = OPEN.with(|o| {
        let mut o = o.borrow_mut();
        match no {
            Some(no) if o.as_ref().is_none_or(|o| o.no != no) => None,
            _ => o.take(),
        }
    });
    if let Some(Open { args, waits, .. }) = had {
        // SAFETY: on the thread they came on, and only once.
        unsafe {
            if let Some(command) = command {
                let _ = args.SetSelectedCommandId(command);
            }
            let _ = waits.Complete();
        }
    }
}

/// # Safety
/// As `follow`.
unsafe fn read(
    args: &ICoreWebView2ContextMenuRequestedEventArgs,
    id: u32,
    no: u32,
) -> windows_core::Result<Value> {
    let target = args.ContextMenuTarget()?;
    let is = |f: &dyn Fn(*mut BOOL) -> windows_core::Result<()>| {
        let mut b = BOOL::default();
        f(&mut b).is_ok() && b.as_bool()
    };
    let text = |f: &dyn Fn(*mut PWSTR) -> windows_core::Result<()>, most: usize| {
        let mut s = PWSTR::null();
        f(&mut s).ok()?;
        Some(clamp_text(&take_pwstr(s), most))
    };
    let mut at = POINT::default();
    args.Location(&mut at)?;
    let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND::default();
    target.Kind(&mut kind)?;
    Ok(json!({
        "id": id,
        "no": no,
        "x": at.x,
        "y": at.y,
        "kind": match kind {
            COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE => "image",
            COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_AUDIO => "audio",
            COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_VIDEO => "video",
            _ => "page",
        },
        "editable": is(&|b| target.IsEditable(b)),
        "link": is(&|b| target.HasLinkUri(b)).then(|| text(&|s| target.LinkUri(s), 8000)),
        "copy": is(&|b| target.HasLinkUri(b)).then(|| text(&|s| target.LinkUri(s), 8000).and_then(cleaned)),
        "link_text": is(&|b| target.HasLinkText(b)).then(|| text(&|s| target.LinkText(s), 300)),
        "source": is(&|b| target.HasSourceUri(b)).then(|| text(&|s| target.SourceUri(s), 8000)),
        "selection": is(&|b| target.HasSelection(b)).then(|| text(&|s| target.SelectionText(s), 5000)),
        "items": items(&args.MenuItems()?, 0)?,
    }))
}

/// # Safety
/// As `follow`.
unsafe fn items(
    all: &ICoreWebView2ContextMenuItemCollection,
    deep: u8,
) -> windows_core::Result<Vec<Value>> {
    let mut n = 0;
    all.Count(&mut n)?;
    let mut list = Vec::new();
    for at in 0..n.min(60) {
        let one = all.GetValueAtIndex(at)?;
        let mut kind = COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND::default();
        one.Kind(&mut kind)?;
        if kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR {
            continue;
        }
        let (mut name, mut label, mut command) = (PWSTR::null(), PWSTR::null(), 0);
        let (mut on, mut checked) = (BOOL::default(), BOOL::default());
        one.Name(&mut name)?;
        one.Label(&mut label)?;
        one.CommandId(&mut command)?;
        one.IsEnabled(&mut on)?;
        let _ = one.IsChecked(&mut checked);
        let below = match kind == COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SUBMENU && deep < 1 {
            true => items(&one.Children()?, deep + 1)?,
            false => vec![],
        };
        list.push(json!({
            "name": take_pwstr(name),
            // `&Copy`: the key to press for it, which the app's menu does not have.
            "label": plain(&take_pwstr(label)),
            "command": command,
            "on": on.as_bool(),
            "checked": checked.as_bool(),
            "items": below,
        }));
    }
    Ok(list)
}

/// A link to copy: without what only says who shared it.
fn cleaned(link: String) -> Option<String> {
    url::Url::parse(&link)
        .ok()
        .map(|u| super::clean::clean(&u).into())
}

fn plain(label: &str) -> String {
    let label = label.split('\t').next().unwrap_or("");
    clamp_text(
        &label
            .replace("&&", "\u{0}")
            .replace('&', "")
            .replace('\u{0}', "&"),
        200,
    )
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_label_is_without_its_keys() {
        assert_eq!(super::plain("&Copy\tCtrl+C"), "Copy");
        assert_eq!(super::plain("Cats && dogs"), "Cats & dogs");
    }
}
