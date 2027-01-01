//! Note metadata for vault-wide panels: tags, tasks, links, frontmatter, word
//! count and snippet.
//!
//! PORT of electron/ipc/noteMeta.ts, which is still used when the Node module
//! is missing. Edit both together: `src-rust/tests/note_meta_cases.json` holds
//! notes with their expected metadata, and both sides are tested against it.

use serde::ser::{SerializeMap, Serializer};
use serde::Serialize;
use std::collections::HashSet;

#[derive(Debug, Serialize)]
pub struct NoteTask {
    pub line: usize,
    pub text: String,
    pub done: bool,
}

/// Key/value pairs in first-seen order, written as a JSON object.
#[derive(Debug, Default)]
pub struct Frontmatter(Vec<(String, String)>);

impl Frontmatter {
    fn set(&mut self, key: &str, value: String) {
        // Assigning a string to `__proto__` on a JavaScript object does nothing.
        if key == "__proto__" {
            return;
        }
        match self.0.iter_mut().find(|(k, _)| k == key) {
            Some(entry) => entry.1 = value,
            None => self.0.push((key.to_string(), value)),
        }
    }

    fn get(&self, key: &str) -> Option<&str> {
        self.0.iter().find(|(k, _)| k == key).map(|(_, v)| v.as_str())
    }
}

impl Serialize for Frontmatter {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(self.0.len()))?;
        for (k, v) in &self.0 {
            map.serialize_entry(k, v)?;
        }
        map.end()
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeta {
    pub tags: Vec<String>,
    pub word_count: usize,
    pub tasks: Vec<NoteTask>,
    pub links: Vec<String>,
    pub frontmatter: Frontmatter,
    pub status: Option<String>,
    pub snippet: String,
}

