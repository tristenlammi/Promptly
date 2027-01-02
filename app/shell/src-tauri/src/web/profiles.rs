//! More than one profile (Personal, Work): each is a space of its own (`space.rs`). Until the
//! person turns this on there is one, which is what there always was, and nothing says "profile".
//!
//! The first keeps its place on disk; the others are in `profiles/<number>` beside it, and which
//! there are is in `profiles.json`. A profile that is not shown goes on as tabs out of sight do:
//! paused, later out of memory, and at last its engine ends too.

use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::space::{all, front, numbered, FIRST, PRIVATE_FROM};
use super::{arrange, close_views, label, make, now, passwords, start, tell, with, Args, Space};
use crate::checks::clamp_text;
use crate::state::{lock, Shell};

const FILE: &str = "profiles.json";
/// Each has an engine of its own while it is used: more than this is a mistake.
const MOST: usize = 12;
/// How many of its chats a profile remembers as its own.
const CHATS: usize = 1000;
const ICONS: [&str; 8] = [
    "user", "work", "home", "school", "heart", "money", "code", "star",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    no: u32,
    name: String,
    colour: u8,
    icon: String,
    /// The vaults whose logins it offers. `None`: all of them.
    #[serde(default)]
    offers: Option<Vec<String>>,
    /// The vault that new logins and its bookmarks go to. `None`: the person's own first one.
    #[serde(default)]
    saves: Option<String>,
    /// The chats begun in it. Those in no list are the first one's.
    #[serde(default)]
    chats: Vec<String>,
}

/// What `profiles.json` holds.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Kept {
    on: bool,
    front: u32,
    list: Vec<Profile>,
    /// Deleted, but some of the files could not go yet. The next start tries again.
    gone: Vec<u32>,
}

impl Default for Kept {
    fn default() -> Self {
        let first = Profile {
            no: FIRST,
            name: "Personal".into(),
            colour: 1,
            icon: "user".into(),
            offers: None,
            saves: None,
            chats: vec![],
        };
        Self {
            on: false,
            front: FIRST,
            list: vec![first],
            gone: vec![],
        }
    }
}

impl Kept {
    /// Makes sense of what was read from disk, whatever it says.
    fn mend(mut self) -> Self {
        let mut had = std::collections::HashSet::new();
        self.list
            .retain(|p| p.no < PRIVATE_FROM && had.insert(p.no));
        if !had.contains(&FIRST) {
            self.list.insert(0, Self::default().list.remove(0));
        }
        self.list.sort_by_key(|p| p.no);
        self.list.truncate(MOST);
        let list: Vec<u32> = self.list.iter().map(|p| p.no).collect();
        self.gone
            .retain(|no| (FIRST + 1..PRIVATE_FROM).contains(no) && !list.contains(no));
        if !self.on || !list.contains(&self.front) {
            self.front = FIRST;
        }
        for p in &mut self.list {
            p.dress(&p.name.clone(), p.colour, &p.icon.clone());
        }
        self
    }

    /// The number for a new one: never one whose files may still be there.
    fn free(&self, there: impl Fn(u32) -> bool) -> Option<u32> {
        let taken = |no: &u32| self.list.iter().any(|p| p.no == *no) || self.gone.contains(no);
        (FIRST + 1..PRIVATE_FROM).find(|no| !taken(no) && !there(*no))
    }

    fn of_chat(&self, chat: &str) -> u32 {
        (self.list.iter())
            .find(|p| p.chats.iter().any(|c| c == chat))
            .map_or(FIRST, |p| p.no)
    }

    /// The chat is this one's from now on.
    fn give(&mut self, no: u32, chat: &str) -> bool {
        if self.of_chat(chat) == no {
            return false;
        }
        for p in &mut self.list {
            p.chats.retain(|c| c != chat);
            if p.no == no && no != FIRST {
                p.chats.push(chat.to_owned());
                let over = p.chats.len().saturating_sub(CHATS);
                p.chats.drain(..over);
            }
        }
        true
    }
}

impl Profile {
    fn dress(&mut self, name: &str, colour: u8, icon: &str) {
        let name = clamp_text(name.trim(), 30);
        self.name = if name.is_empty() {
            "Profile".into()
        } else {
            name
        };
        self.colour = colour.clamp(1, 6);
        self.icon = if ICONS.contains(&icon) { icon } else { "user" }.into();
    }
}

fn root(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join("web")
}

