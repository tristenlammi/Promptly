//! Signing in with a login from the person's own Passwords.
//!
//! The vault stays where it is, in their own browser. The app asks it for the logins that fit the
//! page's address, by the vault's own rules (`passwords/extension/src/applogin.ts`), takes one,
//! and puts it into the form from outside (`signin.js`), looking once more at the address in the
//! same breath. Then it presses the form's own button. The server hears that it signed in, and
//! never with what: the password is in no answer, no log and no error.

use std::time::{Duration, Instant};

use pp_feed::hands::Handed;
use serde_json::{json, Value};
use tauri::{AppHandle, Webview};
use url::Url;
use zeroize::Zeroizing;

use super::super::agent::{self, evaluate_quietly, DRIVER};
use super::super::{passwords, space, start_bridge, start_vault};
use super::steps::{after, driver, in_the_way, say, settled, stop};
use super::{feed, gate, with};

const SIGN_IN: &str = include_str!("signin.js");
/// So long a page has to go on from a pressed button.
const GOES_ON: Duration = Duration::from_secs(14);

const NO_FORM: &str = "There is no sign-in form on this page. Open the site's sign-in page first.";
const UNLOCK: &str = "Unlock Passwords on your computer, or sign in there yourself";
const GUARDED: &str = "Passwords wants you there for this login. Sign in on your computer yourself";
const TRIED: &str = "The saved login was tried once already. Sign in yourself";
const REFUSED: &str = "The site did not accept the saved login";
const STUCK: &str = "The saved login was filled in, and the site did not go on";
const CODE: &str = "It wants a code that was sent to you";
const CODE_NO: &str = "The site did not accept the code from Passwords";
const DEVICE: &str = "It wants to know that this new device is yours";
const ELSEWHERE: &str = "This form sends the login to another site. Look at it before you sign in";

/// Is it the same site, or a part of it? Without a list of who gives out names it is a guess, and
/// one on the safe side: `book.salon.example` and `salon.example`, not two salons at one host.
pub(super) fn same_site(a: &str, b: &str) -> bool {
    let bare = |h: &str| {
        let h = h.trim_end_matches('.').to_ascii_lowercase();
        h.strip_prefix("www.").map(str::to_owned).unwrap_or(h)
    };
    let (a, b) = (bare(a), bare(b));
    if a.is_empty() || b.is_empty() {
        return false;
    }
    let part = |long: &str, short: &str| {
        short.contains('.') && long.strip_suffix(short).is_some_and(|l| l.ends_with('.'))
    };
    a == b || part(&a, &b) || part(&b, &a)
}

/// Runs a piece of `signin.js`. Of what goes wrong nothing is written down.
async fn page(v: &Webview, call: &str) -> Result<Value, String> {
    let script = Zeroizing::new(format!("{DRIVER}\n{SIGN_IN}\n{call}"));
    match evaluate_quietly(v, &script).await? {
        Ok(value) => Ok(value),
        Err(_) => Err("Signing in did not work on this page.".into()),
    }
}

async fn look(v: &Webview) -> Result<Value, String> {
    page(v, "ppSignIn.look()").await
}

/// Where the page really is, as the page's own frame has it.
async fn address(v: &Webview) -> Result<Url, String> {
    let at = evaluate_quietly(v, "window === top ? location.href : ''").await?;
    let at = at.unwrap_or_default();
    Url::parse(at.as_str().unwrap_or("")).map_err(|_| NO_FORM.into())
}

