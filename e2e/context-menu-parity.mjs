/* eslint-disable no-console -- e2e harness output is intentional */
// E2E check of every context menu in the real app, in every editor mode.
//
// POSITIVE: each menu shows the items it must (src/components/menus/
// menuParitySpec.ts), and key items actually work: Export to PDF opens the
// export dialog for the right note, Close others closes the other tabs,
// wikilink "Open in new tab" opens the linked note.
// NEGATIVE: menus do NOT show items that don't belong (Reading mode has no
// Cut/Paste/Format; the file explorer has no Find; tabs have no Make a copy),
// and a desktop delete does NOT claim to be permanent.
//
//   npm run build:all && cp grimoire_rust.node electron-dist/
//   xvfb-run -a node e2e/context-menu-parity.mjs
//
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[menu-parity]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-menus-"));
const home = mkdtempSync(path.join(tmpdir(), "grimoire-menus-home-"));
mkdirSync(path.join(vault, "Projects"));
writeFileSync(path.join(vault, "alpha.md"), "# Alpha\n\nSee [[beta]] for more.\n\nVisit https://example.com today.\n");
writeFileSync(path.join(vault, "Projects", "beta.md"), "# Beta\n\nBeta body.\n");
writeFileSync(path.join(vault, "gamma.md"), "# Gamma\n\nGamma body.\n");
// Over the 500,000-character limit, Edit mode falls back to the Source editor.
writeFileSync(path.join(vault, "big.md"), `# Big\n\n${"Large note line.\n".repeat(32000)}`);

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Menus", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

const menu = page.locator(".ctx-menu").first();
async function menuIds() {
  await menu.waitFor({ state: "visible", timeout: 4000 });
  return page.evaluate(() => [...document.querySelectorAll(".ctx-menu [data-menu-id]")].map((e) => e.getAttribute("data-menu-id")));
}
async function menuLabels() {
  await menu.waitFor({ state: "visible", timeout: 4000 });
  // Top-level items only; the label is the item's flex:1 span (icon, shortcut
  // and submenu arrow live in sibling spans).
  return page.evaluate(() => [...document.querySelector(".ctx-menu").children]
    .filter((e) => e.getAttribute("role") === "menuitem")
    .map((e) => (e.querySelector(':scope > span[style*="flex: 1"]') ?? e).textContent.trim()));
}
async function closeMenu() {
  await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
}
async function openSubmenu(id) {
  await page.locator(`.ctx-menu [data-menu-id="${id}"]`).first().hover();
  await page.waitForTimeout(250);
}
function expectAll(have, want, name) {
  const missing = want.filter((w) => !have.includes(w));
  check(missing.length === 0, name, missing.length ? `missing: ${missing.join(", ")}` : "");
}
function expectNone(have, banned, name) {
  const present = banned.filter((b) => have.includes(b));
  check(present.length === 0, name, present.length ? `present: ${present.join(", ")}` : "");
}
const modeBtn = (label) => page.locator(`button[title="${label}"]`).first();

// Open alpha and gamma so there are tabs to work with.
await page.getByText("gamma", { exact: true }).first().click();
await page.waitForTimeout(500);
await page.getByText("alpha", { exact: true }).first().click();
await page.waitForTimeout(800);

// ── File explorer ──────────────────────────────────────────────────────────
await page.locator('[data-note-id="alpha.md"]').first().click({ button: "right" });
let ids = await menuIds();
expectAll(ids, ["open.new-tab", "open.right", "open.window", "file.make-copy", "file.move", "file.bookmark", "file.merge", "file.export-pdf", "file.copy-path", "file.open-default-app", "file.show-in-explorer", "file.rename", "file.delete"], "explorer: Obsidian file items present");
expectNone(ids, ["file.find", "tab.close", "view.read"], "explorer: no tab/editor-only items");
await openSubmenu("file.copy-path");
ids = await menuIds();
expectAll(ids, ["file.copy-url", "file.copy-vault-path", "file.copy-abs-path"], "explorer: Copy path submenu");
await closeMenu();

