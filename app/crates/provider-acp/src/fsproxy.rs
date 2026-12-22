//! The client file system (`fs/read_text_file`, `fs/write_text_file`), served only for an
//! agent whose `client_fs` switch is on, and only inside the session's folder.

use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use crate::jsonrpc::RpcError;
use crate::wire::{codes, parse_or_default, ReadTextFileRequest, WriteTextFileRequest};

/// The largest file read or written for an agent: 16 MB.
pub const MAX_FILE_BYTES: u64 = 16 * 1024 * 1024;

/// Serve one request. Paths must be absolute and inside `cwd` (after links are followed).
pub async fn serve(method: &str, params: &Value, cwd: &Path) -> Result<Value, RpcError> {
    match method {
        "fs/read_text_file" => {
            let req: ReadTextFileRequest = parse_or_default(params);
            let path = inside(&req.path, cwd, true).await?;
            let meta = tokio::fs::metadata(&path)
                .await
                .map_err(|_| RpcError::new(codes::RESOURCE_NOT_FOUND, "File not found"))?;
            if meta.len() > MAX_FILE_BYTES {
                return Err(RpcError::new(codes::INVALID_PARAMS, "File too large"));
            }
            let bytes = tokio::fs::read(&path)
                .await
                .map_err(|e| RpcError::new(codes::INTERNAL_ERROR, e.to_string()))?;
            let text = String::from_utf8_lossy(&bytes);
            Ok(json!({ "content": slice_lines(&text, req.line, req.limit) }))
        }
        "fs/write_text_file" => {
            let req: WriteTextFileRequest = parse_or_default(params);
            if req.content.len() as u64 > MAX_FILE_BYTES {
                return Err(RpcError::new(codes::INVALID_PARAMS, "Content too large"));
            }
            let path = inside(&req.path, cwd, false).await?;
            if let Some(parent) = path.parent() {
                tokio::fs::create_dir_all(parent)
                    .await
                    .map_err(|e| RpcError::new(codes::INTERNAL_ERROR, e.to_string()))?;
            }
            tokio::fs::write(&path, req.content)
                .await
                .map_err(|e| RpcError::new(codes::INTERNAL_ERROR, e.to_string()))?;
            Ok(json!({}))
        }
        other => Err(RpcError::method_not_found(other)),
    }
}

/// `path` checked to lie inside `cwd`. For a file that must exist the whole path is
/// resolved; for one to be written, its nearest existing ancestor is, and the rest may not
/// hold `..`.
async fn inside(path: &str, cwd: &Path, must_exist: bool) -> Result<PathBuf, RpcError> {
    let p = Path::new(path);
    let outside = || {
        RpcError::new(
            codes::INVALID_PARAMS,
            "Path is outside the session's folder",
        )
    };
    if !p.is_absolute() {
        return Err(RpcError::new(
            codes::INVALID_PARAMS,
            "Path must be absolute",
        ));
    }
    let root = tokio::fs::canonicalize(cwd)
        .await
        .map_err(|e| RpcError::new(codes::INTERNAL_ERROR, e.to_string()))?;
    if must_exist {
        let real = tokio::fs::canonicalize(p)
            .await
            .map_err(|_| RpcError::new(codes::RESOURCE_NOT_FOUND, "File not found"))?;
        return if real.starts_with(&root) && real != root {
            Ok(real)
        } else {
            Err(outside())
        };
    }
    // Walk up to the nearest ancestor that exists, then check it and what is below it.
    let mut existing = p.to_path_buf();
    let mut rest: Vec<std::ffi::OsString> = Vec::new();
    loop {
        if tokio::fs::symlink_metadata(&existing).await.is_ok() {
            break;
        }
        match (existing.file_name(), existing.parent()) {
            (Some(name), Some(parent)) => {
                rest.push(name.to_owned());
                existing = parent.to_path_buf();
            }
            _ => return Err(outside()),
        }
    }
    let real = tokio::fs::canonicalize(&existing)
        .await
        .map_err(|_| outside())?;
    if !real.starts_with(&root) {
        return Err(outside());
    }
    let mut full = real;
    for name in rest.iter().rev() {
        let c = Path::new(name).components().next();
        if !matches!(c, Some(Component::Normal(_))) {
            return Err(outside());
        }
        full.push(name);
    }
    if full == root {
        return Err(outside());
    }
    Ok(full)
}

/// Lines from `line` (1-based) on, at most `limit` of them.
fn slice_lines(text: &str, line: Option<u32>, limit: Option<u32>) -> String {
    if line.is_none() && limit.is_none() {
        return text.to_owned();
    }
    let skip = line.map(|l| l.saturating_sub(1) as usize).unwrap_or(0);
    let take = limit.map(|l| l as usize).unwrap_or(usize::MAX);
    text.split_inclusive('\n').skip(skip).take(take).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn reads_and_writes_inside_the_folder_only() {
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "1\n2\n3\n").unwrap();

        let r = serve(
            "fs/read_text_file",
            &json!({"sessionId": "s", "path": file, "line": 2, "limit": 1}),
            dir.path(),
        )
        .await
        .unwrap();
        assert_eq!(r, json!({"content": "2\n"}));

        let new = dir.path().join("sub").join("b.txt");
        serve(
            "fs/write_text_file",
            &json!({"sessionId": "s", "path": new, "content": "hi"}),
            dir.path(),
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read_to_string(&new).unwrap(), "hi");

        let outside = other.path().join("x.txt");
        std::fs::write(&outside, "secret").unwrap();
        let e = serve("fs/read_text_file", &json!({"path": outside}), dir.path())
            .await
            .unwrap_err();
        assert_eq!(e.code, codes::INVALID_PARAMS);
        let sneaky = dir.path().join("..").join("escape.txt");
        assert!(serve(
            "fs/write_text_file",
            &json!({"path": sneaky, "content": "x"}),
            dir.path()
        )
        .await
        .is_err());
        assert!(!dir.path().parent().unwrap().join("escape.txt").exists());
        let rel = serve("fs/read_text_file", &json!({"path": "a.txt"}), dir.path())
            .await
            .unwrap_err();
        assert_eq!(rel.code, codes::INVALID_PARAMS);
    }
}