/// Where the files of one are.
pub fn dir(app: &AppHandle, no: u32) -> PathBuf {
    match no {
        FIRST => root(app),
        no => root(app).join("profiles").join(no.to_string()),
    }
}

/// Where the files of each one are, also of those that are not open.
pub fn places(app: &AppHandle) -> Vec<PathBuf> {
    let all: Vec<u32> = kept(app, |k| k.list.iter().map(|p| p.no).collect());
    all.into_iter().map(|no| dir(app, no)).collect()
}

/// Which there are. Read from disk the first time it is asked.
fn kept<T>(app: &AppHandle, f: impl FnOnce(&mut Kept) -> T) -> T {
    let shell = app.state::<Shell>();
    let mut kept = lock(&shell.web.profiles);
    f(kept.get_or_insert_with(|| {
        let had = std::fs::read(root(app).join(FILE)).ok();
        had.and_then(|b| serde_json::from_slice::<Kept>(&b).ok())
            .unwrap_or_default()
            .mend()
    }))
}

fn save(app: &AppHandle) -> Result<(), String> {
    let bytes = kept(app, |k| serde_json::to_vec(k)).map_err(|e| e.to_string())?;
    let at = root(app);
    let part = at.join("profiles.part");
    std::fs::create_dir_all(&at)
        .and_then(|()| std::fs::write(&part, bytes))
        .and_then(|()| std::fs::rename(&part, at.join(FILE)))
        .map_err(|_| "That could not be saved.".into())
}

/// More than one, by the person's own choice.
pub fn on(app: &AppHandle) -> bool {
    kept(app, |k| k.on)
}

/// The one the app was left in.
pub fn first_shown(app: &AppHandle) -> u32 {
    kept(app, |k| k.front)
}

/// What it is called, for one that is not shown now.
pub fn elsewhere(app: &AppHandle, no: u32) -> Option<String> {
    let shown = front(app).no();
    kept(app, |k| {
        let mut list = k.list.iter().filter(|p| k.on && p.no != shown);
        list.find(|p| p.no == no).map(|p| p.name.clone())
    })
}

/// What the page is told with everything else. `None`: there is one, and it is not called a profile.
pub fn state(app: &Space) -> Option<Value> {
    // Tabs from another device come to the first one, whichever is shown.
    let came = with(&numbered(app, FIRST), |i| i.came);
    kept(app, |k| {
        k.on.then(|| {
            let list: Vec<Value> = (k.list.iter())
                .map(|p| json!({ "no": p.no, "name": p.name, "colour": p.colour, "icon": p.icon }))
                .collect();
            json!({ "now": app.no(), "list": list, "came": came })
        })
    })
}

/// The chats that have tabs in one of the profiles, for the engine.
pub fn placed(app: &AppHandle) -> Vec<String> {
    let mut all: Vec<String> = (all(app).iter().filter(|s| !s.is_private()))
        .flat_map(|s| with(s, |i| i.book.chats()))
        .collect();
    all.sort();
    all.dedup();
    all
}

/// A chat was begun beside a tab.
pub fn chat_is_of(app: &Space, chat: &str) {
    if kept(app, |k| k.on && k.give(app.no(), chat)) {
        if let Err(e) = save(app) {
            tracing::warn!("which profile a chat is of: {e}");
        }
    }
}

/// The one an agent's chat works in: where its tabs are, or where it was begun. Never simply the
/// one that is shown: the person may have gone to another meanwhile.
pub async fn of_chat(app: &AppHandle, chat: &str) -> Result<Space, String> {
    let has = |s: &Space| with(s, |i| !i.book.of_chat(chat).is_empty());
    let shown = front(app);
    if has(&shown) || !kept(app, |k| k.on) {
        return Ok(shown);
    }
    if let Some(s) = all(app).into_iter().find(|s| !s.is_private() && has(s)) {
        return Ok(s);
    }
    let space = numbered(app, kept(app, |k| k.of_chat(chat)));
    start(&space).await?;
    Ok(space)
}

