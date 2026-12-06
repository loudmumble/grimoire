use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio::sync::Semaphore;
use tokio::task::JoinSet;
use walkdir::WalkDir;

use std::sync::OnceLock;
use reqwest::Client;

static CLIENT: OnceLock<Client> = OnceLock::new();

fn get_client() -> &'static Client {
    CLIENT.get_or_init(|| {
        Client::builder()
            .timeout(std::time::Duration::from_secs(60))
            .build()
            .expect("Failed to create reqwest client")
    })
}

// ─── DB ───────────────────────────────────────────────────────────────────────

fn db_path(vault: &str) -> PathBuf {
    Path::new(vault).join(".grimoire").join("grimoire.db")
}

fn open_db(vault: &str) -> Result<Connection, String> {
    let path = db_path(vault);
    std::fs::create_dir_all(
        path.parent()
            .ok_or("Invalid database path: no parent directory")?,
    )
    .map_err(|e| e.to_string())?;
    let conn = Connection::open(&path).map_err(|e| e.to_string())?;
    
    // Migration: Add embed_model column if it doesn't exist
    let _ = conn.execute("ALTER TABLE embeddings ADD COLUMN embed_model TEXT NOT NULL DEFAULT ''", []);

    conn.execute_batch(
        "PRAGMA journal_mode=WAL;
         CREATE TABLE IF NOT EXISTS embeddings (
             note_path    TEXT PRIMARY KEY,
             content_hash TEXT NOT NULL,
             embed_model  TEXT NOT NULL,
             embedding    BLOB NOT NULL,
             updated_at   INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS extractions (
             note_path    TEXT PRIMARY KEY,
             content_hash TEXT NOT NULL,
             extraction   TEXT NOT NULL,
             updated_at   INTEGER NOT NULL
         );",
    )
    .map_err(|e| e.to_string())?;
    Ok(conn)
}

fn content_hash(content: &str) -> String {
    let mut h = Sha256::new();
    h.update(content.as_bytes());
    format!("{:x}", h.finalize())
}

fn vec_to_blob(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|f| f.to_le_bytes()).collect()
}

fn blob_to_vec(blob: &[u8]) -> Vec<f32> {
    blob.chunks_exact(4)
        .map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]]))
        .collect()
}

fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let dot: f32 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    let ma: f32 = a.iter().map(|x| x * x).sum::<f32>().sqrt();
    let mb: f32 = b.iter().map(|x| x * x).sum::<f32>().sqrt();
    if ma == 0.0 || mb == 0.0 {
        0.0
    } else {
        dot / (ma * mb)
    }
}

fn now_secs() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}

/// Deletes embedding rows whose `note_path` is no longer in `entries` (notes removed since the
/// last index — e.g. consolidating a vault from 10k notes down to 5k). Returns the count pruned.
///
/// MUST run on every index pass. If skipped (the historical bug: an early-return when nothing
/// needed re-embedding, which is exactly the delete-only case where survivors are byte-identical),
/// deleted notes' embeddings linger and pollute `semantic_search` — dead notes rank high and crowd
/// out real hits — while `get_index_stats` cross-references live files so the count looks fine,
/// hiding the corruption. See the regression test below.
fn prune_orphaned_embeddings(conn: &Connection, entries: &[String]) -> usize {
    let entry_set: std::collections::HashSet<&str> = entries.iter().map(|s| s.as_str()).collect();
    let stale: Vec<String> = match conn.prepare("SELECT note_path FROM embeddings") {
        Ok(mut stmt) => stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map(|rows| {
                rows.filter_map(|r| r.ok())
                    .filter(|p| !entry_set.contains(p.as_str()))
                    .collect()
            })
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    };
    for path in &stale {
        let _ = conn.execute("DELETE FROM embeddings WHERE note_path = ?1", params![path]);
    }
    stale.len()
}

// ─── Vault file helpers ───────────────────────────────────────────────────────