/// May a login go to this address at all? The vault says so too.
fn may_fill(url: &Url, local: bool) -> bool {
    url.scheme() == "https"
        || (local
            && url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost")))
}

struct Vault(super::super::Space);

impl Vault {
    /// The one of the person's profile that is in front, begun if it is not there yet.
    async fn open(app: &AppHandle) -> Option<Self> {
        let front = space::front(app);
        if let Err(e) = start_vault(&front).await {
            tracing::warn!("Passwords could not be asked while booking: {e}");
            return None;
        }
        start_bridge(&front).await;
        Some(Self(front))
    }

    async fn ask(&self, mut m: Value) -> Result<Value, String> {
        if gate::local_too() {
            m["local"] = json!(true);
        }
        passwords::ask_worker(&self.0, &m).await
    }

    async fn logins(&self, at: &Url) -> Result<Value, String> {
        self.ask(json!({ "t": "appLogins", "url": at.as_str() }))
            .await
    }

    async fn login(&self, at: &Url, id: &str, what: &str) -> Result<Value, String> {
        self.ask(json!({ "t": "appLogin", "url": at.as_str(), "itemId": id, "what": what }))
            .await
    }
}

/// Which of them to use.
#[derive(Debug, PartialEq)]
enum Pick {
    None,
    Ask,
    Guarded,
    Unknown,
    This(String),
}

fn pick(logins: &[Value], wanted: Option<&str>) -> Pick {
    let one = match wanted {
        Some(id) => logins.iter().find(|l| l["id"] == id),
        None if logins.len() > 1 => return Pick::Ask,
        None => match logins.first() {
            Some(one) => Some(one),
            None => return Pick::None,
        },
    };
    match one {
        None => Pick::Unknown,
        Some(l) if l["guarded"] != json!(false) => Pick::Guarded,
        Some(l) => Pick::This(l["id"].as_str().unwrap_or("").to_owned()),
    }
}

fn locked(app: &AppHandle, id: u32) -> Handed {
    with(app, |n| n.waits_for_vault = true);
    stop(app, id, "unlock", UNLOCK)
}

pub async fn sign_in(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    login: Option<&str>,
) -> Result<Handed, String> {
    with(app, |n| n.waits_for_vault = false);
    let theirs = |label: &str| Ok(stop(app, id, "sign_in", label));
    let at = address(v).await?;
    let site = at.host_str().unwrap_or("").to_owned();
    let seen = look(v).await?;
    if seen["code"] == json!(true) && seen["pass"] != json!(true) {
        return theirs(CODE);
    }
    if seen["user"] != json!(true) && seen["pass"] != json!(true) {
        return Err(NO_FORM.into());
    }
    let elsewhere = with(app, |n| n.signed.clone()).is_some_and(|had| !same_site(&had, &site));
    if !feed(app).uses_logins() || !may_fill(&at, gate::local_too()) || elsewhere {
        return theirs("Sign in");
    }
    let Some(vault) = Vault::open(app).await else {
        return theirs("Sign in");
    };
    let known = vault.logins(&at).await?;
    if known["locked"] != json!(false) {
        return Ok(locked(app, id));
    }
    let logins = known["logins"].as_array().cloned().unwrap_or_default();
    let chosen = with(app, |n| n.chosen.get(&site).cloned());
    let one = match pick(&logins, login.or(chosen.as_deref())) {
        Pick::This(one) => one,
        Pick::None => return theirs("Sign in"),
        Pick::Unknown => return Err("That login is not one of this site.".into()),
        Pick::Guarded => return Ok(stop(app, id, "unlock", GUARDED)),
        Pick::Ask => {
            let mut done = stop(app, id, "login", "Which login?");
            if let Some(ask) = &mut done.ask {
                let row =
                    |l: &Value| json!({ "id": l["id"], "title": l["title"], "name": l["name"] });
                ask["logins"] = logins.iter().map(row).collect();
            }
            return Ok(done);
        }
    };
    let tried = with(app, |n| {
        n.chosen.insert(site.clone(), one.clone());
        n.tried.contains(&one)
    });
    if tried {
        return theirs(TRIED);
    }
    let mut had = vault.login(&at, &one, "login").await?;
    if had["locked"] != json!(false) {
        return Ok(locked(app, id));
    }
    let mut take = |key: &str| match had["login"][key].take() {
        Value::String(s) => Zeroizing::new(s),
        _ => Zeroizing::new(String::new()),
    };
    let (name, word) = (take("username"), take("password"));
    let has_code = had["login"]["code"] == json!(true);
    if word.is_empty() {
        return theirs("Sign in");
    }
    // Before anything is filled in: whatever comes of it says neither.
    with(app, |n| {
        n.hidden.add(&name);
        n.hidden.add(&word);
        n.about = true;
    });
    let fill = Zeroizing::new(
        json!({ "at": at.as_str(), "username": &*name, "password": &*word }).to_string(),
    );
    let came = through(app, id, v, &at, &one, &fill).await?;
    let came = match came {
        Came::Code if has_code => code(app, id, v, &vault, &one).await?,
        other => other,
    };
    tracing::info!(came = came.told(), "a saved login was used for a booking");
    match came {
        Came::In => {
            with(app, |n| n.signed = Some(site));
            let done = after(app, id, v, "Signed in with a saved login.").await?;
            in_the_way(app, id, v, done).await
        }
        Came::Human(ask) => Ok(Handed {
            ask: Some(super::steps::ask(app, id, &ask)),
            ..Handed::default()
        }),
        Came::Code => theirs(CODE),
        Came::CodeRefused => theirs(CODE_NO),
        Came::Refused => theirs(REFUSED),
        Came::Stuck => theirs(STUCK),
        Came::Device => theirs(DEVICE),
        Came::Elsewhere => theirs(ELSEWHERE),
        Came::Moved => {
            let r = driver(app, v, "read", &json!({ "most": 7000 })).await?;
            let page = agent::page(id, &r, None);
            Ok(say(format!("The page went to another address first, so the login was not filled in there.\n{page}")))
        }
    }
}

/// How it went.
#[derive(Debug, PartialEq)]
enum Came {
    In,
    Code,
    CodeRefused,
    Refused,
    Stuck,
    Device,
    Elsewhere,
    Moved,
    Human(Value),
}

impl Came {
    fn told(&self) -> &'static str {
        match self {
            Came::In => "signed in",
            Came::Code => "asks for a code",
            Came::CodeRefused => "refused the code",
            Came::Refused => "refused",
            Came::Stuck => "nothing happened",
            Came::Device => "asks about the device",
            Came::Elsewhere => "sends it to another site",
            Came::Moved => "another page by now",
            Came::Human(_) => "asks for a person",
        }
    }
}

