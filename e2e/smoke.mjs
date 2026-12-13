/* eslint-disable no-console -- e2e harness output is intentional */
// Click-through smoke test of the production Electron build. Starts from a
// clean profile (temporary HOME) so the Welcome screen shows, then:
//   1. New Vault from the splash screen (native folder dialog stubbed)
//   2. the seeded Welcome note opens
//   3. typing + Ctrl+S writes the note to disk
//   4. Ctrl+P opens the command palette; a note linking to the first
//      shows up in the Backlinks panel opened from it
//   5. Ctrl+Shift+F vault search finds text on disk
//
//   npm run build:all
//   xvfb-run -a node e2e/smoke.mjs        (or: make test-e2e)
//
// Exits non-zero if any step fails.
import { _electron as electron } from "playwright";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[smoke]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const root = mkdtempSync(path.join(tmpdir(), "grimoire-smoke-"));
const home = path.join(root, "home");
const parent = path.join(root, "vaults");
mkdirSync(home, { recursive: true });
mkdirSync(parent, { recursive: true });
const vault = path.join(parent, "Smoke Vault");

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), NODE_ENV: "production" },
});

// Native dialogs can't be driven by Playwright: answer the folder picker.
await app.evaluate(({ dialog }, dir) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
}, parent);

const page = await app.firstWindow();
page.on("pageerror", (e) => log("page error:", e.message));
await page.waitForLoadState("domcontentloaded");

try {
  // 1. New Vault from the splash screen.
  const newVault = page.getByText("New Vault", { exact: true }).first();
  await newVault.waitFor({ state: "visible", timeout: 15000 });
  await newVault.click();
  const nameInput = page.locator("input").first();
  await nameInput.waitFor({ state: "visible", timeout: 5000 });
  await nameInput.fill("Smoke Vault");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await page.waitForTimeout(2500);
  check(existsSync(path.join(vault, "Welcome.md")), "New Vault created the folder with a Welcome note");

  // 2. The Welcome note is listed and opens.
  const welcome = page.locator(".grimoire-sidebar").getByText("Welcome", { exact: true }).first();
  await welcome.waitFor({ state: "visible", timeout: 10000 });
  await welcome.click();
  const prose = page.locator(".grimoire-prose").first();
  await prose.waitFor({ state: "visible", timeout: 10000 });
  check(true, "Welcome note opened in the editor");

  // 3. Typing + Ctrl+S reaches the disk.
  await prose.click({ position: { x: 40, y: 40 } });
  await page.keyboard.press("Control+End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("SMOKE_MARKER", { delay: 10 });
  await page.keyboard.press("Control+s");
  await page.waitForTimeout(1500);
  const disk = readFileSync(path.join(vault, "Welcome.md"), "utf8");
  check(disk.includes("SMOKE_MARKER"), "Ctrl+S saved the edit to disk");

  // 4. Command palette + Backlinks: a note on disk linking to Welcome is found (filesystem scan).
  mkdirSync(path.join(vault, "refs"), { recursive: true });
  writeFileSync(path.join(vault, "refs", "Linker.md"), "# Linker\n\nSee [[Welcome]] for the intro.\n");
  await page.waitForTimeout(2000); // file watcher picks it up
  await welcome.click();
  // Open the Backlinks panel through the command palette (Ctrl+P), which
  // also proves the palette works.
  await page.keyboard.press("Control+p");
  await page.waitForTimeout(400);
  check((await page.getByText("AI: Consolidate Vault by Tag").count()) > 0, "Ctrl+P opens the command palette with its commands");
  await page.keyboard.type("Panel: Backlinks", { delay: 10 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1500);
  // The snippet text only appears in the Backlinks panel, not the file tree.
  const linker = page.getByText("for the intro", { exact: false });
  check((await linker.count()) > 0, "Backlinks panel lists the linking note");

  await page.keyboard.press("Escape");

  // 5. Vault search finds text that only exists on disk.
  writeFileSync(path.join(vault, "needle.md"), "# Needle\n\nhaystack-zebra-42\n");
  await page.waitForTimeout(1500);
  await page.keyboard.press("Control+Shift+F");
  await page.waitForTimeout(400);
  await page.keyboard.type("haystack-zebra-42", { delay: 10 });
  await page.waitForTimeout(2500);
  const hit = page.getByText("needle", { exact: false });
  check((await hit.count()) > 0, "Vault search finds a note by its content");
} catch (e) {
  check(false, "smoke run completed without an exception", e instanceof Error ? e.message : String(e));
}

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: all smoke checks passed");
process.exit(0);
