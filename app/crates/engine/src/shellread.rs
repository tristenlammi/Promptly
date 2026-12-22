//! Reading a command line the way the shells do that may run it, to decide whether it may run
//! unasked.
//!
//! What is allowed in advance is decided from the text of a command, so the reading has to
//! see every command the shell will see. Shells differ: `\"` is a quote mark to bash and the
//! end of a string to PowerShell. The app is not told which one an agent's program uses, so a
//! line is read as each that it could be, and must be allowed in every reading. Whatever is
//! not sure to be understood (text run as a command, blocks, here-documents) is not read at
//! all: the person is asked.

/// How a line is read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shell {
    /// bash, sh, zsh.
    Posix,
    PowerShell,
    /// `cmd.exe`: only `"` quotes, and `&` and `|` end a command also inside `'…'`.
    Cmd,
}

/// Why a line could not be read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unread {
    /// It holds something whose effect cannot be read off it.
    Unsure,
    /// The shell would refuse the whole line, running nothing.
    Refused,
}

/// One word, as the program would be given it.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Word {
    pub text: String,
    /// Holds `$name` that the shell replaces: what it will be is not known.
    pub variable: bool,
    /// Holds an unquoted `*`, `?` or `[`.
    pub pattern: bool,
}

/// One command of a line: its words, and the files its output and input go to and come from.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Command {
    pub words: Vec<Word>,
    pub writes: Vec<Word>,
    pub reads: Vec<Word>,
}

#[derive(Clone, Copy, PartialEq)]
enum Next {
    Word,
    Writes,
    Reads,
}

struct Reader {
    out: Vec<Command>,
    now: Command,
    word: Option<Word>,
    next: Next,
}

impl Reader {
    fn push(&mut self, c: char) {
        self.word.get_or_insert_with(Word::default).text.push(c);
    }

    fn end_word(&mut self) {
        if let Some(w) = self.word.take() {
            match self.next {
                Next::Word => self.now.words.push(w),
                Next::Writes => self.now.writes.push(w),
                Next::Reads => self.now.reads.push(w),
            }
            self.next = Next::Word;
        }
    }

    fn end_command(&mut self) -> Result<(), Unread> {
        self.end_word();
        if self.next != Next::Word {
            return Err(Unread::Unsure); // `echo x >` and nothing after it.
        }
        let done = std::mem::take(&mut self.now);
        if done != Command::default() {
            self.out.push(done);
        }
        Ok(())
    }

    /// A redirection begins: what stands right before it may be the stream's number (`2>`).
    fn redirect(&mut self, to: Next) -> Result<(), Unread> {
        if self
            .word
            .as_ref()
            .is_some_and(|w| w.text.chars().all(|c| c.is_ascii_digit()) || w.text == "*")
        {
            self.word = None;
        }
        self.end_word();
        if self.next != Next::Word {
            return Err(Unread::Unsure);
        }
        self.next = to;
        Ok(())
    }
}

/// The commands of a line, as `shell` reads it.
pub fn read(line: &str, shell: Shell) -> Result<Vec<Command>, Unread> {
    use Unread::{Refused, Unsure};
    let power = shell == Shell::PowerShell;
    let posix = shell == Shell::Posix;
    let chars: Vec<char> = line
        .chars()
        .map(|c| match c {
            // PowerShell takes typographic quotes for quotes.
            '\u{2018}'..='\u{201b}' if power => '\'',
            '\u{201c}'..='\u{201e}' if power => '"',
            c => c,
        })
        .collect();
    let mut r = Reader {
        out: Vec::new(),
        now: Command::default(),
        word: None,
        next: Next::Word,
    };
    let at = |i: usize| chars.get(i).copied();
    let mut i = 0;
    while let Some(c) = at(i) {
        let next = at(i + 1);
        match c {
            '\\' if posix => match next {
                None => return Err(Unsure),
                Some('\n') => i += 1, // The line goes on.
                Some(n) => {
                    r.push(n);
                    i += 1;
                }
            },
            '`' if shell != Shell::Cmd => return Err(Unsure),
            '^' if shell == Shell::Cmd => return Err(Unsure),
            '\'' if shell != Shell::Cmd => {
                r.word.get_or_insert_with(Word::default);
                i += 1;
                loop {
                    match at(i) {
                        None => return Err(if power { Refused } else { Unsure }),
                        Some('\'') => break,
                        Some(c) => r.push(c),
                    }
                    i += 1;
                }
            }
            '"' => {
                r.word.get_or_insert_with(Word::default);
                i += 1;
                loop {
                    let n = at(i + 1);
                    match at(i) {
                        // cmd takes the rest of the line for the string.
                        None if shell == Shell::Cmd => break,
                        None => return Err(if power { Refused } else { Unsure }),
                        Some('"') => break,
                        Some('`') if shell != Shell::Cmd => return Err(Unsure),
                        Some('$') if shell != Shell::Cmd => {
                            if matches!(n, Some('(' | '{')) {
                                return Err(Unsure);
                            }
                            variable(&mut r, n);
                        }
                        Some('\\') if posix && matches!(n, Some('$' | '`' | '"' | '\\')) => {
                            r.push(n.unwrap_or('\\'));
                            i += 1;
                        }
                        Some('\n') if shell == Shell::Cmd => return Err(Unsure),
                        Some(c) => r.push(c),
                    }
                    i += 1;
                }
            }
            '$' if shell != Shell::Cmd => {
                // Text run as a command, `${…}` that can do as much, and bash's `$'…'`,
                // which has escapes of its own.
                if matches!(next, Some('(' | '{' | '\'')) {
                    return Err(Unsure);
                }
                variable(&mut r, next);
            }
            // Groups, functions, expressions, `<(…)`. To cmd these only mean something where
            // a command begins, and no program is named like that.
            '(' | ')' if shell != Shell::Cmd => return Err(Unsure),
            // Blocks and lists of words. `HEAD@{1}` in bash is neither.
            '{' if posix && i > 0 && at(i - 1) == Some('@') => r.push(c),
            '{' if shell != Shell::Cmd => return Err(Unsure),
            '@' if power && matches!(next, Some('\'' | '"' | '{')) => return Err(Unsure),
            '#' if shell != Shell::Cmd && r.word.is_none() => {
                while at(i + 1).is_some_and(|c| c != '\n') {
                    i += 1;
                }
            }
            '\n' => r.end_command()?,
            ';' if shell != Shell::Cmd => r.end_command()?,
            '<' => {
                if matches!(next, Some('<' | '(' | '>' | '#' | '&')) {
                    return Err(Unsure);
                }
                r.redirect(Next::Reads)?;
            }
            '&' if next == Some('>') => {
                r.end_word();
                i += 1;
                if at(i + 1) == Some('>') {
                    i += 1;
                }
                r.redirect(Next::Writes)?;
            }
            '>' => {
                if next == Some('(') {
                    return Err(Unsure);
                }
                r.redirect(Next::Writes)?;
                if matches!(next, Some('>' | '|')) {
                    i += 1;
                }
                if at(i + 1) == Some('&') {
                    i += 1;
                    // `2>&1`, `>&-`: to another stream, or closed. No file.
                    let mut any = false;
                    while at(i + 1).is_some_and(|c| c.is_ascii_digit() || c == '-') {
                        i += 1;
                        any = true;
                    }
                    if any {
                        r.next = Next::Word;
                        if at(i + 1).is_some_and(|c| !c.is_whitespace() && !";|&)".contains(c)) {
                            return Err(Unsure);
                        }
                    }
                }
            }
            '&' | '|' => {
                r.end_command()?;
                if next == Some(c) {
                    i += 1;
                }
            }
            c if c.is_whitespace() => r.end_word(),
            c => {
                r.push(c);
                if matches!(c, '*' | '?' | '[') {
                    if let Some(w) = &mut r.word {
                        w.pattern = true;
                    }
                }
            }
        }
        i += 1;
    }
    r.end_command()?;
    Ok(r.out)
}