/// The one with the tabs of a project, open or put away.
fn of_project(app: &AppHandle, project: &str) -> Option<u32> {
    let has = |b: &super::Book| {
        (b.groups.iter()).any(|g| g.project.as_deref() == Some(project))
            || b.kept.iter().any(|k| k.project == project)
    };
    let list: Vec<u32> = kept(app, |k| k.list.iter().map(|p| p.no).collect());
    let live = all(app);
    let shown = front(app).no();
    let mut found = list.into_iter().filter(|no| {
        match (live.iter()).find(|s| s.no() == *no && with(s, |i| i.read)) {
            Some(s) => with(s, |i| has(&i.book)),
            None => std::fs::read(dir(app, *no).join("tabs.json"))
                .ok()
                .and_then(|b| serde_json::from_slice(&b).ok())
                .is_some_and(|b| has(&b)),
        }
    });
    let first = found.next()?;
    // The one that is shown, when it is one of them.
    Some(if first == shown || found.any(|no| no == shown) {
        shown
    } else {
        first
    })
}

/// Goes to the profile a tab is in.
pub async fn of_tab(app: &Space, id: u32) -> Result<Space, String> {
    let no = super::space::whose(id);
    match no != app.no() && kept(app, |k| k.on && k.list.iter().any(|p| p.no == no)) {
        true => go(app, no).await,
        false => Ok(app.clone()),
    }
}

/// Goes to the profile that what is asked for is in, before it is done there.
pub async fn at_home(app: &Space, op: &str, a: &Args) -> Result<Space, String> {
    if app.is_private() || !kept(app, |k| k.on) {
        return Ok(app.clone());
    }
    match op {
        "agent" => match a.chat.as_deref() {
            Some(chat) => of_chat(app, chat).await,
            None => Ok(app.clone()),
        },
        // A tab of another one, by the chat that works in it.
        "select" => match a.id {
            Some(id) => of_tab(app, id).await,
            None => Ok(app.clone()),
        },
        "project" => match a.project.as_deref().and_then(|p| of_project(app, p)) {
            Some(no) => go(app, no).await,
            None => Ok(app.clone()),
        },
        // Shown for a chat: that one's.
        "show" => match a.chat.as_deref() {
            Some(chat) => {
                let no = of_chat(app, chat).await?.no();
                go(app, no).await
            }
            None => Ok(app.clone()),
        },
        _ => Ok(app.clone()),
    }
}

/// Shows another one in the app's window. What was open in this one stays open, out of sight.
pub async fn go(app: &AppHandle, no: u32) -> Result<Space, String> {
    if !kept(app, |k| k.on && k.list.iter().any(|p| p.no == no)) {
        return Err("There is no such profile.".into());
    }
    let (old, new) = {
        let shell = app.state::<Shell>();
        // One after the other: twice the key, and the second would leave from the wrong one.
        let _one = shell.web.going.lock().await;
        let (old, new) = (front(app), numbered(app, no));
        if old.no() == no {
            return Ok(new);
        }
        passwords::leave(&old);
        let (dark, showing, full) = with(&old, |i| {
            i.left = now();
            let full = i.full.take();
            (i.dark, std::mem::replace(&mut i.showing, false), full)
        });
        with(&new, |i| {
            (i.dark, i.showing, i.came) = (dark, showing, 0);
            (i.panel, i.panel_height, i.stacked) = (None, None, None);
        });
        shell.web.show(no);
        kept(app, |k| k.front = no);
        // On a Mac it is the page that has the whole screen, in a window of its own.
        #[cfg(target_os = "macos")]
        if let Some(v) = full.and_then(|id| old.get_webview(&super::label(id))) {
            let _ =
                v.eval("(document.exitFullscreen ?? document.webkitExitFullscreen).call(document)");
        }
        #[cfg(windows)]
        if full.is_some() {
            if let Some(w) = super::window::main(&new) {
                let _ = w.set_fullscreen(false);
            }
        }
        (old, new)
    };
    if let Err(e) = save(app) {
        tracing::warn!("which profile is shown: {e}");
    }
    let ready = with(&new, |i| i.started && i.panel_made);
    if ready {
        // The new page is there before the old one goes.
        tell(&new);
        arrange(&new);
        arrange(&old);
    } else {
        arrange(&old);
    }
    super::view::theme(&new);
    if with(&new, |i| i.showing) {
        start(&new).await?;
        if let Some(id) = with(&new, |i| i.book.active) {
            super::focus(&new, id);
        }
    }
    Ok(new)
}

