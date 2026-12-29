/**
 * ragChunker.ts — Markdown heading-aware chunker, L2 vector normalizer, and
 * Reciprocal Rank Fusion (RRF) hybrid scorer for Grimoire Note RAG.
 *
 * Pure TypeScript (zero Node/Electron imports) so Electron main/MCP JS
 * fallback, Vite renderer, and Capacitor mobile share identical chunking and
 * hybrid ranking semantics (mirrored by `src-rust/src/commands/ai.rs`).
 */

import { stripMarkdownStealthChannels } from "./textSanitize";

export interface NoteChunk {
  chunkIndex: number;
  headingPath: string;
  text: string;
}

export interface ChunkMarkdownOptions {
  /** Note title used as the root breadcrumb for headings. */
  title?: string;
  /** Target maximum characters per chunk (default: 1200). */
  chunkSize?: number;
  /** Overlap characters when splitting long sections (default: 180). */
  chunkOverlap?: number;
  /** Strip stealth channels (invisible Unicode, HTML comments, hidden HTML) before chunking. Default: true. */
  sanitize?: boolean;
}

const DEFAULT_CHUNK_SIZE = 1200;
const DEFAULT_CHUNK_OVERLAP = 180;

/**
 * Strip leading YAML frontmatter block (`---\n...\n---`) if present.
 */
export function stripYamlFrontmatter(content: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(content);
  return match ? content.slice(match[0].length) : content;
}

function splitLongSection(text: string, maxChars: number, overlap: number): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxChars) return [trimmed];

  const pieces: string[] = [];
  let start = 0;
  const safeOverlap = Math.max(0, Math.min(overlap, Math.floor(maxChars / 3)));

  while (start < trimmed.length) {
    let end = Math.min(start + maxChars, trimmed.length);
    if (end < trimmed.length) {
      // Prefer paragraph break, then line break, then word space
      const paraBreak = trimmed.lastIndexOf("\n\n", end);
      if (paraBreak > start + Math.floor(maxChars * 0.4)) {
        end = paraBreak + 2;
      } else {
        const lineBreak = trimmed.lastIndexOf("\n", end);
        if (lineBreak > start + Math.floor(maxChars * 0.3)) {
          end = lineBreak + 1;
        } else {
          const spaceBreak = trimmed.lastIndexOf(" ", end);
          if (spaceBreak > start + Math.floor(maxChars * 0.5)) {
            end = spaceBreak + 1;
          }
        }
      }
    }

    const slice = trimmed.slice(start, end).trim();
    if (slice) pieces.push(slice);
    if (end >= trimmed.length) break;

    let nextStart = end - safeOverlap;
    if (nextStart <= start) {
      nextStart = end;
    } else {
      const nextNl = trimmed.indexOf("\n", nextStart);
      if (nextNl !== -1 && nextNl < end) {
        nextStart = nextNl + 1;
      }
    }
    start = nextStart;
  }

  return pieces;
}

/**
 * Split a Markdown note into heading-aware, overlapping chunks suitable for
 * both semantic vector embedding and FTS5 BM25 indexing.
 */
export function chunkMarkdownNote(
  rawContent: string,
  options: ChunkMarkdownOptions = {},
): NoteChunk[] {
  const chunkSize = Math.max(200, options.chunkSize ?? DEFAULT_CHUNK_SIZE);
  const chunkOverlap = Math.max(0, options.chunkOverlap ?? DEFAULT_CHUNK_OVERLAP);
  const sanitize = options.sanitize ?? true;
  const rootTitle = (options.title ?? "").trim();

  let body = stripYamlFrontmatter(rawContent ?? "");
  if (sanitize) {
    body = stripMarkdownStealthChannels(body).text;
  }
  if (!body.trim()) return [];

  // Parse into heading-delimited sections (respecting fenced code blocks)
  interface Section {
    headingPath: string;
    body: string;
  }

  const sections: Section[] = [];
  const headingStack: Array<{ level: number; text: string }> = [];
  let currentLines: string[] = [];
  let inFence = false;

  const currentBreadcrumb = (): string => {
    const parts: string[] = [];
    if (rootTitle) parts.push(rootTitle);
    for (const h of headingStack) {
      if (h.text && h.text !== rootTitle) parts.push(h.text);
    }
    return parts.join(" > ");
  };

  const flushSection = () => {
    const joined = currentLines.join("\n").trim();
    if (joined) {
      sections.push({ headingPath: currentBreadcrumb(), body: joined });
    }
    currentLines = [];
  };

  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      currentLines.push(line);
      continue;
    }

    if (!inFence) {
      const hm = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line);
      if (hm) {
        flushSection();
        const level = hm[1].length;
        const headingText = hm[2].trim();
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        headingStack.push({ level, text: headingText });
        currentLines.push(line);
        continue;
      }
    }

    currentLines.push(line);
  }
  flushSection();

  // Merge tiny consecutive sections under the same top-level budget so we don't
  // create dozens of 1-line chunks, then split oversized sections with overlap.
  const chunks: NoteChunk[] = [];
  let pendingHeading = "";
  let pendingText = "";

  const emitPending = () => {
    const t = pendingText.trim();
    if (!t) return;
    for (const piece of splitLongSection(t, chunkSize, chunkOverlap)) {
      chunks.push({
        chunkIndex: chunks.length,
        headingPath: pendingHeading || rootTitle,
        text: piece,
      });
    }
    pendingHeading = "";
    pendingText = "";
  };

  for (const sec of sections) {
    if (!pendingText) {
      pendingHeading = sec.headingPath;
      pendingText = sec.body;
    } else if (pendingText.length + 2 + sec.body.length <= chunkSize) {
      pendingText = `${pendingText}\n\n${sec.body}`;
    } else {
      emitPending();
      pendingHeading = sec.headingPath;
      pendingText = sec.body;
    }
  }
  emitPending();

  return chunks;
}

