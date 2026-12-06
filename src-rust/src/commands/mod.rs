pub mod ai;
pub mod git;
pub mod search_index;

/// Write to an absolute path -- only used for exports (user picks path via save dialog).
/// Rejects paths containing `..` segments to prevent traversal.
pub fn write_absolute_file(path: String, content: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    // Must be absolute
    if !p.is_absolute() {
        return Err("write_absolute_file requires an absolute path".into());
    }
    // Reject any ".." component
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Path must not contain '..' segments".into());
    }
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, content).map_err(|e| e.to_string())
}

pub fn copy_file_to_vault(src: String, vault: String, dest_relative: String) -> Result<String, String> {
    let src_path = std::path::Path::new(&src);

    // Source must be absolute and not contain traversal segments
    if !src_path.is_absolute() {
        return Err("copy_file_to_vault source must be an absolute path".into());
    }
    if src_path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Source path must not contain '..' segments".into());
    }
    if !src_path.is_file() {
        return Err("Source path is not a file".into());
    }

    // Route destination through resolve() to prevent path traversal
    let dest_full = resolve(&vault, &dest_relative)?;

    // Ensure dest dir exists
    if let Some(parent) = dest_full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    // If dest already exists, add a suffix
    let final_dest = if dest_full.exists() {
        let stem = dest_full.file_stem().unwrap_or_default().to_string_lossy();
        let ext = dest_full.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let parent = dest_full.parent().ok_or("Invalid destination path")?;
        let mut candidate = dest_full.clone();
        let mut n = 1u32;
        while candidate.exists() {
            candidate = parent.join(format!("{}-{}{}", stem, n, ext));
            n += 1;
        }
        candidate
    } else {
        dest_full
    };

    std::fs::copy(src_path, &final_dest).map_err(|e| e.to_string())?;

    // Return the relative path within the vault (use canonical vault for comparison
    // since resolve() returns canonical paths)
    let canonical_vault = std::path::Path::new(&vault)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let rel = final_dest
        .strip_prefix(&canonical_vault)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(rel)
}

/// Write raw binary data (base64-encoded) to a file inside the vault.
/// Used for saving pasted clipboard images and other binary attachments.
pub fn write_binary_to_vault(vault: String, dest_relative: String, base64_data: String) -> Result<String, String> {
    use base64::Engine;
    let dest_full = resolve(&vault, &dest_relative)?;

    if let Some(parent) = dest_full.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }

    // De-duplicate filename if it already exists
    let final_dest = if dest_full.exists() {
        let stem = dest_full.file_stem().unwrap_or_default().to_string_lossy();
        let ext = dest_full.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let parent = dest_full.parent().ok_or("Invalid destination path")?;
        let mut candidate = dest_full.clone();
        let mut n = 1u32;
        while candidate.exists() {
            candidate = parent.join(format!("{}-{}{}", stem, n, ext));
            n += 1;
        }
        candidate
    } else {
        dest_full
    };

    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&base64_data)
        .map_err(|e| format!("Invalid base64: {}", e))?;

    std::fs::write(&final_dest, bytes).map_err(|e| e.to_string())?;

    let canonical_vault = std::path::Path::new(&vault)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let rel = final_dest
        .strip_prefix(&canonical_vault)
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    Ok(rel)
}

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

/// Cross-platform helper to open a file/directory with the default system handler.
fn open_path(path: &str) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let cmd = "xdg-open";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(target_os = "android")]
    let cmd = "am";

    #[cfg(target_os = "android")]
    let args: Vec<&str> = vec!["start", "-a", "android.intent.action.VIEW", "-d", path];
    #[cfg(not(target_os = "android"))]
    let args: Vec<&str> = vec![path];

    std::process::Command::new(cmd)
        .args(&args)
        .spawn()
        .map_err(|e| format!("Failed to open with system handler: {}", e))?;
    Ok(())
}
use walkdir::WalkDir;

