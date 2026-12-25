//! Where words are looked for: in the address box, on the start page, and what is selected on a
//! page. One choice for every profile and for private windows, on this computer; "Browser
//! settings" in step (`sync`) takes it along to the others.

use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
use url::Url;

use super::address;
use crate::state::{lock, Shell};

/// `%s` is where the words go.
const ENGINES: [(&str, &str, &str); 7] = [
    ("google", "Google", "https://www.google.com/search?q=%s"),
    ("duckduckgo", "DuckDuckGo", "https://duckduckgo.com/?q=%s"),
    ("bing", "Bing", "https://www.bing.com/search?q=%s"),
    (
        "brave",
        "Brave Search",
        "https://search.brave.com/search?q=%s",
    ),
    (
        "startpage",
        "Startpage",
        "https://www.startpage.com/sp/search?query=%s",
    ),
    ("ecosia", "Ecosia", "https://www.ecosia.org/search?q=%s"),
    ("kagi", "Kagi", "https://kagi.com/search?q=%s"),
];
/// One with an address the person gave, such as a SearXNG at home.
const OWN: &str = "own";
const FILE: &str = "search.json";

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Choice {
    /// Empty: never chosen, so it is the first of them.
    engine: String,
    /// Kept as well while another one is used.
    own: String,
}

fn known(id: &str) -> Option<&'static str> {
    (ENGINES.iter())
        .find(|(n, ..)| *n == id)
        .map(|(.., url)| *url)
}

/// The address with the words in it.
fn filled(pattern: &str, words: &str) -> Option<Url> {
    let words: String = url::form_urlencoded::byte_serialize(words.as_bytes()).collect();
    let (before, after) = pattern.split_once("%s")?;
    // A plus is a space only behind the question mark.
    let words = match before.contains('?') {
        true => words,
        false => words.replace('+', "%20"),
    };
    Url::parse(&format!("{before}{words}{}", after.replace("%s", &words))).ok()
}

/// What was typed as an address of the person's own, when it can be used.
fn own(typed: &str) -> Result<String, String> {
    let typed = typed.trim();
    if !typed.contains("%s") {
        return Err(
            "Put %s where the words go, as in https://search.example.org/search?q=%s.".into(),
        );
    }
    let whole = match typed.contains("://") {
        true => typed.to_owned(),
        // `http` for a machine at home, as in the address box.
        false => match address::known(&typed.replace("%s", "x")) {
            Some(url) => format!("{}://{typed}", url.scheme()),
            None => typed.to_owned(),
        },
    };
    // The words may not choose where they are sent.
    let at = |words: &str| {
        filled(&whole, words)
            .filter(|u| matches!(u.scheme(), "http" | "https") && u.host_str().is_some())
            .map(|u| (u.origin(), u.username().to_owned()))
    };
    match (at("a"), at("b")) {
        (Some(a), Some(b)) if a == b && a.1.is_empty() && whole.len() <= 500 => Ok(whole),
        _ => Err("That is not an address that can be used to search.".into()),
    }
}

impl Choice {
    fn read(text: Option<&str>) -> Self {
        let kept: Choice = (text.and_then(|t| serde_json::from_str(t).ok())).unwrap_or_default();
        let own = own(&kept.own).unwrap_or_default();
        let good = known(&kept.engine).is_some() || (kept.engine == OWN && !own.is_empty());
        Self {
            engine: if good { kept.engine } else { String::new() },
            own,
        }
    }

    fn pattern(&self) -> &str {
        match self.engine.as_str() {
            OWN => &self.own,
            id => known(id).unwrap_or(ENGINES[0].2),
        }
    }

    fn url(&self, typed: &str) -> Option<Url> {
        let typed = typed.trim();
        (!typed.is_empty())
            .then(|| filled(self.pattern(), typed))
            .flatten()
    }

    /// As the other computers have it: a name, or the address. `None`: nothing was chosen here.
    fn shared(&self) -> Option<&str> {
        match self.engine.as_str() {
            "" => None,
            OWN => Some(&self.own),
            id => Some(id),
        }
    }

    /// With one of them by name, or with an address.
    fn with(&self, what: &str) -> Result<Self, String> {
        Ok(match known(what) {
            Some(_) => Self {
                engine: what.to_owned(),
                own: self.own.clone(),
            },
            None => Self {
                engine: OWN.into(),
                own: own(what)?,
            },
        })
    }
}

