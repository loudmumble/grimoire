/* eslint-disable no-console -- e2e harness output is intentional */
// E2E check that Reading mode looks like Edit mode, minus the ability to edit.
//
// Opens one note in Edit mode, records where each block lands (offset from the
// first block) and its computed line-height / font-size, switches to Reading
// mode and records the same. POSITIVE checks: every block sits within a small
// tolerance of its Edit-mode position and uses the same font metrics.
// NEGATIVE checks: Reading mode must NOT be editable, and must NOT render raw
// source newlines as extra blank lines (white-space: pre-wrap on rendered HTML).
// It also checks that the Reading-mode settings change the reading view.
//
//   npm run build:all && cp grimoire_rust.node electron-dist/
//   xvfb-run -a node e2e/reading-edit-parity.mjs
//
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[reading-parity]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-readparity-"));
// Clean profile so settings left by an earlier run can't skew the result.
const home = mkdtempSync(path.join(tmpdir(), "grimoire-readparity-home-"));
writeFileSync(path.join(vault, "parity.md"), [
  "# Heading One",
  "",
  "First paragraph with enough words to be a normal line of prose in a note.",
  "",
  "Second paragraph that follows a single blank line.",
  "",
  "## Heading Two",
  "",
  "- bullet one",
  "- bullet two",
  "- bullet three",
  "",
  "1. first",
  "2. second",
  "",
  "> a quote line",
  "",
  "Closing paragraph.",
  "",
  "",
  "",
  "After extra blank lines.",
  "",
].join("\n"));

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Parity", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);
await page.getByText("parity", { exact: true }).first().click();
await page.waitForTimeout(800);

const modeBtn = (label) => page.locator(`button[title="${label}"]`).first();

// Collect block geometry inside a root. Positions are relative to the first
// block so container padding differences don't hide or fake a mismatch.
async function measure(rootSelector) {
  return page.evaluate((sel) => {
    const roots = [...document.querySelectorAll(sel)].filter((el) => el.offsetParent !== null);
    const root = roots[0];
    if (!root) return null;
    const blocks = [...root.querySelectorAll("h1, h2, p, li, blockquote")]
      .filter((el) => el.offsetParent !== null && !el.closest("li p") && el.textContent.trim());
    if (!blocks.length) return null;
    const top0 = blocks[0].getBoundingClientRect().top;
    // Both modes fill the same editor pane, so the viewport left edge is a
    // fair shared origin for the text column.
    const left0 = 0;
    return {
      editable: root.isContentEditable,
      blocks: blocks.map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          tag: el.tagName.toLowerCase(),
          text: el.textContent.trim().slice(0, 24),
          top: Math.round(r.top - top0),
          height: Math.round(r.height),
          width: Math.round(r.width),
          left: Math.round(r.left - left0),
          lineHeight: cs.lineHeight,
          fontSize: cs.fontSize,
          whiteSpace: cs.whiteSpace,
        };
      }),
    };
  }, rootSelector);
}

// Wait until the root shows blocks and their geometry has stopped moving
// (fonts, embeds and lazy renders can shift layout after the mode switch).
async function measureWhenStable(rootSelector) {
  await page.locator(`${rootSelector} p`).first().waitFor({ state: "visible", timeout: 10000 });
  let prev = null;
  for (let i = 0; i < 40; i++) {
    const cur = await measure(rootSelector);
    if (cur && prev && JSON.stringify(cur) === JSON.stringify(prev)) return cur;
    prev = cur;
    await page.waitForTimeout(100);
  }
  return prev;
}

await modeBtn("Edit").click();
const edit = await measureWhenStable(".milkdown .grimoire-prose");
await modeBtn("Reading").click();
const read = await measureWhenStable(".grimoire-reader-mode");

if (process.env.PARITY_DUMP) {
  log("EDIT", JSON.stringify(edit, null, 1));
  log("READ", JSON.stringify(read, null, 1));
}

check(edit && edit.blocks.length > 0, "Edit mode rendered measurable blocks");
check(read && read.blocks.length > 0, "Reading mode rendered measurable blocks");