/// What the page's form did with it. `None`: the button was pressed.
fn stopped(r: &Value) -> Option<Came> {
    if r["pressed"] == json!(true) {
        return None;
    }
    Some(match r {
        r if r["human"].is_object() => Came::Human(r["human"].clone()),
        r if r["elsewhere"] == json!(true) => Came::Elsewhere,
        _ => Came::Moved,
    })
}

/// Fills in the form, on one page or on two.
async fn through(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    at: &Url,
    one: &str,
    fill: &str,
) -> Result<Came, String> {
    let mut named = false;
    for _ in 0..2 {
        let seen = look(v).await?;
        let pass = seen["pass"] == json!(true);
        if !pass && (named || seen["user"] != json!(true)) {
            return Ok(Came::Stuck);
        }
        if pass {
            // From here on it counts as tried, whatever comes of it.
            with(app, |n| n.tried.insert(one.to_owned()));
        }
        // The second page may be at another address. It has to be at the same site and place.
        let now = address(v).await?;
        if now.origin() != at.origin() {
            return Ok(Came::Moved);
        }
        if let Some(why) = stopped(&page(v, &format!("ppSignIn.fill({fill})")).await?) {
            return Ok(why);
        }
        let came = goes_on(app, id, v, pass).await?;
        match came {
            Some(came) => return Ok(came),
            None => named = true,
        }
    }
    Ok(Came::Stuck)
}