#[derive(Debug, Serialize, Deserialize)]
pub struct VaultEntry {
    pub path: String,      // relative path from vault root (e.g. "folder/note.md")
    pub name: String,      // filename only
    pub content: String,   // empty for listing; populated on-demand via read_file
    pub modified: u64,     // unix timestamp ms
    pub size: u64,         // file size in bytes (for large-file handling)
    pub tags: Vec<String>,
    pub word_count: u32,
    #[serde(default)]
    pub is_dir: bool,
}

/// Extract tags from frontmatter (YAML tags: [...] or tags:\n  - ...) and inline #tags.
fn extract_tags(content: &str) -> Vec<String> {
    let mut tags = Vec::new();

    // Try YAML frontmatter
    if content.starts_with("---\n") {
        if let Some(end) = content[4..].find("\n---") {
            let fm = &content[4..4 + end];
            // tags: [a, b, c]
            if let Some(cap) = fm.lines().find(|l| l.trim_start().starts_with("tags:") && l.contains('[')) {
                if let Some(start) = cap.find('[') {
                    if let Some(rel_end) = cap[start + 1..].find(']') {
                        for tag in cap[start + 1..start + 1 + rel_end].split(',') {
                            let t = tag.trim().trim_matches(|c| c == '\'' || c == '"');
                            if !t.is_empty() {
                                tags.push(t.to_string());
                            }
                        }
                    }
                }
            }
            // tags:\n  - foo\n  - bar
            let mut in_tags = false;
            for line in fm.lines() {
                if line.trim_start().starts_with("tags:") && !line.contains('[') {
                    in_tags = true;
                    continue;
                }
                if in_tags {
                    let trimmed = line.trim_start();
                    if trimmed.starts_with("- ") {
                        let t = trimmed[2..].trim();
                        if !t.is_empty() {
                            tags.push(t.to_string());
                        }
                    } else {
                        in_tags = false;
                    }
                }
            }
        }
    }

    // Inline #tags (skip code blocks)
    let mut in_code_block = false;
    for line in content.lines() {
        if line.trim_start().starts_with("```") {
            in_code_block = !in_code_block;
            continue;
        }
        if in_code_block {
            continue;
        }
        // Match #tag patterns
        let bytes = line.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'#' && (i == 0 || bytes[i - 1].is_ascii_whitespace()) {
                let start = i + 1;
                let mut end = start;
                while end < bytes.len() && (bytes[end].is_ascii_alphanumeric() || bytes[end] == b'_' || bytes[end] == b'-' || bytes[end] == b'/') {
                    end += 1;
                }
                if end > start {
                    let tag = &line[start..end];
                    if !tags.iter().any(|t| t == tag) {
                        tags.push(tag.to_string());
                    }
                }
                i = end;
            } else {
                i += 1;
            }
        }
    }
    tags
}

/// Count words in content (skip code blocks and markdown syntax).
fn count_words(content: &str) -> u32 {
    let mut count = 0u32;
    let mut in_code_block = false;
    for line in content.lines() {
        if line.trim_start().starts_with("```") {
            in_code_block = !in_code_block;
            continue;
        }
        if in_code_block {
            continue;
        }
        count += line.split_whitespace().count() as u32;
    }
    count
}

fn resolve(vault: &str, relative: &str) -> Result<PathBuf, String> {
    let vault_path = Path::new(vault);
    let full = vault_path.join(relative);

    // Reject any ".." component as an early safety layer
    if full.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Path must not contain '..' segments".into());
    }

    // Canonicalize vault root (must always exist)
    let canonical_vault = vault_path.canonicalize().map_err(|e| e.to_string())?;

    // For existing files: canonicalize the full path directly
    // For new files: canonicalize the parent, then append the filename
    let canonical_full = if full.exists() {
        full.canonicalize().map_err(|e| e.to_string())?
    } else {
        let parent = full.parent().ok_or("Invalid path: no parent directory")?;
        let file_name = full.file_name().ok_or("Invalid path: no file name")?;
        let canonical_parent = parent.canonicalize().map_err(|e| {
            format!("Parent directory does not exist: {}", e)
        })?;
        canonical_parent.join(file_name)
    };

    if !canonical_full.starts_with(&canonical_vault) {
        return Err("Path escapes vault root".into());
    }
    Ok(canonical_full)
}

