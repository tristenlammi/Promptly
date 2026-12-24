//! Reading what a turn should do from the words of the person's message.

use pp_protocol::timeline::InputPart;
use pp_protocol::Mode;

/// What the message asked for. Every flag is a word in the message (see the crate docs).
#[derive(Debug, Default, Clone)]
pub(crate) struct Directives {
    pub read: bool,
    pub search: bool,
    pub web: bool,
    pub tool: bool,
    pub mcp: bool,
    /// Really call the first tool the app gave the session.
    pub given_tool: bool,
    /// Tools of the app to really call, one after the other: `[[use:NAME {"json": "input"}]]`.
    pub uses: Vec<(String, serde_json::Value)>,
    pub todos: bool,
    pub subagent: bool,
    pub ask: bool,
    pub plan: bool,
    pub write: bool,
    pub edit: bool,
    pub run: bool,
    pub fail_command: bool,
    pub approve: bool,
    /// Ask for a yes and give it up a moment later, without waiting for it.
    pub withdraw: bool,
    pub error: bool,
    pub crash: bool,
    pub slow: bool,
    pub long: bool,
    pub limits: bool,
    /// How much of the week `limits` says is used.
    pub week: Option<f64>,
    /// A moment after the turn, go on without a message, as an agent does when something it
    /// left running ends.
    pub afterwards: bool,
    /// The message's own text.
    pub text: String,
    /// The first `backticked` text: the command to show for `run`.
    pub command: Option<String>,
    /// The first word that looks like a file name: the file for `write`, `edit`, `read`.
    pub path: Option<String>,
    /// The first "double quoted" text: what to show searching for.
    pub query: Option<String>,
    pub mentions: Vec<String>,
    pub images: usize,
    pub files: usize,
    /// The whole answer, when the message scripts it (see [`scripted`]).
    pub reply: Option<String>,
}

impl Directives {
    pub(crate) fn parse(parts: &[InputPart], mode: Mode) -> Directives {
        let mut text = String::new();
        // What the app itself tells the agent with a message (its notes start this way): it
        // is no order of the person's, so its words start nothing; a scripted answer may
        // still look in it.
        let mut notes = String::new();
        let mut mentions = Vec::new();
        let mut images = 0;
        let mut files = 0;
        for part in parts {
            match part {
                InputPart::Text { text: t }
                    if t.starts_with("[From the app, not the person.")
                        || t.starts_with("[Page in the browser") =>
                {
                    notes.push_str(t);
                    notes.push(' ');
                }
                InputPart::Text { text: t } => {
                    if !text.is_empty() {
                        text.push(' ');
                    }
                    text.push_str(t);
                }
                InputPart::Mention { path } => mentions.push(path.clone()),
                InputPart::Image { .. } => images += 1,
                InputPart::File { .. } => files += 1,
            }
        }
        let mut d = Directives {
            mentions,
            images,
            files,
            ..Directives::default()
        };
        // A helper's briefing tells it of the app's own tools: their names are no orders.
        let text = text.replace("the run tool", "");
        for word in text
            .split(|c: char| !(c.is_alphanumeric() || c == '-'))
            .filter(|w| !w.is_empty())
        {
            match word.to_lowercase().as_str() {
                "read" => d.read = true,
                "search" => d.search = true,
                "web" => d.web = true,
                "tool" => d.tool = true,
                "mcp" => d.mcp = true,
                "given-tool" => d.given_tool = true,
                "todos" => d.todos = true,
                "subagent" => d.subagent = true,
                "ask" => d.ask = true,
                "plan" => d.plan = true,
                "write" => d.write = true,
                "edit" => d.edit = true,
                "run" => d.run = true,
                "fail-command" => d.fail_command = true,
                "approve" => d.approve = true,
                "withdraw" => d.withdraw = true,
                "error" => d.error = true,
                "crash" => d.crash = true,
                "slow" => d.slow = true,
                "long" => d.long = true,
                "limits" => d.limits = true,
                "afterwards" => d.afterwards = true,
                w if w.starts_with("week-") => d.week = w[5..].parse().ok(),
                _ => {}
            }
        }
        if mode == Mode::Plan {
            d.plan = true;
        }
        // A scripted answer is all the turn does, whatever other words the message holds.
        if let Some(reply) = scripted(&format!("{notes}{text}")) {
            return Directives {
                reply: Some(reply),
                text,
                ..Directives::default()
            };
        }
        let uses = uses(&text);
        if !uses.is_empty() {
            return Directives {
                uses,
                text,
                ..Directives::default()
            };
        }
        d.command = between(&text, '`');
        d.query = between(&text, '"');
        d.path = text.split_whitespace().find_map(file_name);
        d.text = text;
        d
    }

    /// Does this message ask for anything that changes files or runs commands?
    pub(crate) fn changes_things(&self) -> bool {
        self.write || self.edit || self.run || self.fail_command
    }
}

/// The text between the first pair of `quote` characters, if it is not empty.
fn between(text: &str, quote: char) -> Option<String> {
    let start = text.find(quote)? + quote.len_utf8();
    let len = text[start..].find(quote)?;
    let found = text[start..start + len].trim();
    (!found.is_empty()).then(|| found.to_owned())
}

