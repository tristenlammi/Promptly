//! The person's message as a stream-json `user` line for Claude Code's standard input.
//!
//! Text and mentions become one text block (a mention is `@path`, Claude Code's own way of
//! pointing at a file); a picture becomes an inline base64 `image` block, which is the only
//! form it takes on standard input (verified with Claude Code 2.1.332).

use base64::Engine;
use pp_protocol::timeline::InputPart;
use pp_provider::ProviderError;
use serde_json::{json, Value};

/// The largest picture sent: 5 MB, the most the model accepts for one image.
pub const IMAGE_LIMIT: u64 = 5 * 1024 * 1024;
/// The longest message sent: Claude Code caps piped input at 10 MB.
pub const TEXT_LIMIT: usize = 9 * 1024 * 1024;

const IMAGE_TYPES: [&str; 4] = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/// The words of the message: text parts as they are, mentions as `@path` (quoted when the
/// path has a space).
pub fn message_text(parts: &[InputPart]) -> String {
    let mut text = String::new();
    for part in parts {
        match part {
            InputPart::Text { text: t } => text.push_str(t),
            InputPart::Mention { path } => {
                if !text.is_empty() && !text.ends_with(char::is_whitespace) {
                    text.push(' ');
                }
                if path.contains(char::is_whitespace) {
                    text.push_str(&format!("@\"{path}\" "));
                } else {
                    text.push_str(&format!("@{path} "));
                }
            }
            InputPart::Image { .. } | InputPart::File { .. } => {}
        }
    }
    text.trim_end().to_owned()
}

/// The `user` line for `parts`, with any pictures read from disk.
pub async fn user_line(parts: &[InputPart]) -> Result<Value, ProviderError> {
    let mut text = message_text(parts);
    // Attached documents follow the person's words: small text whole, the rest by path.
    for part in parts {
        if let InputPart::File { path, name } = part {
            if !text.is_empty() {
                text.push_str("\n\n");
            }
            text.push_str(&pp_provider::attached::file_as_text(path, name).await);
        }
    }
    if text.len() > TEXT_LIMIT {
        return Err(ProviderError::Failed(
            "This message is too long for Claude Code (over 9 MB). Shorten it and try again."
                .into(),
        ));
    }
    let mut images = Vec::new();
    for part in parts {
        if let InputPart::Image { path, mime } = part {
            images.push(image_block(path, mime).await?);
        }
    }
    let content = if images.is_empty() {
        Value::String(text)
    } else {
        let mut blocks = Vec::new();
        if !text.is_empty() {
            blocks.push(json!({"type": "text", "text": text}));
        }
        blocks.extend(images);
        Value::Array(blocks)
    };
    Ok(json!({
        "type": "user",
        "message": {"role": "user", "content": content},
        "parent_tool_use_id": null,
    }))
}

async fn image_block(path: &str, mime: &str) -> Result<Value, ProviderError> {
    let mime = mime.to_ascii_lowercase();
    if !IMAGE_TYPES.contains(&mime.as_str()) {
        return Err(ProviderError::Failed(format!(
            "Claude Code takes PNG, JPEG, GIF and WebP pictures; this one is {mime}."
        )));
    }
    let meta = tokio::fs::metadata(path)
        .await
        .map_err(|_| ProviderError::Failed("The attached picture could not be found.".into()))?;
    if meta.len() > IMAGE_LIMIT {
        return Err(ProviderError::Failed(
            "The attached picture is larger than 5 MB, which Claude Code does not take. Use a smaller one."
                .into(),
        ));
    }
    let bytes = tokio::fs::read(path)
        .await
        .map_err(|_| ProviderError::Failed("The attached picture could not be read.".into()))?;
    if bytes.len() as u64 > IMAGE_LIMIT {
        return Err(ProviderError::Failed(
            "The attached picture is larger than 5 MB, which Claude Code does not take. Use a smaller one."
                .into(),
        ));
    }
    Ok(json!({
        "type": "image",
        "source": {
            "type": "base64",
            "media_type": mime,
            "data": base64::engine::general_purpose::STANDARD.encode(&bytes),
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mentions_become_at_paths() {
        let parts = vec![
            InputPart::Text {
                text: "Look at".into(),
            },
            InputPart::Mention {
                path: "src/main.rs".into(),
            },
            InputPart::Text { text: "and".into() },
            InputPart::Mention {
                path: "docs/my notes.md".into(),
            },
        ];
        assert_eq!(
            message_text(&parts),
            "Look at @src/main.rs and @\"docs/my notes.md\""
        );
    }

    #[tokio::test]
    async fn a_plain_message_is_a_string_and_a_picture_is_a_base64_block() {
        let line = user_line(&[InputPart::Text { text: "hi".into() }])
            .await
            .unwrap();
        assert_eq!(line["type"], "user");
        assert_eq!(line["message"]["content"], "hi");

        let dir = tempfile::tempdir().unwrap();
        let pic = dir.path().join("p.png");
        std::fs::write(&pic, b"\x89PNG fake").unwrap();
        let line = user_line(&[
            InputPart::Text {
                text: "what is this".into(),
            },
            InputPart::Image {
                path: pic.to_string_lossy().into_owned(),
                mime: "image/png".into(),
            },
        ])
        .await
        .unwrap();
        let blocks = line["message"]["content"].as_array().unwrap();
        assert_eq!(blocks[0]["type"], "text");
        assert_eq!(blocks[1]["source"]["media_type"], "image/png");
        assert_eq!(blocks[1]["source"]["data"], "iVBORyBmYWtl");
    }

    #[tokio::test]
    async fn pictures_that_cannot_be_sent_are_refused_in_words() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.png");
        std::fs::write(&big, vec![0u8; (IMAGE_LIMIT + 1) as usize]).unwrap();
        let err = user_line(&[InputPart::Image {
            path: big.to_string_lossy().into_owned(),
            mime: "image/png".into(),
        }])
        .await
        .unwrap_err();
        assert!(err.to_string().contains("5 MB"));
        let err = user_line(&[InputPart::Image {
            path: big.to_string_lossy().into_owned(),
            mime: "image/tiff".into(),
        }])
        .await
        .unwrap_err();
        assert!(err.to_string().contains("PNG"));
    }
}