fn variable(r: &mut Reader, next: Option<char>) {
    r.push('$');
    // `$?` is how the last command went.
    if next.is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '@' | '*')) {
        if let Some(w) = &mut r.word {
            w.variable = true;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn words(line: &str, shell: Shell) -> Vec<Vec<String>> {
        read(line, shell)
            .unwrap()
            .into_iter()
            .map(|c| c.words.into_iter().map(|w| w.text).collect())
            .collect()
    }

    #[test]
    fn a_backslash_is_an_escape_to_bash_and_nothing_to_powershell() {
        let line = r#"echo \" ; rm x ; echo \""#;
        assert_eq!(words(line, Shell::Posix).len(), 3);
        assert_eq!(
            words(line, Shell::PowerShell),
            [vec!["echo", "\\ ; rm x ; echo \\"]]
        );
        let line = r#"echo "a\" ; rm x ; echo \"b""#;
        assert_eq!(words(line, Shell::Posix).len(), 1);
        assert_eq!(words(line, Shell::PowerShell)[1], ["rm", "x"]);
    }

    #[test]
    fn files_written_and_read_are_told_from_streams() {
        let c = read(
            "a 2>&1 >> out.txt < in.txt 2>/dev/null | b &> all.log",
            Shell::Posix,
        )
        .unwrap();
        let texts = |w: &[Word]| w.iter().map(|w| w.text.clone()).collect::<Vec<_>>();
        assert_eq!(texts(&c[0].words), ["a"]);
        assert_eq!(texts(&c[0].writes), ["out.txt", "/dev/null"]);
        assert_eq!(texts(&c[0].reads), ["in.txt"]);
        assert_eq!(texts(&c[1].writes), ["all.log"]);
        assert_eq!(read("echo x >", Shell::Posix), Err(Unread::Unsure));
    }

    #[test]
    fn what_hides_a_command_is_not_read() {
        for line in [
            "echo $(rm x)",
            "echo \"`rm x`\"",
            "echo ${x@P}",
            "echo $'\\'' ; rm x #'",
            "cat <<E\n\"\nE\nrm x\n\"",
            "(rm x)",
            "cat {a,b}",
        ] {
            assert_eq!(read(line, Shell::Posix), Err(Unread::Unsure), "{line}");
        }
        for line in [
            "echo (rm x)",
            "ls | select { rm $_ }",
            "echo @'\n'@",
            "echo a`;rm x",
        ] {
            assert_eq!(read(line, Shell::PowerShell), Err(Unread::Unsure), "{line}");
        }
    }

    #[test]
    fn a_comment_ends_with_its_line() {
        assert_eq!(
            words("echo a # it's fine\nrm x #'", Shell::Posix),
            [vec!["echo", "a"], vec!["rm", "x"]]
        );
        assert_eq!(words("echo a#b", Shell::Posix), [["echo", "a#b"]]);
    }

    #[test]
    fn powershell_takes_typographic_quotes_for_quotes() {
        let line = "echo \"a\u{201d} ; rm x ; echo \u{201c}b\"";
        assert_eq!(words(line, Shell::PowerShell)[1], ["rm", "x"]);
        assert_eq!(words(line, Shell::Posix).len(), 1);
    }

    #[test]
    fn cmd_splits_inside_single_quotes() {
        assert_eq!(words("echo 'a & del x'", Shell::Cmd)[1][0], "del");
    }
}
