/* eslint-disable no-console -- e2e harness output is intentional */
// E2E proof for the "Excalidraw wikilink vanishes" bug. Drives the real
// Electron build via Playwright: open a note, click the Excalidraw ribbon
// button (creates drawing + navigates to it), then assert the ![[drawing-…]]
// embed was persisted to the source note BOTH on disk and in the reopened
// editor.
//
//   npm run build            # produce dist/
//   xvfb-run -a node e2e/excalidraw-persist-repro.mjs
//
// Exits non-zero if the reference is missing anywhere.

import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[excalidraw-repro]", ...a);

function makeVault() {
  const dir = mkdtempSync(path.join(tmpdir(), "grimoire-excali-"));
  writeFileSync(
    path.join(dir, "target.md"),
    "# Target Note\n\nSome existing paragraph content.\n\nAnother paragraph here.\n"
  );
  return dir;
}

async function run() {
  const vault = makeVault();
  log("vault:", vault);

  const app = await electron.launch({
    args: ["."],
    env: {
      ...process.env,
      GRIMOIRE_VAULT: vault,
      GRIMOIRE_VAULT_NAME: "Excalidraw E2E Vault",
      NODE_ENV: "production",
    },
  });

  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(2500);

  let failures = 0;

  // 1. Open the target note from the sidebar (listed by filename, not H1).
  const noteItem = page.getByText("target", { exact: true }).first();
  await noteItem.waitFor({ state: "visible", timeout: 8000 });
  await noteItem.click();
  await page.waitForTimeout(800);

  // Force Edit mode — editorMode persists in Electron userData across runs.
  const editBtn = page.locator('button:has-text("Edit")').first();
  if (await editBtn.count()) await editBtn.click();
  await page.waitForTimeout(1000);

  // 2. Click into the editor so the cursor sits inside the document.
  const editor = page.locator(".grimoire-prose").first();
  if ((await editor.count()) > 0) {
    await editor.click({ position: { x: 100, y: 60 } }).catch(() => undefined);
    await page.waitForTimeout(300);
  }

  // 3. Click the Excalidraw ribbon button (creates drawing, inserts embed,
  //    navigates to the drawing tab).
  const ribbonBtn = page.locator('button[title="Excalidraw: New drawing"], [title="Excalidraw: New drawing"]').first();
  try {
    await ribbonBtn.waitFor({ state: "visible", timeout: 5000 });
  } catch {
    log("FAIL — Excalidraw ribbon button not found");
    await app.close();
    process.exit(2);
  }
  await ribbonBtn.click();
  await page.waitForTimeout(2000);

  // 4. Assert: drawing file exists on disk.
  const drawingFiles = readdirSync(vault).filter((f) => f.endsWith(".excalidraw"));
  if (drawingFiles.length === 1) {
    log(`OK — drawing file created: ${drawingFiles[0]}`);
  } else {
    log(`FAIL — expected 1 .excalidraw file, found ${drawingFiles.length}`);
    failures++;
  }

  // 5. Assert: the source note ON DISK contains the embed reference.
  const noteOnDisk = readFileSync(path.join(vault, "target.md"), "utf8");
  if (/!\[\[drawing-\d+\]\]/.test(noteOnDisk)) {
    log("OK — ![[drawing-…]] persisted to disk in target.md");
  } else {
    log(`FAIL — no embed reference on disk. target.md content:\n---\n${noteOnDisk}\n---`);
    failures++;
  }

  // 6. Navigate back to the note and assert the embed is present in the UI.
  await noteItem.click();
  await page.waitForTimeout(1500);
  const bodyText = await page.locator("body").innerText().catch(() => "");
  if (/drawing-\d+/.test(bodyText)) {
    log("OK — embed visible in editor after navigating back");
  } else {
    log("FAIL — no drawing reference visible in editor after navigating back");
    failures++;
  }

  // app.close() can hang on the onCloseRequested save-flush handler under
  // headless Playwright — race it so the harness always exits.
  await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);

  if (failures > 0) {
    log(`RESULT: FAILED (${failures} assertion(s))`);
    process.exit(1);
  }
  log("RESULT: all assertions passed");
  process.exit(0);
}

run().catch((err) => { console.error("[excalidraw-repro] crashed:", err); process.exit(2); });