/// Those that are not shown, and whose tabs are all out of memory for as long as it takes for a
/// tab: their engine ends. It begins again when they are shown.
pub fn wind_down(app: &Space, after: u64) {
    if app.in_front() || app.is_private() {
        return;
    }
    let idle = with(app, |i| {
        i.panel_made
            && now().saturating_sub(i.left) * super::hurry() >= after
            && i.at_work.is_empty()
            && i.downloads.iter().all(|d| d.done.is_some())
            && (i.book.tabs.iter()).all(|t| t.life == super::Life::Resting)
    });
    if idle && !app.has_popups() {
        tracing::info!("a profile that is not shown was put to rest");
        close_views(app);
    }
}

// ---- what the page asks ------------------------------------------------------------------------------

pub async fn run(app: &Space, op: &str, a: &Args) -> Result<Value, String> {
    if app.is_private() {
        return Err("A private window has no profiles.".into());
    }
    const NONE: &str = "There is no such profile.";
    match op {
        "profiles" => {}
        "profiles-on" => {
            let on = a.on == Some(true);
            if !on {
                if kept(app, |k| k.on) {
                    go(app, FIRST).await?;
                }
                for s in all(app) {
                    if s.no() != FIRST && !s.is_private() {
                        super::flush(&s);
                        close_views(&s);
                    }
                }
            }
            kept(app, |k| k.on = on);
            save(app)?;
            tell(&front(app));
            tell_vault(&front(app));
        }
        "profile" => {
            // By its number, or its place in the list (`Ctrl+Shift+1`).
            let no = match (a.id, a.at) {
                (Some(no), _) => no,
                (_, Some(at)) => kept(app, |k| k.list.get(at).map(|p| p.no)).ok_or(NONE)?,
                _ => return Err(NONE.into()),
            };
            let app = go(app, no).await?;
            return Ok(super::state(&app));
        }
        "profile-add" => {
            let there = |no| dir(app, no).exists() || all(app).iter().any(|s| s.no() == no);
            let made = kept(app, |k| {
                if !k.on {
                    return Err("Turn on profiles first.");
                }
                if k.list.len() >= MOST {
                    return Err("That is the most profiles there can be. Delete one first.");
                }
                let no = k
                    .free(there)
                    .ok_or("There is no room for another profile.")?;
                let mut p = Profile {
                    no,
                    ..Kept::default().list.remove(0)
                };
                p.dress(
                    a.text.as_deref().unwrap_or(""),
                    a.colour.unwrap_or(5),
                    a.kind.as_deref().unwrap_or(""),
                );
                k.list.push(p);
                Ok(no)
            })?;
            save(app)?;
            tell(&front(app));
            return Ok(json!(made));
        }
        "profile-set" => {
            let no = a.id.ok_or(NONE)?;
            kept(app, |k| {
                let p = k.list.iter_mut().find(|p| p.no == no).ok_or(NONE)?;
                let (name, icon) = (p.name.clone(), p.icon.clone());
                p.dress(
                    a.text.as_deref().unwrap_or(&name),
                    a.colour.unwrap_or(p.colour),
                    a.kind.as_deref().unwrap_or(&icon),
                );
                // Which vaults: `offers` a list or null, `saves` one or null.
                if let Some(offers) = a.call.get("offers") {
                    p.offers = ids(offers);
                }
                if let Some(saves) = a.call.get("saves") {
                    p.saves = saves.as_str().filter(|s| s.len() <= 64).map(str::to_owned);
                }
                Ok::<_, &str>(())
            })?;
            save(app)?;
            if let Some(s) = all(app).into_iter().find(|s| s.no() == no) {
                tell_vault(&s);
            }
            tell(&front(app));
        }
        // What would go with it, to be said before it does.
        "profile-holds" => {
            let no = a.id.ok_or(NONE)?;
            let chats = kept(app, |k| {
                (k.list.iter().find(|p| p.no == no)).map(|p| p.chats.len())
            });
            let live = all(app).into_iter().find(|s| s.no() == no);
            let book = match live.filter(|s| with(s, |i| i.read)) {
                Some(s) => with(&s, |i| i.book.clone()),
                None => std::fs::read(dir(app, no).join("tabs.json"))
                    .ok()
                    .and_then(|b| serde_json::from_slice(&b).ok())
                    .unwrap_or_default(),
            };
            let tabs = book.tabs.iter().filter(|t| !t.url.is_empty()).count();
            return Ok(json!({ "tabs": tabs, "chats": chats.ok_or(NONE)? }));
        }
        // The vaults inside the person's vault, by name.
        "profile-vaults" => return passwords::vaults(app).await,
        "profile-remove" => return remove(app, a.id.ok_or(NONE)?).await,
        "profile-chats" => {
            return Ok(kept(app, |k| {
                let of = |p: &Profile| p.chats.clone();
                let own = k.list.iter().find(|p| p.no == app.no()).map(of);
                let others: Vec<String> = k.list.iter().flat_map(of).collect();
                // The first has all that are nobody else's.
                json!({ "only": own.filter(|_| app.no() != FIRST), "not": others })
            }));
        }
        _ => return Err("The browser does not know how to do that.".into()),
    }
    let live = all(app);
    Ok(kept(app, |k| {
        let list: Vec<Value> = (k.list.iter())
            .map(|p| {
                let s = live.iter().find(|s| s.no() == p.no);
                let sound =
                    s.is_some_and(|s| with(s, |i| i.book.tabs.iter().any(|t| t.sound && !t.muted)));
                json!({
                    "no": p.no, "name": p.name, "colour": p.colour, "icon": p.icon,
                    "offers": p.offers, "saves": p.saves, "sound": sound,
                })
            })
            .collect();
        json!({ "on": k.on, "now": k.front, "list": list, "most": MOST })
    }))
}

