//! The pictures attached to a thread's messages: `<data>/attachments/<thread id>/`, a folder
//! the engine makes (`turns.attach`), reads back (`turns.read_attachment`) and removes with
//! the thread.
//!
//! A picture in a message is read by the agent's adapter and sent to the agent's vendor, so
//! a message may only name one in the thread's attachments or in its workspace: never any
//! other file on the computer.

use std::path::{Path, PathBuf};

use pp_protocol::api::threads::Thread;
use pp_protocol::timeline::InputPart;
use pp_protocol::ApiError;

use crate::api::turns::MAX_ATTACHMENT;
use crate::core::Engine;
use crate::util::safe_file_name;

/// The thread's attachments folder (it may not exist yet).
pub fn dir_of(engine: &Engine, thread_id: &str) -> Result<PathBuf, ApiError> {
    if thread_id.is_empty() || safe_file_name(thread_id) != thread_id {
        return Err(ApiError::internal("That thread's id can't name a folder."));
    }
    Ok(engine.data_dir.join("attachments").join(thread_id))
}

/// The real path of `path`, `None` if it is not there.
async fn real(path: &Path) -> Option<PathBuf> {
    tokio::fs::canonicalize(path).await.ok()
}

/// Every picture and attached file of `input` is a file in the thread's attachments or its workspace.
pub async fn check_input(
    engine: &Engine,
    thread: &Thread,
    input: &[InputPart],
) -> Result<(), ApiError> {
    let mut allowed: Vec<PathBuf> = Vec::new();
    for part in input {
        let path = match part {
            InputPart::Image { path, .. } | InputPart::File { path, .. } => path,
            _ => continue,
        };
        if allowed.is_empty() {
            for root in [
                dir_of(engine, &thread.id)?,
                PathBuf::from(&thread.workspace.path),
            ] {
                allowed.extend(real(&root).await);
            }
        }
        let refused = || {
            ApiError::invalid(
                "A picture or file in the message is not one attached to this thread or in its \
                 folder, so it was not sent. Attach it again.",
            )
        };
        let file = real(Path::new(path)).await.ok_or_else(refused)?;
        let is_file = tokio::fs::metadata(&file)
            .await
            .map(|m| m.is_file())
            .unwrap_or(false);
        if !is_file || !allowed.iter().any(|root| file.starts_with(root)) {
            return Err(refused());
        }
    }
    Ok(())
}

/// The bytes and type of an attachment of the thread. `path` must name a file directly in
/// the thread's attachments folder, after every link is resolved.
pub async fn read(
    engine: &Engine,
    thread_id: &str,
    path: &str,
) -> Result<(Vec<u8>, String), ApiError> {
    let not_one = || ApiError::not_found("That picture isn't one attached to this thread.");
    let dir = real(&dir_of(engine, thread_id)?)
        .await
        .ok_or_else(not_one)?;
    let file = real(Path::new(path)).await.ok_or_else(not_one)?;
    if file.parent() != Some(dir.as_path()) {
        return Err(not_one());
    }
    let meta = tokio::fs::metadata(&file).await.map_err(|_| not_one())?;
    if !meta.is_file() {
        return Err(not_one());
    }
    if meta.len() > MAX_ATTACHMENT as u64 {
        return Err(ApiError::invalid("That picture is larger than 20 MB."));
    }
    let bytes = tokio::fs::read(&file)
        .await
        .map_err(|e| ApiError::internal(format!("The picture could not be read: {e}")))?;
    Ok((bytes, mime_of(&file).to_owned()))
}

fn mime_of(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

/// Remove the thread's attachments folder: the one exact folder the engine made, checked to
/// be a real folder (not a link) directly inside the attachments folder.
pub async fn remove(engine: &Engine, thread_id: &str) {
    let Ok(dir) = dir_of(engine, thread_id) else {
        return;
    };
    let root = engine.data_dir.join("attachments");
    if dir.parent() != Some(root.as_path()) {
        return;
    }
    match tokio::fs::symlink_metadata(&dir).await {
        Ok(meta) if meta.is_dir() && !meta.file_type().is_symlink() => {
            if let Err(e) = tokio::fs::remove_dir_all(&dir).await {
                tracing::warn!("attachments of thread {thread_id} not removed: {e}");
            }
        }
        Ok(_) => tracing::warn!("attachments of thread {thread_id} are not a folder; left"),
        Err(_) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pictures_have_their_type() {
        assert_eq!(mime_of(Path::new("a/b.PNG")), "image/png");
        assert_eq!(mime_of(Path::new("b.jpeg")), "image/jpeg");
        assert_eq!(mime_of(Path::new("b.exe")), "application/octet-stream");
    }
}
