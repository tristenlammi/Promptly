//! Real pictures of a page of the app being built, for an agent (or the person) to check how
//! it looks: taken by a browser that is on the computer already (Edge, Chrome, Chromium),
//! run without a window, at the sizes and in the themes asked for.
//!
//! The browser is started for one look and ended after it, with a profile of its own that is
//! thrown away: it knows none of the person's sign-ins, history or cookies, and it is only
//! ever sent to an address on this computer. It is driven over its debugging connection,
//! which listens on this computer alone for as long as the look lasts.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

use futures::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio_tungstenite::tungstenite::Message;

/// One look, start to end, takes no longer than this.
const LOOK_LIMIT: Duration = Duration::from_secs(55);
const START_LIMIT: Duration = Duration::from_secs(15);
const LOAD_LIMIT: Duration = Duration::from_secs(15);
/// After a page says it has loaded, what it draws next is waited for.
const SETTLE: Duration = Duration::from_millis(700);
pub const MOST_PICTURES: usize = 6;
/// The most close-ups taken in one go, over all sizes and themes.
pub const MOST_CLOSE_UPS: usize = 8;
/// Room left around a thing that is pictured close up.
const AROUND: f64 = 12.0;
/// The tallest whole page that is pictured.
const TALLEST: u64 = 6000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Size {
    pub name: &'static str,
    pub width: u32,
    pub height: u32,
    pub mobile: bool,
}

pub const SIZES: &[Size] = &[
    Size {
        name: "phone",
        width: 390,
        height: 844,
        mobile: true,
    },
    Size {
        name: "tablet",
        width: 820,
        height: 1180,
        mobile: true,
    },
    Size {
        name: "desktop",
        width: 1280,
        height: 800,
        mobile: false,
    },
    Size {
        name: "wide",
        width: 1600,
        height: 900,
        mobile: false,
    },
];

pub fn size_named(name: &str) -> Option<Size> {
    SIZES
        .iter()
        .copied()
        .find(|s| s.name == name.trim().to_lowercase())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Theme {
    Light,
    Dark,
}

impl Theme {
    pub fn word(self) -> &'static str {
        match self {
            Theme::Light => "light",
            Theme::Dark => "dark",
        }
    }
    pub fn named(name: &str) -> Option<Theme> {
        match name.trim().to_lowercase().as_str() {
            "light" => Some(Theme::Light),
            "dark" => Some(Theme::Dark),
            _ => None,
        }
    }
}

/// One picture: what it is of, and the picture as base64 JPEG.
#[derive(Debug, Clone)]
pub struct Picture {
    pub size: Size,
    pub theme: Theme,
    pub data: String,
    /// What the page wrote to its console as errors up to this picture.
    pub errors: Vec<String>,
    /// For a picture taken part-way through the steps: which step it came after.
    pub after_step: Option<usize>,
    /// For a close-up: what it is of. Its `data` is empty when that was not on the page.
    pub part: Option<String>,
}

/// One part of the page, to be pictured close up.
#[derive(Debug, Clone, PartialEq)]
pub enum Part {
    /// The first thing a CSS selector matches.
    On(String),
    /// A piece of the picture: x, y, width, height.
    Area([f64; 4]),
}

impl Part {
    fn words(&self) -> String {
        match self {
            Part::On(selector) => selector.clone(),
            Part::Area([x, y, w, h]) => format!("the area [{x}, {y}, {w}, {h}]"),
        }
    }
}

/// The parts an agent wrote: `["header", ".card:nth-child(2)", [0, 600, 400, 200]]`.
pub fn parts_of(value: Option<&Value>) -> Result<Vec<Part>, String> {
    let list = match value {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(list)) => list.as_slice(),
        Some(one) => std::slice::from_ref(one),
    };
    list.iter()
        .map(|part| match part {
            Value::String(s) if !s.trim().is_empty() => Ok(Part::On(s.trim().to_owned())),
            Value::Array(a) => {
                let n: Vec<f64> = a.iter().filter_map(Value::as_f64).collect();
                match n[..] {
                    [x, y, w, h]
                        if a.len() == 4 && x >= 0.0 && y >= 0.0 && w >= 1.0 && h >= 1.0 =>
                    {
                        Ok(Part::Area([x, y, w, h]))
                    }
                    _ => Err("An area is four numbers: [x, y, width, height].".to_owned()),
                }
            }
            _ => Err("Each part is a CSS selector or an area [x, y, width, height].".to_owned()),
        })
        .collect()
}

/// Something done on the page before it is pictured, as a person would do it.
#[derive(Debug, Clone, PartialEq)]
pub enum Step {
    /// Click at a point of the page as it is on screen.
    ClickAt(f64, f64),
    /// Click the middle of the first thing a CSS selector matches.
    ClickOn(String),
    /// Type text into whatever has the cursor.
    Type(String),
    /// Press one key: a letter, digit or sign, or Enter, Escape, Space, Tab, Backspace, an arrow.
    Key(String),
    /// Let the page go on for some milliseconds.
    Wait(u64),
    /// Take a picture here as well as at the end.
    Shot,
}