fn file(app: &AppHandle) -> PathBuf {
    app.state::<Shell>().shell_dir.join(FILE)
}

fn now(app: &AppHandle) -> Choice {
    let shell = app.state::<Shell>();
    let mut kept = lock(&shell.web.search);
    let read = || Choice::read(std::fs::read_to_string(file(app)).ok().as_deref());
    kept.get_or_insert_with(read).clone()
}

/// A search for these words, also when they look like an address.
pub fn search(app: &AppHandle, typed: &str) -> Option<Url> {
    now(app).url(typed)
}

/// What was typed in the address box: an address, or words to look for.
pub fn address(app: &AppHandle, typed: &str) -> Option<Url> {
    address::known(typed).or_else(|| search(app, typed))
}

/// Uses another one from now on: one of them by name, or an address with `%s` in it.
pub fn choose(app: &AppHandle, what: &str) -> Result<(), String> {
    let new = now(app).with(what)?;
    let (at, part) = (
        file(app),
        app.state::<Shell>().shell_dir.join("search.part"),
    );
    serde_json::to_string(&new)
        .map_err(std::io::Error::other)
        .and_then(|text| std::fs::write(&part, text))
        .and_then(|()| std::fs::rename(&part, at))
        .map_err(|_| "That could not be saved.")?;
    *lock(&app.state::<Shell>().web.search) = Some(new);
    Ok(())
}

/// For the settings.
pub fn state(app: &AppHandle) -> Value {
    let c = now(app);
    let engine = match c.engine.as_str() {
        "" => ENGINES[0].0,
        id => id,
    };
    let list: Vec<Value> = (ENGINES.iter())
        .map(|(id, name, _)| json!({ "id": id, "name": name }))
        .collect();
    json!({ "engine": engine, "own": c.own, "list": list })
}

pub fn shared(app: &AppHandle) -> Option<String> {
    now(app).shared().map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn go(what: &str, words: &str) -> String {
        let c = Choice::default().with(what).unwrap();
        c.url(words).map(|u| u.to_string()).unwrap_or_default()
    }

    #[test]
    fn words_are_looked_for_where_the_person_chose() {
        let first = Choice::read(None);
        assert_eq!(first.shared(), None);
        assert_eq!(
            first.url(" best pizza ").unwrap().as_str(),
            "https://www.google.com/search?q=best+pizza"
        );
        assert_eq!(first.url("  "), None);
        assert_eq!(
            go("duckduckgo", "a&b=c#d"),
            "https://duckduckgo.com/?q=a%26b%3Dc%23d"
        );
        for (id, _, pattern) in ENGINES {
            assert_eq!(own(pattern).as_deref(), Ok(pattern), "{id}");
        }
    }

    #[test]
    fn an_address_of_ones_own_is_checked() {
        assert_eq!(
            go("https://s.example/?q=%s&l=en", "a b"),
            "https://s.example/?q=a+b&l=en"
        );
        assert_eq!(
            go("https://s.example/find/%s", "a b/c"),
            "https://s.example/find/a%20b%2Fc"
        );
        assert_eq!(
            go("nas:8080/search?q=%s", "x"),
            "http://nas:8080/search?q=x"
        );
        assert_eq!(
            go("search.example.org/?q=%s", "x"),
            "https://search.example.org/?q=x"
        );
        for bad in [
            "",
            "https://s.example/?q=",
            "javascript:alert(%s)",
            "file:///c:/%s",
            "https://%s.example/",
            "https://s.example:%s/",
            "https://%s@s.example/",
            "nonsense %s",
        ] {
            assert!(Choice::default().with(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn what_is_kept_is_read_again() {
        let c = Choice::default().with("https://s.example/?q=%s").unwrap();
        let text = serde_json::to_string(&c).unwrap();
        assert_eq!(Choice::read(Some(&text)), c);
        // The address stays for when it is wanted again.
        let c = c.with("bing").unwrap();
        assert_eq!(
            (c.shared(), c.own.as_str()),
            (Some("bing"), "https://s.example/?q=%s")
        );
        for bad in [
            "nonsense",
            r#"{"engine":"altavista"}"#,
            r#"{"engine":"own","own":"x"}"#,
        ] {
            assert_eq!(Choice::read(Some(bad)), Choice::default(), "{bad}");
        }
    }
}
