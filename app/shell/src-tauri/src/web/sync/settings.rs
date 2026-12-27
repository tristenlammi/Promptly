//! The browser's settings that are the same on every computer: for each of them, the newest
//! answer holds. Only what makes sense on another computer: no window sizes and no folders.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// By name: `layout`, `side`, `marks`, `colours`, `mode`, `never`, `search` (once it was chosen), and `site|<origin>|<kind>` for what a site was
/// answered (`null`: it is to ask again).
pub type Now = BTreeMap<String, Value>;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Sets {
    pub v: u8,
    pub set: BTreeMap<String, Set>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Set {
    pub at: i64,
    pub by: String,
    pub is: Value,
}

/// The site and the kind of a `site|…|…` name.
pub fn of_site(name: &str) -> Option<(&str, &str)> {
    name.strip_prefix("site|")?.rsplit_once('|')
}

impl Sets {
    /// What was changed on this computer since. `new`: it only now begins to keep in step, and
    /// what the others have goes before its own.
    pub fn record(&mut self, now: &Now, me: &str, at: i64, new: bool) {
        self.v = 1;
        let mut write = |name: &str, is: Value| {
            let had = self.set.get(name);
            if had.is_some_and(|h| h.is == is || new) || (had.is_none() && is.is_null()) {
                return;
            }
            // Later than what it replaces, whatever this computer's clock says.
            let at = had.map_or(at, |h| at.max(h.at + 1));
            let by = me.to_owned();
            self.set.insert(name.to_owned(), Set { at, by, is });
        };
        for (name, is) in now {
            write(name, is.clone());
        }
        let gone: Vec<String> = (self.set.keys())
            .filter(|n| of_site(n).is_some() && !now.contains_key(*n))
            .cloned()
            .collect();
        for name in gone {
            let had = &self.set[&name];
            if !had.is.is_null() && !new {
                let (at, by) = (at.max(had.at + 1), me.to_owned());
                let is = Value::Null;
                self.set.insert(name, Set { at, by, is });
            }
        }
    }

    /// An answer that was taken back is remembered long enough for the others to hear of it, and
    /// then no more: it names a site.
    pub fn tidy(&mut self, now: i64) {
        const LONG: i64 = 90 * 24 * 3600 * 1000;
        self.set.retain(|_, s| !s.is.is_null() || s.at > now - LONG);
    }

    pub fn merge(mut self, other: &Sets) -> Self {
        for (name, b) in &other.set {
            let newer = |a: &Set| (a.at, &a.by) >= (b.at, &b.by);
            if !self.set.get(name).is_some_and(newer) {
                self.set.insert(name.clone(), b.clone());
            }
        }
        self.v = 1;
        self
    }

    /// What is not yet so on this computer.
    pub fn missing(&self, now: &Now) -> Vec<(String, Value)> {
        (self.set.iter())
            .filter(|(name, s)| match now.get(*name) {
                Some(is) => *is != s.is,
                None => !s.is.is_null() && (of_site(name).is_some() || *name == "search"),
            })
            .map(|(name, s)| (name.clone(), s.is.clone()))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn now(v: Value) -> Now {
        serde_json::from_value(v).unwrap()
    }

    #[test]
    fn the_newest_answer_holds_everywhere() {
        let mut a = Sets::default();
        let has = now(json!({ "side": "left", "site|https://a.example|camera": true }));
        a.record(&has, "a", 10, true);
        // The second computer takes what is there, and adds what is only its own.
        let own = now(json!({ "side": "right", "marks": false }));
        let mut b = a.clone();
        b.record(&own, "b", 99, true);
        assert_eq!(b.set["side"].is, "left");
        let take = b.missing(&own);
        assert_eq!(take.len(), 2);
        let mut own = own;
        own.extend(take);
        // Nothing changed is nothing to say.
        let same = b.clone();
        b.record(&own, "b", 100, false);
        assert_eq!(b, same);
        // An answer taken back there is taken back here, even by a computer whose clock is behind.
        own.remove("site|https://a.example|camera");
        b.record(&own, "b", 3, false);
        let a = a.merge(&b);
        assert_eq!(a, b.clone().merge(&a));
        assert_eq!(
            a.missing(&has),
            [("site|https://a.example|camera".to_owned(), Value::Null)]
        );
    }

    #[test]
    fn a_search_engine_is_taken_where_none_was_chosen() {
        let mut a = Sets::default();
        a.record(&now(json!({ "search": "bing" })), "a", 1, false);
        let own = now(json!({ "side": "left" }));
        let mut b = a.clone();
        b.record(&own, "b", 9, false);
        assert_eq!(b.missing(&own), [("search".to_owned(), json!("bing"))]);
        assert_eq!(
            b.missing(&now(json!({ "side": "left", "search": "bing" }))),
            []
        );
    }

    #[test]
    fn an_answer_taken_back_is_not_remembered_for_ever() {
        let mut a = Sets::default();
        a.record(
            &now(json!({ "site|https://a.example|camera": true, "side": "left" })),
            "a",
            1,
            false,
        );
        a.record(&now(json!({ "side": "left" })), "a", 2, false);
        a.tidy(3);
        assert_eq!(a.set.len(), 2);
        a.tidy(100 * 24 * 3600 * 1000);
        assert_eq!(a.set.len(), 1);
    }

    #[test]
    fn a_site_s_name_is_taken_apart() {
        assert_eq!(
            of_site("site|http://localhost:80|camera"),
            Some(("http://localhost:80", "camera"))
        );
        assert_eq!(of_site("side"), None);
    }
}
