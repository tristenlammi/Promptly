//! Small helpers: ids, times, the words a thread's title and preview are made from.

use pp_protocol::timeline::InputPart;

/// Milliseconds since 1970 UTC.
pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// A new id: a UUID v7, so ids sort by when they were made.
pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// A secret for the socket: 244 random bits as hex.
pub fn random_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

/// What a new thread is called until its first message names it.
pub const DEFAULT_TITLE: &str = "New thread";

/// The text parts of a message, joined.
pub fn text_of(parts: &[InputPart]) -> String {
    parts
        .iter()
        .filter_map(|p| match p {
            InputPart::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// At most `max` characters of `text`, cut at a character boundary, with "…" when cut.
pub fn clip(text: &str, max: usize) -> String {
    let text = text.trim();
    if text.chars().count() <= max {
        return text.to_owned();
    }
    let mut out: String = text.chars().take(max).collect();
    out = out.trim_end().to_owned();
    out.push('…');
    out
}

/// A title from a first message: its first line that has words, about 60 characters at most.
pub fn title_from(parts: &[InputPart]) -> Option<String> {
    let text = text_of(parts);
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    Some(clip(line, 60))
}

/// The first words of something said, on one line, for the thread list.
pub fn preview_from(text: &str) -> Option<String> {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.is_empty() {
        None
    } else {
        Some(clip(&flat, 120))
    }
}

/// A file name that is safe on every system: letters, digits, `-`, `_` and `.` only, no
/// leading dot, at most 80 characters. Never empty.
pub fn safe_file_name(name: &str) -> String {
    // Only the last part, whichever slash it uses.
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let mut out: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .collect();
    while out.starts_with('.') {
        out.remove(0);
    }
    while out.ends_with('.') {
        out.pop();
    }
    if out.chars().count() > 80 {
        // Keep the extension.
        let ext = out
            .rsplit_once('.')
            .map(|(_, e)| e.chars().take(10).collect::<String>())
            .unwrap_or_default();
        let stem: String = out.chars().take(80 - ext.len() - 1).collect();
        out = if ext.is_empty() {
            stem
        } else {
            format!("{stem}.{ext}")
        };
    }
    if out.is_empty() {
        out = "file".into();
    }
    out
}

/// A time limit in words: "15 minutes", "1 minute", "30 seconds".
pub fn spoken_duration(d: std::time::Duration) -> String {
    let secs = d.as_secs();
    let (n, unit) = if secs >= 60 && secs.is_multiple_of(60) {
        (secs / 60, "minute")
    } else {
        (secs.max(1), "second")
    };
    if n == 1 {
        format!("1 {unit}")
    } else {
        format!("{n} {unit}s")
    }
}

/// A plain path for the person: without the `\\?\` that Windows puts on a resolved path.
pub fn plain_path(path: &std::path::Path) -> std::path::PathBuf {
    let text = path.to_string_lossy();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return std::path::PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = text.strip_prefix(r"\\?\") {
        return std::path::PathBuf::from(rest);
    }
    path.to_path_buf()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(t: &str) -> Vec<InputPart> {
        vec![InputPart::Text { text: t.into() }]
    }

    #[test]
    fn titles() {
        assert_eq!(
            title_from(&text("\n  Fix the login page  \nmore")).as_deref(),
            Some("Fix the login page")
        );
        let long = "a".repeat(100);
        let t = title_from(&text(&long)).unwrap();
        assert_eq!(t.chars().count(), 61);
        assert!(t.ends_with('…'));
        assert_eq!(title_from(&text("  \n ")), None);
        assert_eq!(
            preview_from("one\r\n two   three").as_deref(),
            Some("one two three")
        );
    }

    #[test]
    fn file_names() {
        assert_eq!(safe_file_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_file_name("C:\\x\\shot 1.png"), "shot_1.png");
        assert_eq!(safe_file_name("..."), "file");
        assert_eq!(safe_file_name(".env"), "env");
        assert_eq!(safe_file_name("con:x"), "con_x");
        let long = format!("{}.png", "x".repeat(200));
        let s = safe_file_name(&long);
        assert!(s.len() <= 80 && s.ends_with(".png"), "{s}");
    }

    #[test]
    fn durations_in_words() {
        use std::time::Duration;
        assert_eq!(spoken_duration(Duration::from_secs(900)), "15 minutes");
        assert_eq!(spoken_duration(Duration::from_secs(60)), "1 minute");
        assert_eq!(spoken_duration(Duration::from_secs(90)), "90 seconds");
        assert_eq!(spoken_duration(Duration::from_millis(300)), "1 second");
    }

    #[test]
    fn plain_paths() {
        assert_eq!(
            plain_path(std::path::Path::new(r"\\?\C:\Users\a")),
            std::path::PathBuf::from(r"C:\Users\a")
        );
        assert_eq!(
            plain_path(std::path::Path::new("/home/a")),
            std::path::PathBuf::from("/home/a")
        );
    }
}

/// Rules the person wrote, before they are kept: each must be able to be a rule, since they
/// are handed to the agent's program as they are.
pub fn check_rules(rules: &pp_protocol::PermissionRules) -> Result<(), pp_protocol::ApiError> {
    if rules.too_many() {
        return Err(pp_protocol::ApiError::invalid(format!(
            "That is too many rules: a list holds {} at most.",
            pp_protocol::MAX_RULES
        )));
    }
    if let Some(bad) = rules.first_bad() {
        let shown: String = bad.chars().take(60).collect();
        return Err(pp_protocol::ApiError::invalid(format!(
            "\"{shown}\" can't be a rule. A rule is a tool's name, with what it applies to in brackets after it if you like: Bash(npm run *), Edit, Read(./secrets/**)."
        )));
    }
    Ok(())
}

/// A team the person wrote, before it is kept: every helper sound, and run by an agent this
/// app knows.
pub fn check_team(
    engine: &crate::core::Engine,
    team: &[pp_protocol::api::team::Helper],
) -> Result<(), pp_protocol::ApiError> {
    if let Some(fault) = pp_protocol::api::team::team_fault(team) {
        return Err(pp_protocol::ApiError::invalid(fault));
    }
    for h in team {
        if engine.providers.get(&h.provider_id).is_none() {
            return Err(pp_protocol::ApiError::invalid(format!(
                "The helper \"{}\" is set to an agent this app does not know (\"{}\").",
                h.name, h.provider_id
            )));
        }
    }
    Ok(())
}
