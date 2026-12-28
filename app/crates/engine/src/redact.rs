//! Makes the text of an error fit to be written to the log.
//!
//! The log is there to find out what went wrong, so it says what an error said. That text can
//! come from an agent's program or a command, which may have put a key or a token in it: what
//! looks like one is hidden, and the text is cut short. This is a net under the rule that no
//! secret is logged, not a licence to log content: prompts, answers and files never are.

const HIDDEN: &str = "[hidden]";

/// How keys and tokens of the services developers use begin.
const PREFIXES: &[&str] = &[
    "sk-",
    "sk_",
    "pk_",
    "rk_",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "ghr_",
    "github_pat_",
    "glpat-",
    "xox",
    "AIza",
    "ya29.",
    "AKIA",
    "ASIA",
    "eyJ",
    "npm_",
    "hf_",
];

/// Words after which (`name=…`, `name: …`) a value is not shown.
const NAMES: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "apikey",
    "api_key",
    "api-key",
    "authorization",
    "cookie",
    "credential",
    "bearer",
    "access_key",
    "private_key",
];

pub(crate) fn names_a_secret(word: &str) -> bool {
    let lower = word.to_ascii_lowercase();
    NAMES.iter().any(|n| lower.contains(n))
}

/// Long, with letters and digits and nothing of a path or a sentence in it. An id of the
/// app's own (a UUID) has dashes, so its pieces are short.
fn looks_random(run: &str) -> bool {
    run.len() >= 32
        && run.bytes().any(|b| b.is_ascii_digit())
        && run.bytes().any(|b| b.is_ascii_alphabetic())
}

/// `text` on one line, at most `max` characters, with what looks like a secret hidden.
pub fn for_log(text: &str, max: usize) -> String {
    let mut out: Vec<String> = Vec::new();
    // The next word is the value of a name just read ("password: x", "Authorization: Bearer x").
    let mut value = false;
    for word in text.split(|c: char| c.is_whitespace() || c.is_control()) {
        if word.is_empty() {
            continue;
        }
        let bare = word.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if std::mem::take(&mut value) {
            if names_a_secret(bare) {
                value = true;
                out.push(word.to_owned());
            } else if matches!(
                bare,
                "" | "is" | "was" | "has" | "for" | "and" | "or" | "expired"
            ) {
                out.push(word.to_owned());
            } else {
                out.push(HIDDEN.to_owned());
            }
            continue;
        }
        out.push(clean(word));
        if names_a_secret(bare)
            && (word.ends_with([':', '=']) || bare.eq_ignore_ascii_case("bearer"))
        {
            value = true;
        }
    }
    let line = out.join(" ");
    if line.chars().count() <= max {
        return line;
    }
    let mut cut: String = line.chars().take(max.saturating_sub(1)).collect();
    cut.push('…');
    cut
}

/// One word, with the parts of it that look like a secret hidden.
fn clean(word: &str) -> String {
    let mut out = String::new();
    // A word can hold several: `https://host/x?token=abc&n=1`, `{"api_key":"abc"}`.
    let mut rest = word;
    let mut after_name = false;
    while !rest.is_empty() {
        let end = rest
            .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '+')))
            .unwrap_or(rest.len());
        let (run, tail) = rest.split_at(end);
        let secret = after_name
            || PREFIXES
                .iter()
                .any(|p| run.len() >= p.len() + 12 && run.starts_with(p))
            || run.split(['-', '.']).any(looks_random);
        if !run.is_empty() {
            out.push_str(if secret { HIDDEN } else { run });
            after_name = false;
        }
        let marks = tail
            .find(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '+'))
            .unwrap_or(tail.len());
        let (mark, next) = tail.split_at(marks);
        if !run.is_empty() && names_a_secret(run) && mark.contains(['=', ':']) {
            after_name = true;
        }
        out.push_str(mark);
        rest = next;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordinary_errors_are_left_as_they_are() {
        for text in [
            "The agent stopped: exit code 1",
            r"C:\Projects\my app\src\main.rs:12:5 cannot find value `x`",
            "thread 01a273a5-0503-7237-aa16-f20d6bfa10d9: You have used all your tokens. Resets 3pm.",
            "https://example.com/docs?page=2 answered 404",
        ] {
            assert_eq!(for_log(text, 500), text);
        }
    }

    #[test]
    fn keys_and_tokens_are_hidden() {
        for (text, secret) in [
            ("bad key sk-ant-REDACTED", "abc123def456"),
            ("ws://127.0.0.1:1/ws?token=abc123&x=1", "abc123"),
            ("Authorization: Bearer abcdefg", "abcdefg"),
            (r#"{"api_key":"hello","n":1}"#, "hello"),
            ("password: hunter2 refused", "hunter2"),
            ("MY_SECRET=short", "short"),
            (
                "got 0123456789abcdef0123456789abcdef back",
                "0123456789abcdef",
            ),
        ] {
            let out = for_log(text, 500);
            assert!(!out.contains(secret), "{out}");
            assert!(out.contains(HIDDEN), "{out}");
        }
    }

    #[test]
    fn it_is_one_short_line() {
        assert_eq!(for_log("a\n\n b\tc\u{1b}", 100), "a b c");
        assert_eq!(for_log("abcdef ghi", 5), "abcd…");
    }
}