// ── Tab bar ────────────────────────────────────────────────────────────────
const alphaTab = page.locator('[role="tab"][aria-label="alpha"]').first();
await alphaTab.click({ button: "right" });
ids = await menuIds();
expectAll(ids, ["tab.close", "tab.close-others", "tab.close-right", "tab.close-all", "tab.pin", "layout.split-right", "view.read", "view.source", "file.rename", "file.move", "file.bookmark", "file.merge", "file.add-property", "file.export-pdf", "file.find", "file.replace", "file.copy-path", "file.version-history", "file.linked-view", "file.reveal", "file.open-default-app", "file.show-in-explorer", "file.delete"], "tab: Obsidian tab + note items present");
expectNone(ids, ["file.make-copy", "open.new-tab"], "tab: no explorer-only items");
await closeMenu();

// ── More options (⋮) ───────────────────────────────────────────────────────
await page.locator('button[aria-label="Note actions"]').first().click();
ids = await menuIds();
expectAll(ids, ["view.read", "view.source", "layout.split-right", "layout.preview", "file.export-pdf", "file.delete", "file.source-control"], "more-options: note menu present");
expectNone(ids, ["tab.close", "file.make-copy"], "more-options: no tab/explorer items");
await closeMenu();

// ── Edit mode editor ───────────────────────────────────────────────────────
await modeBtn("Edit").click();
await page.waitForTimeout(800);
await page.locator(".milkdown .grimoire-prose p").nth(1).click({ button: "right", position: { x: 2, y: 5 } });
let labels = await menuLabels();
expectAll(labels, ["Add link", "Add external link", "Format", "Paragraph", "Insert", "Cut", "Copy", "Paste", "Paste as plain text", "Select all", "Export to PDF...", "File"], "edit mode: editor items + Export to PDF + File");
await closeMenu();
await page.locator(".milkdown .grimoire-wikilink").first().click({ button: "right" });
ids = await menuIds();
expectAll(ids, ["link.open", "link.open-tab", "link.open-right", "link.copy"], "edit mode: wikilink items");
await closeMenu();

// ── Source mode ────────────────────────────────────────────────────────────
await modeBtn("Source").click();
await page.waitForTimeout(800);
await page.locator(".cm-content .cm-line").last().click({ button: "right" });
labels = await menuLabels();
expectAll(labels, ["Add link", "Format", "Paragraph", "Insert", "Cut", "Copy", "Paste", "Select all", "Export to PDF...", "File"], "source mode: editor items + Export to PDF + File");
await closeMenu();
const linkLine = page.locator(".cm-content .cm-line", { hasText: "[[beta]]" }).first();
// Right-click the middle of the word "beta" inside [[beta]].
const pt = await linkLine.evaluate((line) => {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.textContent.indexOf("beta");
    if (i < 0) continue;
    const r = document.createRange();
    r.setStart(n, i + 1); r.setEnd(n, i + 3);
    const b = r.getBoundingClientRect();
    return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
  }
  return null;
});
await page.mouse.click(pt.x, pt.y, { button: "right" });
ids = await menuIds();
expectAll(ids, ["link.open", "link.open-tab", "link.open-right", "link.copy"], "source mode: wikilink items");
await closeMenu();

