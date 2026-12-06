/* eslint-disable no-console */
// REGRESSION GUARD for the data-loss fix: commitLiveEditorContent now serializes
// the live Milkdown doc into the store on EVERY mode switch. This must be a
// no-op for an UNEDITED note — switching Edit/Source/Reading without typing must
// NOT reformat or rewrite the file on disk.
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[bytestable]", ...a);
let failures = 0;

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-bytes-"));
const noteFile = path.join(vault, "rich.md");
// Content using Grimoire's serialization conventions (- bullets, * emphasis,
// backtick fences, preserved blank lines, tight list) so a faithful round-trip
// is byte-identical.
const ORIGINAL = [
  "# Rich Note",
  "",
  "Some **bold** and *italic* and `inline code` and a [[wikilink]].",
  "",
  "- one",
  "- two",
  "- three",
  "",
  "1. first",
  "2. second",
  "",
  "> a blockquote line",
  "",
  "| col a | col b |",
  "| --- | --- |",
  "| 1 | 2 |",
  "",
  "```js",
  "const x = 42;",
  "```",
  "",
  "Final paragraph.",
  "",
].join("\n");
writeFileSync(noteFile, ORIGINAL);

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Bytes", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);
await page.getByText("rich", { exact: true }).first().click();
await page.waitForTimeout(1000);

const editBtn = page.locator('button:has-text("Edit")').first();
const sourceBtn = page.locator('button:has-text("Source")').first();
const readBtn = page.locator('button:has-text("Reading")').first();

// Ensure we start in Edit so Milkdown mounts and parses the note.
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(1200); // let Milkdown fully parse + settle

// Switch modes repeatedly WITHOUT typing anything.
for (let i = 0; i < 3; i++) {
  await sourceBtn.click(); await page.waitForTimeout(400);
  await editBtn.click();   await page.waitForTimeout(400);
  await readBtn.click();   await page.waitForTimeout(400);
  await editBtn.click();   await page.waitForTimeout(400);
}

await page.waitForTimeout(800);
await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 6000))]);
await new Promise((r) => setTimeout(r, 400));

const after = readFileSync(noteFile, "utf8");
if (after === ORIGINAL) {
  log("OK — file is BYTE-IDENTICAL after repeated mode switches (no reformat)");
} else {
  failures++;
  log("FAIL — file CHANGED after mode switches without any edit:");
  log("--- original ---"); log(JSON.stringify(ORIGINAL));
  log("--- after ---");    log(JSON.stringify(after));
  // show first divergence
  let i = 0; while (i < ORIGINAL.length && i < after.length && ORIGINAL[i] === after[i]) i++;
  log(`first divergence at index ${i}: orig=${JSON.stringify(ORIGINAL.slice(i, i + 30))} after=${JSON.stringify(after.slice(i, i + 30))}`);
}

if (failures) { log("RESULT: BYTE-STABILITY REGRESSION"); process.exit(1); }
log("RESULT: no reformat regression");
process.exit(0);
