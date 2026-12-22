//! Lines of JSON over a child's standard input and output.

use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::Mutex;

use super::ProcessError;

/// The longest line that is read whole: 16 MB. A longer one is reported as
/// [`Line::TooLong`] and skipped; memory use stays near this figure whatever the program sends.
pub const MAX_LINE_BYTES: usize = 16 * 1024 * 1024;

/// How long one write may wait for the program to take it, before it is called stuck.
const SEND_TIMEOUT: Duration = Duration::from_secs(30);

const CHUNK: usize = 64 * 1024;

/// One thing read from the program's output.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Line {
    /// A line, without its line ending. Bytes that are not UTF-8 are replaced.
    Text(String),
    /// A line longer than the limit. Its content was thrown away; `bytes` is how long it was.
    TooLong { bytes: usize },
}

/// Reads lines from any byte stream with a limit on their length. `\n` and `\r\n` both end a
/// line, and lines that are empty or only spaces are skipped.
pub struct LineReader<R> {
    reader: R,
    max: usize,
    buf: Vec<u8>,
    /// Start of the unread part of `buf`.
    start: usize,
    /// Where to continue looking for a line end, so long lines are scanned once.
    scanned: usize,
    /// Bytes thrown away of a line that is over the limit and not yet ended.
    overflow: Option<usize>,
    eof: bool,
}

impl<R: AsyncRead + Unpin> LineReader<R> {
    pub fn new(reader: R) -> Self {
        Self::with_max(reader, MAX_LINE_BYTES)
    }

    /// With another limit; mostly for tests.
    pub fn with_max(reader: R, max: usize) -> Self {
        LineReader {
            reader,
            max,
            buf: Vec::new(),
            start: 0,
            scanned: 0,
            overflow: None,
            eof: false,
        }
    }

    /// The next line, or `None` at the end of the stream.
    pub async fn next_line(&mut self) -> std::io::Result<Option<Line>> {
        loop {
            if let Some(found) = self.take_from_buffer() {
                return Ok(Some(found));
            }
            if self.eof {
                return Ok(self.finish());
            }
            self.compact();
            let old = self.buf.len();
            self.buf.resize(old + CHUNK, 0);
            let n = match self.reader.read(&mut self.buf[old..]).await {
                Ok(n) => n,
                Err(e) => {
                    self.buf.truncate(old);
                    return Err(e);
                }
            };
            self.buf.truncate(old + n);
            if n == 0 {
                self.eof = true;
            }
        }
    }

    /// Cut the next complete line out of what is buffered, if there is one.
    fn take_from_buffer(&mut self) -> Option<Line> {
        loop {
            let from = self.scanned.max(self.start);
            let nl = self.buf[from..].iter().position(|b| *b == b'\n');
            let Some(rel) = nl else {
                self.scanned = self.buf.len();
                // No end yet: keep the memory bounded.
                let pending = self.buf.len() - self.start;
                if let Some(n) = self.overflow.as_mut() {
                    *n += pending;
                    self.buf.clear();
                    self.start = 0;
                    self.scanned = 0;
                } else if pending > self.max {
                    self.overflow = Some(pending);
                    self.buf.clear();
                    self.start = 0;
                    self.scanned = 0;
                }
                return None;
            };
            let end = from + rel;
            let line = &self.buf[self.start..end];
            let len = line.len();
            let item = if let Some(n) = self.overflow.take() {
                Some(Line::TooLong { bytes: n + len + 1 })
            } else if len > self.max {
                Some(Line::TooLong { bytes: len + 1 })
            } else {
                text_line(line).map(Line::Text)
            };
            self.start = end + 1;
            self.scanned = self.start;
            if item.is_some() {
                return item;
            }
        }
    }

    /// At the end of the stream: whatever is left counts as a last line.
    fn finish(&mut self) -> Option<Line> {
        let rest = &self.buf[self.start..];
        let out = if let Some(n) = self.overflow.take() {
            Some(Line::TooLong {
                bytes: n + rest.len(),
            })
        } else if rest.len() > self.max {
            Some(Line::TooLong { bytes: rest.len() })
        } else {
            text_line(rest).map(Line::Text)
        };
        self.buf.clear();
        self.start = 0;
        self.scanned = 0;
        out
    }

    fn compact(&mut self) {
        if self.start > 0 {
            self.buf.drain(..self.start);
            self.scanned = self.scanned.saturating_sub(self.start);
            self.start = 0;
        }
    }
}

/// A line's text without its ending, or `None` when it is blank.
fn text_line(bytes: &[u8]) -> Option<String> {
    let bytes = bytes.strip_suffix(b"\r").unwrap_or(bytes);
    if bytes.iter().all(|b| b.is_ascii_whitespace()) {
        return None;
    }
    Some(String::from_utf8_lossy(bytes).into_owned())
}