pub const MOST_STEPS: usize = 40;
/// The longest all the waits of one look may add up to.
const MOST_WAIT_MS: u64 = 20_000;

/// The steps an agent wrote: `[{"click": [640, 400]}, {"click": "#start"}, {"type": "sam"},
/// {"key": "Enter"}, {"wait": 800}, {"shot": true}]`.
pub fn steps_of(value: Option<&Value>) -> Result<Vec<Step>, String> {
    let Some(list) = value.and_then(Value::as_array) else {
        return Ok(Vec::new());
    };
    if list.len() > MOST_STEPS {
        return Err(format!("At most {MOST_STEPS} steps in one look."));
    }
    let mut steps = Vec::new();
    for (i, entry) in list.iter().enumerate() {
        let n = i + 1;
        let step = if let Some(at) = entry.get("click") {
            match at {
                Value::String(selector) if !selector.trim().is_empty() => {
                    Step::ClickOn(selector.trim().to_owned())
                }
                Value::Array(xy) if xy.len() == 2 => match (xy[0].as_f64(), xy[1].as_f64()) {
                    (Some(x), Some(y)) if x >= 0.0 && y >= 0.0 => Step::ClickAt(x, y),
                    _ => return Err(format!("Step {n}: a click needs two numbers, [x, y].")),
                },
                _ => {
                    return Err(format!(
                        "Step {n}: \"click\" takes a CSS selector or a point [x, y]."
                    ))
                }
            }
        } else if let Some(text) = entry.get("type").and_then(Value::as_str) {
            Step::Type(text.chars().take(2000).collect())
        } else if let Some(key) = entry.get("key").and_then(Value::as_str) {
            if key_event(key).is_none() {
                return Err(format!("Step {n}: there is no key \"{key}\". Use a letter, digit or sign (such as / or ?), or Enter, Escape, Space, Tab, Backspace, ArrowUp, ArrowDown, ArrowLeft, ArrowRight."));
            }
            Step::Key(key.to_owned())
        } else if let Some(ms) = entry.get("wait").and_then(Value::as_u64) {
            Step::Wait(ms)
        } else if entry.get("shot").is_some() {
            Step::Shot
        } else {
            return Err(format!(
                "Step {n} is none of click, type, key, wait or shot."
            ));
        };
        steps.push(step);
    }
    let waits: u64 = steps
        .iter()
        .map(|s| if let Step::Wait(ms) = s { *ms } else { 0 })
        .sum();
    if waits > MOST_WAIT_MS {
        return Err(format!(
            "The waits add up to {waits} ms; at most {MOST_WAIT_MS} in one look. Look again from where you left off for more."
        ));
    }
    Ok(steps)
}

/// What a key is to the browser: its name, its code, the text it types and its number.
fn key_event(key: &str) -> Option<(String, String, Option<String>, u32)> {
    let named = |k: &str, code: &str, text: Option<&str>, n: u32| {
        Some((k.to_owned(), code.to_owned(), text.map(str::to_owned), n))
    };
    match key {
        "Enter" => named("Enter", "Enter", Some("\r"), 13),
        "Escape" | "Esc" => named("Escape", "Escape", None, 27),
        "Space" | " " => named(" ", "Space", Some(" "), 32),
        "Tab" => named("Tab", "Tab", None, 9),
        "Backspace" => named("Backspace", "Backspace", None, 8),
        "ArrowUp" => named("ArrowUp", "ArrowUp", None, 38),
        "ArrowDown" => named("ArrowDown", "ArrowDown", None, 40),
        "ArrowLeft" => named("ArrowLeft", "ArrowLeft", None, 37),
        "ArrowRight" => named("ArrowRight", "ArrowRight", None, 39),
        one if one.chars().count() == 1 => {
            let c = one.chars().next()?;
            if let Some((code, number)) = sign_key(c) {
                return named(one, code, Some(one), number);
            }
            if !c.is_ascii_alphanumeric() {
                return None;
            }
            let code = if c.is_ascii_digit() {
                format!("Digit{c}")
            } else {
                format!("Key{}", c.to_ascii_uppercase())
            };
            Some((
                one.to_owned(),
                code,
                Some(one.to_owned()),
                c.to_ascii_uppercase() as u32,
            ))
        }
        _ => None,
    }
}

/// The key of a US keyboard a sign is on, and that key's number.
fn sign_key(c: char) -> Option<(&'static str, u32)> {
    Some(match c {
        '/' | '?' => ("Slash", 191),
        '.' | '>' => ("Period", 190),
        ',' | '<' => ("Comma", 188),
        ';' | ':' => ("Semicolon", 186),
        '\'' | '"' => ("Quote", 222),
        '[' | '{' => ("BracketLeft", 219),
        ']' | '}' => ("BracketRight", 221),
        '\\' | '|' => ("Backslash", 220),
        '`' | '~' => ("Backquote", 192),
        '-' | '_' => ("Minus", 189),
        '=' | '+' => ("Equal", 187),
        '!' => ("Digit1", 49),
        '@' => ("Digit2", 50),
        '#' => ("Digit3", 51),
        '$' => ("Digit4", 52),
        '%' => ("Digit5", 53),
        '^' => ("Digit6", 54),
        '&' => ("Digit7", 55),
        '*' => ("Digit8", 56),
        '(' => ("Digit9", 57),
        ')' => ("Digit0", 48),
        _ => return None,
    })
}

