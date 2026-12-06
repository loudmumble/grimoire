/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification for Edit-mode (Milkdown WYSIWYG) formatting behaviors:
//   1. select word + type `*`  → emphasis mark (<em>)
//   2. type `*` again          → strong (<strong>)
//   3. select multi-line + `   → fenced code block
//   4. type ``` at end of fence → closes the block (cursor exits to paragraph)
//   5. ==highlight== markers hidden when cursor leaves the range
//   6. ~~strike~~ then typing → following text visible and unstruck
//   7. fenced code shows hljs syntax highlighting
//
//   npm run build
//   xvfb-run -a node e2e/edit-mode-formatting-repro.mjs
//
// NOTE: synthetic key-selection needs settle delays — ProseMirror syncs its
// selection from the DOM asynchronously, so rapid Shift+Arrow presses
// followed immediately by a formatting key hit a stale selection.

import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[fmt-repro]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-fmt-"));
writeFileSync(path.join(vault, "fmt.md"), "# Fmt\n\nstart\n");

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Fmt", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

await page.getByText("fmt", { exact: true }).first().click();
await page.waitForTimeout(800);

// Force Edit mode — editorMode persists in Electron userData across runs.
const editBtn = page.locator('button:has-text("Edit")').first();
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(1000);

const prose = page.locator(".grimoire-prose").first();
await prose.waitFor({ state: "visible", timeout: 8000 });

// Click top-left of the editor (center can be overlapped by sidebar panels).
async function focusEnd() {
  await prose.click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Control+End");
  await page.waitForTimeout(100);
}

// Shift-select with per-press delay, then settle so PM syncs the selection.
async function shiftSelect(key, times) {
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(key);
    await page.waitForTimeout(30);
  }
  await page.waitForTimeout(300);
}

// ── 1+2: select word, type * → em; type * again → strong ──
await focusEnd();
await page.keyboard.press("Enter");
await page.keyboard.type("italicword", { delay: 15 });
await shiftSelect("Shift+ArrowLeft", "italicword".length);
await page.keyboard.type("*");
await page.waitForTimeout(300);
check((await prose.locator("em:has-text('italicword')").count()) > 0, "select + * applies emphasis");
await page.keyboard.type("*");
await page.waitForTimeout(300);
check((await prose.locator("strong:has-text('italicword')").count()) > 0, "second * upgrades to strong");

// ── 3: multi-line selection + backtick → fence ──
await focusEnd();
await page.keyboard.press("Enter");
await page.keyboard.type("line one", { delay: 15 });
await page.keyboard.press("Enter");
await page.keyboard.type("line two", { delay: 15 });
await page.waitForTimeout(300);
// Robust multi-block selection via MOUSE DRAG from "line one" to "line two"
// (synthetic arrow-key selection didn't reliably cross the block boundary).
{
  const oneBox = await prose.getByText("line one", { exact: true }).boundingBox();
  const twoBox = await prose.getByText("line two", { exact: true }).boundingBox();
  await page.mouse.move(oneBox.x + 3, oneBox.y + oneBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(twoBox.x + twoBox.width - 3, twoBox.y + twoBox.height / 2, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const spans2 = await page.evaluate(() => {
    const s = window.getSelection();
    if (!s || s.rangeCount === 0) return "no-selection";
    const an = s.anchorNode, fn = s.focusNode;
    const ap = an && (an.nodeType === 3 ? an.parentElement : an).closest("p,li,h1,h2,h3,pre");
    const fp = fn && (fn.nodeType === 3 ? fn.parentElement : fn).closest("p,li,h1,h2,h3,pre");
    return ap !== fp ? "multi-block" : "single-block";
  });
  log(`selection spans: ${spans2}`);
}
await page.keyboard.type("`");
await page.waitForTimeout(500);
const fenceCount = await prose.locator(".grimoire-custom-codeblock").count();
check(fenceCount > 0, "multi-line select + ` creates code block", `fences=${fenceCount}`);

// ── 4: typing ``` at end of fence closes it ──
const editable = prose.locator(".codeblock-editable").first();
if ((await editable.count()) > 0) {
  // Keyboard-navigate into the fence (the transparent editable layer fails
  // Playwright's actionability checks): doc end → ArrowUp lands on the
  // fence's last line → End = end of block content.
  await page.keyboard.press("Control+End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("End");
  await page.waitForTimeout(200);
  await page.keyboard.press("Enter");
  await page.keyboard.type("```", { delay: 50 });
  await page.waitForTimeout(400);
  await page.keyboard.type("after fence", { delay: 15 });
  await page.waitForTimeout(400);
  const codeText = await editable.innerText().catch(() => "");
  check(!codeText.includes("after fence") && !codeText.includes("`"),
    "``` closes the fence (typed text lands outside)",
    `code=${JSON.stringify(codeText.slice(0, 80))}`);
} else {
  check(false, "``` closes the fence", "no .codeblock-editable found");
}

// ── 5: ==highlight== markers hidden when cursor leaves ──
await focusEnd();
await page.keyboard.press("Enter");
await page.keyboard.type("pre ==highlighted== post", { delay: 15 });
await page.keyboard.press("Control+Home");
await page.waitForTimeout(400);
const markCount = await prose.locator("mark.grimoire-highlight").count();
const markerHidden = await prose.locator(".grimoire-highlight-marker").count();
check(markCount > 0, "==text== renders as <mark>", `marks=${markCount}`);
check(markerHidden >= 2, "== markers hidden via .grimoire-highlight-marker", `markers=${markerHidden}`);

// ── 6: strikethrough does not swallow following text ──
await focusEnd();
await page.keyboard.press("Enter");
await page.keyboard.type("~~struck~~ visible tail", { delay: 25 });
await page.waitForTimeout(400);
const para = await prose.innerText();
check(/visible tail/.test(para), "text after ~~strike~~ is visible");
const delCount = await prose.locator("del:has-text('struck')").count();
check(delCount > 0, "~~text~~ converts to strikethrough on completion", `del=${delCount}`);
const delTail = await prose.locator("del:has-text('visible tail')").count();
check(delTail === 0, "following text is NOT struck");

// ── 7: code block syntax highlighting renders ──
await focusEnd();
await page.keyboard.press("Enter");
await page.keyboard.type("```js", { delay: 15 });
await page.keyboard.press("Enter");
await page.keyboard.type("const x = 42;", { delay: 15 });
await page.waitForTimeout(800);
// Highlighting renders as ProseMirror decoration spans inside the single
// editable layer (.codeblock-editable), not a separate .codeblock-display layer.
const hljsSpans = await prose.locator(".codeblock-editable span[class*='hljs-']").count();
check(hljsSpans > 0, "fenced code shows hljs syntax colors", `spans=${hljsSpans}`);

await page.screenshot({ path: "/tmp/fmt-repro.png" }).catch(() => undefined);
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);

if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: all formatting checks passed");
process.exit(0);