/// What `\s` and `trim()` treat as whitespace in JavaScript. Differs from
/// `char::is_whitespace`, which has U+0085 and lacks U+FEFF.
fn is_js_space(c: char) -> bool {
    matches!(c,
        '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}'
        | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

/// Characters `.` does not match in a JavaScript regular expression.
fn is_line_terminator(c: char) -> bool {
    matches!(c, '\n' | '\r' | '\u{2028}' | '\u{2029}')
}

fn js_trim(s: &str) -> &str {
    s.trim_matches(is_js_space)
}

/// A trimmed value without its surrounding quotes.
fn unquote(v: &str) -> &str {
    let t = js_trim(v);
    for q in ['"', '\''] {
        if t.starts_with(q) && t.ends_with(q) {
            return if t.len() < 2 { "" } else { &t[1..t.len() - 1] };
        }
    }
    t
}

fn is_word_byte(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'-'
}

/// Split `---\n…\n---\n` off the top: (frontmatter, body, lines before the body).
fn split_frontmatter(content: &str) -> Option<(&str, &str, usize)> {
    let rest = content.strip_prefix("---")?;
    let rest = rest.strip_prefix("\r\n").or_else(|| rest.strip_prefix('\n'))?;
    let mut from = 0;
    while let Some(found) = rest[from..].find("\n---") {
        let at = from + found;
        let after = &rest[at + 4..];
        let end = if after.is_empty() {
            Some(0)
        } else if after.starts_with("\r\n") {
            Some(2)
        } else if after.starts_with('\n') {
            Some(1)
        } else {
            None
        };
        if let Some(end) = end {
            let fm = &rest[..at];
            let fm = fm.strip_suffix('\r').unwrap_or(fm);
            let body = &after[end..];
            let head = &content[..content.len() - body.len()];
            return Some((fm, body, head.bytes().filter(|b| *b == b'\n').count()));
        }
        from = at + 1;
    }
    None
}

/// `  - value` → value
fn list_item(line: &str) -> Option<&str> {
    let bullet = line.trim_start_matches(is_js_space);
    if bullet.len() == line.len() {
        return None;
    }
    let after = bullet.strip_prefix('-')?;
    let value = after.trim_start_matches(is_js_space);
    if value.len() == after.len() || value.contains(is_line_terminator) {
        return None;
    }
    Some(value)
}

/// `key: value` → (key, value)
fn key_value(line: &str) -> Option<(&str, &str)> {
    let key_len = line.bytes().take_while(|b| is_word_byte(*b)).count();
    if key_len == 0 {
        return None;
    }
    let value = line[key_len..].strip_prefix(':')?.trim_start_matches(is_js_space);
    if value.contains(is_line_terminator) {
        return None;
    }
    Some((&line[..key_len], value))
}

fn parse_frontmatter(fm: &str) -> Frontmatter {
    let mut out = Frontmatter::default();
    let mut list: Option<(&str, Vec<&str>)> = None;
    let mut lines = fm.split('\n').peekable();
    while let Some(raw) = lines.next() {
        // Only a \r right before a line break belongs to that break.
        let line = if lines.peek().is_some() { raw.strip_suffix('\r').unwrap_or(raw) } else { raw };
        if let Some((_, values)) = list.as_mut() {
            if let Some(item) = list_item(line) {
                values.push(unquote(item));
                continue;
            }
        }
        let Some((key, value)) = key_value(line) else { continue };
        if let Some((k, values)) = list.take() {
            out.set(k, values.join(", "));
        }
        if value.is_empty() {
            list = Some((key, Vec::new()));
        } else if let Some(inner) = value.strip_prefix('[').and_then(|v| v.strip_suffix(']')) {
            let values: Vec<&str> = inner.split(',').map(unquote).filter(|v| !v.is_empty()).collect();
            out.set(key, values.join(", "));
        } else {
            out.set(key, unquote(value).to_string());
        }
    }
    if let Some((k, values)) = list {
        out.set(k, values.join(", "));
    }
    out
}

fn count_words(line: &str) -> usize {
    let mut count = 0;
    let mut in_word = false;
    for c in line.chars() {
        if matches!(c, ' ' | '\t'..='\r' | '\u{a0}') {
            in_word = false;
        } else if !in_word {
            in_word = true;
            count += 1;
        }
    }
    count
}

/// Values in first-seen order, without repeats.
#[derive(Default)]
struct UniqueList {
    seen: HashSet<String>,
    items: Vec<String>,
}

impl UniqueList {
    fn add(&mut self, value: &str) {
        if !value.is_empty() && !self.seen.contains(value) {
            self.seen.insert(value.to_string());
            self.items.push(value.to_string());
        }
    }
}

fn inline_tags(line: &str, tags: &mut UniqueList) {
    for (i, _) in line.match_indices('#') {
        if !line[..i].chars().next_back().map_or(true, is_js_space) {
            continue;
        }
        let rest = &line[i + 1..];
        let len = rest.bytes().take_while(|b| is_word_byte(*b) || *b == b'/').count();
        tags.add(&rest[..len]);
    }
}

/// `- [ ] text` → (text, done)
fn task(line: &str) -> Option<(&str, bool)> {
    let rest = line.trim_start_matches(is_js_space).strip_prefix(['-', '*', '+'])?.strip_prefix(" [")?;
    let done = !rest.starts_with(' ');
    let text = rest.strip_prefix([' ', 'x', 'X'])?.strip_prefix("] ")?;
    if text.is_empty() || text.contains(is_line_terminator) {
        return None;
    }
    Some((text, done))
}

/// The target and total length of a wikilink at the start of `s` (`[[…]]`).
fn wikilink(s: &str) -> Option<(&str, usize)> {
    let inner = s.strip_prefix("[[")?;
    let target_len = inner.find([']', '|', '#', '^']).unwrap_or(inner.len());
    if target_len == 0 {
        return None;
    }
    let mut rest = &inner[target_len..];
    if rest.starts_with(['#', '^']) {
        let tail = &rest[1..];
        rest = &tail[tail.find([']', '|']).unwrap_or(tail.len())..];
    }
    if let Some(alias) = rest.strip_prefix('|') {
        rest = &alias[alias.find(']').unwrap_or(alias.len())..];
    }
    let rest = rest.strip_prefix("]]")?;
    Some((&inner[..target_len], s.len() - rest.len()))
}

fn wikilinks(line: &str, links: &mut UniqueList) {
    let mut from = 0;
    while let Some(found) = line[from..].find("[[") {
        let at = from + found;
        match wikilink(&line[at..]) {
            Some((target, len)) => {
                links.add(js_trim(target));
                from = at + len;
            }
            None => from = at + 1,
        }
    }
}

fn has_uri_scheme(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() < 2 || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    for &b in &bytes[1..] {
        if b == b':' {
            return true;
        }
        if !(b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.')) {
            return false;
        }
    }
    false
}

fn markdown_links(line: &str, links: &mut UniqueList) {
    let bytes = line.as_bytes();
    let mut from = 0;
    while from < bytes.len() {
        let Some(found) = line[from..].find("](") else { break };
        let close_idx = from + found;
        from = close_idx + 2;

        // Find the matching '[' for this ']'
        let mut open_idx = None;
        let mut bracket_depth = 0usize;
        let mut i = close_idx;
        while i > 0 {
            i -= 1;
            match bytes[i] {
                b']' => bracket_depth += 1,
                b'[' => {
                    if bracket_depth == 0 {
                        open_idx = Some(i);
                        break;
                    }
                    bracket_depth -= 1;
                }
                _ => {}
            }
        }
        let Some(open_idx) = open_idx else { continue };
        if open_idx > 0 && matches!(bytes[open_idx - 1], b'!' | b'[') {
            continue;
        }

        let mut pos = close_idx + 2;
        while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t') {
            pos += 1;
        }
        if pos >= bytes.len() {
            continue;
        }

        let raw_target = if bytes[pos] == b'<' {
            let Some(gt_rel) = line[pos + 1..].find('>') else { continue };
            let gt_idx = pos + 1 + gt_rel;
            if !line[gt_idx + 1..].contains(')') {
                continue;
            }
            js_trim(&line[pos + 1..gt_idx])
        } else {
            let mut end = pos;
            let mut paren_depth = 0usize;
            let mut closed = false;
            while end < bytes.len() {
                match bytes[end] {
                    b'(' => paren_depth += 1,
                    b')' => {
                        if paren_depth == 0 {
                            closed = true;
                            break;
                        }
                        paren_depth -= 1;
                    }
                    b' ' | b'\t' => break,
                    _ => {}
                }
                end += 1;
            }
            if !closed && !line[end..].contains(')') {
                continue;
            }
            js_trim(&line[pos..end])
        };

        let cut = raw_target.find(['#', '?']).unwrap_or(raw_target.len());
        let target = js_trim(&raw_target[..cut]);
        if target.is_empty() || target.starts_with("//") || has_uri_scheme(target) {
            continue;
        }
        links.add(target);
    }
}

/// The first `max` UTF-16 units, the way JavaScript counts. A character that
/// straddles the limit is left out, where JavaScript would keep half of it.
fn utf16_prefix(s: &str, max: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > max {
            return &s[..i];
        }
    }
    s
}