/// Whether a person holds Shift to type this.
fn with_shift(key: &str) -> bool {
    let mut chars = key.chars();
    match (chars.next(), chars.next()) {
        (Some(c), None) => c.is_ascii_uppercase() || "?><:\"{}|~_+!@#$%^&*()".contains(c),
        _ => false,
    }
}

/// An address on this computer, as the browser is to be sent to it. Err says why not.
pub fn local_address(url: &str) -> Result<String, String> {
    let url = url.trim();
    let rest = url
        .strip_prefix("http://")
        .or_else(|| url.strip_prefix("https://"))
        .ok_or("Give the full address, starting with http://localhost:<port>.")?;
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    // No user:password@ part, which could hide where the address really leads.
    if host.contains('@') {
        return Err("That address is not one on this computer.".into());
    }
    let name = match host.strip_prefix('[') {
        Some(v6) => v6.split(']').next().unwrap_or(""),
        None => host.rsplit_once(':').map(|(n, _)| n).unwrap_or(host),
    };
    let local = matches!(name, "localhost" | "127.0.0.1" | "::1") || name.ends_with(".localhost");
    if !local {
        return Err("Only pages on this computer can be looked at: http://localhost:<port>/... or http://127.0.0.1:<port>/... . Start the app's dev server first.".into());
    }
    Ok(url.to_owned())
}

/// The browsers on this computer that can be run without a window, the first choice first.
fn find_browsers() -> Vec<PathBuf> {
    if let Ok(given) = std::env::var("PP_BROWSER") {
        let given = PathBuf::from(given);
        if given.is_file() {
            return vec![given];
        }
    }
    let mut places: Vec<PathBuf> = Vec::new();
    if cfg!(windows) {
        for root in ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"] {
            if let Ok(root) = std::env::var(root) {
                let root = PathBuf::from(root);
                places.push(root.join("Microsoft/Edge/Application/msedge.exe"));
                places.push(root.join("Google/Chrome/Application/chrome.exe"));
                places.push(root.join("Chromium/Application/chrome.exe"));
            }
        }
    } else if cfg!(target_os = "macos") {
        places.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome".into());
        places.push("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge".into());
        places.push("/Applications/Chromium.app/Contents/MacOS/Chromium".into());
    } else {
        let names = [
            "google-chrome",
            "google-chrome-stable",
            "chromium",
            "chromium-browser",
            "microsoft-edge",
            "microsoft-edge-stable",
        ];
        if let Some(path) = std::env::var_os("PATH") {
            for dir in std::env::split_paths(&path) {
                for name in names {
                    places.push(dir.join(name));
                }
            }
        }
    }
    places.retain(|p| p.is_file());
    places
}

/// The debugging connection to the browser.
struct Wire {
    socket: tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >,
    next: u64,
    session: Option<String>,
    /// What the browser said by itself while an answer was waited for.
    events: Vec<Value>,
}

