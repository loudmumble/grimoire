/**
 * Incremental ProseMirror DecorationSet updater for long pages.
 *
 * Instead of walking the entire document with `doc.descendants()` on every
 * keystroke (O(document_size)), this helper:
 *   1. Maps existing decorations through `tr.mapping`
 *   2. Finds the minimal enclosing top-level block ranges touched by `tr.steps`
 *   3. Removes stale decorations in those dirty blocks and re-scans ONLY those
 *      blocks with `doc.nodesBetween(from, to, ...)`
 *
 * On a 5,000-line note, keystroke decoration updates drop from O(5,000 blocks)
 * to O(1 edited block).
 */

import type { Node } from "@milkdown/prose/model";
import type { Transaction } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";

export interface PosRange {
  from: number;
  to: number;
}

/**
 * Compute merged top-level block ranges in `tr.doc` that were modified by `tr`.
 * Returns `null` if the transaction touched too many disjoint ranges (> 16)
 * and a full rebuild is cleaner.
 */
export function getDirtyBlockRanges(tr: Transaction): PosRange[] | null {
  const doc = tr.doc;
  const docSize = doc.content.size;
  const raw: PosRange[] = [];

  for (let i = 0; i < tr.mapping.maps.length; i++) {
    const stepMap = tr.mapping.maps[i];
    const remaining = tr.mapping.slice(i + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const mappedFrom = Math.max(0, Math.min(remaining.map(newStart, -1), docSize));
      const mappedTo = Math.max(mappedFrom, Math.min(remaining.map(newEnd, 1), docSize));
      const $from = doc.resolve(mappedFrom);
      const $to = doc.resolve(mappedTo);
      const blockFrom = $from.depth >= 1 ? $from.before(1) : 0;
      const blockTo = $to.depth >= 1 ? $to.after(1) : docSize;
      raw.push({ from: blockFrom, to: blockTo });
    });
    if (raw.length > 16) return null;
  }

  if (raw.length === 0) return [];
  raw.sort((a, b) => a.from - b.from);

  const merged: PosRange[] = [raw[0]];
  for (let i = 1; i < raw.length; i++) {
    const prev = merged[merged.length - 1];
    if (raw[i].from <= prev.to) {
      prev.to = Math.max(prev.to, raw[i].to);
    } else {
      merged.push(raw[i]);
    }
  }
  return merged;
}

/**
 * Incrementally update a `DecorationSet` for a document-changing transaction.
 * `collectInRange(doc, from, to, out)` should push all decorations for nodes
 * within `[from, to]`.
 */
export function updateDecorationsIncrementally(
  tr: Transaction,
  oldSet: DecorationSet,
  collectInRange: (doc: Node, from: number, to: number, out: Decoration[]) => void,
): DecorationSet {
  const dirty = getDirtyBlockRanges(tr);
  if (dirty === null) {
    const all: Decoration[] = [];
    collectInRange(tr.doc, 0, tr.doc.content.size, all);
    return DecorationSet.create(tr.doc, all);
  }

  let next = oldSet.map(tr.mapping, tr.doc);
  if (dirty.length === 0) return next;

  const added: Decoration[] = [];
  for (const { from, to } of dirty) {
    const stale = next.find(from, to);
    if (stale.length > 0) next = next.remove(stale);
    collectInRange(tr.doc, from, to, added);
  }
  if (added.length > 0) {
    next = next.add(tr.doc, added);
  }
  return next;
}
