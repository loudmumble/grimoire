//! Reading a whole vault when it opens: the file list and every note's
//! metadata.
//!
//! PORT of the `list_vault_files` and `scan_vault_meta` fallbacks in
//! electron/ipc/vault.ts, which run when the Node module is missing. Both must
//! return the same entries; electron/ipc/__tests__/vaultScan.test.ts compares
//! them when the module is built.

use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::UNIX_EPOCH;

use super::note_meta::{extract_note_meta, NoteMeta};
use super::SKIP_DIRS;

const MAX_DEPTH: usize = 12;
/// For the file list only.
const MAX_FILES: usize = 1_000_000;
/// Longest text Node can hold in a string; it skips longer notes too.
const MAX_NOTE_BYTES: u64 = 0x1fff_ffe8;
/// Skipped even when hidden folders are shown.
const SKIP_DIRS_ALWAYS: &[&str] =
    &["node_modules", "target", "dist", "build", "__pycache__", "vendor", ".git"];

#[derive(Debug, Serialize)]
pub struct VaultEntry {
    pub path: String,
    pub name: String,
    pub content: &'static str,
    pub modified: i64,
    pub size: u64,
    pub tags: [&'static str; 0],
    pub word_count: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub is_dir: bool,
}

struct Found {
    full: PathBuf,
    relative: String,
    name: String,
}

/// Run `work` on every item on several threads, keeping the order.
fn parallel_map<T: Sync, R: Send>(items: &[T], work: impl Fn(&T) -> Option<R> + Sync) -> Vec<R> {
    const CHUNK: usize = 64;
    let cores = std::thread::available_parallelism().map_or(4, |n| n.get());
    // Mostly waiting for the disk, so a few threads help even on small machines.
    let threads = cores.clamp(4, 8).min(items.len().div_ceil(CHUNK));
    let next = AtomicUsize::new(0);
    let run = || {
        let mut out = Vec::new();
        loop {
            let start = next.fetch_add(CHUNK, Ordering::Relaxed);
            if start >= items.len() {
                return out;
            }
            let end = (start + CHUNK).min(items.len());
            out.extend((start..end).filter_map(|i| work(&items[i]).map(|r| (i, r))));
        }
    };
    let mut done: Vec<(usize, R)> = std::thread::scope(|s| {
        let workers: Vec<_> = (0..threads).map(|_| s.spawn(run)).collect();
        workers.into_iter().filter_map(|w| w.join().ok()).flatten().collect()
    });
    done.sort_unstable_by_key(|(i, _)| *i);
    done.into_iter().map(|(_, r)| r).collect()
}

fn skip_dir(name: &str, depth: usize, full: &Path, show_hidden: bool) -> bool {
    if !show_hidden && name.starts_with('.') {
        return true;
    }
    let lower = name.to_lowercase();
    let skip = if show_hidden { SKIP_DIRS_ALWAYS } else { SKIP_DIRS };
    // A repository inside the vault is not notes; a top-level one is a section.
    skip.contains(&lower.as_str()) || (depth > 1 && full.join(".git").is_dir())
}

fn modified_ms(meta: &fs::Metadata) -> i64 {
    match meta.modified() {
        Ok(t) => match t.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_millis() as i64,
            Err(before) => -(before.duration().as_nanos().div_ceil(1_000_000) as i64),
        },
        Err(_) => 0,
    }
}

struct Walk<'a> {
    show_hidden: bool,
    /// Resolve every folder, not only linked ones, to visit each just once.
    resolve_all: bool,
    want: &'a dyn Fn(&str) -> bool,
    seen: HashSet<PathBuf>,
    dirs: Vec<Found>,
    files: Vec<Found>,
}

impl Walk<'_> {
    fn first_visit(&mut self, dir: &Path) -> bool {
        fs::canonicalize(dir).is_ok_and(|real| self.seen.insert(real))
    }

    fn dir(&mut self, dir: &Path, relative: &str, depth: usize) {
        if depth > MAX_DEPTH {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else { return };
        let mut entries: Vec<_> = entries.flatten().collect();
        entries.sort_by_key(|e| e.file_name()); // Node's readdir sorts too
        for entry in entries {
            if !self.resolve_all && self.files.len() >= MAX_FILES {
                return;
            }
            let Ok(kind) = entry.file_type() else { continue };
            let name = entry.file_name().to_string_lossy().into_owned();
            let full = dir.join(&name);
            let (mut is_dir, mut is_file) = (kind.is_dir(), kind.is_file());
            if kind.is_symlink() {
                let Ok(target) = fs::metadata(&full) else { continue };
                is_dir = target.is_dir();
                is_file = target.is_file();
                if is_dir && !self.resolve_all && !self.first_visit(&full) {
                    continue;
                }
            }
            if !is_dir && !(is_file && (self.want)(&name)) {
                continue;
            }
            let shown = name.replace('\\', "/");
            let relative = if relative.is_empty() { shown } else { format!("{relative}/{shown}") };
            if is_file {
                self.files.push(Found { full, relative, name });
                continue;
            }
            if skip_dir(&name, depth, &full, self.show_hidden)
                || (self.resolve_all && !self.first_visit(&full))
            {
                continue;
            }
            self.dirs.push(Found { full: full.clone(), relative: relative.clone(), name });
            self.dir(&full, &relative, depth + 1);
        }
    }
}

fn walk<'a>(root: &Path, show_hidden: bool, resolve_all: bool, want: &'a dyn Fn(&str) -> bool) -> Walk<'a> {
    let mut walk =
        Walk { show_hidden, resolve_all, want, seen: HashSet::new(), dirs: Vec::new(), files: Vec::new() };
    walk.seen.insert(fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf()));
    walk.dir(root, "", 0);
    walk
}

/// Every folder, then every file with the newest first.
pub fn list_vault_files(
    vault: &str,
    all_extensions: bool,
    show_hidden_folders: bool,
    show_hidden_files: bool,
) -> Result<Vec<VaultEntry>, String> {
    let root = Path::new(vault);
    if !root.is_dir() {
        return Err(format!("Not a directory: {vault}"));
    }
    let want = |name: &str| {
        if !show_hidden_files && name.starts_with('.') {
            return false;
        }
        let ext = Path::new(name).extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
        all_extensions || matches!(ext.as_str(), "md" | "html" | "htm")
    };
    let found = walk(root, show_hidden_folders, false, &want);
    let entry = |f: &Found, modified, size, is_dir| VaultEntry {
        path: f.relative.clone(),
        name: f.name.clone(),
        content: "",
        modified,
        size,
        tags: [],
        word_count: 0,
        is_dir,
    };
    let mut files = parallel_map(&found.files, |f| {
        let meta = fs::metadata(&f.full).ok()?;
        Some(entry(f, modified_ms(&meta), meta.len(), false))
    });
    files.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| a.path.cmp(&b.path)));
    let mut entries: Vec<VaultEntry> = found.dirs.iter().map(|d| entry(d, 0, 0, true)).collect();
    entries.append(&mut files);
    Ok(entries)
}

/// `(path, metadata)` for every Markdown note.
pub fn scan_vault_meta(vault: &str) -> Vec<(String, NoteMeta)> {
    let want = |name: &str| !name.starts_with('.') && name.to_lowercase().ends_with(".md");
    let found = walk(Path::new(vault), false, true, &want);
    parallel_map(&found.files, |f| {
        if fs::metadata(&f.full).ok()?.len() > MAX_NOTE_BYTES {
            return None;
        }
        let bytes = fs::read(&f.full).ok()?;
        Some((f.relative.clone(), extract_note_meta(&String::from_utf8_lossy(&bytes))))
    })
}