impl Wire {
    async fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
        self.next += 1;
        let id = self.next;
        let mut message = json!({"id": id, "method": method, "params": params});
        if let Some(session) = &self.session {
            message["sessionId"] = json!(session);
        }
        self.socket
            .send(Message::Text(message.to_string().into()))
            .await
            .map_err(|e| format!("The browser stopped answering: {e}"))?;
        loop {
            let said = self.read().await?;
            if said.get("id").and_then(Value::as_u64) == Some(id) {
                if let Some(error) = said.get("error") {
                    return Err(format!(
                        "The browser refused {method}: {}",
                        error.get("message").and_then(Value::as_str).unwrap_or("")
                    ));
                }
                return Ok(said.get("result").cloned().unwrap_or(Value::Null));
            }
            self.events.push(said);
        }
    }

    async fn read(&mut self) -> Result<Value, String> {
        loop {
            match self.socket.next().await {
                Some(Ok(Message::Text(text))) => {
                    if let Ok(value) = serde_json::from_str::<Value>(&text) {
                        return Ok(value);
                    }
                }
                Some(Ok(_)) => {}
                Some(Err(e)) => return Err(format!("The browser stopped answering: {e}")),
                None => return Err("The browser closed.".into()),
            }
        }
    }

    /// Wait until the browser says `method` by itself (taking it from what was heard
    /// already, or hearing on), up to `limit`.
    async fn until(&mut self, method: &str, limit: Duration) -> bool {
        if let Some(at) = self
            .events
            .iter()
            .position(|e| e.get("method").and_then(Value::as_str) == Some(method))
        {
            self.events.remove(at);
            return true;
        }
        let end = Instant::now() + limit;
        loop {
            let left = end.saturating_duration_since(Instant::now());
            if left.is_zero() {
                return false;
            }
            match tokio::time::timeout(left, self.read()).await {
                Ok(Ok(said)) => {
                    if said.get("method").and_then(Value::as_str) == Some(method) {
                        return true;
                    }
                    self.events.push(said);
                }
                _ => return false,
            }
        }
    }

    /// The console errors heard so far, taken.
    fn errors(&mut self) -> Vec<String> {
        let mut out = Vec::new();
        self.events.retain(|e| {
            let method = e.get("method").and_then(Value::as_str).unwrap_or("");
            let text = match method {
                "Runtime.exceptionThrown" => e
                    .pointer("/params/exceptionDetails/exception/description")
                    .or_else(|| e.pointer("/params/exceptionDetails/text"))
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                "Runtime.consoleAPICalled"
                    if e.pointer("/params/type").and_then(Value::as_str) == Some("error") =>
                {
                    Some(
                        e.pointer("/params/args")
                            .and_then(Value::as_array)
                            .map(|args| {
                                args.iter()
                                    .filter_map(|a| {
                                        a.get("value")
                                            .map(|v| match v {
                                                Value::String(s) => s.clone(),
                                                other => other.to_string(),
                                            })
                                            .or_else(|| {
                                                a.get("description")
                                                    .and_then(Value::as_str)
                                                    .map(str::to_owned)
                                            })
                                    })
                                    .collect::<Vec<_>>()
                                    .join(" ")
                            })
                            .unwrap_or_default(),
                    )
                }
                _ => None,
            };
            match text {
                Some(text) => {
                    if out.len() < 20 {
                        out.push(crate::util::clip(&text, 500));
                    }
                    false
                }
                None => true,
            }
        });
        // Nothing else heard is needed later.
        self.events.clear();
        out
    }
}

/// One click of the main button at a point of the page.
async fn click(wire: &mut Wire, x: f64, y: f64) -> Result<(), String> {
    wire.call(
        "Input.dispatchMouseEvent",
        json!({"type": "mouseMoved", "x": x, "y": y}),
    )
    .await?;
    for kind in ["mousePressed", "mouseReleased"] {
        wire.call(
            "Input.dispatchMouseEvent",
            json!({"type": kind, "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1}),
        )
        .await?;
    }
    Ok(())
}

/// One part of the page close up, as base64 JPEG; `None` when it is not there. `top` is how far
/// the page was scrolled when it was pictured, which is what an area is measured from (the
/// page's own top when `whole`).
async fn close_up(
    wire: &mut Wire,
    part: &Part,
    size: &Size,
    whole: bool,
    top: (f64, f64),
) -> Result<Option<String>, String> {
    let place = match part {
        Part::On(selector) => format!(
            "(() => {{ let e = null; try {{ e = document.querySelector({}); }} catch {{ return null; }} if (!e) return null; e.scrollIntoView({{block: 'center', inline: 'center', behavior: 'instant'}}); const r = e.getBoundingClientRect(); return r.width && r.height ? [r.left + scrollX, r.top + scrollY, r.width, r.height] : null; }})()",
            serde_json::to_string(selector).unwrap_or_default()
        ),
        Part::Area([x, y, w, h]) => {
            let (left, above) = if whole { (0.0, 0.0) } else { top };
            format!(
                "(() => {{ scrollTo({{left: {}, top: {}, behavior: 'instant'}}); return [{}, {}, {w}, {h}]; }})()",
                top.0,
                top.1,
                x + left,
                y + above
            )
        }
    };
    let found = wire
        .call(
            "Runtime.evaluate",
            json!({"returnByValue": true, "expression": place}),
        )
        .await?;
    let at: Vec<f64> = found
        .pointer("/result/value")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_f64).collect())
        .unwrap_or_default();
    let [x, y, w, h] = at[..] else {
        return Ok(None);
    };
    let around = if matches!(part, Part::On(_)) {
        AROUND
    } else {
        0.0
    };
    let (left, above) = ((x - around).max(0.0), (y - around).max(0.0));
    let width = (x + w + around - left).min(f64::from(size.width));
    let height = (y + h + around - above).min(TALLEST as f64);
    // Small things are drawn at twice their size, so their edges can be judged.
    let scale = if width.max(height) <= 800.0 { 2 } else { 1 };
    // What moves when the page is scrolled (a header that shrinks) comes to rest.
    tokio::time::sleep(Duration::from_millis(150)).await;
    let taken = wire
        .call(
            "Page.captureScreenshot",
            json!({"format": "jpeg", "quality": 85, "captureBeyondViewport": height > f64::from(size.height),
                   "clip": {"x": left, "y": above, "width": width, "height": height, "scale": scale}}),
        )
        .await?;
    Ok(taken.get("data").and_then(Value::as_str).map(str::to_owned))
}

