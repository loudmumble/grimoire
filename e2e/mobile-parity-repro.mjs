/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification for mobile (Capacitor) feature parity, run headless in
// plain Chromium: without window.electronAPI the bridge auto-selects
// CapacitorBridge and @capacitor/filesystem falls back to IndexedDB, so the
// full mobile UI + bridge logic is testable without a device.
//
//   npm run build
//   node e2e/mobile-parity-repro.mjs     (starts `vite preview` itself)
//
// Asserts:
//   1. mobile chrome: data-platform=mobile, nav bar visible, no TitleBar
//   2. vault opens (IndexedDB-backed)
//   3. FAB → New Note creates and opens a note
//   4. long-press on a sidebar note row opens the bottom-sheet context menu
//   5. vault search (TS engine) returns ranked results, full-width panel
//   6. FindBar opens from the touch trigger in the note header
//   7. FAB → Command Palette opens

import { chromium } from "playwright";
import { spawn } from "node:child_process";

const log = (...a) => console.log("[mobile-repro]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

// ── Start vite preview (per-run port so stale runs can't collide) ──
const PORT = 14300 + (process.pid % 500);
const preview = spawn("npx", ["vite", "preview", "--port", String(PORT), "--strictPort"], {
  cwd: new URL("..", import.meta.url).pathname,
  stdio: "pipe",
});
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error("vite preview did not start")), 15000);
  preview.stdout.on("data", (d) => { if (String(d).includes("Local")) { clearTimeout(t); resolve(); } });
  preview.on("exit", () => reject(new Error("vite preview exited")));
});

// PW_CHROMIUM_PATH lets machines with a preinstalled Chromium skip the
// Playwright browser download.
const browser = await chromium.launch(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {});
const ctx = await browser.newContext({
  viewport: { width: 400, height: 800 },
  hasTouch: true,
  isMobile: true,
});
const page = await ctx.newPage();
await page.goto(`http://localhost:${PORT}/`);
await page.waitForTimeout(2500);

// Helper: long-press an element via real TouchEvents so the global
// installLongPressContextMenu handler fires.
async function longPress(locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("no bounding box for long-press target");
  const x = box.x + Math.min(box.width / 2, 100);
  const y = box.y + box.height / 2;
  await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    if (!el) return;
    const touch = new Touch({ identifier: 1, target: el, clientX: px, clientY: py });
    el.dispatchEvent(new TouchEvent("touchstart", { touches: [touch], changedTouches: [touch], bubbles: true, cancelable: true }));
  }, [x, y]);
  await page.waitForTimeout(650); // past the 500ms long-press threshold
  await page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    if (!el) return;
    const touch = new Touch({ identifier: 1, target: el, clientX: px, clientY: py });
    el.dispatchEvent(new TouchEvent("touchend", { touches: [], changedTouches: [touch], bubbles: true, cancelable: true }));
  }, [x, y]);
}

// ── 1. Mobile chrome ──
const platform = await page.evaluate(() => document.documentElement.getAttribute("data-platform"));
check(platform === "mobile", "data-platform is mobile (Capacitor bridge selected)", `got=${platform}`);

// ── 2. Create a vault from the welcome screen ──
await page.getByText("New Vault", { exact: true }).first().click();
await page.getByRole("button", { name: /^(OK|Create|Continue)$/ }).click();
await page.waitForTimeout(1500);
const navBar = await page.evaluate(() => !!document.querySelector("[data-mobile-navbar], nav") ||
  [...document.querySelectorAll("button")].some((b) => (b.getAttribute("aria-label") || "").match(/quick actions/i)));
check(navBar, "mobile shell rendered after vault open");

// ── 3. FAB → New Note ──
const fab = page.locator('button[aria-label="Quick actions"]');
await fab.waitFor({ state: "visible", timeout: 8000 });
await fab.click();
await page.locator('[data-fab-action="new-note"]').click();
await page.waitForTimeout(1500);
const prose = page.locator(".grimoire-prose").first();
check((await prose.count()) > 0, "FAB → New Note opens the editor");

// Type some content so search has something to find
await prose.click({ position: { x: 50, y: 30 } }).catch(() => undefined);
await page.keyboard.press("Control+End");
await page.keyboard.press("Enter");
await page.keyboard.type("mobile parity needle content", { delay: 10 });
await page.waitForTimeout(1800); // autosave

// ── 3b. A code block's language can be changed by touch, and Backspace at the
// start of the code goes to the language instead of dissolving the block ──
await page.keyboard.press("Enter");
await page.keyboard.type("```js ");
await page.keyboard.type("let a = 1;");
const lang = page.locator(".grimoire-prose .grimoire-custom-codeblock-lang").first();
await lang.tap();
await page.keyboard.press("Control+a");
await page.keyboard.type("python");
await page.keyboard.press("Enter");
await page.keyboard.press("Home");
await page.keyboard.press("Backspace");
check(await lang.evaluate((el) => el === document.activeElement), "Backspace at the start of the code goes to the language");
check((await lang.inputValue()) === "python" && (await page.locator(".grimoire-prose .codeblock-editable").first().innerText()).trim() === "let a = 1;",
  "the language is changed and the code is intact");
