//! What was typed for the person in a booking, and must not be told back: their name, address,
//! phone number, the name they sign in with. Whatever goes to the server passes through here
//! last, whether it is a page's words, a title, an address or why something failed.
//!
//! A page says a thing in its own way: in capitals, with other spaces, as part of an address,
//! a phone number with its country's number before it. Those count as well.

const TOLD: &str = "(your details)";
/// Shorter ones would be in every other word.
const LEAST: usize = 3;
/// Up to here a value has to stand by itself: "Ann" is not in "Annual".
const ALONE: usize = 5;
/// So much of a value that was cut off ("robin@exa…") says too much.
const BEGUN: usize = 4;
const MOST: usize = 60;

#[derive(Default)]
pub struct Hidden {
    values: Vec<Vec<char>>,
    phones: Vec<Vec<char>>,
}

/// As they are compared: in small letters, and every kind of space is one.
fn plain(c: char) -> char {
    if c.is_whitespace() || c == '\u{a0}' {
        return ' ';
    }
    c.to_lowercase().next().unwrap_or(c)
}

fn unseen(c: char) -> bool {
    matches!(
        c,
        '\u{200b}'..='\u{200f}' | '\u{ad}' | '\u{2060}' | '\u{feff}'
    )
}

fn encoded(text: &str, space: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'*' => {
                char::from(b).to_string()
            }
            b' ' => space.to_owned(),
            _ => format!("%{b:02x}"),
        })
        .collect()
}

impl Hidden {
    pub fn add(&mut self, value: &str) {
        let words: Vec<&str> = value.split_whitespace().collect();
        let value = words.join(" ");
        let long = value.chars().count();
        if long < LEAST {
            return;
        }
        let mut all = vec![
            value.clone(),
            encoded(&value, "+"),
            encoded(&value, "%20"),
            // As most sites leave it in an address.
            encoded(&value, "+").replace("%40", "@"),
        ];
        if let [first @ .., last] = &words[..] {
            if !first.is_empty() && words.len() <= 4 {
                all.push(format!("{last}, {}", first.join(" ")));
            }
        }
        for one in all {
            let one: Vec<char> = one.chars().map(plain).collect();
            if !self.values.contains(&one) {
                self.values.push(one);
            }
        }
        let digits: Vec<char> = value.chars().filter(char::is_ascii_digit).collect();
        let phone = value
            .chars()
            .all(|c| c.is_ascii_digit() || " +()-./".contains(c));
        if phone && (7..=15).contains(&digits.len()) {
            // Without the 0, or the country's number, that can be before it.
            let from = digits.len() - digits.len().min(9);
            let end = digits[from..].to_vec();
            if !self.phones.contains(&end) {
                self.phones.push(end);
            }
        }
        // The longest first: a name that is in an address is not to cut that one in two.
        self.values.sort_by_key(|v| std::cmp::Reverse(v.len()));
        self.values.truncate(MOST);
        self.phones.truncate(MOST);
    }

    /// What was sent for this site is over with the booking.
    pub fn forget(&mut self) {
        *self = Self::default();
    }

    pub fn is_empty(&self) -> bool {
        self.values.is_empty()
    }

    pub fn mask(&self, text: &str) -> String {
        if self.is_empty() || text.is_empty() {
            return text.to_owned();
        }
        let real: Vec<char> = text.chars().filter(|c| !unseen(*c)).collect();
        let low: Vec<char> = real.iter().copied().map(plain).collect();
        let phones = self.phones_in(&low);
        let mut out = String::with_capacity(text.len());
        let mut at = 0;
        while at < low.len() {
            let phone = phones.iter().find(|(from, _)| *from == at).map(|p| p.1);
            let end = phone.or_else(|| {
                self.values.iter().find_map(|v| {
                    let end = matches(&low, at, v)?;
                    (v.len() > ALONE || (edge(&low, at) && edge(&low, end))).then_some(end)
                })
            });
            match end.or_else(|| self.begun(&low, at)) {
                Some(end) => {
                    out.push_str(TOLD);
                    at = end;
                }
                None => {
                    out.push(real[at]);
                    at += 1;
                }
            }
        }
        out
    }

    /// Does a value begin here that was cut off?
    fn begun(&self, low: &[char], at: usize) -> Option<usize> {
        let end = low[at..].iter().take(400).position(|c| *c == '…')? + at;
        (end - at >= BEGUN && self.values.iter().any(|v| v.starts_with(&low[at..end])))
            .then_some(end)
    }

