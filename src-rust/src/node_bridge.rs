use napi_derive::napi;
use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ThreadsafeFunction, ErrorStrategy, ThreadsafeFunctionCallMode};
use serde_json::Value;
use crate::commands::ai as ai_core;
use crate::commands::{search_vault, build_search_index, search_index, vault_scan};

pub struct NodeReporter {
    pub callback: ThreadsafeFunction<Value, ErrorStrategy::Fatal>,
}

impl ai_core::ProgressReporter for NodeReporter {
    fn report(&self, progress: ai_core::IndexProgress) {
        let val = serde_json::to_value(progress).unwrap();
        self.callback.call(val, ThreadsafeFunctionCallMode::NonBlocking);
    }
}

#[napi]
pub async fn rust_search_vault(
    vault: String,
    query: String,
    case_sensitive: Option<bool>,
    max_results: Option<u32>,
) -> Result<Value> {
    let result = tokio::task::spawn_blocking(move || {
        search_vault(vault, query, case_sensitive, max_results)
    }).await.map_err(|e| Error::from_reason(e.to_string()))?;
    result.map_err(Error::from_reason).and_then(|r| serde_json::to_value(r).map_err(|e| Error::from_reason(e.to_string())))
}

/// Embedding count for notes that still exist, and the vault's note count.
#[napi]
pub fn rust_get_index_stats(vault: String) -> Result<Value> {
    let stats = ai_core::get_index_stats(vault).map_err(Error::from_reason)?;
    serde_json::to_value(stats).map_err(|e| Error::from_reason(e.to_string()))
}

/// Mark the search file list stale (call when the vault changes on disk).
#[napi]
pub fn rust_invalidate_search_index() {
    search_index::invalidate_search_index();
}

#[napi]
pub async fn rust_build_search_index(vault: String) -> Result<u32> {
    let result = tokio::task::spawn_blocking(move || {
        build_search_index(vault)
    }).await.map_err(|e| Error::from_reason(e.to_string()))?;
    result.map_err(Error::from_reason).map(|c| c as u32)
}

#[napi]
pub async fn rust_index_vault(
    vault: String,
    ollama_url: String,
    embed_model: String,
    progress_cb: Option<ThreadsafeFunction<Value, ErrorStrategy::Fatal>>,
) -> Result<u32> {
    let reporter: Option<Box<dyn ai_core::ProgressReporter>> = progress_cb.map(|cb| {
        Box::new(NodeReporter { callback: cb }) as Box<dyn ai_core::ProgressReporter>
    });

    let count = ai_core::index_vault_core(vault, ollama_url, embed_model, reporter)
        .await
        .map_err(Error::from_reason)?;
    
    Ok(count as u32)
}

#[napi]
pub async fn rust_semantic_search(
    vault: String,
    ollama_url: String,
    embed_model: String,
    query: String,
    k: u32,
) -> Result<Value> {
    let results = ai_core::semantic_search(
        vault,
        ollama_url,
        embed_model,
        query,
        k as usize,
    ).await.map_err(Error::from_reason)?;
    
    serde_json::to_value(results).map_err(|e| Error::from_reason(e.to_string()))
}

#[napi]
pub async fn rust_hybrid_rag_search(
    vault: String,
    ollama_url: String,
    embed_model: String,
    query: String,
    k: u32,
) -> Result<Value> {
    let results = ai_core::hybrid_rag_search(
        vault,
        ollama_url,
        embed_model,
        query,
        k as usize,
    ).await.map_err(Error::from_reason)?;

    serde_json::to_value(results).map_err(|e| Error::from_reason(e.to_string()))
}

/// Every folder and file in the vault, as JSON: parsing one string is several
/// times faster than handing Node 50,000 objects one property at a time.
#[napi]
pub async fn rust_list_vault_files(
    vault: String,
    all_extensions: bool,
    show_hidden_folders: bool,
    show_hidden_files: bool,
) -> Result<String> {
    tokio::task::spawn_blocking(move || {
        let entries =
            vault_scan::list_vault_files(&vault, all_extensions, show_hidden_folders, show_hidden_files)?;
        serde_json::to_string(&entries).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| Error::from_reason(e.to_string()))?
    .map_err(Error::from_reason)
}

/// `[path, metadata]` for every Markdown note, as JSON.
#[napi]
pub async fn rust_scan_vault_meta(vault: String) -> Result<String> {
    tokio::task::spawn_blocking(move || serde_json::to_string(&vault_scan::scan_vault_meta(&vault)))
        .await
        .map_err(|e| Error::from_reason(e.to_string()))?
        .map_err(|e| Error::from_reason(e.to_string()))
}