fn collect_notes(vault_root: &Path) -> Vec<String> {
    WalkDir::new(vault_root)
        .follow_links(false)
        .max_depth(8)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            if name.starts_with('.') { return false; }
            if e.file_type().is_dir() {
                let lower = name.to_lowercase();
                if super::SKIP_DIRS.iter().any(|d| lower == *d) { return false; }
                if e.depth() > 1 && e.path().join(".git").exists() { return false; }
            }
            true
        })
        .filter_map(|e| e.ok())
        .filter(|e| {
            let p = e.path();
            p.is_file()
                && p.extension().and_then(|x| x.to_str()) == Some("md")
                && !p.to_string_lossy().contains("/consolidated/")
        })
        .filter_map(|e| {
            let p = e.path();
            let rel = p
                .strip_prefix(vault_root)
                .ok()?
                .to_string_lossy()
                .replace('\\', "/");
            Some(rel)
        })
        .collect()
}

async fn get_embedding(url: &str, model: &str, text: &str) -> Result<Vec<f32>, String> {
    let client = get_client();
    
    let is_llamacpp = url.contains("11435") || url.contains("llama.cpp");
    
    let endpoints = if is_llamacpp {
        vec![
            (format!("{}/v1/embeddings", url), serde_json::json!({ "model": model, "input": text })),
            (format!("{}/embedding", url), serde_json::json!({ "model": model, "content": text })),
        ]
    } else {
        vec![
            (format!("{}/api/embed", url), serde_json::json!({ "model": model, "input": text })),
            // Legacy Ollama endpoint takes `prompt` (not `input`) and returns `embedding`.
            (format!("{}/api/embeddings", url), serde_json::json!({ "model": model, "prompt": text })),
            (format!("{}/embedding", url), serde_json::json!({ "model": model, "content": text })),
        ]
    };
    
    let mut last_err = String::new();
    for (endpoint, payload) in endpoints {
        let resp = client
            .post(&endpoint)
            .json(&payload)
            .send()
            .await;
        
        match resp {
            Ok(r) if r.status().is_success() => {
                let resp_json: serde_json::Value = r.json().await.map_err(|e| format!("Embed parse failed: {}", e))?;
                if let Some(embs) = resp_json.get("embeddings").and_then(|v| v.as_array()) {
                    if let Some(arr) = embs.first().and_then(|v| v.as_array()) {
                        let embedding: Vec<f32> = arr.iter().filter_map(|v| v.as_f64().map(|f| f as f32)).collect();
                        if !embedding.is_empty() {
                            return Ok(embedding);
                        }
                    }
                }
                if let Some(arr) = resp_json.get("embedding").and_then(|v| v.as_array()) {
                    let embedding: Vec<f32> = arr.iter().filter_map(|v| v.as_f64().map(|f| f as f32)).collect();
                    if !embedding.is_empty() {
                        return Ok(embedding);
                    }
                }
                if let Some(data) = resp_json.get("data").and_then(|v| v.as_array()) {
                    for d in data {
                        if let Some(arr) = d.get("embedding").and_then(|v| v.as_array()) {
                            let embedding: Vec<f32> = arr.iter().filter_map(|v| v.as_f64().map(|f| f as f32)).collect();
                            if !embedding.is_empty() {
                                return Ok(embedding);
                            }
                        }
                    }
                }
            }
            Ok(r) if r.status().as_u16() == 501 => {
                last_err = format!("Embeddings not enabled on server. For llama.cpp, restart with --embedding flag: {}", endpoint);
                continue;
            }
            Ok(r) => { last_err = format!("Embed request failed: {} - {}", r.status(), r.text().await.unwrap_or_default()); }
            Err(e) => { last_err = format!("Embed request failed: {}", e); }
        }
    }
    
    Err(last_err)
}

