/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification for the Grip/sync KEEP-BOTH data-loss fix.
//
// Drives the real production Electron build. Two scenarios against the live
// vault watcher (the same code path Grip sync uses — both call
// refreshExternallyChangedNotes):
//
//   A. CONFLICT: a note with UNSAVED local edits is changed externally on disk
//      (simulating a synced edit from another device). Expected: a
//      "<stem>.conflict-<device>-<ts>.md" sidecar is written containing the
//      remote version, AND the local edits remain intact in the app. Nothing lost.
//
//   B. CLEAN: a note with NO local edits is changed externally. Expected: the
//      app adopts the disk version (existing behavior) and NO sidecar is created.
//
//   npm run build:all
//   xvfb-run -a node e2e/sync-conflict-repro.mjs
//
// Exits non-zero on any failed assertion.

import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[sync-conflict]", ...a);

const BASE_A = "# Note A\n\nBaseline content for A.\n";
const BASE_B = "# Note B\n\nBaseline content for B.\n";
const LOCAL_A = "# Note A\n\nLOCAL UNSAVED EDIT that must never be lost.\n";
const REMOTE_A = "# Note A\n\nREMOTE SYNCED EDIT from another device — also must survive.\n";
const REMOTE_B = "# Note B\n\nREMOTE SYNCED EDIT for the clean note B.\n";

function makeVault() {
  const dir = mkdtempSync(path.join(tmpdir(), "grimoire-conflict-"));
  writeFileSync(path.join(dir, "noteA.md"), BASE_A);
  writeFileSync(path.join(dir, "noteB.md"), BASE_B);
  return dir;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function listConflicts(dir) {
  return readdirSync(dir).filter((f) => f.includes(".conflict-"));
}

async function run() {
  const vault = makeVault();
  log("vault:", vault);

  const app = await electron.launch({
    args: ["."],
    env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Conflict E2E", NODE_ENV: "production" },
  });
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");

  // Wait for the vault to load AND the file watcher to arm (3s start delay in App).
  await sleep(6000);

  const failures = [];
  const assert = (cond, msg) => { if (cond) { log("PASS:", msg); } else { log("FAIL:", msg); failures.push(msg); } };

  // Resolve note ids and set up the local-unsaved edit on A entirely through the
  // real store (autosave disabled so A stays unsaved when the remote change lands).
  const ids = await page.evaluate(({ localA }) => {
    const store = window.__grimoireStore;
    if (!store) return { error: "store hook not exposed" };
    const s = store.getState();
    s.setAutoSaveEnabled(false);
    const find = (base) => s.notes.find((n) => n.path.endsWith(base) || n.id.endsWith(base));
    const a = find("noteA.md");
    const b = find("noteB.md");
    if (!a || !b) return { error: "notes not found: " + s.notes.map((n) => n.path).join(",") };
    // Mark B loaded (clean) so the clean-path refresh applies to it.
    s.updateNote(b.id, { content: window.__grimoireStore.getState().getNoteContent(b.id) || "" });
    // Local unsaved edit on A: sets noteContent + loadedNoteIds, then mark dirty.
    s.updateNote(a.id, { content: localA });
    s.markUnsaved(a.id);
    return { aId: a.id, bId: b.id, aPath: a.path, bPath: b.path };
  }, { localA: LOCAL_A });

  if (ids.error) { log("FAIL: setup —", ids.error); await app.close(); process.exit(1); }
  log("note A:", ids.aId, "| note B:", ids.bId);

  // External (synced) writes land on disk while A is unsaved.
  writeFileSync(path.join(vault, "noteA.md"), REMOTE_A);
  writeFileSync(path.join(vault, "noteB.md"), REMOTE_B);
  log("wrote external REMOTE versions to disk");

  // Wait for the watcher debounce (1.5s) + reload + refresh, with margin.
  let conflicts = [];
  for (let i = 0; i < 25; i++) {
    await sleep(500);
    conflicts = listConflicts(vault);
    if (conflicts.length > 0) break;
  }

  // ---- Scenario A: conflict keep-both ----
  assert(conflicts.length === 1, `exactly one conflict sidecar created (got ${conflicts.length}: ${conflicts.join(",")})`);
  if (conflicts.length >= 1) {
    const sidecar = readFileSync(path.join(vault, conflicts[0]), "utf8");
    assert(sidecar === REMOTE_A, "sidecar preserves the REMOTE version (remote not lost)");
    assert(/^noteA\.conflict-/.test(conflicts[0]), `sidecar named for noteA (${conflicts[0]})`);
  }
  const localKept = await page.evaluate((aId) => window.__grimoireStore.getState().getNoteContent(aId), ids.aId);
  assert(localKept === LOCAL_A, "local unsaved edit on A is intact in-app (local not lost)");

  // ---- Scenario B: clean note adopts remote, no extra sidecar ----
  const bAdopted = await page.evaluate((bId) => window.__grimoireStore.getState().getNoteContent(bId), ids.bId);
  assert(bAdopted === REMOTE_B, "clean note B adopted the remote/disk version");
  assert(conflicts.filter((c) => c.startsWith("noteB")).length === 0, "no spurious sidecar for the clean note B");

  await app.close();

  if (failures.length) { log(`RESULT: ${failures.length} assertion(s) FAILED`); process.exit(1); }
  log("RESULT: all assertions passed — zero data loss verified");
  process.exit(0);
}

run().catch((err) => { console.error("[sync-conflict] crashed:", err); process.exit(2); });
