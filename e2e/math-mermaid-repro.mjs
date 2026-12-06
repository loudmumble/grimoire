/* eslint-disable no-console -- e2e harness output is intentional */
// E2E verification for Edit-mode live math + mermaid (remark-math based):
//   1. $inline$ math renders as KaTeX (math_inline atom node)
//   2. single-line $$x$$ renders display-style and keeps its $$ form on disk
//   3. multi-line $$ block becomes a latex code block with KaTeX preview
//   4. mermaid fence renders an SVG preview below the code
//   5. round-trip purity: disk bytes identical after open/view + autosave
//      window (the old pipeline corrupted \, and _ inside math)
//   6. double-click edit updates the expression without corrupting source
//
//   npm run build
//   xvfb-run -a node e2e/math-mermaid-repro.mjs

import { _electron as electron } from "playwright";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[math-repro]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const NOTE = `# Math

Euler: $e^{i\\pi} + 1 = 0$ inline.

$$E = mc^2$$

$$
\\int_0^1 x^2 \\, dx = \\frac{1}{3}
$$

It costs $5 and $10 total.

\`\`\`mermaid
graph TD
  A[Start] --> B[End]
\`\`\`
`;

const vault = mkdtempSync(path.join(tmpdir(), "grimoire-math-"));
const notePath = path.join(vault, "math.md");
writeFileSync(notePath, NOTE);

const app = await electron.launch({
  args: ["."],
  env: { ...process.env, GRIMOIRE_VAULT: vault, GRIMOIRE_VAULT_NAME: "Math", NODE_ENV: "production" },
});
const page = await app.firstWindow();
await page.waitForLoadState("domcontentloaded");
await page.waitForTimeout(2500);

await page.getByText("math", { exact: true }).first().click();
await page.waitForTimeout(800);

// Force Edit mode — editorMode persists in Electron userData across runs.
const editBtn = page.locator('button:has-text("Edit")').first();
if (await editBtn.count()) await editBtn.click();
await page.waitForTimeout(1000);

const prose = page.locator(".grimoire-prose").first();
await prose.waitFor({ state: "visible", timeout: 8000 });
// Give lazy KaTeX/mermaid time to load and render.
await page.waitForTimeout(4000);

// 1. inline math rendered
const inlineKatex = await prose.locator(".grimoire-math-inline .katex").count();
check(inlineKatex > 0, "$inline$ renders as KaTeX", `widgets=${inlineKatex}`);

// 2. single-line $$x$$ display-style
const displayKatex = await prose.locator(".grimoire-math-display .katex").count();
check(displayKatex > 0, "single-line $$x$$ renders display-style", `widgets=${displayKatex}`);

// 3. multi-line block → latex code block with KaTeX preview
const blockPreview = await prose.locator(".grimoire-codeblock-preview .katex").count();
check(blockPreview > 0, "multi-line $$ block shows live KaTeX preview", `previews=${blockPreview}`);

// 4. mermaid preview
const mermaidSvg = await prose.locator(".grimoire-codeblock-preview svg").count();
check(mermaidSvg > 0, "mermaid fence renders SVG preview", `svgs=${mermaidSvg}`);

// 5. round-trip purity — wait past the autosave interval, then compare.
// EXACT byte identity: cleanContent collapses the trailing-plugin's extra
// final blank line, so opening a note must not change the file at all.
await page.waitForTimeout(2500);
const after = readFileSync(notePath, "utf8");
check(after === NOTE, "note on disk is byte-identical after open + autosave",
  after === NOTE ? "" : `\n--- expected\n${JSON.stringify(NOTE.slice(-30))}\n--- actual\n${JSON.stringify(after.slice(-30))}`);

// 6. double-click edit — drives the in-app AppDialog (Electron suppresses the
// native window.prompt, so the real path is the appPrompt modal).
const inlineWidget = prose.locator(".grimoire-math-inline").first();
await inlineWidget.dblclick();
// The in-app AppDialog prompt opens. Replace its value with real per-key typing
// (Playwright fill() on a React-controlled input doesn't update state reliably).
const dlgInput = page.locator(".app-dialog-input");
await dlgInput.waitFor({ state: "visible", timeout: 5000 });
await dlgInput.click();
await page.keyboard.press("Control+a");
await dlgInput.pressSequentially("a^2 + b^2 = c^2", { delay: 20 });
await dlgInput.press("Enter");
await page.waitForTimeout(1500);
await page.keyboard.press("Control+s"); // persist the edit
await page.waitForTimeout(2500);
const edited = readFileSync(notePath, "utf8");
check(edited.includes("$a^2 + b^2 = c^2$"), "double-click edit persists new expression",
  JSON.stringify(edited.split("\n")[2] ?? ""));
check(edited.includes("\\int_0^1 x^2 \\, dx"), "block math untouched by the edit (no escape corruption)");

await page.screenshot({ path: "/tmp/math-repro.png" }).catch(() => undefined);
await Promise.race([app.close(), new Promise((r) => setTimeout(r, 5000))]);

if (failures > 0) { log(`RESULT: ${failures} FAILED`); process.exit(1); }
log("RESULT: all math/mermaid checks passed");
process.exit(0);