async fn generate_text(url: &str, model: &str, prompt: &str) -> Result<String, String> {
    let client = get_client();
    
    let is_llamacpp = url.contains("11435") || url.contains("llama.cpp");
    
    let (endpoint, payload) = if is_llamacpp {
        (
            format!("{}/v1/chat/completions", url),
            serde_json::json!({
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "stream": false,
                "temperature": 0.7,
                "max_tokens": 4096
            })
        )
    } else {
        (
            format!("{}/api/generate", url),
            serde_json::json!({
                "model": model,
                "prompt": prompt,
                "stream": false
            })
        )
    };
    
    let resp = client
        .post(&endpoint)
        .json(&payload)
        .send()
        .await
        .map_err(|e| format!("LLM request failed: {}", e))?;
    
    let resp_json: serde_json::Value = resp.json().await
        .map_err(|e| format!("LLM response parse failed: {}", e))?;
    
    let text = if is_llamacpp {
        resp_json
            .get("choices")
            .and_then(|c| c.as_array())
            .and_then(|a| a.first())
            .and_then(|c| c.get("message"))
            .and_then(|m| m.get("content"))
            .and_then(|c| c.as_str())
            .unwrap_or("")
            .to_string()
    } else {
        resp_json.get("response").and_then(|v| v.as_str()).unwrap_or("").to_string()
    };
    
    Ok(text)
}

// ─── index_vault ─────────────────────────────────────────────────────────────

#[derive(Serialize, Clone)]
pub struct IndexProgress {
    pub indexed: usize,
    pub skipped: usize,
    pub total: usize,
    pub current_path: String,
}

pub trait ProgressReporter: Send + Sync {
    fn report(&self, progress: IndexProgress);
}

pub async fn index_vault_core(
    vault: String,
    ollama_url: String,
    embed_model: String,
    reporter: Option<Box<dyn ProgressReporter>>,
) -> Result<usize, String> {
    let vault_root = Path::new(&vault).to_path_buf();
    let entries = collect_notes(&vault_root);
    let total = entries.len();
    let mut indexed = 0usize;
    let mut skipped = 0usize;

    eprintln!("[grimoire] starting index_vault for {} notes", total);

    let conn = open_db(&vault)?;

    // Incremental: drop embeddings for notes that no longer exist, then skip
    // every note whose content hash and model are unchanged. The previous
    // "DELETE FROM embeddings" made the hash check dead code (every note was
    // re-embedded on every run) and left an EMPTY index whenever the embedding
    // server failed mid-run (P1-7). New rows are written in one transaction
    // below, so a failed run leaves the previous embeddings intact.
    let pruned = prune_orphaned_embeddings(&conn, &entries);
    if pruned > 0 {
        eprintln!("[grimoire] pruned {} embeddings for deleted notes", pruned);
    }

    let mut to_index = Vec::new();

    for path in &entries {
        let full_path = vault_root.join(path);
        let content = match std::fs::read(&full_path) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
            Err(e) => {
                eprintln!("[grimoire] failed to read note {}: {}", path, e);
                skipped += 1;
                continue;
            }
        };

        if content.trim().is_empty() {
            skipped += 1;
            continue;
        }

        let hash = content_hash(&content);

        let up_to_date: bool = conn
            .query_row(
                "SELECT 1 FROM embeddings WHERE note_path = ?1 AND content_hash = ?2 AND embed_model = ?3",
                params![path, hash, embed_model],
                |_| Ok(true),
            )
            .unwrap_or(false);

        if up_to_date {
            skipped += 1;
            if skipped % 50 == 0 || skipped == total {
                if let Some(ref r) = reporter {
                    r.report(IndexProgress {
                        indexed,
                        skipped,
                        total,
                        current_path: path.clone(),
                    });
                }
            }
            continue;
        }

        to_index.push((path.clone(), content, hash));
    }

    // Only new or changed notes reach this point.
    let mut set = JoinSet::new();
    let semaphore = Arc::new(Semaphore::new(5));
    let ollama_url = Arc::new(ollama_url);
    let embed_model = Arc::new(embed_model);
    let mut pending_embeddings = Vec::new();

    for (path, content, hash) in to_index {
        let sem = Arc::clone(&semaphore);
        let url = Arc::clone(&ollama_url);
        let model = Arc::clone(&embed_model);

        set.spawn(async move {
            let _permit = sem.acquire().await.map_err(|e| (String::new(), e.to_string()))?;
            
            let truncated_content = if content.len() > 15000 {
                let mut end = 15000;
                while end > 0 && !content.is_char_boundary(end) {
                    end -= 1;
                }
                &content[..end]
            } else {
                &content
            };

            match get_embedding(&url, &model, truncated_content).await {
                Ok(embedding) => Ok((path, hash, embedding)),
                Err(e) => Err((path, e)),
            }
        });
    }

    while let Some(res) = set.join_next().await {
        match res {
            Ok(Ok((path, hash, embedding))) => {
                indexed += 1;
                pending_embeddings.push((path.clone(), hash, embedding));
                if let Some(ref r) = reporter {
                    r.report(IndexProgress {
                        indexed,
                        skipped,
                        total,
                        current_path: path,
                    });
                }
            }
            Ok(Err((path, e))) => {
                eprintln!("[grimoire] embed error for {}: {}", path, e);
                skipped += 1;
            }
            Err(e) => {
                eprintln!("[grimoire] task join error: {}", e);
            }
        }
    }

    // Batch-write all new embeddings in a single transaction
    if !pending_embeddings.is_empty() {
        conn.execute("BEGIN TRANSACTION", []).map_err(|e| e.to_string())?;
        for (path, hash, embedding) in &pending_embeddings {
            let blob = vec_to_blob(embedding);
            conn.execute(
                "INSERT OR REPLACE INTO embeddings
                 (note_path, content_hash, embed_model, embedding, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![path, hash, embed_model, blob, now_secs()],
            )
            .map_err(|e| e.to_string())?;
        }
        conn.execute("COMMIT", []).map_err(|e| e.to_string())?;
    }

    if let Some(ref r) = reporter {
        r.report(IndexProgress {
            indexed,
            skipped,
            total,
            current_path: String::new(),
        });
    }

    Ok(indexed)
}