/// Take pictures of `url` (an address on this computer) at each size in each theme, in
/// that order. `whole` pictures the whole page, top to bottom, not only what a screen of
/// that size shows first. `parts` are pictured close up after it. `scratch` is a folder the browser's throwaway profile is kept in
/// for the length of the look.
pub async fn look(
    url: &str,
    sizes: &[Size],
    themes: &[Theme],
    whole: bool,
    steps: &[Step],
    parts: &[Part],
    scratch: &Path,
) -> Result<Vec<Picture>, String> {
    let url = local_address(url)?;
    if sizes.is_empty() || themes.is_empty() {
        return Err("Say at least one size and one theme.".into());
    }
    if sizes.len() * themes.len() > MOST_PICTURES {
        return Err(format!(
            "That is {} pictures; at most {MOST_PICTURES} are taken in one go.",
            sizes.len() * themes.len()
        ));
    }
    if sizes.len() * themes.len() * parts.len() > MOST_CLOSE_UPS {
        return Err(format!(
            "That is {} close-ups; at most {MOST_CLOSE_UPS} are taken in one go, counted over all sizes and themes.",
            sizes.len() * themes.len() * parts.len()
        ));
    }
    let browsers = find_browsers();
    if browsers.is_empty() {
        return Err("No browser that can take pictures was found on this computer (Microsoft Edge, Google Chrome or Chromium).".into());
    }
    let profile = scratch.join(format!("look-{}", crate::util::new_id()));
    let done = tokio::time::timeout(
        LOOK_LIMIT,
        look_with(
            &browsers, &profile, &url, sizes, themes, whole, steps, parts,
        ),
    )
    .await;
    // The profile held nothing of the person's, and is not kept. The browser lets go of
    // its files a moment after it is ended.
    for _ in 0..25 {
        match tokio::fs::remove_dir_all(&profile).await {
            Ok(()) => break,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) => tokio::time::sleep(Duration::from_millis(200)).await,
        }
    }
    match done {
        Ok(result) => result,
        Err(_) => Err("The pictures took too long and were given up. Is the page loading?".into()),
    }
}

/// Start a browser without a window; answers it and the address it is reached at.
async fn start_browser(browser: &Path, profile: &Path) -> Result<(pp_proc::Tree, String), String> {
    tokio::fs::create_dir_all(profile)
        .await
        .map_err(|e| format!("The browser could not be given a place to work: {e}"))?;
    let mut cmd = tokio::process::Command::new(browser);
    cmd.arg("--headless=new")
        .arg("--remote-debugging-port=0")
        .arg("--remote-debugging-address=127.0.0.1")
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-extensions",
            "--disable-sync",
            "--disable-background-networking",
            "--disable-component-update",
            "--hide-scrollbars",
            "--mute-audio",
            // Edge may start itself anew and end the one that was started, which is the one
            // that is listened to. Other browsers do not know this and pass it over.
            "--edge-skip-compat-layer-relaunch",
            "about:blank",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut tree = pp_proc::Tree::spawn(&mut cmd)
        .map_err(|e| format!("The browser could not be started: {e}"))?;
    let stderr = tree
        .child
        .stderr
        .take()
        .ok_or("The browser could not be heard.")?;
    let address = tokio::time::timeout(START_LIMIT, async {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if let Some(at) = line.find("ws://127.0.0.1:") {
                return Some(line[at..].trim().to_owned());
            }
        }
        None
    })
    .await
    .ok()
    .flatten()
    .ok_or("The browser did not start.")?;
    Ok((tree, address))
}

