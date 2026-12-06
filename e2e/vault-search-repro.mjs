/* eslint-disable no-console -- e2e harness output is intentional */
// Standalone E2E reproduction for the vault-search "stops populating after
// closing the window once" bug. Drives the real production Electron build via
// Playwright's _electron, opening/searching/closing the panel repeatedly.
//
//   npm run build:all        # produce dist/ + electron-dist/ + grimoire_rust.node
//   xvfb-run -a node e2e/vault-search-repro.mjs
//
// Exits non-zero if any cycle fails to show results.

import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const CYCLES = 4;            // open → search → close, repeated
const QUERY = "needle";
const N_NOTES = 220;         // realistic vault size (exercises index + content phase)

function makeVault() {
  const dir = mkdtempSync(path.join(tmpdir(), "grimoire-e2e-"));
  mkdirSync(path.join(dir, "sub"), { recursive: true });
  for (let i = 0; i < N_NOTES; i++) {
    const p = i % 2 === 0 ? path.join(dir, `note${i}.md`) : path.join(dir, "sub", `note${i}.md`);
    const filler = Array.from({ length: 40 }, (_, l) => `Filler line ${l} for note ${i}.`).join("\n");
    writeFileSync(p, `# Note ${i}\n\n${filler}\nThis note contains a ${QUERY} on line.\n${filler}\n`);
  }
  return dir;
}

const log = (...a) => console.log("[repro]", ...a);

async function openSearch(page) {
  // Default binding is Ctrl+Shift+F (store hotkeys → App command "search").
  await page.keyboard.press("Control+Shift+F");
}

async function closeSearch(page) {
  await page.keyboard.press("Escape");
}

async function run() {
  const vault = makeVault();
  log("vault:", vault);

  const app = await electron.launch({
    args: ["."],
    env: {
      ...process.env,
      GRIMOIRE_VAULT: vault,
      GRIMOIRE_VAULT_NAME: "E2E Test Vault",
      NODE_ENV: "production",
    },
  });

  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  // Let the vault load (notes populate the store) before searching.
  await page.waitForTimeout(2500);

  let failures = 0;

  for (let cycle = 1; cycle <= CYCLES; cycle++) {
    await openSearch(page);

    const input = page.locator('input[placeholder="Search..."]');
    try {
      await input.waitFor({ state: "visible", timeout: 4000 });
    } catch {
      log(`cycle ${cycle}: FAIL — search input never appeared (panel did not open / dismissed)`);
      failures++;
      continue;
    }

    // Rapid retype to exercise the in-flight/searchingRef race: type a prefix,
    // then immediately extend it while the first search may still be running.
    await input.fill("");
    await input.type("nee", { delay: 5 });
    await input.type("dle", { delay: 5 });

    // Wait for debounce (500ms) + search, then read the result count line.
    let matched = false;
    for (let poll = 0; poll < 30; poll++) {
      await page.waitForTimeout(200);
      // Panel may have dismissed itself — re-check it's still open.
      if (await input.count() === 0) break;
      const bodyText = await page.locator("body").innerText().catch(() => "");
      const m = bodyText.match(/(\d+)\+?\s+match/);
      if (m && Number(m[1]) > 0) { matched = true; break; }
      if (/No results/.test(bodyText) && poll > 8) break;
    }

    const stillOpen = (await input.count()) > 0;
    if (matched) {
      log(`cycle ${cycle}: OK — results populated`);
    } else {
      log(`cycle ${cycle}: FAIL — no results (panelStillOpen=${stillOpen})`);
      failures++;
    }

    // Click the first result (real usage: navigate to a hit) before closing.
    // This changes the active note and re-renders App heavily.
    if (matched) {
      const firstResult = page.locator("button[data-match]").first();
      if (await firstResult.count() > 0) {
        await firstResult.click().catch(() => undefined);
        await page.waitForTimeout(300);
      }
    }

    await closeSearch(page);
    await page.waitForTimeout(500);
  }

  await app.close();

  if (failures > 0) {
    log(`RESULT: ${failures}/${CYCLES} cycles FAILED`);
    process.exit(1);
  }
  log(`RESULT: all ${CYCLES} cycles passed`);
  process.exit(0);
}

run().catch((err) => { console.error("[repro] crashed:", err); process.exit(2); });