/// What [`JsonLines`] found on one line.
#[derive(Debug, Clone, PartialEq)]
pub enum JsonLine {
    Value(Value),
    /// The line is not JSON. `line` is its start (cut at 200 characters), for a log message.
    Invalid {
        line: String,
        error: String,
    },
    TooLong {
        bytes: usize,
    },
}

/// [`LineReader`] that parses each line as JSON and reports what could not be parsed apart
/// from what could, so the caller can log it and carry on.
pub struct JsonLines<R> {
    lines: LineReader<R>,
}

impl<R: AsyncRead + Unpin> JsonLines<R> {
    pub fn new(reader: R) -> Self {
        JsonLines {
            lines: LineReader::new(reader),
        }
    }

    pub fn from_lines(lines: LineReader<R>) -> Self {
        JsonLines { lines }
    }

    /// The next line, parsed or not. `None` at the end of the stream.
    pub async fn next_line(&mut self) -> std::io::Result<Option<JsonLine>> {
        Ok(self.lines.next_line().await?.map(|l| match l {
            Line::TooLong { bytes } => JsonLine::TooLong { bytes },
            Line::Text(text) => match serde_json::from_str::<Value>(&text) {
                Ok(v) => JsonLine::Value(v),
                Err(e) => JsonLine::Invalid {
                    line: text.chars().take(200).collect(),
                    error: e.to_string(),
                },
            },
        }))
    }

    /// The next value that parsed. Lines that did not are logged with `tracing::warn!`
    /// (tagged with `what`, for instance "claude") and skipped, which is what the provider
    /// rules ask for.
    pub async fn next_value(&mut self, what: &str) -> std::io::Result<Option<Value>> {
        loop {
            match self.next_line().await? {
                None => return Ok(None),
                Some(JsonLine::Value(v)) => return Ok(Some(v)),
                Some(JsonLine::Invalid { line, error }) => {
                    // The line itself is never logged: it may be the agent's words or a file's contents.
                    tracing::warn!(
                        "{what}: skipped a line that is not JSON ({} bytes): {error}",
                        line.len()
                    );
                }
                Some(JsonLine::TooLong { bytes }) => {
                    tracing::warn!("{what}: skipped a line of {bytes} bytes, over the limit");
                }
            }
        }
    }
}

/// Writes one JSON value per line. Cloning shares the one stream, so a session's methods and
/// its reader task can all send; each line is written whole and flushed.
pub struct LineWriter<W> {
    inner: Arc<Mutex<Option<W>>>,
}

impl<W> Clone for LineWriter<W> {
    fn clone(&self) -> Self {
        LineWriter {
            inner: self.inner.clone(),
        }
    }
}

impl<W: AsyncWrite + Unpin + Send> LineWriter<W> {
    pub fn new(writer: W) -> Self {
        LineWriter {
            inner: Arc::new(Mutex::new(Some(writer))),
        }
    }

    /// Write `value` as one line of JSON.
    pub async fn send_json<T: Serialize + ?Sized>(&self, value: &T) -> Result<(), ProcessError> {
        let line = serde_json::to_string(value)
            .map_err(|e| ProcessError::BadArgument(format!("Could not encode a message: {e}")))?;
        self.send_line(&line).await
    }

    /// Write `line` and a line ending. `line` must not itself hold a line break.
    pub async fn send_line(&self, line: &str) -> Result<(), ProcessError> {
        if line.contains('\n') || line.contains('\r') {
            return Err(ProcessError::BadArgument(
                "A message sent to the program must be a single line.".into(),
            ));
        }
        let mut data = Vec::with_capacity(line.len() + 1);
        data.extend_from_slice(line.as_bytes());
        data.push(b'\n');
        let mut guard = self.inner.lock().await;
        let writer = guard.as_mut().ok_or(ProcessError::Closed)?;
        let write = async {
            writer.write_all(&data).await?;
            writer.flush().await
        };
        match tokio::time::timeout(SEND_TIMEOUT, write).await {
            Err(_) => Err(ProcessError::TimedOut {
                what: "The program".into(),
                seconds: SEND_TIMEOUT.as_secs(),
            }),
            Ok(Err(e)) if e.kind() == std::io::ErrorKind::BrokenPipe => Err(ProcessError::Closed),
            Ok(Err(e)) => Err(ProcessError::Io(e.to_string())),
            Ok(Ok(())) => Ok(()),
        }
    }

