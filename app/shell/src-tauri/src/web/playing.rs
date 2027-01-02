//! What a tab plays that is not in sight: its name, and a button to pause it, for the strip under
//! the tabs (`Playing.tsx`). Looked at only while something sounds, every few seconds.
//!
//! A page is asked for its players. What it plays without one that can be found, and the next song,
//! go by way of Windows' own media keys, which the engine tells of it.

use std::time::Duration;

use serde::Serialize;
use serde_json::{json, Value};
use tauri::Manager;

use super::agent::evaluate;
use super::{label, tell, with, Space};
use crate::checks::clamp_text;

const EVERY: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Playing {
    pub id: u32,
    title: String,
    /// Who it is by, when the page says so.
    by: String,
    on: bool,
    /// It can be paused, and there is a next one.
    can: bool,
    next: bool,
    /// The person has put it away. It comes back with something else.
    #[serde(skip)]
    away: bool,
}

/// Finds the player that is on, and remembers it. A sound that is over at once is none, and what
/// is silent is not listened to.
const LOOK: &str = r#"(() => {
  const m = navigator.mediaSession?.metadata;
  const on = [...document.querySelectorAll("video,audio")].find((e) => !e.paused && !e.ended && !e.muted && e.volume > 0 && !(e.duration < 20));
  if (on) globalThis.promptlyPlays = on;
  const had = globalThis.promptlyPlays?.isConnected ? globalThis.promptlyPlays : null;
  return { title: String(m?.title || ""), by: String(m?.artist || ""), on: !!on, can: !!had, named: !!m };
})()"#;

const TURN: &str = r#"(async () => {
  const e = globalThis.promptlyPlays;
  if (!e?.isConnected) return false;
  if (e.paused) await e.play(); else e.pause();
  return true;
})()"#;

/// A tab begins to sound, or is silent again.
pub fn heard(app: &Space, on: bool) {
    if !on || with(app, |i| std::mem::replace(&mut i.listens, true)) {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // What is over in a moment is not looked at.
        tokio::time::sleep(Duration::from_millis(900)).await;
        while look(&app).await {
            tokio::time::sleep(EVERY).await;
        }
        with(&app, |i| i.listens = false);
    });
}

/// Whether to go on: something sounds.
async fn look(app: &Space) -> bool {
    let (ids, had) = with(app, |i| {
        let had = i.playing.clone();
        let sounds = i.book.tabs.iter().filter(|t| t.sound && !t.calling);
        let mut ids: Vec<u32> = sounds.map(|t| t.id).collect();
        // The one that is shown goes first; else the one that was looked at last.
        ids.sort_by_key(|id| {
            let seen = i.book.get(*id).map_or(0, |t| t.seen);
            (had.as_ref().map(|h| h.id) != Some(*id), u64::MAX - seen)
        });
        (ids, had)
    });
    let mut new = None;
    for id in &ids {
        if let Some(p) = ask(app, *id).await {
            new = Some(p);
            break;
        }
    }
    // Paused, it stays to be gone on with.
    let new = new.or_else(|| had.clone().map(|h| Playing { on: false, ..h }));
    let changed = with(app, |i| {
        let mut new = new.filter(|p| i.book.tabs.iter().any(|t| t.id == p.id));
        if let (Some(new), Some(had)) = (&mut new, &i.playing) {
            new.away = had.away && had.id == new.id && had.title == new.title;
        }
        let changed = i.playing != new;
        i.playing = new;
        changed
    });
    if changed {
        tell(app);
    }
    !ids.is_empty()
}

async fn ask(app: &Space, id: u32) -> Option<Playing> {
    let v = app.get_webview(&label(id))?;
    let said = evaluate(&v, LOOK).await.ok()?;
    let is = |k: &str| said[k] == json!(true);
    if !is("on") && !is("named") {
        return None;
    }
    let page = with(app, |i| i.book.get(id).map(|t| t.title.clone())).unwrap_or_default();
    let text = |k: &str| clamp_text(said[k].as_str().unwrap_or("").trim(), 120);
    let title = Some(text("title"))
        .filter(|t| !t.is_empty())
        .unwrap_or(page.clone());
    let keys = keys(app, id, vec![title.clone(), page], None).await;
    Some(Playing {
        id,
        title,
        by: text("by"),
        on: true,
        can: is("can") || keys.is_some(),
        next: keys == Some(true),
        away: false,
    })
}