if (edit && read) {
  // POSITIVE: same blocks, same order.
  const et = edit.blocks.map((b) => `${b.tag}:${b.text}`);
  const rt = read.blocks.map((b) => `${b.tag}:${b.text}`);
  check(JSON.stringify(et) === JSON.stringify(rt), "same blocks in the same order", `edit=${et.length} read=${rt.length}`);

  const TOL = 4; // px
  const n = Math.min(edit.blocks.length, read.blocks.length);
  let worst = 0; let worstAt = "";
  for (let i = 0; i < n; i++) {
    const d = Math.abs(edit.blocks[i].top - read.blocks[i].top);
    if (d > worst) { worst = d; worstAt = rt[i]; }
  }
  check(worst <= TOL, `every block within ${TOL}px of its Edit-mode position`, `worst ${worst}px at ${worstAt}`);

  const p0e = edit.blocks.find((b) => b.tag === "p");
  const p0r = read.blocks.find((b) => b.tag === "p");
  check(p0e && p0r && p0e.lineHeight === p0r.lineHeight, "paragraph line-height matches", `${p0e?.lineHeight} vs ${p0r?.lineHeight}`);
  check(p0e && p0r && p0e.fontSize === p0r.fontSize, "paragraph font-size matches", `${p0e?.fontSize} vs ${p0r?.fontSize}`);
  check(p0e && p0r && Math.abs(p0e.width - p0r.width) <= TOL, "text column width matches", `${p0e?.width} vs ${p0r?.width}`);
  check(p0e && p0r && Math.abs(p0e.left - p0r.left) <= TOL, "text column left edge matches", `${p0e?.left} vs ${p0r?.left}`);
  // "Readable line length" is on by default: it must limit BOTH modes.
  check(p0e && p0e.width <= 700, "readable line length limits Edit mode width", `${p0e?.width}px`);
  check(p0r && p0r.width <= 700, "readable line length limits Reading mode width", `${p0r?.width}px`);

  // NEGATIVE: Reading mode is not editable; rendered HTML is not pre-wrap.
  check(!read.editable, "Reading mode is NOT editable");
  const editableInside = await page.evaluate(() =>
    [...document.querySelectorAll(".grimoire-reader-mode [contenteditable='true']")].length);
  check(editableInside === 0, "Reading mode has NO contenteditable descendants");
  const preWrap = read.blocks.filter((b) => b.tag !== "pre" && b.whiteSpace.startsWith("pre"));
  check(preWrap.length === 0, "Reading mode does NOT render source newlines as blank lines", `${preWrap.length} blocks use white-space:${preWrap[0]?.whiteSpace}`);
}

// Reading-mode settings: when "match editor" is off, the reading line height
// setting must change Reading mode and must NOT change Edit mode.
const hasSetting = await page.evaluate(() => {
  // eslint-disable-next-line no-undef
  const s = window.__grimoireStore?.getState?.();
  return Boolean(s && typeof s.setReadingMatchEditor === "function" && typeof s.setReadingLineHeight === "function");
});
check(hasSetting, "Reading-mode settings exist in the store");
if (hasSetting) {
  await page.evaluate(() => {
    const s = window.__grimoireStore.getState();
    s.setReadingMatchEditor(false);
    s.setReadingLineHeight(2.4);
  });
  await page.waitForFunction(() => {
    const p = document.querySelector(".grimoire-reader-mode p");
    return p && Math.abs(parseFloat(getComputedStyle(p).lineHeight) - parseFloat(getComputedStyle(p).fontSize) * 2.4) < 1;
  }, null, { timeout: 5000 }).catch(() => {});
  const readCustom = await measureWhenStable(".grimoire-reader-mode");
  const pr = readCustom?.blocks.find((b) => b.tag === "p");
  const fs = parseFloat(pr?.fontSize ?? "0");
  check(pr && Math.abs(parseFloat(pr.lineHeight) - fs * 2.4) < 1, "custom reading line height applies to Reading mode", pr?.lineHeight);
  await modeBtn("Edit").click();
  const editAfter = await measureWhenStable(".milkdown .grimoire-prose");
  const pe = editAfter?.blocks.find((b) => b.tag === "p");
  check(pe && edit && pe.lineHeight === edit.blocks.find((b) => b.tag === "p").lineHeight, "custom reading line height does NOT change Edit mode", pe?.lineHeight);
  await page.evaluate(() => window.__grimoireStore.getState().setReadingMatchEditor(true));
}

await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: Reading mode matches Edit mode");
process.exit(0);
