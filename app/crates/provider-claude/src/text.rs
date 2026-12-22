//! Keeping text bounded, and paths in the workspace's words.

/// The most text kept for one item's text or output: 1 MB. What comes after is dropped and a
/// note says so.
pub const ITEM_TEXT_LIMIT: usize = 1024 * 1024;

/// The note put at the end of text that was cut.
pub const CUT_NOTE: &str = "\n\n[The rest was cut: it is over 1 MB.]";

/// `text`, cut to at most `max` bytes (at a character boundary) with [`CUT_NOTE`] when it was
/// longer.
pub fn capped(text: &str, max: usize) -> String {
    if text.len() <= max {
        return text.to_owned();
    }
    let mut end = max;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let mut out = String::with_capacity(end + CUT_NOTE.len());
    out.push_str(&text[..end]);
    out.push_str(CUT_NOTE);
    out
}

/// `text` cut to `max` characters with an ellipsis, for one-line summaries.
pub fn short(text: &str, max: usize) -> String {
    let mut out: String = text.chars().take(max).collect();
    if text.chars().nth(max).is_some() {
        out.push('…');
    }
    out
}

/// Text that grows by deltas up to a limit. Each push says what may still be sent on.
#[derive(Debug, Default, Clone)]
pub struct Growing {
    text: String,
    cut: bool,
    limit: usize,
}

impl Growing {
    pub fn new() -> Self {
        Growing {
            text: String::new(),
            cut: false,
            limit: ITEM_TEXT_LIMIT,
        }
    }

    #[cfg(test)]
    pub fn with_limit(limit: usize) -> Self {
        Growing {
            limit,
            ..Growing::new()
        }
    }

    /// Add `more`; returns what to send as a delta (possibly the cut note), or `None` when
    /// nothing more is kept.
    pub fn push(&mut self, more: &str) -> Option<String> {
        if self.cut || more.is_empty() {
            return None;
        }
        let room = self.limit.saturating_sub(self.text.len());
        if more.len() <= room {
            self.text.push_str(more);
            return Some(more.to_owned());
        }
        let mut end = room;
        while !more.is_char_boundary(end) {
            end -= 1;
        }
        let mut sent = more[..end].to_owned();
        sent.push_str(CUT_NOTE);
        self.text.push_str(&sent);
        self.cut = true;
        Some(sent)
    }

    pub fn as_str(&self) -> &str {
        &self.text
    }

    pub fn is_empty(&self) -> bool {
        self.text.is_empty()
    }
}

/// A path as the workspace calls it: relative with forward slashes when it is inside `cwd`,
/// otherwise as given (with forward slashes). Drive-letter paths compare without regard to
/// case, as Windows does.
pub fn workspace_path(cwd: &str, path: &str) -> String {
    let p = path.replace('\\', "/");
    let base = cwd.replace('\\', "/");
    let base = base.trim_end_matches('/');
    if base.is_empty() {
        return p;
    }
    let windows_like = base.as_bytes().get(1) == Some(&b':');
    let starts = if windows_like {
        p.len() > base.len() && p[..base.len()].eq_ignore_ascii_case(base)
    } else {
        p.len() > base.len() && p.starts_with(base)
    };
    if starts && p.as_bytes()[base.len()] == b'/' && p.is_char_boundary(base.len()) {
        let rest = &p[base.len() + 1..];
        if !rest.is_empty() {
            return rest.to_owned();
        }
    }
    p
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capped_text_ends_with_the_note() {
        assert_eq!(capped("short", 10), "short");
        let c = capped("ééééé", 3);
        assert!(c.starts_with('é'));
        assert!(c.ends_with(CUT_NOTE));
    }

    #[test]
    fn growing_text_stops_at_the_limit_once() {
        let mut g = Growing::with_limit(5);
        assert_eq!(g.push("abc").as_deref(), Some("abc"));
        let last = g.push("defgh").unwrap();
        assert!(last.starts_with("de") && last.ends_with(CUT_NOTE));
        assert_eq!(g.push("more"), None);
    }

    #[test]
    fn paths_inside_the_workspace_become_relative() {
        assert_eq!(
            workspace_path(r"C:\work\project", r"c:\Work\project\src\a.rs"),
            "src/a.rs"
        );
        assert_eq!(
            workspace_path("/home/p/proj", "/home/p/proj/a/b.txt"),
            "a/b.txt"
        );
        assert_eq!(
            workspace_path("/home/p/proj", "/home/p/project2/x"),
            "/home/p/project2/x"
        );
        assert_eq!(
            workspace_path("/home/p/proj", "/home/p/proj"),
            "/home/p/proj"
        );
        assert_eq!(workspace_path("/home/p/proj", "rel/x.txt"), "rel/x.txt");
        assert_eq!(
            workspace_path(r"C:\work\project", r"D:\other\x.txt"),
            "D:/other/x.txt"
        );
    }
}
