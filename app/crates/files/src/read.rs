//! `files.read`: text, or a picture's bytes, or "binary".

use std::io::Read;
use std::path::Path;

use base64::Engine;
use pp_protocol::api::files::{FilePathParams, FilesReadResult};
use pp_protocol::ApiError;
use pp_rpc::paths;

use crate::{blocking, io_error, State};

/// Text longer than this is cut.
pub const MAX_TEXT: u64 = 2 * 1024 * 1024;
/// Pictures larger than this are not sent.
pub const MAX_IMAGE: u64 = 10 * 1024 * 1024;

pub async fn handle(state: &State, params: FilePathParams) -> Result<FilesReadResult, ApiError> {
    let root = state.root(&params.workspace).await?;
    blocking(move || read(&root, &params.path)).await
}

/// The mime type of the pictures the UI can show, by extension.
fn image_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    Some(match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "ico" => "image/x-icon",
        "bmp" => "image/bmp",
        _ => return None,
    })
}

fn text_mime(path: &Path) -> Option<&'static str> {
    let ext = path.extension()?.to_string_lossy().to_ascii_lowercase();
    Some(match ext.as_str() {
        "md" | "markdown" => "text/markdown",
        "json" => "application/json",
        "html" | "htm" => "text/html",
        "css" => "text/css",
        "js" | "mjs" | "cjs" => "text/javascript",
        "ts" | "tsx" | "rs" | "py" | "go" | "java" | "c" | "h" | "cpp" | "toml" | "yaml"
        | "yml" | "sh" | "txt" | "lock" | "xml" => "text/plain",
        _ => return None,
    })
}

pub fn read(root: &Path, rel: &str) -> Result<FilesReadResult, ApiError> {
    let path = paths::inside(root, rel)?;
    let meta = std::fs::metadata(&path).map_err(|e| io_error(&e, "read that file"))?;
    if meta.is_dir() {
        return Err(ApiError::invalid("That is a folder, not a file."));
    }
    let size = meta.len();
    let rel_out = paths::relative(root, &path).unwrap_or_default();
    let file = std::fs::File::open(&path).map_err(|e| io_error(&e, "read that file"))?;

    if let Some(mime) = image_mime(&path) {
        if size <= MAX_IMAGE {
            let mut bytes = Vec::with_capacity(size as usize);
            file.take(MAX_IMAGE + 1)
                .read_to_end(&mut bytes)
                .map_err(|e| io_error(&e, "read that file"))?;
            let data = base64::engine::general_purpose::STANDARD.encode(&bytes);
            // A vector picture is also text, so it can be edited as text.
            let text = if mime == "image/svg+xml" && bytes.len() as u64 <= MAX_TEXT {
                decode_text(&bytes, false)
            } else {
                None
            };
            let binary = text.is_none();
            return Ok(FilesReadResult {
                path: rel_out,
                text,
                data_base64: Some(data),
                mime: Some(mime.to_owned()),
                size: bytes.len() as u64,
                binary,
                truncated: false,
            });
        }
    }

    let mut bytes = Vec::new();
    file.take(MAX_TEXT)
        .read_to_end(&mut bytes)
        .map_err(|e| io_error(&e, "read that file"))?;
    let truncated = size > MAX_TEXT;
    match decode_text(&bytes, truncated) {
        Some(text) => Ok(FilesReadResult {
            path: rel_out,
            text: Some(text),
            data_base64: None,
            mime: text_mime(&path).map(str::to_owned),
            size,
            binary: false,
            truncated,
        }),
        None => Ok(FilesReadResult {
            path: rel_out,
            text: None,
            data_base64: None,
            mime: None,
            size,
            binary: true,
            truncated: false,
        }),
    }
}

/// The bytes as text if they are UTF-8 (a leading BOM is dropped). A character cut in half
/// at the end of a `cut` read does not make it binary. `None` for binary.
pub fn decode_text(bytes: &[u8], cut: bool) -> Option<String> {
    let bytes = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]).unwrap_or(bytes);
    if bytes[..bytes.len().min(8192)].contains(&0) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => Some(s.to_owned()),
        Err(e) if cut && e.error_len().is_none() => {
            let valid = &bytes[..e.valid_up_to()];
            std::str::from_utf8(valid).ok().map(str::to_owned)
        }
        Err(_) => None,
    }
}