// ── Vim mode ───────────────────────────────────────────────────────────────
await modeBtn("Edit").click();
await page.evaluate(() => window.__grimoireStore.getState().setVimMode(true));
await page.waitForTimeout(1000);
await page.locator(".cm-content .cm-line").last().click({ button: "right" });
labels = await menuLabels();
expectAll(labels, ["Add link", "Format", "Paragraph", "Insert", "Cut", "Copy", "Paste", "Select all", "Export to PDF...", "File"], "vim mode: editor items + Export to PDF + File");
await closeMenu();
// NEGATIVE: the Vim editor has its own / search, so File has no Find.
await page.locator(".cm-content .cm-line").last().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="editor.file"]').hover();
await page.waitForTimeout(200);
check(await page.locator('.ctx-menu [data-menu-id="file.find"]').count() === 0, "vim editor: File has NO Find (Vim uses / search)");
await closeMenu();
// Vim only replaces the Edit-mode editor: with Vim on, Source mode still
// offers File > Find, and choosing it must actually open the find bar.
await modeBtn("Source").click();
await page.waitForTimeout(800);
await page.locator(".cm-content .cm-line").last().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="editor.file"]').hover();
await page.waitForTimeout(200);
await page.locator('.ctx-menu [data-menu-id="file.find"]').click();
await page.waitForTimeout(400);
check(await page.locator('input[placeholder="Find in note"]').count() === 1, "vim on + Source mode: File > Find opens the find bar");
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await modeBtn("Edit").click();
await page.waitForTimeout(600);
// A very large note in Edit mode uses the Source editor even with Vim on,
// so Find must be offered and must work there too.
await page.evaluate(() => window.__grimoireStore.getState().openTab("big.md"));
await page.waitForTimeout(2000);
await page.locator(".cm-content .cm-line").first().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="editor.file"]').hover();
await page.waitForTimeout(200);
const bigFind = page.locator('.ctx-menu [data-menu-id="file.find"]');
check(await bigFind.count() === 1, "vim on + large note (Source editor): File offers Find");
if (await bigFind.count()) {
  await bigFind.click();
  await page.waitForTimeout(400);
  check(await page.locator('input[placeholder="Find in note"]').count() === 1, "vim on + large note: File > Find opens the find bar");
  await page.keyboard.press("Escape");
} else {
  await closeMenu();
}
await page.evaluate(() => { const s = window.__grimoireStore.getState(); s.closeTab("big.md"); });
await page.waitForTimeout(400);
await page.evaluate(() => window.__grimoireStore.getState().setVimMode(false));
await page.waitForTimeout(600);

// ── Reading mode ───────────────────────────────────────────────────────────
await modeBtn("Reading").click();
await page.waitForTimeout(800);
await page.locator(".grimoire-reader-mode p").first().click({ button: "right" });
labels = await menuLabels();
expectAll(labels, ["Copy", "Select all", "Export to PDF...", "File"], "reading mode: copy + Export to PDF + File");
expectNone(labels, ["Cut", "Paste", "Paste as plain text", "Format", "Paragraph", "Insert", "Add link"], "reading mode: NO editing items");
await openSubmenu("reading.file");
ids = await menuIds();
expectAll(ids, ["file.rename", "file.move", "file.export-pdf", "file.delete"], "reading mode: File submenu has the note menu");
await closeMenu();

// Export to PDF from the Reading menu opens the export dialog.
await page.locator(".grimoire-reader-mode p").first().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="reading.export-pdf"]').click();
await page.waitForTimeout(500);
check(await page.getByText("Export to PDF", { exact: true }).count() > 0, "Export to PDF opens the export dialog");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
const cancel = page.getByRole("button", { name: "Cancel", exact: true });
if (await cancel.count()) await cancel.first().click();
await page.waitForTimeout(300);

// Export to PDF from a background tab's menu targets THAT note.
await page.locator('[role="tab"][aria-label="gamma"]').first().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="file.export-pdf"]').click();
await page.waitForTimeout(600);
const activeTab = await page.locator('[role="tab"][aria-selected="true"]').first().getAttribute("aria-label");
check(activeTab === "gamma", "Export to PDF from a tab exports that tab's note", `active=${activeTab}`);
if (await cancel.count()) await cancel.first().click();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// Wikilink "Open in new tab" from Reading mode opens the linked note.
await page.locator('[role="tab"][aria-label="alpha"]').first().click();
await page.waitForTimeout(600);
await page.locator(".grimoire-reader-mode .grimoire-wikilink").first().click({ button: "right" });
check((await page.locator('.ctx-menu [data-menu-id="link.open-window"]').count()) === 1, "desktop: wikilink menu has Open in new window");
await page.locator('.ctx-menu [data-menu-id="link.open-tab"]').click();
await page.waitForTimeout(600);
check(await page.locator('[role="tab"][aria-label="beta"]').count() === 1, "wikilink Open in new tab opens the linked note");

