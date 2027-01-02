//! A quick look at a link: its page over the one the link is on, to close again or to keep as a
//! tab. It is a tab in all but the list (`Book::peek`): nothing of it is written down or sent to
//! another computer, and it goes when the person looks at another tab. The app's page draws what
//! is around it (`Peek.tsx`) and says where it lies, as for the others.

use serde_json::json;
use tauri::Manager;
use url::Url;

use super::Space;
use super::{
    arrange, drop_view, event, focus, history, label, make, save, stack, tell, view, with,
};

/// Shift alone: with Ctrl or the middle button a tab was meant.
pub fn asked(app: &Space, from: Option<u32>) -> bool {
    #[cfg(target_os = "macos")]
    let (ctrl, shift) = (false, view::looks_only(from));
    #[cfg(windows)]
    let (ctrl, shift) = {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_SHIFT};
        // SAFETY: reads the state of keys: below zero while one is held.
        let held = |k: u16| unsafe { GetAsyncKeyState(k as i32) } < 0;
        (held(VK_CONTROL.0), held(VK_SHIFT.0))
    };
    with(app, |i| {
        let on = from.filter(|id| i.visible.contains(id) && i.full.is_none());
        let button = i.pressed.filter(|(id, _)| Some(*id) == from).map(|p| p.1);
        // A link in one opens as any other.
        let over = i.book.peek.as_ref().is_some_and(|p| Some(p.id) == from);
        on.is_some() && !over && shift && !ctrl && button != Some(1)
    })
}

pub async fn begin(app: &Space, url: Url) -> Result<(), String> {
    if !view::may_visit(app, &url) {
        return Err("That can't be opened here.".into());
    }
    end(app, false);
    history::meant(app, &url, false);
    let id = with(app, |i| i.book.look_at(&url));
    tell(app);
    make(app, id).await?;
    // Closed again before it was there.
    if !with(app, |i| i.book.peek.as_ref().is_some_and(|p| p.id == id)) {
        drop_view(app, id);
        return Ok(());
    }
    tell(app);
    arrange(app);
    Ok(())
}

/// It goes. `back`: the keyboard is the page's again that was under it.
pub fn end(app: &Space, back: bool) {
    let Some(gone) = with(app, |i| i.book.peek.take()) else {
        return;
    };
    if with(app, |i| i.full == Some(gone.id)) {
        with(app, |i| i.full = None);
        // On a Mac the page's own full screen ends with the page.
        #[cfg(windows)]
        if let Some(w) = super::window::main(app) {
            let _ = w.set_fullscreen(false);
        }
    }
    tell(app);
    arrange(app);
    drop_view(app, gone.id);
    if back {
        if let Some(id) = with(app, |i| i.book.active) {
            focus(app, id);
        }
    }
}

/// It becomes a tab like the others, in front, with the page as it is.
pub fn keep(app: &Space) {
    let Some(id) = with(app, |i| i.book.keep_look()) else {
        return;
    };
    if let Some(v) = app.get_webview(&label(id)) {
        // It had round corners.
        stack::raise(&v, None);
    }
    with(app, |i| (i.stacked, i.raised) = (None, None));
    save(app);
    tell(app);
    arrange(app);
    focus(app, id);
}

/// Escape was pressed in it. The app's page closes it, with what that looks like.
pub fn escape(app: &Space, id: Option<u32>) -> bool {
    let its = with(app, |i| {
        i.full.is_none() && id.is_some() && i.book.peek.as_ref().map(|p| p.id) == id
    });
    if its {
        event(app, "web-key", &json!("peek-end"));
    }
    its
}