/// A list of vaults, as the page gives it.
fn ids(list: &Value) -> Option<Vec<String>> {
    let all = list.as_array()?.iter().filter_map(Value::as_str);
    let all = all.filter(|s| s.len() <= 64).take(100);
    Some(all.map(str::to_owned).collect())
}

/// What the Passwords extension of a profile is told of it (`kin.ts`).
pub fn scope(app: &Space) -> Value {
    kept(app, |k| {
        let p = k.list.iter().find(|p| p.no == app.no() && k.on);
        let (offers, saves) = p
            .map(|p| (p.offers.clone(), p.saves.clone()))
            .unwrap_or_default();
        json!({ "offers": offers, "saves": saves, "many": k.on, "first": app.no() == FIRST })
    })
}

fn tell_vault(app: &Space) {
    if with(app, |i| i.linked) {
        let scope = scope(app);
        super::bridge::say(app, json!({ "t": "vaultScope", "scope": scope }));
    }
}

/// Somebody else's vault is here now: the vaults that were chosen are not in it.
pub fn forget_vaults(app: &AppHandle) {
    kept(app, |k| {
        for p in &mut k.list {
            (p.offers, p.saves) = (None, None);
        }
    });
    if let Err(e) = save(app) {
        tracing::warn!("the profiles' vaults: {e}");
    }
    for s in all(app).iter().filter(|s| !s.is_private()) {
        tell_vault(s);
    }
}

/// Deletes one, with its files. Says which chats were its own, for the page to delete with the
/// engine, and whether something is left that goes at the next start.
async fn remove(app: &AppHandle, no: u32) -> Result<Value, String> {
    if no == FIRST {
        return Err("The first profile stays. You can give it another name.".into());
    }
    let mine = kept(app, |k| k.list.iter().find(|p| p.no == no).cloned());
    let mine = mine.ok_or("There is no such profile.")?;
    if front(app).no() == no {
        go(app, FIRST).await?;
    }
    // Written down first: whatever happens from here on, it does not come back.
    kept(app, |k| {
        k.list.retain(|p| p.no != no);
        k.gone.push(no);
    });
    save(app)?;
    if let Some(space) = all(app).into_iter().find(|s| s.no() == no) {
        // Nothing of it is written any more, whatever still reports to it.
        with(&space, |i| i.gone = true);
        space.close_popups();
        close_views(&space);
        super::history::leave(&space).await;
        app.state::<Shell>().web.forget(no);
        #[cfg(target_os = "macos")]
        super::mac::forget(app, no);
    }
    tell(&front(app));
    // Its engine lets go of the files when it has ended, which takes a moment.
    let mut left = true;
    for _ in 0..40 {
        left = !clear(app, no).await;
        if !left {
            break;
        }
        tokio::time::sleep(Duration::from_millis(400)).await;
    }
    if left {
        tracing::warn!(
            "some files of a deleted profile are still in use; the next start deletes them"
        );
    }
    Ok(json!({ "chats": mine.chats, "left": left }))
}