/// `word` if it looks like a file name or a relative path with an extension.
fn file_name(word: &str) -> Option<String> {
    let w = word
        .trim_start_matches(['"', '\'', '`', '(', '['])
        .trim_end_matches(['"', '\'', '`', ')', ']', ',', ';', ':', '!', '?', '.']);
    if w.is_empty() || w.contains("://") || w.starts_with('.') && !w.contains(['/', '\\']) {
        return None;
    }
    let name = w.rsplit(['/', '\\']).next()?;
    let (stem, ext) = name.rsplit_once('.')?;
    let ext_ok = !ext.is_empty()
        && ext.len() <= 8
        && ext.chars().all(|c| c.is_ascii_alphanumeric())
        && ext.chars().any(|c| c.is_ascii_alphabetic());
    let long_enough = ext.len() >= 2 || w.contains('/') || w.contains('\\');
    (!stem.is_empty() && ext_ok && long_enough).then(|| w.to_owned())
}

fn uses(text: &str) -> Vec<(String, serde_json::Value)> {
    text.split("[[use:")
        .skip(1)
        .filter_map(|t| {
            let call = t.split_once("]]")?.0.trim();
            let (name, input) = call.split_once(' ').unwrap_or((call, "{}"));
            Some((name.to_owned(), serde_json::from_str(input).ok()?))
        })
        .collect()
}

/// The answer a message scripts for itself: `[[if:NEEDLE=>REPLY]]` anywhere in it makes the
/// turn answer REPLY (with `\n` for a new line) and do nothing else, when the rest of the
/// message holds NEEDLE. The first such mark that holds wins. For tests in which the app
/// itself writes the message around a text the test supplies.
pub(crate) fn scripted(text: &str) -> Option<String> {
    let mut marks = Vec::new();
    let mut rest = String::new();
    let mut left = text;
    while let Some(at) = left.find("[[if:") {
        rest.push_str(&left[..at]);
        let after = &left[at + 5..];
        let Some(end) = after.find("]]") else {
            break;
        };
        if let Some((needle, reply)) = after[..end].split_once("=>") {
            marks.push((needle.to_owned(), reply.replace("\\n", "\n")));
        }
        left = &after[end + 2..];
    }
    rest.push_str(left);
    marks
        .into_iter()
        .find(|(needle, _)| !needle.is_empty() && rest.contains(needle.as_str()))
        .map(|(_, reply)| reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn parse(text: &str) -> Directives {
        Directives::parse(&[InputPart::Text { text: text.into() }], Mode::Build)
    }

    #[test]
    fn words_are_found_anywhere_in_any_case() {
        let d = parse("Please WRITE it, then run the tests (edit too)!");
        assert!(d.write && d.run && d.edit);
        assert!(!d.plan && !d.ask);
    }

    #[test]
    fn a_hyphenated_word_is_one_word() {
        let d = parse("fail-command please");
        assert!(d.fail_command);
        assert!(!d.run);
        assert!(!parse("a failed command").fail_command);
    }

    #[test]
    fn nothing_in_a_plain_message() {
        let d = parse("hello there, how are you?");
        assert!(!d.changes_things() && !d.plan && !d.ask && !d.slow && !d.read);
    }

    #[test]
    fn plan_mode_means_plan() {
        let d = Directives::parse(&[InputPart::Text { text: "hi".into() }], Mode::Plan);
        assert!(d.plan);
    }

    #[test]
    fn a_file_name_is_picked_out() {
        assert_eq!(
            parse("write notes.txt now").path.as_deref(),
            Some("notes.txt")
        );
        assert_eq!(
            parse("edit `src/main.rs`.").path.as_deref(),
            Some("src/main.rs")
        );
        assert_eq!(
            parse("write \"docs\\guide.md\"").path.as_deref(),
            Some("docs\\guide.md")
        );
        assert_eq!(parse("write it (e.g. for me) 3.5 times").path, None);
        assert_eq!(parse("see https://example.com/page.html").path, None);
        assert_eq!(parse("write Makefile").path, None);
        assert_eq!(parse("write ../up.txt").path.as_deref(), Some("../up.txt"));
        assert_eq!(
            parse("write ./here.txt").path.as_deref(),
            Some("./here.txt")
        );
        assert_eq!(
            parse("write .git/notes.txt").path.as_deref(),
            Some(".git/notes.txt")
        );
    }

    #[test]
    fn a_command_and_a_query_are_picked_out() {
        let d = parse("run `cargo test -p x` and search \"needle\"");
        assert_eq!(d.command.as_deref(), Some("cargo test -p x"));
        assert_eq!(d.query.as_deref(), Some("needle"));
    }

    #[test]
    fn mentions_and_images_are_counted() {
        let d = Directives::parse(
            &[
                InputPart::Mention {
                    path: "a/b.rs".into(),
                },
                InputPart::Image {
                    path: "p.png".into(),
                    mime: "image/png".into(),
                },
                InputPart::Text { text: "hi".into() },
            ],
            Mode::Build,
        );
        assert_eq!(d.mentions, vec!["a/b.rs".to_owned()]);
        assert_eq!(d.images, 1);
    }
}
