// A wikilink to a #heading opened "to the right" must scroll the SPLIT pane to
// the heading, and must NOT scroll (or steal the jump into) the main pane.
//   POSITIVE: the split pane shows the target note scrolled to "## Details".
//   NEGATIVE: the main pane's scroll position is unchanged.
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[link-split]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-linksplit-"));
const home = mkdtempSync(path.join(tmpdir(), "grimoire-linksplit-home-"));
const filler = Array.from({ length: 80 }, (_, i) => `Filler paragraph ${i + 1}.`).join("\n\n");
writeFileSync(path.join(vault, "target.md"), `# Target\n\n${filler}\n\n## Details\n\nThe details section.\n`);
writeFileSync(path.join(vault, "far.md"), `# Far\n\n${filler}\n\n## Deep\n\nThe deep section.\n`);
writeFileSync(path.join(vault, "source.md"), `# Source\n\n${filler}\n\nSee [[target#Details]] here.\n`);

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "LinkSplit", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

await page.evaluate(() => window.__grimoireStore.getState().openTab("source.md"));
await page.waitForTimeout(1200);

// Scroll position of the scroller around the editor that contains `text`.
const scrollOf = (text) => page.evaluate((t) => {
  const pm = [...document.querySelectorAll(".ProseMirror")].find((e) => e.textContent.includes(t));
  if (!pm) return null;
  let el = pm.parentElement;
  while (el && !(/(auto|scroll)/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight)) el = el.parentElement;
  return el ? el.scrollTop : null;
}, text);

const link = page.locator(".ProseMirror .grimoire-wikilink", { hasText: "target" }).first();
await link.scrollIntoViewIfNeeded();
await page.waitForTimeout(300);
const mainBefore = await scrollOf("See ");
await link.click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="link.open-right"]').click();
await page.waitForTimeout(2500);

const mainAfter = await scrollOf("See ");
const split = await scrollOf("The details section.");
check(split !== null, "the split pane shows the target note");
check(split !== null && split > 200, "the split pane is scrolled down to #Details", `scrollTop=${split}`);
const visible = await page.evaluate(() => {
  const h = [...document.querySelectorAll(".ProseMirror h2")].find((e) => e.textContent.includes("Details"));
  if (!h) return false;
  const r = h.getBoundingClientRect();
  return r.top >= 0 && r.top < window.innerHeight;
});
check(visible, "the #Details heading is on screen");
check(mainBefore !== null && Math.abs(mainAfter - mainBefore) < 5, "NEGATIVE: the main pane did NOT scroll", `${mainBefore} -> ${mainAfter}`);

// Reading mode: a jump requested before the note's text has loaded (as a new
// window does) must survive until the text arrives.
await page.evaluate(() => { const s = window.__grimoireStore.getState(); s.setSplitNoteId?.(null); s.setEditorMode("read"); });
await page.waitForTimeout(500);
const loadedBefore = await page.evaluate(() => window.__grimoireStore.getState().loadedNoteIds.has("far.md"));
check(!loadedBefore, "far.md is not loaded yet (the jump really races the load)");
await page.evaluate(() => window.__grimoireStore.getState().navigateToNote("far.md", 163));
await page.waitForTimeout(2500);
const deepVisible = await page.evaluate(() => {
  const h = [...document.querySelectorAll(".grimoire-reader-mode h2")].find((e) => e.textContent.includes("Deep"));
  if (!h) return "missing";
  const r = h.getBoundingClientRect();
  return r.top >= 0 && r.top < window.innerHeight;
});
check(deepVisible === true, "Reading mode: a jump into an unloaded note lands on the heading", String(deepVisible));

await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: link #heading jumps land in the right pane, also before the text loads");
