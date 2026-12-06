/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification: typing in Edit (Milkdown) mode and quitting within
// Milkdown's 200ms markdownUpdated debounce must NOT lose the typed text.
//
// Pre-fix, the window-close handler flushed only setNoteContent's 50ms buffer;
// the just-typed text was still trapped in the live ProseMirror doc and never
// reached the store, so the close-save wrote stale content. The fix pulls the
// live doc (getMarkdownForNote) for the active + split notes before saving.
//
//   npm run build && npm run build:electron && cp grimoire_rust.node electron-dist/
//   xvfb-run -a node e2e/window-close-dataloss-repro.mjs
//
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[close-repro]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-close-"));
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
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(800);

const prose = page.locator(".grimoire-prose").first();
await prose.waitFor({ state: "visible", timeout: 8000 });
await prose.click({ position: { x: 40, y: 40 } });
await page.keyboard.press("Control+End");
await page.keyboard.press("Enter");
await page.keyboard.type("QUICK_QUIT_MARKER", { delay: 12 });
log("typed marker; quitting immediately (within 200ms debounce window)");

// Trigger a real window close (main process intercepts it and tells the
// renderer to flush+save) with NO settle wait — the edit is still in the live
// ProseMirror doc only.
await app.evaluate(({ BrowserWindow }) => {
  const w = BrowserWindow.getAllWindows()[0];
  if (w) w.close();
});

// Give the renderer's async save loop time to write to disk. Use a node timer
// (the page/context is tearing down, so page.waitForTimeout would throw).
await new Promise((r) => setTimeout(r, 3000));

let disk = "";
try { disk = readFileSync(noteFile, "utf8"); } catch { /* ignore */ }
log("---- file on disk ----");
log(JSON.stringify(disk));
log("----------------------");
check(disk.includes("baseline"), "baseline content preserved");
check(disk.includes("QUICK_QUIT_MARKER"), "edit typed right before quit survived to disk");

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);

if (failures > 0) { log(`RESULT: ${failures} FAILED — DATA LOSS ON QUIT`); process.exit(1); }
log("RESULT: quick-quit preserved the edit — no data loss");
process.exit(0);