/// Directories to always skip during vault traversal (case-insensitive comparison).
pub const SKIP_DIRS: &[&str] = &[
    "node_modules", "target", "dist", "build", ".git", "__pycache__",
    ".cargo", ".rustup", "vendor", "venv", ".venv", ".tox",
    ".grimoire", ".obsidian", ".trash",
];

/// Maximum number of files to return from vault listing.
/// Prevents UI freeze on pathological vaults (e.g., vaults containing
/// CVE databases, cloned repos with 100K+ markdown files).
const MAX_VAULT_FILES: usize = 1_000_000;

// Skip files larger than this during search to keep UI responsive.
const MAX_FILE_SIZE_FOR_SEARCH: u64 = 1_048_576;

pub fn list_vault_files(path: String, detect_all_extensions: Option<bool>) -> Result<Vec<VaultEntry>, String> {
    let vault_root = Path::new(&path);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }

    let all_ext = detect_all_extensions.unwrap_or(false);

    let mut entries = Vec::new();
    for entry in WalkDir::new(vault_root)
        .follow_links(true)
        .max_depth(16)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            let lower = name.to_lowercase();
            if SKIP_DIRS.iter().any(|d| lower == *d) {
                return false;
            }
            true
        })
        .filter_map(|e| {
            if let Err(err) = e {
                eprintln!("Warning: skip entry in vault scan due to error: {}", err);
                return None;
            }
            e.ok()
        })
    {
        let p = entry.path();
        
        if p.is_dir() {
            let relative = p
                .strip_prefix(vault_root)
                .unwrap_or(Path::new(""))
                .to_string_lossy()
                .replace('\\', "/");
            if !relative.is_empty() {
                entries.push(VaultEntry {
                    path: relative.clone(),
                    name: p.file_name().unwrap_or_default().to_string_lossy().to_string(),
                    content: String::new(),
                    modified: 0,
                    size: 0,
                    tags: Vec::new(),
                    word_count: 0,
                    is_dir: true,
                });
            }
            continue;
        }

        if !p.is_file() {
            continue;
        }

        if !all_ext {
            if p.extension().and_then(|e| e.to_str()) != Some("md") {
                continue;
            }
        }

        let relative = p
            .strip_prefix(vault_root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");

        let meta = p.metadata().ok();
        let modified = meta.as_ref()
            .and_then(|m| m.modified().ok())
            .map(|t| {
                t.duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_millis() as u64
            })
            .unwrap_or(0);
        let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);

        entries.push(VaultEntry {
            path: relative,
            name: p.file_name().unwrap_or_default().to_string_lossy().to_string(),
            content: String::new(),
            modified,
            size,
            tags: Vec::new(),
            word_count: 0,
            is_dir: false,
        });
    }

    // Separate directories from files — directories must ALWAYS be included
    // in the result regardless of the MAX_VAULT_FILES cap.
    // Directories have modified=0, so sorting by modified would push them to the end
    // and truncate would drop them, making empty folders invisible in the sidebar.
    let (dirs, mut files): (Vec<VaultEntry>, Vec<VaultEntry>) = entries.into_iter().partition(|e| e.is_dir);

    // Sort files newest first
    files.sort_by(|a, b| b.modified.cmp(&a.modified));

    // Cap files at MAX_VAULT_FILES
    if files.len() > MAX_VAULT_FILES {
        eprintln!(
            "Warning: vault has {} files, showing the {} most recent. \
             Consider moving large datasets out of the vault.",
            files.len(), MAX_VAULT_FILES
        );
        files.truncate(MAX_VAULT_FILES);
    } else if files.len() > 50_000 {
        eprintln!(
            "Note: vault has {} files (approaching limit of {}). Performance may degrade.",
            files.len(), MAX_VAULT_FILES
        );
    }

    // Always return ALL directories + capped files
    let mut result = dirs;
    result.extend(files);
    Ok(result)
}

