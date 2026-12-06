use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;
use walkdir::WalkDir;

use super::{SearchMatch, SKIP_DIRS, MAX_FILE_SIZE_FOR_SEARCH};

static CURRENT_VAULT: OnceLock<Mutex<PathBuf>> = OnceLock::new();

#[derive(Clone)]
struct FileMeta {
    relative: String,
    full_path: PathBuf,
    modified: SystemTime,
    size: u64,
}

fn fuzzy_score(needle: &str, haystack: &str) -> Option<(i64, u32, u32)> {
    if needle.is_empty() {
        return Some((0, 0, 0));
    }
    let n: Vec<char> = needle.chars().map(|c| c.to_ascii_lowercase()).collect();
    let h: Vec<char> = haystack.chars().map(|c| c.to_ascii_lowercase()).collect();
    if n.len() > h.len() { return None; }

    let mut score: i64 = 0;
    let mut ni = 0;
    let mut first_pos = 0;
    let mut prev_matched = false;

    for hi in 0..h.len() {
        if h[hi] == n[ni] {
            if ni == 0 { first_pos = hi; }
            score += 10;
            if prev_matched { score += 15; }
            if hi == 0 || matches!(h[hi - 1], ' ' | '/' | '_' | '-' | '.' | ':') { score += 20; }
            prev_matched = true;
            ni += 1;
            if ni == n.len() {
                if first_pos == 0 { score += 25; }
                return Some((score, first_pos as u32, (first_pos + n.len()) as u32));
            }
        } else {
            prev_matched = false;
        }
    }
    None
}

struct SearchIndex {
    vault_path: PathBuf,
    files: Vec<FileMeta>,
    built_at: Option<SystemTime>,
}

impl SearchIndex {
    fn new(vault_path: &Path) -> Self {
        Self {
            vault_path: vault_path.to_path_buf(),
            files: Vec::new(),
            built_at: None,
        }
    }

    fn build(&mut self) -> Result<usize, String> {
        let vault_root = self.vault_path.clone();
        if !vault_root.is_dir() {
            return Err(format!("Not a directory: {}", vault_root.display()));
        }

        self.files.clear();

        let text_exts: &[&str] = &[
            "md", "txt", "markdown", "mdown", "mkdn", "mdwn", "org", "rst",
            "adoc", "asciidoc", "tex", "wiki", "mediawiki", "textile",
            "html", "htm", "xml", "json", "yaml", "yml", "toml", "ini", "cfg",
            "csv", "tsv", "log", "sh", "bash", "zsh", "fish", "py", "rb", "rs",
            "js", "ts", "jsx", "tsx", "css", "scss", "less", "go", "c", "cpp",
            "h", "hpp", "java", "kt", "swift", "r", "lua", "pl", "pm",
            "sql", "graphql", "proto",
        ];

        let mut count = 0;

        for entry in WalkDir::new(&vault_root)
            .follow_links(false)
            .max_depth(16)
            .into_iter()
            .filter_entry(|e| {
                let name = e.file_name().to_string_lossy();
                let lower = name.to_lowercase();
                !SKIP_DIRS.iter().any(|d| lower == *d)
            })
            .filter_map(|e| e.ok())
        {
            let p = entry.path();
            if !p.is_file() { continue; }
            let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            if !text_exts.contains(&ext.as_str()) { continue; }
            let meta = match p.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.len() > MAX_FILE_SIZE_FOR_SEARCH { continue; }
            let relative = p.strip_prefix(&vault_root)
                .map(|r| r.to_string_lossy().replace('\\', "/"))
                .unwrap_or_default();
            self.files.push(FileMeta {
                relative,
                full_path: p.to_path_buf(),
                modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                size: meta.len(),
            });
            count += 1;
        }

        self.built_at = Some(SystemTime::now());
        Ok(count)
    }

    fn is_empty(&self) -> bool {
        self.files.is_empty()
    }

    fn stale(&self) -> bool {
        match self.built_at {
            Some(t) => t.elapsed().map(|e| e.as_secs() > 300).unwrap_or(true),
            None => true,
        }
    }
}

fn get_index() -> &'static Arc<Mutex<SearchIndex>> {
    static INSTANCE: OnceLock<Arc<Mutex<SearchIndex>>> = OnceLock::new();
    INSTANCE.get_or_init(|| Arc::new(Mutex::new(SearchIndex::new(Path::new(".")))))
}

pub fn ensure_search_index(vault_path: &Path) -> Result<usize, String> {
    let vault_lock = CURRENT_VAULT.get_or_init(|| Mutex::new(PathBuf::new()));
    let mut current_vault = vault_lock.lock().map_err(|e| e.to_string())?;
    let index = get_index();
    let mut idx = index.lock().map_err(|e| e.to_string())?;

    if *current_vault == vault_path && !idx.is_empty() && !idx.stale() {
        return Ok(0);
    }
    if *current_vault != vault_path {
        *current_vault = vault_path.to_path_buf();
    }
    *idx = SearchIndex::new(vault_path);
    idx.build()
}

/// Mark the cached file list stale so the next search rebuilds it. Called when
/// the vault changes on disk; without this, new or renamed notes were
/// invisible to search for up to 5 minutes (P1-2).
pub fn invalidate_search_index() {
    if let Ok(mut idx) = get_index().lock() {
        idx.built_at = None;
    }
}