/// Deletes the folder of one that is in the list of the deleted. Whether it is gone.
async fn clear(app: &AppHandle, no: u32) -> bool {
    if no == FIRST || !kept(app, |k| k.gone.contains(&no)) {
        return false;
    }
    let at = dir(app, no);
    #[cfg(target_os = "macos")]
    if !super::mac::delete(app, &at.join("profile")).await {
        return false;
    }
    let done = tauri::async_runtime::spawn_blocking(move || match std::fs::symlink_metadata(&at) {
        Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        // Only a folder that this app made: never what a link leads to.
        Ok(m) if m.is_symlink() || !m.is_dir() => false,
        Ok(_) => std::fs::remove_dir_all(&at).is_ok(),
    })
    .await
    .unwrap_or(false);
    if done {
        kept(app, |k| k.gone.retain(|n| *n != no));
        if let Err(e) = save(app) {
            tracing::warn!("a deleted profile is still in the list: {e}");
        }
    }
    done
}

/// What a deletion of last time left behind. Nothing of it is open now.
pub async fn sweep(app: &AppHandle) {
    for no in kept(app, |k| k.gone.clone()) {
        clear(app, no).await;
    }
}

/// The pinned tabs of one that came back are there again, as they always are.
pub async fn wake_pinned(app: &Space) {
    let pinned: Vec<u32> = with(app, |i| {
        let pinned = i.book.tabs.iter().filter(|t| t.pinned);
        pinned.map(|t| t.id).collect()
    });
    for id in pinned {
        if app.in_front() && app.get_webview(&label(id)).is_none() {
            let _ = make(app, id).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn some() -> Kept {
        let mut k = Kept {
            on: true,
            ..Default::default()
        };
        for no in [1, 3] {
            let mut p = Kept::default().list.remove(0);
            p.no = no;
            k.list.push(p);
        }
        k
    }

    #[test]
    fn without_a_file_there_is_one_and_it_is_not_spoken_of() {
        let k = Kept::default().mend();
        assert!(!k.on && k.front == FIRST && k.list.len() == 1);
    }

    #[test]
    fn a_strange_file_still_has_the_first_one() {
        let text = r#"{"on":true,"front":9,"list":[
            {"no":2,"name":"  ","colour":99,"icon":"../x"},
            {"no":2,"name":"Twice","colour":1,"icon":"user"},
            {"no":4000,"name":"Private","colour":1,"icon":"user"}],"gone":[0,2,5,4000]}"#;
        let k = serde_json::from_str::<Kept>(text).unwrap().mend();
        let list: Vec<u32> = k.list.iter().map(|p| p.no).collect();
        assert_eq!((list, k.front), (vec![0, 2], FIRST));
        let p = &k.list[1];
        assert_eq!(
            (p.name.as_str(), p.colour, p.icon.as_str()),
            ("Profile", 6, "user")
        );
        // Never the first, one that is there, or a private window's number.
        assert_eq!(k.gone, [5]);
    }

    #[test]
    fn turned_off_the_first_one_is_shown() {
        let k = Kept {
            on: false,
            front: 3,
            ..some()
        };
        let k = k.mend();
        assert_eq!((k.front, k.list.len()), (FIRST, 3));
    }

    #[test]
    fn a_number_is_not_used_again_while_files_may_be_there() {
        let mut k = some();
        k.gone.push(2);
        assert_eq!(k.free(|no| no == 4), Some(5));
        assert_eq!(k.free(|_| true), None);
    }

    #[test]
    fn a_chat_is_of_one_profile() {
        let mut k = some();
        assert_eq!(k.of_chat("a"), FIRST);
        assert!(!k.give(FIRST, "a"));
        assert!(k.give(1, "a") && !k.give(1, "a"));
        assert_eq!(k.of_chat("a"), 1);
        assert!(k.give(3, "a"));
        assert_eq!((k.of_chat("a"), k.list[1].chats.len()), (3, 0));
        assert!(k.give(FIRST, "a"));
        assert_eq!(k.of_chat("a"), FIRST);
        for n in 0..CHATS + 5 {
            k.give(1, &format!("c{n}"));
        }
        assert_eq!(k.list[1].chats.len(), CHATS);
        assert_eq!(k.of_chat("c0"), FIRST);
    }

    #[test]
    fn which_vaults_is_read_as_a_list_or_as_all() {
        assert_eq!(
            ids(&json!(["a", 3, "b"])),
            Some(vec!["a".into(), "b".into()])
        );
        assert_eq!(ids(&Value::Null), None);
        assert_eq!(ids(&json!([])), Some(vec![]));
    }
}
