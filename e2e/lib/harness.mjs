/* eslint-disable no-console -- e2e harness output is intentional */
// Shared harness for end-to-end suites that drive the built app with real
// mouse and keyboard input. Each suite gets a throwaway HOME and vault.
import { _electron as electron } from "playwright";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

/** Launch the built app on a fresh vault holding `files` ({ "a.md": "…" }). */
export async function launch(name, files, { env = {} } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), `grimoire-${name}-`));
  const home = path.join(root, "home");
  const vault = path.join(root, "vault");
  mkdirSync(home, { recursive: true });
  mkdirSync(vault, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
    writeFileSync(path.join(vault, rel), text);
  }
  let failures = 0;
  const log = (...a) => console.log(`[${name}]`, ...a);
  const check = (ok, label, extra = "") => {
    if (ok) log(`OK   — ${label}`);
    else {
      failures++;
      log(`FAIL — ${label}${extra !== "" ? ` (${extra})` : ""}`);
    }
    return Boolean(ok);
  };

  const app = await electron.launch({
    // Chromium's sandbox refuses to start as root (containers, some CI images).
    args: isRoot ? ["--no-sandbox", "."] : ["."],
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home, // what os.homedir() reads on Windows
      XDG_CONFIG_HOME: path.join(home, ".config"),
      GRIMOIRE_VAULT: vault,
      GRIMOIRE_VAULT_NAME: name,
      NODE_ENV: "production",
      ...env,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const pageErrors = [];
  page.on("pageerror", (e) => {
    // Chromium's own PDF viewer throws one while it starts.
    if (/chrome-extension:\/\//.test(e.stack ?? "")) return;
    pageErrors.push(e.message); log("page error:", e.message); });
  await page.waitForLoadState("domcontentloaded");
  await page.locator(".grimoire-sidebar").first().waitFor({ state: "visible", timeout: 20000 });
  // Keys pressed before the vault is listed get lost on a slow machine.
  if (Object.keys(files).length > 0) {
    await page.locator(".grimoire-sidebar").getByText(/^[1-9]\d* notes?$/).first().waitFor({ timeout: 20000 });
    await page.waitForTimeout(300);
  }

  const mod = process.platform === "darwin" ? "Meta" : "Control";
  const prose = page.locator(".milkdown .grimoire-prose").first();

  const t = {
    app, page, prose, vault, root, home, log, check, pageErrors, mod,
    pause: (ms) => page.waitForTimeout(ms),
    exists: (rel) => existsSync(path.join(vault, rel)),
    read: (rel) => readFileSync(path.join(vault, rel), "utf8"),
    write: (rel, text) => {
      mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
      writeFileSync(path.join(vault, rel), text);
    },
    /** Click a note in the file tree and wait for the editor to show it. */
    async open(title, { editor = true } = {}) {
      await page.locator(".grimoire-sidebar").getByText(title, { exact: true }).first().click();
      if (editor) {
        // The editor is shared: until it holds this note, keys go to the last one.
        await page.waitForFunction((name) => [...document.querySelectorAll("[data-loaded-note]")]
          .some((el) => el.dataset.loadedNote.split("/").pop().replace(/\.[^.]+$/, "") === name), title, { timeout: 10000 });
        await prose.waitFor({ state: "visible", timeout: 10000 });
      }
      await page.waitForTimeout(500);
    },
    /** Click through an open context menu by label, e.g. pick("Insert", "Table"). */
    async pick(...labels) {
      for (const [i, label] of labels.entries()) {
        const item = page.locator(".ctx-menu").nth(i).locator('[role="menuitem"]').filter({
          has: page.getByText(label, { exact: true }),
        }).first();
        if (i < labels.length - 1) {
          await item.hover({ timeout: 5000 });
          await page.locator(".ctx-menu").nth(i + 1).waitFor({ state: "visible", timeout: 5000 });
        } else await item.click({ timeout: 5000 });
      }
      await page.waitForTimeout(200);
    },
    /** Double-click a word in the editor the way a user selects it. */
    async selectWord(word) {
      const box = await prose.evaluate((root, w) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(); n; n = walker.nextNode()) {
          const i = n.textContent.indexOf(w);
          if (i < 0) continue;
          const r = document.createRange();
          r.setStart(n, i); r.setEnd(n, i + w.length);
          const b = r.getBoundingClientRect();
          return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
        }
        return null;
      }, word);
      if (!box) throw new Error(`"${word}" is not in the editor`);
      await page.mouse.dblclick(box.x, box.y);
      await page.waitForTimeout(100);
      return box;
    },
    /** Ctrl+S, then the note as it is on disk. */
    async save(rel) {
      await page.keyboard.press(`${mod}+s`);
      await page.waitForTimeout(700);
      return t.read(rel);
    },
    /** Poll until `fn` is truthy; returns its last value. */
    async until(fn, ms = 5000) {
      const end = Date.now() + ms;
      let value = await fn();
      while (!value && Date.now() < end) {
        await page.waitForTimeout(100);
        value = await fn();
      }
      return value;
    },
    /** Run one user journey; an exception fails it without ending the suite. */
    async step(label, fn) {
      try { await fn(); } catch (e) {
        log(String(e?.stack ?? e)); // which line, and what was in the way
        check(false, `${label}: ran without an exception`, String(e?.message ?? e).split("\n")[0]);
        // E2E_SHOTS=<dir> keeps a picture of what was on screen.
        if (process.env.E2E_SHOTS) await page.screenshot({ path: path.join(process.env.E2E_SHOTS, `${label.replace(/\W+/g, "-")}.png`) }).catch(() => {});
        await page.keyboard.press("Escape").catch(() => {});
      }
    },
    async finish() {
      check(pageErrors.length === 0, "no uncaught errors in the page", pageErrors.join(" | "));
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
      try { rmSync(root, { recursive: true, force: true }); } catch { /* still in use */ }
      log(failures ? `RESULT: ${failures} FAILED` : "RESULT: all checks passed");
      process.exit(failures ? 1 : 0);
    },
  };
  return t;
}
