//! Turning a pty's bytes into text, and keeping the last part of it.

use std::collections::VecDeque;

/// How much of a terminal's output is kept for `terminal.attach`.
pub(crate) const SCROLLBACK_BYTES: usize = 256 * 1024;

/// Decodes UTF-8 that arrives in arbitrary pieces. A character cut in two by a read is held
/// back (at most three bytes) and finished by the next piece; bytes that are not UTF-8 at all
/// become U+FFFD so a broken program cannot stall the terminal.
#[derive(Default)]
pub(crate) struct Utf8Carry {
    tail: Vec<u8>,
}

impl Utf8Carry {
    pub fn push(&mut self, bytes: &[u8], out: &mut String) {
        let mut data = std::mem::take(&mut self.tail);
        data.extend_from_slice(bytes);
        let mut rest: &[u8] = &data;
        loop {
            match std::str::from_utf8(rest) {
                Ok(s) => {
                    out.push_str(s);
                    return;
                }
                Err(e) => {
                    let good = e.valid_up_to();
                    out.push_str(&String::from_utf8_lossy(&rest[..good]));
                    match e.error_len() {
                        Some(bad) => {
                            out.push('\u{FFFD}');
                            rest = &rest[good + bad..];
                        }
                        None => {
                            self.tail = rest[good..].to_vec();
                            return;
                        }
                    }
                }
            }
        }
    }

    /// The program ended in the middle of a character: write what is left as a replacement.
    pub fn finish(&mut self, out: &mut String) {
        if !self.tail.is_empty() {
            self.tail.clear();
            out.push('\u{FFFD}');
        }
    }
}

/// The last [`SCROLLBACK_BYTES`] of output, cut on a character boundary.
#[derive(Default)]
pub(crate) struct Scrollback {
    chunks: VecDeque<String>,
    bytes: usize,
}

impl Scrollback {
    pub fn push(&mut self, text: &str) {
        if text.is_empty() {
            return;
        }
        self.bytes += text.len();
        self.chunks.push_back(text.to_owned());
        while self.bytes > SCROLLBACK_BYTES {
            let over = self.bytes - SCROLLBACK_BYTES;
            let Some(front) = self.chunks.front_mut() else {
                break;
            };
            if front.len() <= over {
                self.bytes -= front.len();
                self.chunks.pop_front();
            } else {
                let mut cut = over;
                while !front.is_char_boundary(cut) {
                    cut += 1;
                }
                front.drain(..cut);
                self.bytes -= cut;
            }
        }
    }

    pub fn text(&self) -> String {
        let mut s = String::with_capacity(self.bytes);
        for c in &self.chunks {
            s.push_str(c);
        }
        s
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_character_split_across_reads_arrives_whole() {
        let euro = "€".as_bytes(); // three bytes
        let mut d = Utf8Carry::default();
        let mut out = String::new();
        d.push(&euro[..1], &mut out);
        assert_eq!(out, "");
        d.push(&euro[1..2], &mut out);
        assert_eq!(out, "");
        let mut more = euro[2..].to_vec();
        more.extend_from_slice(b"ok");
        d.push(&more, &mut out);
        assert_eq!(out, "€ok");
    }

    #[test]
    fn broken_bytes_become_a_replacement_and_do_not_stall() {
        let mut d = Utf8Carry::default();
        let mut out = String::new();
        d.push(&[b'a', 0xFF, b'b'], &mut out);
        assert_eq!(out, "a\u{FFFD}b");
        d.push(&[0xE2, 0x82], &mut out);
        d.finish(&mut out);
        assert!(out.ends_with('\u{FFFD}'));
    }

    #[test]
    fn scrollback_is_bounded_and_cut_on_a_character() {
        let mut s = Scrollback::default();
        let line = "é".repeat(1000); // 2000 bytes
        for _ in 0..400 {
            s.push(&line);
        }
        let text = s.text();
        assert!(text.len() <= SCROLLBACK_BYTES);
        assert!(text.len() > SCROLLBACK_BYTES - 4);
        assert!(text.chars().all(|c| c == 'é'));
        let mut odd = Scrollback::default();
        odd.push(&"x".repeat(SCROLLBACK_BYTES - 1));
        odd.push("€€");
        assert!(odd.text().len() <= SCROLLBACK_BYTES);
        assert!(odd.text().ends_with("€€"));
    }
}