#[allow(clippy::too_many_arguments)]
async fn look_with(
    browsers: &[PathBuf],
    profile: &Path,
    url: &str,
    sizes: &[Size],
    themes: &[Theme],
    whole: bool,
    steps: &[Step],
    parts: &[Part],
) -> Result<Vec<Picture>, String> {
    // One that is installed may still end at once (Edge has been seen to, with an older version
    // of it still open). Then another does as well.
    let mut started = Err("No browser was found.".to_owned());
    for (n, browser) in browsers.iter().enumerate() {
        started = start_browser(browser, &profile.join(n.to_string())).await;
        match &started {
            Ok(_) => break,
            Err(why) => tracing::warn!("{} was not used: {why}", browser.display()),
        }
    }
    // Ended, with everything it started, when this is dropped: however the look ends.
    let (mut tree, address) = started?;
    let (socket, _) = tokio_tungstenite::connect_async(&address)
        .await
        .map_err(|e| format!("The browser could not be reached: {e}"))?;
    let mut wire = Wire {
        socket,
        next: 0,
        session: None,
        events: Vec::new(),
    };
    let target = wire
        .call("Target.createTarget", json!({"url": "about:blank"}))
        .await?;
    let target = target
        .get("targetId")
        .and_then(Value::as_str)
        .ok_or("The browser opened no page.")?
        .to_owned();
    let attached = wire
        .call(
            "Target.attachToTarget",
            json!({"targetId": target, "flatten": true}),
        )
        .await?;
    wire.session = Some(
        attached
            .get("sessionId")
            .and_then(Value::as_str)
            .ok_or("The browser's page could not be reached.")?
            .to_owned(),
    );
    wire.call("Page.enable", json!({})).await?;
    wire.call("Runtime.enable", json!({})).await?;

    let mut pictures = Vec::new();
    for size in sizes {
        for theme in themes {
            wire.call(
                "Emulation.setDeviceMetricsOverride",
                json!({"width": size.width, "height": size.height, "deviceScaleFactor": 1, "mobile": size.mobile}),
            )
            .await?;
            wire.call(
                "Emulation.setEmulatedMedia",
                json!({"features": [{"name": "prefers-color-scheme", "value": theme.word()}]}),
            )
            .await?;
            wire.events.clear();
            let went = wire.call("Page.navigate", json!({"url": url})).await?;
            if let Some(why) = went.get("errorText").and_then(Value::as_str) {
                return Err(format!(
                    "The page at {url} could not be opened ({why}). Is the app's dev server running at that address?"
                ));
            }
            wire.until("Page.loadEventFired", LOAD_LIMIT).await;
            // What the page draws after it loads (a framework's first render, fonts).
            let end = Instant::now() + SETTLE;
            while let Ok(Ok(said)) =
                tokio::time::timeout(end.saturating_duration_since(Instant::now()), wire.read())
                    .await
            {
                wire.events.push(said);
            }
            // What a person would do on the page, done in order.
            for (i, step) in steps.iter().enumerate() {
                let n = i + 1;
                match step {
                    Step::ClickAt(x, y) => click(&mut wire, *x, *y).await?,
                    Step::ClickOn(selector) => {
                        let found = wire
                            .call(
                                "Runtime.evaluate",
                                json!({"returnByValue": true, "expression": format!(
                                    "(() => {{ const e = document.querySelector({}); if (!e) return null; e.scrollIntoView({{block: 'center', inline: 'center'}}); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }})()",
                                    serde_json::to_string(selector).unwrap_or_default()
                                )}),
                            )
                            .await?;
                        let at = found.pointer("/result/value").and_then(Value::as_array);
                        match at.map(|a| (a.first().and_then(Value::as_f64), a.get(1).and_then(Value::as_f64))) {
                            Some((Some(x), Some(y))) => click(&mut wire, x, y).await?,
                            _ => {
                                return Err(format!(
                                    "Step {n}: nothing on the page matches \"{selector}\" at that moment. Take a look without that step to see what is there."
                                ))
                            }
                        }
                    }
                    Step::Type(text) => {
                        wire.call("Input.insertText", json!({"text": text})).await?;
                    }
                    Step::Key(key) => {
                        if let Some((name, code, text, number)) = key_event(key) {
                            // 8 is Shift.
                            let held = if with_shift(key) { 8 } else { 0 };
                            let mut down = json!({"type": "keyDown", "key": name, "code": code, "windowsVirtualKeyCode": number, "modifiers": held});
                            if let Some(text) = &text {
                                down["text"] = json!(text);
                            }
                            wire.call("Input.dispatchKeyEvent", down).await?;
                            wire.call(
                                "Input.dispatchKeyEvent",
                                json!({"type": "keyUp", "key": name, "code": code, "windowsVirtualKeyCode": number, "modifiers": held}),
                            )
                            .await?;
                        }
                    }
                    Step::Wait(ms) => {
                        tokio::time::sleep(Duration::from_millis((*ms).min(MOST_WAIT_MS))).await
                    }
                    Step::Shot => {
                        let taken = wire
                            .call(
                                "Page.captureScreenshot",
                                json!({"format": "jpeg", "quality": 82}),
                            )
                            .await?;
                        if let Some(data) = taken.get("data").and_then(Value::as_str) {
                            // What was heard so far is taken off the wire first.
                            let end = Instant::now() + Duration::from_millis(50);
                            while let Ok(Ok(said)) = tokio::time::timeout(
                                end.saturating_duration_since(Instant::now()),
                                wire.read(),
                            )
                            .await
                            {
                                wire.events.push(said);
                            }
                            pictures.push(Picture {
                                size: *size,
                                theme: *theme,
                                data: data.to_owned(),
                                errors: wire.errors(),
                                after_step: Some(n),
                                part: None,
                            });
                        }
                    }
                }
                if !matches!(step, Step::Wait(_) | Step::Shot) {
                    // The page answers a click or a key in its next frames.
                    tokio::time::sleep(Duration::from_millis(120)).await;
                }
            }
            if !steps.is_empty() {
                let end = Instant::now() + Duration::from_millis(250);
                while let Ok(Ok(said)) =
                    tokio::time::timeout(end.saturating_duration_since(Instant::now()), wire.read())
                        .await
                {
                    wire.events.push(said);
                }
            }
            let errors = wire.errors();
            let mut shot = json!({"format": "jpeg", "quality": 82});
            if whole {
                let metrics = wire.call("Page.getLayoutMetrics", json!({})).await?;
                let height = metrics
                    .pointer("/cssContentSize/height")
                    .and_then(Value::as_f64)
                    .unwrap_or(f64::from(size.height))
                    .ceil() as u64;
                shot["captureBeyondViewport"] = json!(true);
                shot["clip"] = json!({"x": 0, "y": 0, "width": size.width, "height": height.clamp(u64::from(size.height), TALLEST), "scale": 1});
            }
            let taken = wire.call("Page.captureScreenshot", shot).await?;
            let data = taken
                .get("data")
                .and_then(Value::as_str)
                .ok_or("The browser gave no picture.")?
                .to_owned();
            pictures.push(Picture {
                size: *size,
                theme: *theme,
                data,
                errors,
                after_step: None,
                part: None,
            });
            if parts.is_empty() {
                continue;
            }
            let scrolled = wire
                .call(
                    "Runtime.evaluate",
                    json!({"returnByValue": true, "expression": "[scrollX, scrollY]"}),
                )
                .await?;
            let at = |n: usize| {
                scrolled
                    .pointer(&format!("/result/value/{n}"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0)
            };
            let top = (at(0), at(1));
            for part in parts {
                let data = close_up(&mut wire, part, size, whole, top).await?;
                pictures.push(Picture {
                    size: *size,
                    theme: *theme,
                    data: data.unwrap_or_default(),
                    errors: Vec::new(),
                    after_step: None,
                    part: Some(part.words()),
                });
            }
        }
    }
    let _ = wire.call("Browser.close", json!({})).await;
    tree.kill();
    Ok(pictures)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_addresses_on_this_computer_are_looked_at() {
        for ok in [
            "http://localhost:5173/",
            "http://127.0.0.1:3000/settings?tab=1#x",
            "http://[::1]:8080/",
            "http://app.localhost:3000",
            "https://localhost:8443/a",
        ] {
            assert!(local_address(ok).is_ok(), "{ok}");
        }
        for no in [
            "http://example.com/",
            "localhost:3000",
            "file:///C:/secret.txt",
            "http://localhost.evil.com/",
            "http://localhost:3000@evil.com/",
            "http://127.0.0.1.evil.com/",
            "javascript:alert(1)",
            "http://192.168.1.10:3000/",
        ] {
            assert!(local_address(no).is_err(), "{no}");
        }
        assert_eq!(size_named(" Phone ").unwrap().width, 390);
        let steps = steps_of(Some(&json!([{"click": "#go"}, {"click": [3, 4]}, {"type": "hi"}, {"key": "Enter"}, {"wait": 5}, {"shot": true}]))).unwrap();
        assert_eq!(steps.len(), 6);
        assert_eq!(steps[1], Step::ClickAt(3.0, 4.0));
        assert!(steps_of(Some(&json!([{"key": "F13"}]))).is_err());
        assert!(steps_of(Some(&json!([{"key": "/"}, {"key": "?"}]))).is_ok());
        assert_eq!(key_event("/").unwrap().1, "Slash");
        assert!(with_shift("?") && with_shift("K") && !with_shift("/") && !with_shift("Tab"));
        assert!(steps_of(Some(&json!([{"wait": 15000}, {"wait": 15000}]))).is_err());
        assert!(steps_of(Some(&json!([{"run": "rm -rf"}]))).is_err());
        assert!(steps_of(None).unwrap().is_empty());
        assert!(size_named("huge").is_none());
        assert_eq!(
            parts_of(Some(&json!(["header ", [0, 600, 400, 200]]))).unwrap(),
            [
                Part::On("header".into()),
                Part::Area([0.0, 600.0, 400.0, 200.0])
            ]
        );
        assert_eq!(
            parts_of(Some(&json!(".card"))).unwrap(),
            [Part::On(".card".into())]
        );
        assert!(parts_of(None).unwrap().is_empty());
        for bad in [
            json!([[1, 2, 3]]),
            json!([{"a": 1}]),
            json!([""]),
            json!([[0, 0, 0, 9]]),
        ] {
            assert!(parts_of(Some(&bad)).is_err(), "{bad}");
        }
        assert_eq!(Theme::named("DARK"), Some(Theme::Dark));
    }

    /// Takes real pictures with the browser on this computer:
    /// `cargo test -p pp-engine --lib look -- --ignored --nocapture`.
    #[tokio::test]
    #[ignore]
    async fn a_page_is_pictured_at_the_sizes_and_in_the_themes_asked_for() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            loop {
                let Ok((mut socket, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = socket.read(&mut buf).await;
                    let body = "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><title>t</title><style>body{margin:0;background:#fff}@media (prefers-color-scheme: dark){body{background:#000}}</style><div id=o style='height:3000px'></div><script>document.title=innerWidth+'x'+innerHeight+(matchMedia('(prefers-color-scheme: dark)').matches?' dark':' light');console.error('told you',document.title);addEventListener('keydown',e=>console.error('key '+e.key));addEventListener('click',e=>console.error('click '+e.clientX+','+e.clientY))</script>";
                    let _ = socket
                        .write_all(
                            format!(
                                "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                                body.len()
                            )
                            .as_bytes(),
                        )
                        .await;
                });
            }
        });
        let scratch = tempfile::tempdir().unwrap();
        let started = Instant::now();
        let pictures = look(
            &format!("http://127.0.0.1:{port}/"),
            &[size_named("phone").unwrap(), size_named("desktop").unwrap()],
            &[Theme::Light, Theme::Dark],
            false,
            &[],
            &[],
            scratch.path(),
        )
        .await
        .unwrap();
        println!("4 pictures in {:?}", started.elapsed());
        assert_eq!(pictures.len(), 4);
        // The page saw the size and the theme it was pictured in.
        assert_eq!(pictures[0].errors, ["told you 390x844 light"]);
        assert_eq!(pictures[1].errors, ["told you 390x844 dark"]);
        assert_eq!(pictures[3].errors, ["told you 1280x800 dark"]);
        assert!(pictures.iter().all(|p| p.data.len() > 500));
        // Nothing of the browser is left behind.
        assert_eq!(std::fs::read_dir(scratch.path()).unwrap().count(), 0);
        let whole = look(
            &format!("http://127.0.0.1:{port}/"),
            &[size_named("phone").unwrap()],
            &[Theme::Light],
            true,
            &[],
            &[],
            scratch.path(),
        )
        .await
        .unwrap();
        assert!(whole[0].data.len() > pictures[0].data.len());
        // The page is used as a person would use it: a key, a click, some typing.
        let used = look(
            &format!("http://127.0.0.1:{port}/"),
            &[size_named("desktop").unwrap()],
            &[Theme::Light],
            false,
            &steps_of(Some(&json!([
                {"key": "k"}, {"key": "/"}, {"key": "?"}, {"click": [40, 40]}, {"shot": true}, {"click": "#o"}, {"wait": 100}
            ])))
            .unwrap(),
            &[],
            scratch.path(),
        )
        .await
        .unwrap();
        assert_eq!(used.len(), 2);
        assert_eq!(used[0].after_step, Some(5));
        let heard = used
            .iter()
            .flat_map(|p| p.errors.clone())
            .collect::<Vec<_>>()
            .join(" | ");
        assert!(
            heard.contains("key k")
                && heard.contains("key /")
                && heard.contains("key ?")
                && heard.contains("click 40,40"),
            "{heard}"
        );
        let missing = look(
            &format!("http://127.0.0.1:{port}/"),
            &[size_named("desktop").unwrap()],
            &[Theme::Light],
            false,
            &steps_of(Some(&json!([{"click": "#nothing-here"}]))).unwrap(),
            &[],
            scratch.path(),
        )
        .await
        .unwrap_err();
        assert!(missing.contains("nothing on the page matches"), "{missing}");
    }

    /// The width and height a JPEG says it has.
    fn jpeg_size(data: &str) -> (u32, u32) {
        use base64::Engine as _;
        let b = base64::engine::general_purpose::STANDARD
            .decode(data)
            .unwrap();
        let two = |i: usize| u32::from(b[i]) << 8 | u32::from(b[i + 1]);
        let mut i = 2;
        while !matches!(b[i + 1], 0xC0..=0xC2) {
            i += 2 + two(i + 2) as usize;
        }
        (two(i + 7), two(i + 5))
    }

    /// Close-ups with the browser on this computer, as above. With `PP_LOOK_OUT` naming a
    /// folder the pictures are written there, to be looked at.
    #[tokio::test]
    #[ignore]
    async fn parts_of_a_page_are_pictured_close_up() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = [0u8; 2048];
                let _ = socket.read(&mut buf).await;
                let body = "<!doctype html><title>t</title><style>html{scroll-behavior:smooth}body{margin:0;height:4000px;position:relative;background:#eee;font:16px sans-serif}div{position:absolute;width:200px;height:60px;color:#fff}</style><div id=a style='left:40px;top:20px;background:#c00'>first</div><div id=b style='left:300px;top:2500px;background:#06c'>second</div>";
                let _ = socket.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len()).as_bytes()).await;
            }
        });
        let scratch = tempfile::tempdir().unwrap();
        let parts = parts_of(Some(&json!(["#b", "#a", [40, 20, 200, 60], "#none"]))).unwrap();
        for whole in [false, true] {
            let taken = look(
                &format!("http://127.0.0.1:{port}/"),
                &[size_named("desktop").unwrap()],
                &[Theme::Light],
                whole,
                &[],
                &parts,
                scratch.path(),
            )
            .await
            .unwrap();
            assert_eq!(taken.len(), 5);
            // Twice the size of the thing, with the room around it.
            assert_eq!(jpeg_size(&taken[1].data), (448, 168));
            assert_eq!(jpeg_size(&taken[2].data), (448, 168));
            assert_eq!(jpeg_size(&taken[3].data), (400, 120));
            assert_eq!(taken[4].part.as_deref(), Some("#none"));
            assert!(taken[4].data.is_empty());
            if let Some(out) = std::env::var_os("PP_LOOK_OUT") {
                use base64::Engine as _;
                for (i, p) in taken.iter().enumerate().take(4) {
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(&p.data)
                        .unwrap();
                    std::fs::write(Path::new(&out).join(format!("{whole}-{i}.jpg")), bytes)
                        .unwrap();
                }
            }
        }
    }
}