#[cfg(test)]
mod tests {
    use crate::testutil::Harness;
    use pp_protocol::api::files::FilesRead;
    use serde_json::json;

    use super::*;

    async fn read(h: &Harness, p: &str) -> Result<FilesReadResult, ApiError> {
        h.call::<FilesRead>(json!({"path": p})).await
    }

    #[tokio::test]
    async fn reads_text_and_crlf_untouched() {
        let h = Harness::new();
        h.file("a.rs", "fn a() {}\r\nλ\r\n");
        let r = read(&h, "a.rs").await.unwrap();
        assert_eq!(r.text.as_deref(), Some("fn a() {}\r\nλ\r\n"));
        assert!(!r.binary && !r.truncated);
        assert_eq!(r.path, "a.rs");
        assert_eq!(r.mime.as_deref(), Some("text/plain"));
    }

    #[tokio::test]
    async fn drops_a_bom() {
        let h = Harness::new();
        h.bytes("bom.txt", b"\xEF\xBB\xBFhello");
        assert_eq!(
            read(&h, "bom.txt").await.unwrap().text.as_deref(),
            Some("hello")
        );
    }

    #[tokio::test]
    async fn binary_has_no_text() {
        let h = Harness::new();
        h.bytes("b.bin", &[0, 1, 2, 3, 255, 254]);
        h.bytes("latin.txt", b"caf\xE9");
        for p in ["b.bin", "latin.txt"] {
            let r = read(&h, p).await.unwrap();
            assert!(
                r.binary && r.text.is_none() && r.data_base64.is_none(),
                "{p}"
            );
        }
    }

    #[tokio::test]
    async fn pictures_come_as_base64() {
        let h = Harness::new();
        h.bytes("p.PNG", &[0x89, b'P', b'N', b'G', 0, 1]);
        let r = read(&h, "p.PNG").await.unwrap();
        assert_eq!(r.mime.as_deref(), Some("image/png"));
        assert_eq!(r.data_base64.as_deref(), Some("iVBORwAB"));
        assert!(r.binary && r.text.is_none());
        h.file("v.svg", "<svg/>");
        let s = read(&h, "v.svg").await.unwrap();
        assert_eq!(s.mime.as_deref(), Some("image/svg+xml"));
        assert_eq!(s.text.as_deref(), Some("<svg/>"));
        assert!(!s.binary && s.data_base64.is_some());
    }

    #[tokio::test]
    async fn a_picture_over_10_mb_is_not_sent() {
        let h = Harness::new();
        h.bytes("big.png", &vec![0u8; (MAX_IMAGE + 1) as usize]);
        let r = read(&h, "big.png").await.unwrap();
        assert!(r.data_base64.is_none());
        assert!(r.binary);
        assert_eq!(r.size, MAX_IMAGE + 1);
    }

    #[tokio::test]
    async fn large_text_is_cut_at_2_mb_on_a_character() {
        let h = Harness::new();
        // 3-byte characters: 2 MB is not a multiple of 3, so the cut lands inside one.
        let text = "€".repeat(1_000_000);
        h.file("big.txt", &text);
        let r = read(&h, "big.txt").await.unwrap();
        assert!(r.truncated && !r.binary);
        let got = r.text.unwrap();
        assert!(got.len() as u64 <= MAX_TEXT && got.len() > (MAX_TEXT as usize) - 3);
        assert!(got.chars().all(|c| c == '€'));
        assert_eq!(r.size, 3_000_000);
    }

    #[tokio::test]
    async fn refuses_folders_missing_and_outside() {
        let h = Harness::new();
        h.dir("d");
        assert!(read(&h, "d").await.is_err());
        assert!(read(&h, "nope.txt").await.is_err());
        for bad in ["../x", "/etc/passwd", "C:/Windows/win.ini", "d/../../x"] {
            assert!(read(&h, bad).await.is_err(), "{bad}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_a_link_that_points_outside() {
        let h = Harness::new();
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret"), "s").unwrap();
        std::os::unix::fs::symlink(outside.path().join("secret"), h.root().join("l")).unwrap();
        std::os::unix::fs::symlink(outside.path(), h.root().join("d")).unwrap();
        assert!(read(&h, "l").await.is_err());
        assert!(read(&h, "d/secret").await.is_err());
    }
}