    /// Close the stream: the program sees the end of its input. Every clone is closed.
    pub async fn close(&self) {
        let taken = self.inner.lock().await.take();
        if let Some(mut w) = taken {
            let _ = w.shutdown().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reader(bytes: &'static [u8], max: usize) -> LineReader<&'static [u8]> {
        LineReader::with_max(bytes, max)
    }

    async fn all(mut r: LineReader<&'static [u8]>) -> Vec<Line> {
        let mut out = Vec::new();
        while let Some(l) = r.next_line().await.unwrap() {
            out.push(l);
        }
        out
    }

    fn text(s: &str) -> Line {
        Line::Text(s.into())
    }

    #[tokio::test]
    async fn splits_on_newlines_and_tolerates_crlf() {
        let lines = all(reader(b"one\r\ntwo\nthree\r\n", 100)).await;
        assert_eq!(lines, vec![text("one"), text("two"), text("three")]);
    }

    #[tokio::test]
    async fn skips_blank_lines() {
        let lines = all(reader(b"\n\r\n  \na\n\n\nb\n", 100)).await;
        assert_eq!(lines, vec![text("a"), text("b")]);
    }

    #[tokio::test]
    async fn a_last_line_without_an_ending_is_still_read() {
        let lines = all(reader(b"a\nb", 100)).await;
        assert_eq!(lines, vec![text("a"), text("b")]);
    }

    #[tokio::test]
    async fn a_line_over_the_limit_is_reported_and_the_next_one_is_fine() {
        let mut data = vec![b'x'; 1000];
        data.extend_from_slice(b"\nok\n");
        let data: &'static [u8] = Box::leak(data.into_boxed_slice());
        let lines = all(reader(data, 100)).await;
        assert_eq!(lines, vec![Line::TooLong { bytes: 1001 }, text("ok")]);
    }

    #[tokio::test]
    async fn a_long_line_across_many_reads_keeps_memory_bounded() {
        // Three times the chunk size, over a limit of 1000.
        let mut data = vec![b'y'; CHUNK * 3 + 17];
        data.extend_from_slice(b"\nafter\n");
        let data: &'static [u8] = Box::leak(data.into_boxed_slice());
        let mut r = reader(data, 1000);
        let first = r.next_line().await.unwrap().unwrap();
        assert_eq!(
            first,
            Line::TooLong {
                bytes: CHUNK * 3 + 18
            }
        );
        assert!(r.buf.capacity() <= CHUNK * 2 + 1000, "buffer grew");
        assert_eq!(r.next_line().await.unwrap().unwrap(), text("after"));
        assert!(r.next_line().await.unwrap().is_none());
    }

    #[tokio::test]
    async fn a_too_long_last_line_without_an_ending_is_reported() {
        let data: &'static [u8] = Box::leak(vec![b'z'; 500].into_boxed_slice());
        let lines = all(reader(data, 100)).await;
        assert_eq!(lines, vec![Line::TooLong { bytes: 500 }]);
    }

    #[tokio::test]
    async fn bytes_that_are_not_utf8_are_replaced_not_fatal() {
        let lines = all(reader(b"a\xffb\n", 100)).await;
        assert_eq!(lines, vec![text("a\u{fffd}b")]);
    }

    #[tokio::test]
    async fn json_lines_report_bad_lines_apart() {
        let mut j = JsonLines::new(&b"{\"a\":1}\nnot json\n[2]\n"[..]);
        assert_eq!(
            j.next_line().await.unwrap(),
            Some(JsonLine::Value(serde_json::json!({"a": 1})))
        );
        assert!(matches!(
            j.next_line().await.unwrap(),
            Some(JsonLine::Invalid { .. })
        ));
        assert_eq!(
            j.next_value("test").await.unwrap(),
            Some(serde_json::json!([2]))
        );
        assert_eq!(j.next_value("test").await.unwrap(), None);
    }

    #[tokio::test]
    async fn next_value_skips_bad_lines() {
        let mut j = JsonLines::new(&b"oops\n{\"ok\":true}\n"[..]);
        assert_eq!(
            j.next_value("test").await.unwrap(),
            Some(serde_json::json!({"ok": true}))
        );
    }

    #[tokio::test]
    async fn the_writer_writes_whole_lines_and_closes_for_every_clone() {
        let (a, mut b) = tokio::io::duplex(1024);
        let w = LineWriter::new(a);
        let w2 = w.clone();
        w.send_json(&serde_json::json!({"n": 1})).await.unwrap();
        w2.send_line("plain").await.unwrap();
        assert!(w.send_line("two\nlines").await.is_err());
        w.close().await;
        assert!(matches!(
            w2.send_line("late").await,
            Err(ProcessError::Closed)
        ));
        let mut got = String::new();
        b.read_to_string(&mut got).await.unwrap();
        assert_eq!(got, "{\"n\":1}\nplain\n");
    }
}