/// Read a single file and extract its tags + word count (for lazy metadata population).
pub fn read_file_metadata(vault: String, path: String) -> Result<VaultEntry, String> {
    let full = resolve(&vault, &path)?;
    let content = fs::read_to_string(&full).map_err(|e| e.to_string())?;
    let tags = extract_tags(&content);
    let wc = count_words(&content);
    let modified = full
        .metadata()
        .and_then(|m| m.modified())
        .map(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64
        })
        .unwrap_or(0);
    let size = full.metadata().map(|m| m.len()).unwrap_or(0);
    Ok(VaultEntry {
        path: path.clone(),
        name: full.file_name().unwrap_or_default().to_string_lossy().to_string(),
        content: String::new(),
        modified,
        size,
        tags,
        word_count: wc,
        is_dir: false,
    })
}

/// Scan all vault files for tags in the background. Returns a map of path → tags.
pub fn scan_vault_tags(path: String) -> Result<Vec<(String, Vec<String>, u32)>, String> {
    let vault_root = Path::new(&path);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }

    let mut results = Vec::new();
    for entry in WalkDir::new(vault_root)
        .follow_links(true)
        .max_depth(16)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            let lower = name.to_lowercase();
            if SKIP_DIRS.iter().any(|d| lower == *d) { return false; }
            true
        })
        .filter_map(|e| {
            if let Err(err) = e {
                eprintln!("Warning: skip entry in vault tag scan due to error: {}", err);
                return None;
            }
            e.ok()
        })
    {
        let p = entry.path();
        if !p.is_file() { continue; }
        if p.extension().and_then(|e| e.to_str()) != Some("md") { continue; }

        let relative = p.strip_prefix(vault_root)
            .map(|r| r.to_string_lossy().replace('\\', "/"))
            .unwrap_or_default();

        // Whole file (lossy UTF-8): tags near the end of long notes were
        // missed when only the first 64 KB was read. CRLF is normalised so
        // Windows-edited frontmatter parses.
        let content = match std::fs::read(p) {
            Ok(bytes) => String::from_utf8_lossy(&bytes).replace("\r\n", "\n"),
            Err(_) => continue,
        };
        let tags = extract_tags(&content);
        let wc = count_words(&content);
        if !tags.is_empty() || wc > 0 {
            results.push((relative, tags, wc));
        }
    }
    Ok(results)
}

#[derive(Debug, Serialize, Deserialize)]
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

    let vault_path = std::path::PathBuf::from(&vault);
    search_index::ensure_search_index(&vault_path)?;

    Ok(search_index::search_with_index(&query, cs, max))
}

pub fn build_search_index(vault: String) -> Result<usize, String> {
    let vault_root = Path::new(&vault);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", vault));
    }
    let vault_path = std::path::PathBuf::from(&vault);
    search_index::ensure_search_index(&vault_path)
}

pub fn read_file(vault: String, path: String) -> Result<String, String> {
    let full = resolve(&vault, &path)?;
    fs::read_to_string(&full).map_err(|e| e.to_string())
}

pub fn write_file(vault: String, path: String, content: String) -> Result<(), String> {
    let full = resolve(&vault, &path)?;
    if let Some(parent) = full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&full, content).map_err(|e| e.to_string())
}

pub fn delete_file(vault: String, path: String) -> Result<(), String> {
    let full = resolve(&vault, &path)?;
    fs::remove_file(&full).map_err(|e| e.to_string())
}

pub fn rename_file(vault: String, old_path: String, new_path: String) -> Result<(), String> {
    let old_full = resolve(&vault, &old_path)?;
    let new_full = resolve(&vault, &new_path)?;
    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&old_full, &new_full).map_err(|e| e.to_string())
}

