/* eslint-disable no-console -- probe */
// Definitive probe: does a guaranteed multi-block selection + backtick create a
// fenced code block? Uses Control+A (whole doc — unambiguously multi-block) to
// remove the synthetic-selection-timing variable from the original e2e test.
import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-probe-"));
writeFileSync(path.join(vault, "p.md"), "# P\n\nstart\n");

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "P", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

await page.getByText("p", { exact: true }).first().click();
await page.waitForTimeout(800);
const editBtn = page.locator('button:has-text("Edit")').first();
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(1000);

const prose = page.locator(".grimoire-prose").first();
await prose.waitFor({ state: "visible", timeout: 8000 });
await prose.click();
await page.keyboard.press("Control+End");
await page.keyboard.press("Enter");
await page.keyboard.type("line one", { delay: 15 });
await page.keyboard.press("Enter");
await page.keyboard.type("line two", { delay: 15 });
await page.waitForTimeout(300);

// Unambiguous multi-block selection.
await page.keyboard.press("Control+a");
await page.waitForTimeout(400);
await page.keyboard.type("`");
await page.waitForTimeout(600);

const fenceCount = await prose.locator(".grimoire-custom-codeblock").count();
const editable = await prose.locator(".codeblock-editable").count();
console.log(`[probe] RESULT fences=${fenceCount} editableLayers=${editable}`);

await app.close();
process.exit(0);
