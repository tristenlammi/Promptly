//! What the shell accepts from the page, checked before it is used: notification text, links
//! to open in the browser, thread ids, badge counts. All pure.

use url::Url;

/// A notification's title is cut to this many characters.
pub const TITLE_MAX: usize = 80;
/// A notification's body is cut to this many characters.
pub const BODY_MAX: usize = 300;
/// The longest link handed to the system browser.
pub const URL_MAX: usize = 2048;
/// The longest thread id passed back to the page.
pub const THREAD_ID_MAX: usize = 128;
/// The largest unread count shown.
pub const BADGE_MAX: u32 = 9999;

/// `text` as one tidy line of at most `max` characters: control characters (new lines
/// included) become spaces, runs of spaces become one, and text that is too long ends in "…"
/// (which counts towards `max`).
pub fn clamp_text(text: &str, max: usize) -> String {
    let mut tidy = String::with_capacity(text.len().min(max * 4));
    let mut last_space = true;
    for c in text.chars() {
        let c = if c.is_control() || c.is_whitespace() {
            ' '
        } else {
            c
        };
        if c == ' ' {
            if last_space {
                continue;
            }
            last_space = true;
        } else {
            last_space = false;
        }
        tidy.push(c);
    }
    let tidy = tidy.trim_end();
    if tidy.chars().count() <= max {
        return tidy.to_owned();
    }
    if max == 0 {
        return String::new();
    }
    let mut cut: String = tidy.chars().take(max - 1).collect();
    cut.truncate(cut.trim_end().len());
    cut.push('…');
    cut
}

/// A link the page may open in the system browser: `http` or `https` with a host, no user
/// name or password in it, and not absurdly long. Anything else is refused.
pub fn external_url(text: &str) -> Option<Url> {
    if text.len() > URL_MAX {
        return None;
    }
    let url = Url::parse(text.trim()).ok()?;
    if !is_web(&url) {
        return None;
    }
    Some(url)
}

/// `http`/`https` with a host and no credentials.
pub fn is_web(url: &Url) -> bool {
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some_and(|h| !h.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
}

/// A thread id the page gave with a notification, to be handed back when it is clicked.
/// Letters, digits, `-` and `_` only (the engine's ids are UUIDs), so it is plain data
/// wherever it goes.
pub fn thread_id(id: Option<&str>) -> Option<String> {
    let id = id?.trim();
    let ok = !id.is_empty()
        && id.len() <= THREAD_ID_MAX
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_');
    ok.then(|| id.to_owned())
}

/// The unread count to show: negative is none, too many is [`BADGE_MAX`].
pub fn badge(count: i64) -> u32 {
    count.clamp(0, BADGE_MAX as i64) as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_cut_to_the_limit_with_an_ellipsis() {
        assert_eq!(clamp_text("Done", TITLE_MAX), "Done");
        let long = "a".repeat(200);
        let cut = clamp_text(&long, TITLE_MAX);
        assert_eq!(cut.chars().count(), TITLE_MAX);
        assert!(cut.ends_with('…'));
        assert_eq!(
            clamp_text(&"b".repeat(BODY_MAX), BODY_MAX),
            "b".repeat(BODY_MAX)
        );
        assert_eq!(
            clamp_text(&"b".repeat(BODY_MAX + 1), BODY_MAX)
                .chars()
                .count(),
            BODY_MAX
        );
        assert_eq!(clamp_text("abc", 0), "");
    }

    #[test]
    fn text_counts_characters_not_bytes() {
        let emoji = "é".repeat(100);
        let cut = clamp_text(&emoji, 10);
        assert_eq!(cut.chars().count(), 10);
        assert_eq!(cut, format!("{}…", "é".repeat(9)));
    }

    #[test]
    fn text_is_one_tidy_line() {
        assert_eq!(clamp_text("  two\r\nlines\t\there  ", 80), "two lines here");
        assert_eq!(clamp_text("a\u{0}b\u{1b}[31mc", 80), "a b [31mc");
        assert_eq!(clamp_text("word    word", 6), "word…");
        assert_eq!(clamp_text("\n\n", 80), "");
    }

    #[test]
    fn only_plain_web_links_open() {
        for ok in [
            "https://example.com",
            "http://example.com/a?b=c#d",
            "https://localhost:3000/",
            "  https://example.com/x  ",
        ] {
            assert!(external_url(ok).is_some(), "{ok} refused");
        }
        for bad in [
            "",
            "example.com",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "ms-settings:privacy",
            "data:text/html,hi",
            "ftp://example.com",
            "https://user:pw@example.com",
            "https://user@example.com",
            "http://",
            "tauri://localhost",
            "\\\\server\\share",
        ] {
            assert!(external_url(bad).is_none(), "{bad} let through");
        }
        assert!(external_url(&format!("https://e.com/{}", "a".repeat(URL_MAX))).is_none());
    }

    #[test]
    fn thread_ids_are_plain() {
        assert_eq!(
            thread_id(Some("0193b0c2-7f4e-7a1b-9c3d-1e2f3a4b5c6d")).as_deref(),
            Some("0193b0c2-7f4e-7a1b-9c3d-1e2f3a4b5c6d")
        );
        assert_eq!(thread_id(Some(" t_1 ")).as_deref(), Some("t_1"));
        assert_eq!(thread_id(None), None);
        assert_eq!(thread_id(Some("")), None);
        assert_eq!(thread_id(Some("a'b")), None);
        assert_eq!(thread_id(Some("</script>")), None);
        assert_eq!(thread_id(Some(&"a".repeat(THREAD_ID_MAX + 1))), None);
    }

    #[test]
    fn badge_is_clamped() {
        assert_eq!(badge(-3), 0);
        assert_eq!(badge(0), 0);
        assert_eq!(badge(12), 12);
        assert_eq!(badge(1_000_000), BADGE_MAX);
    }
}