pub fn create_folder(vault: String, path: String) -> Result<(), String> {
    let full = resolve(&vault, &path)?;
    fs::create_dir_all(&full).map_err(|e| e.to_string())
}

pub fn list_plugins(vault: String) -> Result<Vec<String>, String> {
    let plugin_dir = Path::new(&vault).join(".grimoire").join("plugins");
    if !plugin_dir.is_dir() {
        return Ok(vec![]);
    }
    let entries = fs::read_dir(&plugin_dir).map_err(|e| e.to_string())?;
    let mut files: Vec<String> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.is_file() && p.extension().and_then(|x| x.to_str()) == Some("js") {
                p.file_name().map(|n| n.to_string_lossy().to_string())
            } else {
                None
            }
        })
        .collect();
    files.sort();
    Ok(files)
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SnippetEntry {
    pub name: String,
    pub css: String,
}

pub fn list_snippets(vault: String) -> Result<Vec<SnippetEntry>, String> {
    let snippet_dir = Path::new(&vault).join(".grimoire").join("snippets");
    if !snippet_dir.is_dir() {
        return Ok(vec![]);
    }
    let entries = fs::read_dir(&snippet_dir).map_err(|e| e.to_string())?;
    let mut snippets: Vec<SnippetEntry> = entries
        .filter_map(|e| e.ok())
        .filter_map(|e| {
            let p = e.path();
            if p.is_file() && p.extension().and_then(|x| x.to_str()) == Some("css") {
                let name = p.file_name()?.to_string_lossy().to_string();
                let css = fs::read_to_string(&p).unwrap_or_default();
                Some(SnippetEntry { name, css })
            } else {
                None
            }
        })
        .collect();
    snippets.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(snippets)
}

pub fn show_in_explorer(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    // Must be absolute, no traversal, and must exist
    if !p.is_absolute() {
        return Err("show_in_explorer requires an absolute path".into());
    }
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Path must not contain '..' segments".into());
    }
    let dir = if p.is_dir() { p.to_path_buf() } else { p.parent().unwrap_or(p).to_path_buf() };
    if !dir.exists() {
        return Err("Directory does not exist".into());
    }
    open_path(dir.to_string_lossy().as_ref())?;
    Ok(())
}

pub fn open_in_default_app(path: String) -> Result<(), String> {
    let p = std::path::Path::new(&path);
    // Must be absolute, no traversal, and must exist on disk
    if !p.is_absolute() {
        return Err("open_in_default_app requires an absolute path".into());
    }
    if p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Path must not contain '..' segments".into());
    }
    if !p.exists() {
        return Err("Path does not exist".into());
    }
    open_path(&path)?;
    Ok(())
}

/// move_file delegates to rename_file -- they are identical operations.
pub fn move_file(vault: String, old_path: String, new_path: String) -> Result<(), String> {
    rename_file(vault, old_path, new_path)
}

