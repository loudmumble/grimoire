pub mod ai;
pub mod note_meta;
pub mod search_index;
pub mod vault_scan;

use serde::Serialize;
use std::path::{Path, PathBuf};

/// Directories to always skip during vault traversal (case-insensitive comparison).
pub const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", ".git", "__pycache__",
    ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
    ".grimoire", ".obsidian", ".trash",
];

// Skip files larger than this during search to keep UI responsive.
const MAX_FILE_SIZE_FOR_SEARCH: u64 = 1_048_576;

#[derive(Debug, Serialize)]
pub struct SearchMatch {
    pub path: String,
    pub line_number: u32,
    pub line_text: String,
    pub match_start: u32,
    pub match_end: u32,
}

pub fn search_vault(
    vault: String,
    query: String,
    case_sensitive: Option<bool>,
    max_results: Option<u32>,
) -> Result<Vec<SearchMatch>, String> {
    if query.is_empty() {
        return Ok(vec![]);
    }
    let vault_root = Path::new(&vault);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", vault));
    }
    let cs = case_sensitive.unwrap_or(false);
    let max = max_results.unwrap_or(500) as usize;

    let vault_path = PathBuf::from(&vault);
    search_index::ensure_search_index(&vault_path)?;

    Ok(search_index::search_with_index(&query, cs, max))
}

pub fn build_search_index(vault: String) -> Result<usize, String> {
    let vault_root = Path::new(&vault);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", vault));
    }
    let vault_path = PathBuf::from(&vault);
    search_index::ensure_search_index(&vault_path)
}