fn snippet(body: &str) -> String {
    let mut out = String::new();
    let mut in_space = false;
    for c in utf16_prefix(body, 1024).chars() {
        if is_js_space(c) {
            in_space = true;
            continue;
        }
        if in_space && !out.is_empty() {
            out.push(' ');
        }
        in_space = false;
        out.push(c);
    }
    utf16_prefix(&out, 200).to_string()
}

pub fn extract_note_meta(content: &str) -> NoteMeta {
    let mut tags = UniqueList::default();
    let mut links = UniqueList::default();
    let mut tasks = Vec::new();
    let mut word_count = 0;

    let (frontmatter, body, first_line) = match split_frontmatter(content) {
        Some((fm, body, lines)) => (parse_frontmatter(fm), body, lines),
        None => (Frontmatter::default(), content, 0),
    };
    if let Some(list) = frontmatter.get("tags").or_else(|| frontmatter.get("tag")) {
        for t in list.split(',') {
            let t = js_trim(t);
            tags.add(t.strip_prefix('#').unwrap_or(t));
        }
    }

    let mut in_code = false;
    for (i, raw) in body.split('\n').enumerate() {
        let line = raw.strip_suffix('\r').unwrap_or(raw);
        if line.trim_start_matches(is_js_space).starts_with("```") {
            in_code = !in_code;
            continue;
        }
        if in_code || line.is_empty() {
            continue;
        }
        word_count += count_words(line);
        if line.contains('#') {
            inline_tags(line, &mut tags);
        }
        if line.contains('[') {
            if let Some((text, done)) = task(line) {
                tasks.push(NoteTask { line: first_line + i, text: text.to_string(), done });
            }
            wikilinks(line, &mut links);
            if line.contains("](") {
                markdown_links(line, &mut links);
            }
        }
    }

    NoteMeta {
        tags: tags.items,
        word_count,
        tasks,
        links: links.items,
        status: frontmatter.get("status").filter(|s| !s.is_empty()).map(str::to_lowercase),
        frontmatter,
        snippet: snippet(body),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn matches_the_typescript_version() {
        let cases: Vec<Value> =
            serde_json::from_str(include_str!("../../tests/note_meta_cases.json")).unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let content = case["content"].as_str().unwrap();
            let got = serde_json::to_value(extract_note_meta(content)).unwrap();
            assert_eq!(got, case["meta"], "content: {content:?}");
        }
    }
}
