//! The bookmarks file every browser can write and read ("Netscape bookmarks").

use super::read::{Found, Node, DEEPEST};

/// Old ones are not always UTF-8.
pub fn decode(bytes: &[u8]) -> String {
    let wide = |big: bool| {
        let units: Vec<u16> = (bytes[2..].chunks_exact(2))
            .map(|c| match big {
                true => u16::from_be_bytes([c[0], c[1]]),
                false => u16::from_le_bytes([c[0], c[1]]),
            })
            .collect();
        String::from_utf16_lossy(&units)
    };
    match bytes {
        [0xFF, 0xFE, ..] => wide(false),
        [0xFE, 0xFF, ..] => wide(true),
        _ => match std::str::from_utf8(bytes) {
            Ok(s) => s.trim_start_matches('\u{feff}').to_owned(),
            // Western letters, one byte each.
            Err(_) => bytes.iter().map(|b| char::from(*b)).collect(),
        },
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Place {
    Bar,
    Other,
    Menu,
    Mobile,
}

struct Open {
    node: Node,
    /// It is one of the browser's own places and not a folder.
    place: Option<Place>,
}

pub fn parse(text: &str) -> Result<Found, String> {
    let mut found = Found::default();
    let mut open: Vec<Open> = Vec::new();
    // A folder's name, which waits for its list.
    let mut named: Option<Open> = None;
    // One entry for every list: did it open a folder?
    let mut lists: Vec<bool> = Vec::new();
    let mut seen = false;
    let mut at = 0;
    while let Some(start) = text[at..].find('<').map(|i| at + i) {
        if text[start..].starts_with("<!--") {
            at = text[start..]
                .find("-->")
                .map_or(text.len(), |i| start + i + 3);
            continue;
        }
        let Some(end) = tag_end(text, start) else {
            break;
        };
        let tag = &text[start + 1..end];
        at = end + 1;
        let name: String = (tag.chars())
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '/')
            .collect::<String>()
            .to_ascii_lowercase();
        match name.as_str() {
            "h3" => {
                let title = until(text, &mut at, "</h3");
                let place = if attr(tag, "personal_toolbar_folder").is_some() {
                    Some(Place::Bar)
                } else if attr(tag, "unfiled_bookmarks_folder").is_some() {
                    Some(Place::Other)
                } else if open.is_empty() {
                    // As Promptly's own file names them.
                    match title.as_str() {
                        "Bookmarks bar" => Some(Place::Bar),
                        "Other bookmarks" => Some(Place::Other),
                        "Bookmarks menu" => Some(Place::Menu),
                        "Mobile bookmarks" => Some(Place::Mobile),
                        _ => None,
                    }
                } else {
                    None
                };
                // The one before it had no list: an empty folder.
                if let Some(empty) = named.take() {
                    put(&mut found, &mut open, empty);
                }
                named = Some(Open {
                    node: Node {
                        title,
                        ..Node::default()
                    },
                    place,
                });
                seen = true;
            }
            "a" => {
                let title = until(text, &mut at, "</a");
                if let Some(url) = attr(tag, "href") {
                    seen = true;
                    let node = Node {
                        title,
                        url: Some(url),
                        kids: Vec::new(),
                    };
                    put(&mut found, &mut open, Open { node, place: None });
                }
            }
            "dl" => {
                let folder = named.take().filter(|_| open.len() < DEEPEST);
                lists.push(folder.is_some());
                open.extend(folder);
            }
            "/dl" => {
                if let Some(empty) = named.take() {
                    put(&mut found, &mut open, empty);
                }
                if lists.pop() == Some(true) {
                    if let Some(done) = open.pop() {
                        put(&mut found, &mut open, done);
                    }
                }
            }
            _ => {}
        }
    }
    // A file that was cut off.
    open.extend(named);
    while let Some(done) = open.pop() {
        put(&mut found, &mut open, done);
    }
    let is_one = text.get(..text.len().min(400)).unwrap_or(text);
    if !seen && !is_one.to_ascii_uppercase().contains("NETSCAPE-BOOKMARK") {
        return Err("That is not a bookmarks file.".into());
    }
    Ok(found)
}

fn put(found: &mut Found, open: &mut [Open], it: Open) {
    if let Some(place) = it.place {
        let into = match place {
            Place::Bar => &mut found.bar,
            Place::Other => &mut found.other,
            Place::Menu => &mut found.menu,
            Place::Mobile => &mut found.mobile,
        };
        into.extend(it.node.kids);
        return;
    }
    match open.last_mut() {
        Some(folder) => folder.node.kids.push(it.node),
        None => found.other.push(it.node),
    }
}

/// Where the tag ends that starts here: a `>` in quotes is part of an address.
fn tag_end(text: &str, start: usize) -> Option<usize> {
    let mut quote = None;
    for (i, b) in text.as_bytes()[start..].iter().enumerate() {
        match (quote, *b) {
            (Some(q), b) if b == q => quote = None,
            (None, b'"') => quote = Some(b'"'),
            (None, b'>') => return Some(start + i),
            _ => {}
        }
    }
    None
}

/// The text up to the tag that ends it, as it reads.
fn until(text: &str, at: &mut usize, end: &str) -> String {
    let rest = &text[*at..];
    let bytes = rest.as_bytes();
    // One that never ends is no title.
    let to = (0..bytes.len().min(64 * 1024))
        .find(|i| {
            bytes[*i] == b'<'
                && bytes.len() - i >= end.len()
                && bytes[*i..i + end.len()].eq_ignore_ascii_case(end.as_bytes())
        })
        .unwrap_or(0);
    *at += to;
    // Some put the name in bold.
    let mut plain = String::new();
    let mut inside = false;
    for c in rest[..to].chars() {
        match c {
            '<' => inside = true,
            '>' if inside => inside = false,
            c if !inside => plain.push(c),
            _ => {}
        }
    }
    entities(plain.trim())
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag.split_once(char::is_whitespace)?.1;
    loop {
        rest = rest.trim_start();
        let (key, after) = rest.split_once('=')?;
        // One without a value may come before it.
        let key = key.split_whitespace().last().unwrap_or("");
        let after = after.trim_start();
        let (value, next) = match after.strip_prefix('"') {
            Some(quoted) => quoted.split_once('"')?,
            None => after.split_once(char::is_whitespace).unwrap_or((after, "")),
        };
        if key.eq_ignore_ascii_case(name) {
            return Some(entities(value.trim()));
        }
        rest = next;
    }
}

fn entities(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let end = rest.bytes().take(12).position(|b| b == b';');
        let c = end.and_then(|e| match &rest[1..e] {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            "nbsp" => Some(' '),
            n => {
                let n = n.strip_prefix('#')?;
                let code = match n.strip_prefix(['x', 'X']) {
                    Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                    None => n.parse().ok()?,
                };
                char::from_u32(code)
            }
        });
        match (c, end) {
            (Some(c), Some(end)) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lines(list: &[Node], indent: &str) -> String {
        (list.iter())
            .map(|n| match &n.url {
                Some(u) => format!("{indent}{} {u}\n", n.title),
                None => format!(
                    "{indent}{}/\n{}",
                    n.title,
                    lines(&n.kids, &format!("{indent} "))
                ),
            })
            .collect()
    }

    #[test]
    fn a_file_of_chrome_s() {
        let f = parse(
            r#"<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- <A HREF="https://comment.example/">no</A> -->
<TITLE>Bookmarks</TITLE><H1>Bookmarks</H1>
<DL><p>
  <DT><H3 ADD_DATE="1" PERSONAL_TOOLBAR_FOLDER="true">Bladwijzerbalk</H3>
  <DL><p>
    <DT><A HREF="https://example.org/?a=1&amp;b=2>3" ADD_DATE="1" ICON="data:x">Caf&eacute; &lt;b&gt; &#39;q&#x27; &amp;amp;</A>
    <DT><H3>Empty</H3>
    <DL><p>
    </DL><p>
    <DT><H3>Work</H3>
    <DL><p>
      <DT><A HREF="https://example.com/">日本語</A>
      <DD>A line about it
      <DT><H3>Deeper</H3>
      <DL><p><DT><A HREF=https://plain.example/x>No quotes</A></DL><p>
    </DL><p>
  </DL><p>
  <DT><A HREF="javascript:alert(1)">Script</A>
</DL><p>"#,
        )
        .unwrap();
        assert_eq!(
            lines(&f.bar, ""),
            "Caf&eacute; <b> 'q' &amp; https://example.org/?a=1&b=2>3\nEmpty/\nWork/\n 日本語 https://example.com/\n Deeper/\n  No quotes https://plain.example/x\n"
        );
        assert_eq!(lines(&f.other, ""), "Script javascript:alert(1)\n");
    }

    #[test]
    fn a_file_of_our_own_and_one_that_was_cut_off() {
        let f = parse("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p>\n<DT><H3>Bookmarks bar</H3>\n<DL><p>\n<DT><A HREF=\"https://a.example/\">A</A>\n</DL><p>\n<DT><H3>Other bookmarks</H3><DL><p><DT><H3>Bookmarks bar</H3><DL><p><DT><A HREF=\"https://b.example/\">B</A>").unwrap();
        assert_eq!(lines(&f.bar, ""), "A https://a.example/\n");
        assert_eq!(
            lines(&f.other, ""),
            "Bookmarks bar/\n B https://b.example/\n"
        );
    }

    #[test]
    fn other_files_and_odd_ones() {
        assert!(parse("name,url,username,password\n").is_err());
        assert!(parse("<html><body><p>Hello</p></body></html>").is_err());
        assert!(parse("<!DOCTYPE NETSCAPE-Bookmark-file-1>\n<DL><p></DL><p>").is_ok());
        for odd in [
            "<",
            "<a",
            "<a href=",
            "<a href=\"x",
            "</dl></dl>",
            "<h3>",
            "<h3>x</h3",
            "<dl><h3>é&#99999999;&;&",
            "<a \u{85}=>",
        ] {
            let _ = parse(odd);
        }
        // A folder in a folder, five thousand times.
        let deep = "<DT><H3>In</H3><DL><p>".repeat(5000)
            + "<DT><A HREF=\"https://a.example/\">A</A>"
            + &"</DL>".repeat(5000);
        let mut at = &parse(&deep).unwrap().other;
        let mut depth = 0;
        while let Some(n) = at.iter().find(|n| n.url.is_none()) {
            (at, depth) = (&n.kids, depth + 1);
        }
        assert_eq!((depth, at.len()), (DEEPEST, 1));
    }

    #[test]
    fn letters_from_before_utf_8() {
        assert_eq!(decode(b"caf\xe9"), "café");
        assert_eq!(decode(b"\xff\xfea\0b\0c"), "ab");
        assert_eq!(decode("\u{feff}é".as_bytes()), "é");
    }
}
