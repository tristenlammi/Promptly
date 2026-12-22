//! The words the fake agent says. All of it is fixed text: the same message always gets the
//! same answer.

/// Split `text` into pieces of about `size` characters, cutting after a space when it can.
pub(crate) fn chunks(text: &str, size: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut count = 0usize;
    for ch in text.chars() {
        cur.push(ch);
        count += 1;
        if (count >= size && ch.is_whitespace()) || count >= size + 24 {
            out.push(std::mem::take(&mut cur));
            count = 0;
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// What the agent "thinks" before it answers.
pub(crate) fn reasoning(message: &str) -> String {
    let gist: String = message.chars().take(60).collect();
    let dots = if message.chars().count() > 60 {
        "..."
    } else {
        ""
    };
    format!(
        "The person wrote \"{}{dots}\". I'll look at what is being asked, \
         decide on the smallest useful step, and then answer plainly.",
        gist.replace('\n', " ")
    )
}

/// The answer to a message that used none of the special words: markdown with a code block.
pub(crate) fn default_answer(message: &str) -> String {
    let gist: String = message.chars().take(80).collect();
    format!(
        "Thanks for the message: \"{}\".\n\n\
         I'm the **fake agent**, so I don't really do anything, but here is the kind of answer \
         you would see: some prose, a list, `inline code`, and a code block.\n\n\
         - First point\n- Second point\n- Third point\n\n\
         ```rust\nfn main() {{\n    println!(\"Hello from the fake agent\");\n}}\n```\n\n\
         Ask me with words like `write`, `edit`, `run`, `todos`, `plan`, `ask`, `approve` or \
         `subagent` to see what else I can do.\n",
        gist.replace('\n', " ")
    )
}

/// A very long answer: about `sections` sections of prose, a code block and a list each.
pub(crate) fn long_answer(sections: usize) -> String {
    const SENTENCES: [&str; 6] = [
        "The quick brown fox jumps over the lazy dog while the build runs in the background.",
        "Streaming text should never make the page jump, however long the answer becomes.",
        "A long list of lines is cheap to produce and expensive to draw all at once.",
        "Every section has a heading, a paragraph, a small block of code and a short list.",
        "Nothing here means anything; it only has to be long, steady and the same every time.",
        "If you can still scroll smoothly at the bottom, the timeline is doing its job.",
    ];
    let mut out = String::with_capacity(sections * 700);
    out.push_str("# A very long answer\n\n");
    for n in 1..=sections {
        out.push_str(&format!("## Section {n}\n\n"));
        for k in 0..3 {
            out.push_str(SENTENCES[(n + k) % SENTENCES.len()]);
            out.push(' ');
        }
        out.push_str("\n\n");
        out.push_str(&format!(
            "```rust\nfn section_{n}() -> usize {{\n    let base = {n};\n    base * 2 + {}\n}}\n```\n\n",
            n % 7
        ));
        for k in 0..3 {
            out.push_str(&format!("- Point {} of section {n}\n", k + 1));
        }
        out.push('\n');
    }
    out
}

/// What a slow answer is padded with, one line per step.
pub(crate) fn slow_answer(lines: usize) -> String {
    let mut out = String::from("Taking my time over this one.\n\n");
    for n in 1..=lines {
        out.push_str(&format!(
            "Step {n} of {lines} is done; carrying on with the next.\n\n"
        ));
    }
    out.push_str("All finished.\n");
    out
}

pub(crate) fn plural(n: u32, one: &str, many: &str) -> String {
    if n == 1 {
        format!("{n} {one}")
    } else {
        format!("{n} {many}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_put_the_text_back_together() {
        let text = "one two three four five six seven eight nine ten ".repeat(20);
        let parts = chunks(&text, 40);
        assert!(parts.len() > 5);
        assert_eq!(parts.concat(), text);
        let long_word = "x".repeat(300);
        assert_eq!(chunks(&long_word, 40).concat(), long_word);
        assert_eq!(
            chunks("é".repeat(100).as_str(), 7).concat(),
            "é".repeat(100)
        );
    }

    #[test]
    fn the_long_answer_is_long() {
        assert!(long_answer(400).len() > 150_000);
    }
}