pub fn export_pdf(
    html_content: String,
    output_path: String,
    page_size: Option<String>,
    landscape: Option<bool>,
    _margin_type: Option<String>,
    scale: Option<f64>,
) -> Result<String, String> {
    let out_p = std::path::Path::new(&output_path);
    if !out_p.is_absolute() {
        return Err("export_pdf output_path must be absolute".into());
    }
    if out_p.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return Err("Output path must not contain '..' segments".into());
    }

    let tmp_dir = std::env::temp_dir();
    let tmp_html = tmp_dir.join(format!(
        "grimoire_export_{}.html",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis()
    ));
    fs::write(&tmp_html, &html_content).map_err(|e| e.to_string())?;

    let html_path = tmp_html.to_string_lossy().to_string();
    let page = page_size.as_deref().unwrap_or("A4");

    let mut weasy_args: Vec<String> = vec![html_path.clone(), output_path.clone()];
    if landscape.unwrap_or(false) {
        weasy_args.push("--presentational-hints".into());
    }
    weasy_args.push("--stylesheet".into());
    weasy_args.push(format!("@page {{ size: {} {}; }}", page, if landscape.unwrap_or(false) { "landscape" } else { "portrait" }));

    let weasyprint = std::process::Command::new("weasyprint")
        .args(&weasy_args)
        .output();

    if let Ok(out) = weasyprint {
        if out.status.success() {
            let _ = fs::remove_file(&tmp_html);
            return Ok(output_path);
        }
    }

    let mut wk_args: Vec<String> = vec![
        "--encoding".into(),
        "utf-8".into(),
        "--disable-javascript".into(),
        "--page-size".into(),
        page.into(),
    ];
    if landscape.unwrap_or(false) {
        wk_args.push("--orientation".into());
        wk_args.push("Landscape".into());
    }
    if let Some(s) = scale {
        wk_args.push("--zoom".into());
        wk_args.push(format!("{}", s));
    }
    wk_args.push(html_path.clone());
    wk_args.push(output_path.clone());

    let wkhtmltopdf = std::process::Command::new("wkhtmltopdf")
        .args(&wk_args)
        .output();

    if let Ok(out) = wkhtmltopdf {
        if out.status.success() {
            let _ = fs::remove_file(&tmp_html);
            return Ok(output_path);
        }
    }

    let html_output = std::path::Path::new(&output_path).with_extension("html");
    let html_output_str = html_output.to_string_lossy().to_string();
    match fs::copy(&tmp_html, &html_output_str) {
        Ok(_) => {
            let _ = fs::remove_file(&tmp_html);
            Err(format!(
                "No PDF renderer found (tried weasyprint, wkhtmltopdf). Saved HTML to: {}",
                html_output_str
            ))
        }
        Err(e) => {
            let _ = fs::remove_file(&tmp_html);
            Err(format!("Failed to save fallback HTML: {}", e))
        }
    }
}

/// Rename a folder (moves it to a new name under the same parent)
pub fn rename_folder(vault: String, old_path: String, new_path: String) -> Result<(), String> {
    let old_full = resolve(&vault, &old_path)?;
    let new_full = resolve(&vault, &new_path)?;
    if !old_full.is_dir() {
        return Err(format!("Not a directory: {}", old_path));
    }
    if new_full.exists() {
        return Err(format!("Target already exists: {}", new_path));
    }
    if let Some(parent) = new_full.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&old_full, &new_full).map_err(|e| e.to_string())
}

/// Delete a folder, but only if it is empty
pub fn delete_folder(vault: String, path: String) -> Result<(), String> {
    let full = resolve(&vault, &path)?;
    if !full.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }
    // Check if folder is empty (no files or subdirs)
    let entries: Vec<_> = fs::read_dir(&full)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok())
        .collect();
    if !entries.is_empty() {
        return Err("Folder is not empty. Move or delete its contents first.".into());
    }
    fs::remove_dir(&full).map_err(|e| e.to_string())
}

/// List subfolders in the vault for the "Move to..." UI
pub fn list_vault_folders(path: String) -> Result<Vec<String>, String> {
    let vault_root = Path::new(&path);
    if !vault_root.is_dir() {
        return Err(format!("Not a directory: {}", path));
    }

    let mut folders = Vec::new();
    folders.push(String::new()); // root folder
    for entry in WalkDir::new(vault_root)
        .follow_links(true)
        .max_depth(16)
        .into_iter()
        .filter_entry(|e| {
            let name = e.file_name().to_string_lossy();
            let lower = name.to_lowercase();
            if SKIP_DIRS.iter().any(|d| lower == *d) { return false; }
            true
        })
        .filter_map(|e| {
            if let Err(err) = e {
                eprintln!("Warning: skip entry in vault folder listing due to error: {}", err);
                return None;
            }
            e.ok()
        })
    {
        let p = entry.path();
        if !p.is_dir() {
            continue;
        }
        let relative = p
            .strip_prefix(vault_root)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        if !relative.is_empty() {
            folders.push(relative);
        }
    }

    folders.sort();
    Ok(folders)
}