// Close others leaves only the clicked tab.
await page.locator('[role="tab"][aria-label="beta"]').first().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="tab.close-others"]').click();
await page.waitForTimeout(400);
const tabsLeft = await page.locator('[role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
check(tabsLeft.length === 1 && tabsLeft[0] === "beta", "Close others closes every other tab", tabsLeft.join(","));

// Android layout: with data-platform="mobile" menus render as a bottom sheet;
// the same items must be there (Android shares this UI).
await page.locator('[role="tab"][aria-label="beta"]').first().click();
await modeBtn("Reading").click();
await page.waitForTimeout(500);
await page.evaluate(() => document.documentElement.setAttribute("data-platform", "mobile"));
await page.locator(".grimoire-reader-mode p").first().click({ button: "right" });
await page.waitForTimeout(300);
const sheetIds = await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [data-menu-id]')].map((e) => e.getAttribute("data-menu-id")));
expectAll(sheetIds, ["reading.export-pdf", "reading.file"], "mobile sheet: Reading menu has Export to PDF and File");
// data-platform="mobile" is also what the menu builders treat as Android, so
// desktop-only items must be gone. Expand File and Copy path to see them all.
await page.locator('[role="menu"] [data-menu-id="reading.file"]').click();
await page.waitForTimeout(150);
await page.locator('[role="menu"] [data-menu-id="file.copy-path"]').click();
await page.waitForTimeout(150);
const expandedIds = await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [data-menu-id]')].map((e) => e.getAttribute("data-menu-id")));
expectAll(expandedIds, ["file.rename", "file.copy-url", "file.copy-vault-path", "file.open-default-app"], "mobile sheet: File submenu expands with shared items");
expectNone(expandedIds, ["open.window", "file.show-in-explorer", "file.copy-abs-path", "link.open-window"], "mobile sheet: desktop-only items are hidden");
const pad = await page.evaluate(() => getComputedStyle(document.querySelector(".grimoire-reading-view")).paddingLeft);
check(pad === "16px", "mobile: Reading view uses the mobile editor padding", pad);
const innerPad = await page.evaluate(() => getComputedStyle(document.querySelector(".grimoire-reading-view .grimoire-prose")).paddingLeft);
check(innerPad === "0px", "mobile: Reading view does NOT double the padding", innerPad);
await page.mouse.click(5, 5);
await page.waitForTimeout(200);
// The tab menu carries "Open in new window" on desktop (spec), so its absence
// here proves the mobile filter, not a missing item.
await page.locator('[role="tab"][aria-label="beta"]').first().click({ button: "right" });
await page.waitForTimeout(300);
const mobileTabIds = await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [data-menu-id]')].map((e) => e.getAttribute("data-menu-id")));
expectAll(mobileTabIds, ["tab.close"], "mobile sheet: tab menu is shown");
expectNone(mobileTabIds, ["open.window"], "mobile sheet: tab menu has no Open in new window");
await page.mouse.click(5, 5);
await page.waitForTimeout(200);
// A resolved wikilink: link items present, "Open in new window" absent.
await page.evaluate(() => window.__grimoireStore.getState().openTab("alpha.md"));
await page.waitForTimeout(600);
if (!(await page.locator(".grimoire-reader-mode").count())) await modeBtn("Reading").click();
await page.waitForTimeout(500);
await page.locator(".grimoire-reader-mode .grimoire-wikilink").first().click({ button: "right" });
await page.waitForTimeout(300);
const mobileLinkIds = await page.evaluate(() => [...document.querySelectorAll('[role="menu"] [data-menu-id]')].map((e) => e.getAttribute("data-menu-id")));
expectAll(mobileLinkIds, ["link.open", "link.open-tab"], "mobile sheet: wikilink menu is shown");
expectNone(mobileLinkIds, ["link.open-window"], "mobile sheet: wikilink menu has no Open in new window");
await page.mouse.click(5, 5);
await page.evaluate(() => document.documentElement.removeAttribute("data-platform"));
await page.waitForTimeout(300);

// NEGATIVE: desktop delete goes to the trash and must not claim to be permanent.
await page.locator('[data-note-id="gamma.md"]').first().click({ button: "right" });
await page.locator('.ctx-menu [data-menu-id="file.delete"]').click();
await page.waitForTimeout(400);
const dialogText = await page.evaluate(() => document.body.innerText);
check(/trash/i.test(dialogText), "desktop delete asks to move to the trash");
check(!/cannot be undone/i.test(dialogText), "desktop delete does NOT claim to be permanent");
const cancelDel = page.getByRole("button", { name: "Cancel", exact: true });
if (await cancelDel.count()) await cancelDel.first().click();

await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);
if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: every context menu matches the parity spec");
process.exit(0);
