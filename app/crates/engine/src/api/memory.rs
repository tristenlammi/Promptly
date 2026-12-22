//! `memory.list`, `memory.read`, `memory.write`: the instruction files agents read.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use pp_protocol::api::memory::{
    MemoryFile, MemoryList, MemoryListParams, MemoryListResult, MemoryRead, MemoryReadParams,
    MemoryReadResult, MemoryWrite, MemoryWriteParams, MAX_MEMORY_BYTES,
};
use pp_protocol::ApiError;
use pp_rpc::Router;

use super::serve;
use crate::core::Engine;

pub fn register(router: &mut Router, engine: &Arc<Engine>) {
    serve!(router, engine, MemoryList, list);
    serve!(router, engine, MemoryRead, read);
    serve!(router, engine, MemoryWrite, write);
}

async fn folder(
    engine: &Arc<Engine>,
    project_id: Option<&str>,
) -> Result<Option<PathBuf>, ApiError> {
    let Some(id) = project_id else {
        return Ok(None);
    };
    let project = engine
        .store
        .project(id)
        .await?
        .ok_or_else(|| ApiError::not_found("That project doesn't exist any more."))?;
    let path = PathBuf::from(&project.path);
    if !path.is_dir() {
        return Err(ApiError::invalid("That project's folder is not there."));
    }
    Ok(Some(path))
}

/// Every file an agent of this app reads its instructions from, here: one entry per file,
/// with the agents that read it. Agents that are installed come first in `readers`; a file
/// only agents that are not installed read is left out, unless nothing is installed at all.
async fn files(engine: &Arc<Engine>, project: Option<&Path>) -> Vec<MemoryFile> {
    let known = engine.providers.cached();
    let installed = |id: &str| known.iter().any(|i| i.id == id && i.installed);
    let any_installed = known.iter().any(|i| i.installed && i.id != "fake");
    let mut out: Vec<MemoryFile> = Vec::new();
    for id in engine.providers.ids() {
        let Some(provider) = engine.providers.get(&id) else {
            continue;
        };
        if any_installed && !installed(&id) {
            continue;
        }
        let name = known
            .iter()
            .find(|i| i.id == id)
            .map_or_else(|| id.clone(), |i| i.name.clone());
        for spot in provider.memory_files(project) {
            let path = spot.path.display().to_string();
            match out.iter_mut().find(|f| f.path == path) {
                Some(f) => {
                    if !f.readers.contains(&name) {
                        f.readers.push(name.clone());
                    }
                }
                None => out.push(MemoryFile {
                    path,
                    scope: spot.scope,
                    readers: vec![name.clone()],
                    exists: false,
                    bytes: 0,
                }),
            }
        }
    }
    for f in &mut out {
        if let Ok(meta) = tokio::fs::metadata(&f.path).await {
            f.exists = meta.is_file();
            f.bytes = if f.exists { meta.len() } else { 0 };
        }
    }
    out
}

/// The listed file with this path: nothing else can be opened through here.
async fn listed(
    engine: &Arc<Engine>,
    project_id: Option<&str>,
    path: &str,
) -> Result<MemoryFile, ApiError> {
    let project = folder(engine, project_id).await?;
    files(engine, project.as_deref())
        .await
        .into_iter()
        .find(|f| f.path == path)
        .ok_or_else(|| ApiError::invalid("That is not one of the agents' instruction files."))
}

async fn list(engine: &Arc<Engine>, p: MemoryListParams) -> Result<MemoryListResult, ApiError> {
    let project = folder(engine, p.project_id.as_deref()).await?;
    Ok(MemoryListResult {
        files: files(engine, project.as_deref()).await,
    })
}

async fn read(engine: &Arc<Engine>, p: MemoryReadParams) -> Result<MemoryReadResult, ApiError> {
    let file = listed(engine, p.project_id.as_deref(), &p.path).await?;
    if !file.exists {
        return Ok(MemoryReadResult {
            text: String::new(),
        });
    }
    if file.bytes > MAX_MEMORY_BYTES as u64 {
        return Err(ApiError::invalid(
            "That file is too large to open here. Open it in an editor.",
        ));
    }
    let text = tokio::fs::read_to_string(&file.path)
        .await
        .map_err(|e| ApiError::internal(format!("The file could not be read: {e}")))?;
    Ok(MemoryReadResult { text })
}

async fn write(engine: &Arc<Engine>, p: MemoryWriteParams) -> Result<MemoryFile, ApiError> {
    let mut file = listed(engine, p.project_id.as_deref(), &p.path).await?;
    if p.text.len() > MAX_MEMORY_BYTES {
        return Err(ApiError::invalid("That is too much text for one file."));
    }
    let path = Path::new(&file.path);
    if p.text.trim().is_empty() {
        if file.exists {
            tokio::fs::remove_file(path)
                .await
                .map_err(|e| ApiError::internal(format!("The file could not be removed: {e}")))?;
        }
        file.exists = false;
        file.bytes = 0;
        return Ok(file);
    }
    if let Some(dir) = path.parent() {
        tokio::fs::create_dir_all(dir)
            .await
            .map_err(|e| ApiError::internal(format!("The folder could not be made: {e}")))?;
    }
    let mut text = p.text;
    if !text.ends_with('\n') {
        text.push('\n');
    }
    tokio::fs::write(path, &text)
        .await
        .map_err(|e| ApiError::internal(format!("The file could not be saved: {e}")))?;
    file.exists = true;
    file.bytes = text.len() as u64;
    Ok(file)
}