// ─── get_index_stats ─────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct IndexStats {
    pub indexed: usize,
    pub total: usize,
}

pub fn get_index_stats(vault: String) -> Result<IndexStats, String> {
    let vault_root = Path::new(&vault).to_path_buf();
    let entries = collect_notes(&vault_root);
    let total = entries.len();

    let conn = match open_db(&vault) {
        Ok(c) => c,
        Err(_) => return Ok(IndexStats { indexed: 0, total }),
    };

    // Only count embeddings for files that currently exist in the vault.
    // Deleted files leave orphaned rows in the DB, making indexed > total
    // without this cross-reference.
    let entry_set: std::collections::HashSet<String> = entries.into_iter().collect();
    let mut stmt = conn
        .prepare("SELECT note_path FROM embeddings")
        .map_err(|e| e.to_string())?;
    let indexed = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .filter(|path| entry_set.contains(path))
        .count();

    Ok(IndexStats { indexed, total })
}

// ─── semantic_search ─────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct SearchResult {
    pub path: String,
    pub title: String,
    pub score: f32,
    pub snippet: String,
}

pub async fn semantic_search(
    vault: String,
    ollama_url: String,
    embed_model: String,
    query: String,
    k: usize,
) -> Result<Vec<SearchResult>, String> {
    let conn = open_db(&vault)?;

    eprintln!("SemanticSearch: Querying model '{}' at '{}'", embed_model, ollama_url);
    let query_vec = get_embedding(&ollama_url, &embed_model, &query).await
        .map_err(|e| {
            let err = format!("Failed to get query embedding: {}", e);
            eprintln!("SemanticSearch Error: {}", err);
            err
        })?;

    let mut stmt = conn
        .prepare("SELECT note_path, embedding FROM embeddings WHERE embed_model = ?1")
        .map_err(|e| e.to_string())?;

    let rows: Vec<(String, Vec<u8>)> = stmt
        .query_map(params![embed_model], |row| {
            let path: String = row.get(0)?;
            let blob: Vec<u8> = row.get(1)?;
            Ok((path, blob))
        })
        .map_err(|e| e.to_string())?
        .filter_map(|r| r.ok())
        .collect();

    if rows.is_empty() {
        eprintln!("SemanticSearch: No embeddings found for model '{}'", embed_model);
        return Ok(vec![]);
    }

    let mut results: Vec<(String, f32)> = rows
        .into_iter()
        .filter_map(|(path, blob)| {
            let embedding = blob_to_vec(&blob);
            let score = cosine_similarity(&query_vec, &embedding);
            if score > 0.0 { Some((path, score)) } else { None }
        })
        .collect();

    results.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    results.truncate(k);

    let vault_root = Path::new(&vault);
    let canonical_vault = std::fs::canonicalize(vault_root).unwrap_or_else(|_| vault_root.to_path_buf());
    let out = results
        .into_iter()
        .filter_map(|(path, score)| {
            let rel = Path::new(&path);
            if rel.is_absolute()
                || rel.components().any(|c| matches!(c, std::path::Component::ParentDir | std::path::Component::RootDir | std::path::Component::Prefix(_)))
            {
                return None;
            }
            let joined = vault_root.join(rel);
            let content = match std::fs::canonicalize(&joined) {
                Ok(real) if real.starts_with(&canonical_vault) => {
                    std::fs::read_to_string(real).unwrap_or_default()
                }
                _ => String::new(),
            };
            let title = Path::new(&path)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            let snippet = content
                .lines()
                .filter(|l| {
                    !l.trim_start().starts_with("---")
                        && !l.trim().is_empty()
                        && !l.starts_with('#')
                        && !l.starts_with("tags:")
                })
                .take(2)
                .collect::<Vec<_>>()
                .join(" ");
            Some(SearchResult { path, title, score, snippet })
        })
        .collect();

    Ok(out)
}