    fn phones_in(&self, low: &[char]) -> Vec<(usize, usize)> {
        let mut out = Vec::new();
        if self.phones.is_empty() {
            return out;
        }
        let mut at = 0;
        while at < low.len() {
            if !low[at].is_ascii_digit() {
                at += 1;
                continue;
            }
            // Digits with little in between are one number.
            let mut digits = Vec::new();
            let mut last = at;
            while at < low.len() && at - last <= 3 {
                if low[at].is_ascii_digit() {
                    digits.push(at);
                    last = at;
                } else if !" ()-./".contains(low[at]) {
                    break;
                }
                at += 1;
            }
            for phone in &self.phones {
                let same = |w: &[usize]| w.iter().map(|i| &low[*i]).eq(phone.iter());
                let Some(k) = digits.windows(phone.len()).position(same) else {
                    continue;
                };
                // What is before it is the country's, when it is not much.
                let mut from = digits[if k <= 4 { 0 } else { k }];
                while from > 0 && "+(".contains(low[from - 1]) {
                    from -= 1;
                }
                out.push((from, digits[k + phone.len() - 1] + 1));
            }
        }
        out
    }
}

fn edge(low: &[char], at: usize) -> bool {
    let word = |i: Option<usize>| {
        i.and_then(|i| low.get(i))
            .is_some_and(|c| c.is_alphanumeric())
    };
    !(word(at.checked_sub(1)) && word(Some(at)))
}

/// Where `value` ends, if it begins at `at`.
fn matches(low: &[char], at: usize, value: &[char]) -> Option<usize> {
    let mut i = at;
    for v in value {
        if low.get(i) != Some(v) {
            return None;
        }
        i += 1;
        while *v == ' ' && low.get(i) == Some(&' ') {
            i += 1;
        }
    }
    Some(i)
}

impl Drop for Hidden {
    fn drop(&mut self) {
        for v in self.values.iter_mut().chain(&mut self.phones) {
            v.fill('\0');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hidden() -> Hidden {
        let mut h = Hidden::default();
        for v in [
            "Robin  Example",
            "robin.e@example.test",
            "0400 123 456",
            "Ann",
            "Jo",
        ] {
            h.add(v);
        }
        h
    }

    #[test]
    fn a_value_is_told_nowhere_however_the_page_writes_it() {
        let h = hidden();
        for (text, told) in [
            ("Name: Robin Example.", "Name: (your details)."),
            ("ROBIN\u{a0} EXAMPLE", "(your details)"),
            ("Ro\u{ad}bin Exa\u{200b}mple", "(your details)"),
            ("Example, Robin", "(your details)"),
            ("sent to Robin.E@Example.test!", "sent to (your details)!"),
            (
                "https://x.example/r?email=robin.e%40example.test&n=Robin+Example&m=Robin%20Example",
                "https://x.example/r?email=(your details)&n=(your details)&m=(your details)",
            ),
            ("call 0400 123 456 now", "call (your details) now"),
            ("0400123456", "(your details)"),
            ("+61 400 123 456", "(your details)"),
            ("+61 (0)400-123-456", "(your details)"),
            ("tel=%2B61400123456", "tel=%2b(your details)"),
            ("Hello Ann, hi", "Hello (your details), hi"),
            ("Dear Robin Exa…", "Dear (your details)…"),
            ("[4 field \"Email\": robin.e@…]", "[4 field \"Email\": (your details)…]"),
        ] {
            assert!(h.mask(text).eq_ignore_ascii_case(told), "{text}: {}", h.mask(text));
        }
    }

    #[test]
    fn what_only_looks_alike_stays() {
        let h = hidden();
        for text in [
            "Annual check, from $95",
            "Jo is not hidden",
            "Tuesday 6 January 2027, 3:30 pm",
            "Phone (02) 5550 0142",
            "Order 40012345",
            "Robin will see you",
            "Show more…",
        ] {
            assert_eq!(h.mask(text), text);
        }
        assert_eq!(Hidden::default().mask("Robin Example"), "Robin Example");
    }

    #[test]
    fn it_is_forgotten() {
        let mut h = hidden();
        h.forget();
        assert_eq!(h.mask("Robin Example"), "Robin Example");
        assert!(h.is_empty());
    }
}