/// What the strip's buttons do.
pub async fn run(app: &Space, what: &str) -> Result<Value, String> {
    let Some(now) = with(app, |i| i.playing.clone()) else {
        return Ok(Value::Null);
    };
    let page = with(app, |i| i.book.get(now.id).map(|t| t.title.clone())).unwrap_or_default();
    let names = vec![now.title.clone(), page];
    match what {
        "turn" => {
            let done = match app.get_webview(&label(now.id)) {
                Some(v) => evaluate(&v, TURN).await == Ok(json!(true)),
                None => false,
            };
            if !done && keys(app, now.id, names, Some(Key::Turn)).await.is_none() {
                return Err("The page doesn't let itself be paused from here.".into());
            }
            with(app, |i| {
                if let Some(p) = &mut i.playing {
                    p.on = !now.on;
                }
            });
        }
        "next" => {
            keys(app, now.id, names, Some(Key::Next)).await;
        }
        "away" => with(app, |i| {
            if let Some(p) = &mut i.playing {
                p.away = true;
            }
        }),
        _ => return Err("The browser does not know how to do that.".into()),
    }
    tell(app);
    Ok(Value::Null)
}

/// Its page is another now, or gone.
pub fn over(app: &Space, id: u32) {
    with(app, |i| i.playing = i.playing.take().filter(|p| p.id != id));
}

/// For the app's page.
pub fn shown(now: &Option<Playing>) -> Option<&Playing> {
    now.as_ref().filter(|p| !p.away)
}

#[derive(Clone, Copy)]
enum Key {
    Turn,
    Next,
}

/// What a page lets be done by itself with a media key (`mac/keys.js`). Says whether there is a
/// next one; `None`: it has no such thing.
#[cfg(target_os = "macos")]
async fn keys(app: &Space, id: u32, _: Vec<String>, press: Option<Key>) -> Option<bool> {
    let what = match press {
        None => "null",
        Some(Key::Turn) => "\"turn\"",
        Some(Key::Next) => "\"nexttrack\"",
    };
    let v = app.get_webview(&label(id))?;
    // In the page's own world: that is where its handlers are.
    let ask = json!({
        "expression": format!("globalThis.promptlyKeys?.({what}) ?? null"), "returnByValue": true,
    });
    let said = super::cdp(&v, "Runtime.evaluate", ask).await?;
    said.pointer("/result/value")?.as_bool()
}

/// Among what plays on this computer, the one with one of these names that is this app's. Presses
/// a key for it. Says whether there is a next one; `None`: Windows knows of no such thing.
#[cfg(windows)]
async fn keys(_: &Space, _: u32, names: Vec<String>, press: Option<Key>) -> Option<bool> {
    let find = move || -> windows_core::Result<Option<bool>> {
        use windows::Media::Control::GlobalSystemMediaTransportControlsSessionManager as All;
        for one in All::RequestAsync()?.join()?.GetSessions()? {
            let title = one
                .TryGetMediaPropertiesAsync()?
                .join()?
                .Title()?
                .to_string();
            if !is_ours(&one.SourceAppUserModelId()?.to_string())
                || title.is_empty()
                || !names.contains(&title)
            {
                continue;
            }
            match press {
                Some(Key::Turn) => one.TryTogglePlayPauseAsync()?.join()?,
                Some(Key::Next) => one.TrySkipNextAsync()?.join()?,
                None => true,
            };
            let can = one.GetPlaybackInfo()?.Controls()?.IsNextEnabled()?;
            return Ok(Some(can));
        }
        Ok(None)
    };
    let asked = tauri::async_runtime::spawn_blocking(find);
    let said = tokio::time::timeout(Duration::from_secs(2), asked).await;
    said.ok()?.ok()?.ok()?
}

/// Another browser may play a song of the same name.
#[cfg(windows)]
fn is_ours(app: &str) -> bool {
    let app = app.to_ascii_lowercase();
    app.contains("promptly") || app.contains("webview")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_put_away_is_not_shown() {
        let one = |away| Playing {
            id: 1,
            title: "Song".into(),
            by: String::new(),
            on: true,
            can: true,
            next: false,
            away,
        };
        assert!(shown(&None).is_none());
        assert!(shown(&Some(one(true))).is_none());
        assert_eq!(shown(&Some(one(false))).map(|p| p.id), Some(1));
        #[cfg(windows)]
        assert!(is_ours("org.promptly.projects") && is_ours("MSEdgeWebView2.exe"));
        #[cfg(windows)]
        assert!(!is_ours("Chrome") && !is_ours("Spotify.exe"));
    }
}