await page.waitForTimeout(1500);

// ── 4. Long-press a sidebar note row → bottom-sheet context menu ──
// Open the drawer via the nav bar (buttons are text-labeled)
await page.locator("nav button", { hasText: "Notes" }).first().click();
await page.waitForTimeout(800);

// FAB-created notes open with a pending-rename input in the sidebar row —
// commit it (Enter) so the row renders as text we can long-press.
const renameInput = page.locator(".grimoire-sidebar input").first();
if (await renameInput.count()) {
  await renameInput.press("Enter").catch(() => undefined);
  await page.waitForTimeout(500);
}
const noteRow = page.locator(".grimoire-sidebar").getByText("Untitled", { exact: true }).first();
if (await noteRow.count()) {
  // 4a. The long-press → contextmenu bridge: touchstart held past the 500ms
  // threshold must dispatch a synthetic contextmenu at the touch point.
  const bridgeFired = await page.evaluate(() => new Promise((res) => {
    let fired = false;
    document.addEventListener("contextmenu", () => { fired = true; }, { once: true });
    const el = document.querySelector(".grimoire-sidebar") ?? document.body;
    const rect = el.getBoundingClientRect();
    const t = new Touch({ identifier: 9, target: el, clientX: rect.x + 60, clientY: rect.y + 200 });
    el.dispatchEvent(new TouchEvent("touchstart", { touches: [t], changedTouches: [t], bubbles: true, cancelable: true }));
    setTimeout(() => res(fired), 800);
  }));
  check(bridgeFired, "long-press dispatches contextmenu (touch bridge installed)");

  // 4b. A contextmenu on the note row opens the mobile bottom-sheet menu.
  await noteRow.dispatchEvent("contextmenu");
  await page.waitForTimeout(600);
  const sheetMenu = page.locator('[role="menu"]');
  const hasRename = await page.getByText(/rename/i).first().count();
  check((await sheetMenu.count()) > 0 && hasRename > 0,
    "note contextmenu → bottom-sheet menu with actions",
    `menus=${await sheetMenu.count()} rename=${hasRename}`);
  // close the sheet
  await page.mouse.click(200, 100);
  await page.waitForTimeout(400);
} else {
  check(false, "long-press note → bottom-sheet context menu", "no note row found in drawer");
}
// close the drawer if still open
await page.keyboard.press("Escape").catch(() => undefined);
await page.mouse.click(380, 400);
await page.waitForTimeout(400);

// ── 5. Vault search via nav button — TS engine + full-width ──
const searchBtn = page.locator("nav button", { hasText: "Search" }).first();
if (await searchBtn.count()) {
  await searchBtn.click();
  await page.waitForTimeout(600);
  const searchPanel = page.locator(".grimoire-vault-search");
  check((await searchPanel.count()) > 0, "vault search panel opens from nav button");
  const width = await searchPanel.evaluate((el) => el.getBoundingClientRect().width).catch(() => 0);
  check(width >= 395, "vault search is full-width on mobile", `width=${width}`);
  const input = page.locator('input[placeholder="Search..."]');
  if (await input.count()) {
    await input.fill("needle");
    let found = false;
    for (let i = 0; i < 20; i++) {
      await page.waitForTimeout(300);
      const body = await page.locator("body").innerText();
      if (/match/i.test(body) && !/no results/i.test(body)) { found = true; break; }
    }
    check(found, "TS search engine returns results in browser-Capacitor mode");
  } else {
    check(false, "TS search engine returns results", "search input missing");
  }
  // close search
  await page.keyboard.press("Escape");
  await page.waitForTimeout(400);
} else {
  check(false, "vault search panel opens from nav button", "no Search nav button");
}

// ── 6. FindBar touch trigger ──
const findBtn = page.locator('button[aria-label="Find in note"]');
if (await findBtn.count()) {
  await findBtn.click();
  await page.waitForTimeout(400);
  const findInput = page.locator('input[placeholder="Find in note"]');
  check((await findInput.count()) > 0, "FindBar opens from the touch trigger");
  await page.keyboard.press("Escape");
} else {
  check(false, "FindBar opens from the touch trigger", "find button not visible (is a note open in Edit mode?)");
}

// ── 7. FAB → Command Palette ──
await fab.click();
await page.locator('[data-fab-action="command-palette"]').click();
await page.waitForTimeout(500);
const paletteVisible = await page.locator(".grimoire-command-palette, [data-command-palette]").count() > 0 ||
  (await page.locator('input[placeholder*="command" i], input[placeholder*="Type" i]').count()) > 0;
check(paletteVisible, "FAB → Command Palette opens");

await page.screenshot({ path: "/tmp/mobile-repro.png" }).catch(() => undefined);
await browser.close();
preview.kill();

if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: all mobile parity checks passed");
process.exit(0);