#[cfg(test)]
mod prune_tests {
    use super::*;

    // Regression: consolidating a vault (deleting notes, survivors unchanged) must prune the
    // deleted notes' embeddings. Guards the "index 10k → consolidate to 5k → search breaks" bug.
    #[test]
    fn prune_removes_only_deleted_notes() {
        let dir = std::env::temp_dir().join(format!("grimoire_prune_{}", now_secs()));
        let vault = dir.to_string_lossy().to_string();
        let conn = open_db(&vault).expect("open_db");
        for p in ["a.md", "b.md", "c.md"] {
            conn.execute(
                "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![p, "h", "m", vec![0u8, 1, 2, 3], now_secs()],
            ).expect("insert");
        }
        // Consolidation: only a.md survives.
        let entries = vec!["a.md".to_string()];
        let pruned = prune_orphaned_embeddings(&conn, &entries);
        assert_eq!(pruned, 2, "should prune the two deleted notes");
        let remaining: i64 = conn
            .query_row("SELECT COUNT(*) FROM embeddings", [], |r| r.get(0))
            .expect("count");
        assert_eq!(remaining, 1, "only the surviving note's embedding remains");
        let _ = std::fs::remove_dir_all(&dir);
    }

    // Idempotent: pruning again with the same entries removes nothing.
    #[test]
    fn prune_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("grimoire_prune_idem_{}", now_secs()));
        let vault = dir.to_string_lossy().to_string();
        let conn = open_db(&vault).expect("open_db");
        conn.execute(
            "INSERT OR REPLACE INTO embeddings (note_path, content_hash, embed_model, embedding, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params!["keep.md", "h", "m", vec![9u8], now_secs()],
        ).expect("insert");
        let entries = vec!["keep.md".to_string()];
        assert_eq!(prune_orphaned_embeddings(&conn, &entries), 0);
        assert_eq!(prune_orphaned_embeddings(&conn, &entries), 0);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