/**
 * L2-normalize a vector so cosine similarity equals dot product.
 */
export function normalizeVector(vec: readonly number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vec.length; i++) {
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(normSq);
  if (norm === 0 || !Number.isFinite(norm)) return vec.map(() => 0);
  return vec.map((v) => v / norm);
}

/**
 * Dot product of two equal-length vectors (equals cosine similarity when unit-normalized).
 */
export function dotProduct(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export interface RankedChunkCandidate {
  chunkId: string;
  notePath: string;
  chunkIndex: number;
  headingPath: string;
  text: string;
  trust?: string;
  source?: string;
  rawScore?: number;
}

export interface HybridRankedHit extends RankedChunkCandidate {
  score: number;
  vectorRank?: number;
  lexicalRank?: number;
}

export interface HybridFuseOptions {
  /** RRF smoothing constant (default: 60). */
  rrfK?: number;
  /** Weight for semantic vector ranking (default: 1.0). */
  vectorWeight?: number;
  /** Weight for lexical BM25 ranking (default: 1.0). */
  lexicalWeight?: number;
  /** Maximum chunks to keep from any single note (default: 2). */
  maxChunksPerNote?: number;
  /** Total top hits to return (default: 8). */
  topK?: number;
}

/**
 * Fuse semantic vector hits and lexical BM25 hits via Reciprocal Rank Fusion
 * with per-note diversity capping so one large note cannot crowd out the vault.
 */
export function fuseHybridScores(
  vectorHits: readonly RankedChunkCandidate[],
  lexicalHits: readonly RankedChunkCandidate[],
  options: HybridFuseOptions = {},
): HybridRankedHit[] {
  const k = options.rrfK ?? 60;
  const wVec = options.vectorWeight ?? 1.0;
  const wLex = options.lexicalWeight ?? 1.0;
  const maxPerNote = Math.max(1, options.maxChunksPerNote ?? 2);
  const topK = Math.max(1, options.topK ?? 8);

  const byId = new Map<string, HybridRankedHit>();

  vectorHits.forEach((hit, idx) => {
    const rank = idx + 1;
    const contrib = wVec / (k + rank);
    const prev = byId.get(hit.chunkId);
    if (prev) {
      prev.score += contrib;
      prev.vectorRank = rank;
    } else {
      byId.set(hit.chunkId, { ...hit, score: contrib, vectorRank: rank });
    }
  });

  lexicalHits.forEach((hit, idx) => {
    const rank = idx + 1;
    const contrib = wLex / (k + rank);
    const prev = byId.get(hit.chunkId);
    if (prev) {
      prev.score += contrib;
      prev.lexicalRank = rank;
    } else {
      byId.set(hit.chunkId, { ...hit, score: contrib, lexicalRank: rank });
    }
  });

  const sorted = [...byId.values()].sort(
    (a, b) => b.score - a.score || a.notePath.localeCompare(b.notePath) || a.chunkIndex - b.chunkIndex,
  );

  const perNoteCounts = new Map<string, number>();
  const finalHits: HybridRankedHit[] = [];
  for (const hit of sorted) {
    if (finalHits.length >= topK) break;
    const count = perNoteCounts.get(hit.notePath) ?? 0;
    if (count >= maxPerNote) continue;
    perNoteCounts.set(hit.notePath, count + 1);
    finalHits.push(hit);
  }

  return finalHits;
}