/// What came after the button. `None`: now it asks for the password.
async fn goes_on(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    pass: bool,
) -> Result<Option<Came>, String> {
    let until = Instant::now() + GOES_ON;
    tokio::time::sleep(Duration::from_millis(400)).await;
    loop {
        settled(app, id, v).await;
        // Between two pages there is none that answers.
        if let Ok(seen) = look(v).await {
            if let Some(came) = read(&seen, pass) {
                return Ok(came);
            }
        }
        if Instant::now() > until {
            return Ok(Some(Came::Stuck));
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
}

/// `None`: nothing is known yet. `pass`: the password was given.
fn read(seen: &Value, pass: bool) -> Option<Option<Came>> {
    let is = |key: &str| seen[key] == json!(true);
    if is("code") && (pass || !is("pass")) {
        return Some(Some(Came::Code));
    }
    match (pass, is("pass")) {
        (true, true) => is("no").then_some(Some(Came::Refused)),
        (true, false) if is("user") => is("no").then_some(Some(Came::Refused)),
        (true, false) if is("device") => Some(Some(Came::Device)),
        (true, false) => Some(Some(Came::In)),
        (false, true) => Some(None),
        (false, false) if is("no") => Some(Some(Came::Refused)),
        (false, false) if !is("user") && is("device") => Some(Some(Came::Device)),
        (false, false) => None,
    }
}

/// A one-time code that Passwords has for this login.
async fn code(
    app: &AppHandle,
    id: u32,
    v: &Webview,
    vault: &Vault,
    one: &str,
) -> Result<Came, String> {
    let at = address(v).await?;
    let mut had = vault.login(&at, one, "code").await?;
    let Value::String(code) = had["code"].take() else {
        return Ok(Came::Code);
    };
    let code = Zeroizing::new(code);
    let fill = Zeroizing::new(json!({ "at": at.as_str(), "code": &*code }).to_string());
    if let Some(why) = stopped(&page(v, &format!("ppSignIn.fill({})", &*fill)).await?) {
        return Ok(why);
    }
    Ok(match goes_on(app, id, v, true).await? {
        Some(Came::Code) => Came::CodeRefused,
        Some(came) => came,
        None => Came::Stuck,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_part_of_the_same_site_is_the_same() {
        for (a, b) in [
            ("salon.example", "www.salon.example"),
            ("book.salon.example", "salon.example"),
            ("127.0.0.1", "127.0.0.1"),
            ("Salon.Example.", "salon.example"),
        ] {
            assert!(same_site(a, b) && same_site(b, a), "{a} {b}");
        }
        for (a, b) in [
            ("salon.example", "mail.example"),
            ("one.host.example", "two.host.example"),
            ("notsalon.example", "salon.example"),
            ("salon.example", "example"),
            ("", "salon.example"),
        ] {
            assert!(!same_site(a, b) && !same_site(b, a), "{a} {b}");
        }
    }

    #[test]
    fn which_login() {
        let l = |id: &str, guarded: bool| json!({ "id": id, "guarded": guarded });
        assert_eq!(pick(&[], None), Pick::None);
        assert_eq!(pick(&[l("a", false)], None), Pick::This("a".into()));
        assert_eq!(pick(&[l("a", true)], None), Pick::Guarded);
        // One that says nothing of it is not taken either.
        assert_eq!(pick(&[json!({ "id": "a" })], None), Pick::Guarded);
        let two = [l("a", false), l("b", true)];
        assert_eq!(pick(&two, None), Pick::Ask);
        assert_eq!(pick(&two, Some("a")), Pick::This("a".into()));
        assert_eq!(pick(&two, Some("b")), Pick::Guarded);
        assert_eq!(pick(&two, Some("c")), Pick::Unknown);
    }

    #[test]
    fn a_login_goes_over_https_only() {
        let at = |url: &str, local| may_fill(&Url::parse(url).unwrap(), local);
        assert!(at("https://salon.example/", false));
        assert!(at("http://127.0.0.1:8199/", true));
        assert!(!at("http://127.0.0.1:8199/", false));
        assert!(!at("http://salon.example/", true));
    }

    #[test]
    fn what_came_of_it() {
        let seen = |keys: &[&str]| {
            let mut v = json!({});
            keys.iter().for_each(|k| v[*k] = json!(true));
            v
        };
        assert_eq!(read(&seen(&[]), true), Some(Some(Came::In)));
        assert_eq!(
            read(&seen(&["pass", "user", "no"]), true),
            Some(Some(Came::Refused))
        );
        // Not gone on yet.
        assert_eq!(read(&seen(&["pass", "user"]), true), None);
        assert_eq!(read(&seen(&["code"]), true), Some(Some(Came::Code)));
        assert_eq!(read(&seen(&["device"]), true), Some(Some(Came::Device)));
        // After the name alone.
        assert_eq!(read(&seen(&["pass"]), false), Some(None));
        assert_eq!(read(&seen(&["user"]), false), None);
        assert_eq!(
            read(&seen(&["user", "no"]), false),
            Some(Some(Came::Refused))
        );
        assert_eq!(read(&seen(&["code"]), false), Some(Some(Came::Code)));
    }
}
