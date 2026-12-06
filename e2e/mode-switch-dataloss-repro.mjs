/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification for the Edit/Source/Read mode-switch DATA-LOSS bug.
//
// Bug: App.tsx read activeNoteContent from the store BEFORE flushing the 50ms
// debounce buffer, so when a mode switch remounted GrimoireEditor the editor
// re-seeded from the PRE-edit value. Continuing to type after the switch then
// overwrote the file with that stale content — silently dropping edits.
//
// This probe alternates Edit<->Source, typing a unique marker after each switch
// (each marker enters the debounce buffer right before the next switch), then
// reads the .md file off disk and asserts EVERY marker survived.
//
//   npm run build && npm run build:electron && cp grimoire_rust.node electron-dist/
//   xvfb-run -a node e2e/mode-switch-dataloss-repro.mjs
//
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[dataloss-repro]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-dataloss-"));
const noteFile = path.join(vault, "note.md");
writeFileSync(noteFile, "# Note\n\nbaseline\n");

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "DL", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

await page.getByText("note", { exact: true }).first().click();
await page.waitForTimeout(800);

const editBtn = page.locator('button:has-text("Edit")').first();
const sourceBtn = page.locator('button:has-text("Source")').first();
const readBtn = page.locator('button:has-text("Reading")').first();

// Start in Edit mode.
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(800);

// Type a marker into whichever editor surface is currently active, then return
// without a settle delay so the edit is still in the 50ms debounce buffer when
// the caller flips modes.
async function typeMarkerEdit(marker) {
  const prose = page.locator(".grimoire-prose").first();
  await prose.waitFor({ state: "visible", timeout: 8000 });
  await prose.click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(marker, { delay: 8 });
}
async function typeMarkerSource(marker) {
  const cm = page.locator(".cm-content").first();
  await cm.waitFor({ state: "visible", timeout: 8000 });
  await cm.click();
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(marker, { delay: 8 });
}

// Round-trip Edit<->Source several times. Each marker is typed, then we switch
// modes with NO settle wait (edit still pending) and immediately type the next
// marker in the new surface — exactly the sequence that, pre-fix, overwrites the
// file with stale content and drops the previous marker.
const markers = [];
for (let i = 0; i < 6; i++) {
  const inSource = i % 2 === 1;
  const marker = `MARKER${i}_${inSource ? "SRC" : "EDIT"}`;
  markers.push(marker);
  if (inSource) await typeMarkerSource(marker);
  else await typeMarkerEdit(marker);
  // Flip to the other mode immediately (no wait → previous marker still pending).
  if (inSource) await editBtn.click();
  else await sourceBtn.click();
  await page.waitForTimeout(150);
}

// Land back in Source and add a final marker, then a tiny settle.
const lastMarker = "MARKER_FINAL";
markers.push(lastMarker);
await sourceBtn.click();
await page.waitForTimeout(300);
await typeMarkerSource(lastMarker);
await page.waitForTimeout(400);

// Round-trip through Reading view too (Edit->Reading->Edit must not lose).
if (await readBtn.count()) { await readBtn.click(); await page.waitForTimeout(300); }
if (await editBtn.count()) { await editBtn.click(); await page.waitForTimeout(300); }

// Flush to disk: window close runs flushPendingContent + save loop.
await page.waitForTimeout(600);
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 6000))]);
await new Promise((r) => setTimeout(r, 400));

const disk = readFileSync(noteFile, "utf8");
log("---- file on disk ----");
log(JSON.stringify(disk));
log("----------------------");

check(disk.includes("baseline"), "baseline content preserved");
for (const m of markers) {
  check(disk.includes(m), `marker survived to disk: ${m}`);
}

if (failures > 0) { log(`RESULT: ${failures} FAILED — DATA LOSS DETECTED`); process.exit(1); }
log("RESULT: all markers survived every mode switch — no data loss");
process.exit(0);