/// Find `needle` in `line`. Offsets are returned in UTF-16 code units, which is
/// what the JavaScript UI slices with (byte offsets mis-highlighted any line
/// containing non-ASCII text). Case-insensitive matching lower-cases per char
/// and maps the match back onto the ORIGINAL characters, so letters whose
/// lower-case form has a different length can't shift the highlight.
pub(crate) fn find_utf16(line: &str, needle: &str, case_sensitive: bool) -> Option<(u32, u32)> {
    if needle.is_empty() {
        return None;
    }
    if case_sensitive {
        let pos = line.find(needle)?;
        let start = line[..pos].encode_utf16().count();
        let len = needle.encode_utf16().count();
        return Some((start as u32, (start + len) as u32));
    }
    let hay: Vec<char> = line.chars().collect();
    let nee: Vec<char> = needle.chars().flat_map(|c| c.to_lowercase()).collect();
    let mut low: Vec<char> = Vec::with_capacity(hay.len());
    let mut owner: Vec<usize> = Vec::with_capacity(hay.len());
    for (i, c) in hay.iter().enumerate() {
        for lc in c.to_lowercase() {
            low.push(lc);
            owner.push(i);
        }
    }
    if nee.len() > low.len() {
        return None;
    }
    for s in 0..=(low.len() - nee.len()) {
        if low[s..s + nee.len()] == nee[..] {
            let cs = owner[s];
            let ce = owner[s + nee.len() - 1] + 1;
            let u16_start: usize = hay[..cs].iter().map(|c| c.len_utf16()).sum();
            let u16_len: usize = hay[cs..ce].iter().map(|c| c.len_utf16()).sum();
            return Some((u16_start as u32, (u16_start + u16_len) as u32));
        }
    }
    None
}

/// Two-phase vault search.
///
/// Phase 1 scores file paths (fuzzy). Phase 2 scans the content of EVERY
/// indexed file until `max_results` matches are found — it previously stopped
/// after 200 files, so most of a large vault was never searched, and files
/// whose NAME matched had their content skipped (P1-2). A filename-only entry
/// (line 1, line_text = path) is added only for files with no content match;
/// a filename-matched file's first content hit inherits the filename score.
pub fn search_with_index(
    query: &str,
    case_sensitive: bool,
    max_results: usize,
) -> Vec<SearchMatch> {
    if query.is_empty() { return Vec::new(); }

    let index = get_index();
    let idx = match index.lock() {
        Ok(i) => i,
        Err(_) => return Vec::new(),
    };

    let q_lower = query.to_lowercase();
    let mut results: Vec<(i64, SearchMatch)> = Vec::new();
    let mut name_scores: std::collections::HashMap<String, i64> = std::collections::HashMap::new();

    // Phase 1: file paths only — no file reads.
    for entry in &idx.files {
        if let Some((score, _, _)) = fuzzy_score(&q_lower, &entry.relative.to_lowercase()) {
            name_scores.insert(entry.relative.clone(), score * 3);
        }
    }

    // Phase 2: file content, every file, until max_results.
    let mut content_hit: std::collections::HashSet<String> = std::collections::HashSet::new();
    'files: for entry in &idx.files {
        if results.len() >= max_results { break; }
        let content = match std::fs::read_to_string(&entry.full_path) {
            Ok(c) => c,
            Err(_) => continue,
        };
        // Cheap whole-file pre-check before per-line work.
        let has = if case_sensitive { content.contains(query) } else { content.to_lowercase().contains(&q_lower) };
        if !has { continue; }

        for (line_idx, line) in content.lines().enumerate() {
            if results.len() >= max_results { break 'files; }
            if let Some((start, end)) = find_utf16(line, query, case_sensitive) {
                let first = content_hit.insert(entry.relative.clone());
                let bonus = if first { *name_scores.get(&entry.relative).unwrap_or(&0) } else { 0 };
                results.push((10 + bonus, SearchMatch {
                    path: entry.relative.clone(),
                    line_number: (line_idx + 1) as u32,
                    line_text: line.to_string(),
                    match_start: start,
                    match_end: end,
                }));
            }
        }
    }

    // Filename-only entries for name matches that had no content match.
    for entry in &idx.files {
        if let Some(score) = name_scores.get(&entry.relative) {
            if content_hit.contains(&entry.relative) { continue; }
            results.push((*score, SearchMatch {
                path: entry.relative.clone(),
                line_number: 1,
                line_text: entry.relative.clone(),
                match_start: 0,
                match_end: 0,
            }));
        }
    }

    results.sort_by_key(|r| std::cmp::Reverse(r.0));
    results.into_iter().take(max_results).map(|(_, m)| m).collect()
}

#[cfg(test)]
mod tests {
    use super::find_utf16;

    #[test]
    fn utf16_offsets_ascii() {
        assert_eq!(find_utf16("hello world", "world", true), Some((6, 11)));
        assert_eq!(find_utf16("Hello World", "world", false), Some((6, 11)));
        assert_eq!(find_utf16("hello", "xyz", false), None);
    }

    #[test]
    fn utf16_offsets_non_ascii() {
        // "é" is 2 bytes in UTF-8 but 1 UTF-16 unit; the emoji is 4 bytes / 2 units.
        assert_eq!(find_utf16("café needle", "needle", true), Some((5, 11)));
        assert_eq!(find_utf16("😀 Needle", "needle", false), Some((3, 9)));
    }

    #[test]
    fn utf16_offsets_length_changing_lowercase() {
        // 'İ' lower-cases to two chars ("i̇"); the match must still map onto
        // the original characters that follow it.
        assert_eq!(find_utf16("İx needle", "needle", false), Some((3, 9)));
    }
}
