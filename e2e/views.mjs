// Boards, drawings, dashboard, capture and settings, with real input.
//
//   npm run build:all
//   xvfb-run -a node e2e/views.mjs
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launch } from "./lib/harness.mjs";

const t = await launch("views", {
  "Card.md": "---\nstatus: inbox\nowner: me\n---\n\nCard body text\n",
  "Plain.md": "Plain body [[Card]]\n",
  "Third.md": "Third body\n\n```js\nconst a = 1;\n```\n",
});
const { page, prose, pause, check, open, read, save, step, until, mod } = t;
const kb = page.keyboard;
const palette = async (label) => { await kb.press(`${mod}+p`); await kb.type(label, { delay: 5 }); await pause(100); await kb.press("Enter"); await pause(500); };
const showing = (text) => until(async () => (await prose.innerText().catch(() => "")).includes(text));
const css = (loc, prop) => loc.evaluate((el, p) => getComputedStyle(el)[p], prop);
const settings = page.locator(".settings-modal");
const section = async (name) => {
  if (!(await settings.isVisible())) await palette("Open Settings");
  await settings.locator(".settings-sidebar").getByText(name, { exact: true }).click();
  await pause(150);
};
const closeSettings = async () => { await settings.locator('[title="Close settings"]').click(); await settings.waitFor({ state: "hidden" }); };
/** The control sitting in the row of the setting called `label`. */
const control = (label, sel) => settings.locator(".settings-content").getByText(label, { exact: true }).locator(`xpath=ancestor::*[.//${sel}][1]//${sel}`).first();
const vaultFiles = (dir = "", ext = "") => { try { return readdirSync(path.join(t.vault, dir), { recursive: true }).map(String).filter((f) => f.endsWith(ext)); } catch { return []; } };

await step("kanban", async () => {
  await open("Card");
  await prose.locator("p").first().click();
  await kb.press("End");
  await kb.type(" unsaved");
  await palette("Open Kanban Board");
  const col = (n) => page.getByText(n, { exact: true }).locator("xpath=ancestor::div[2]");
  const card = page.locator('button[draggable="true"][title="Card"]');
  await card.waitFor();
  await card.dragTo(col("Done"));
  check(await until(() => /status: done/.test(read("Card.md"))), "dragging a card sets its status", JSON.stringify(read("Card.md")));
  check(read("Card.md").includes("owner: me") && read("Card.md").includes("Card body text unsaved"), "and keeps the rest, unsaved typing included", JSON.stringify(read("Card.md")));
  await page.locator('button[draggable="true"][title="Plain"]').click({ button: "right" });
  await t.pick("Move to", "Done");
  check(await until(() => /status: done[\s\S]*Plain body \[\[Card\]\]/.test(read("Plain.md"))), "right-click Move to works on a note without properties", JSON.stringify(read("Plain.md")));
  await page.locator('button[draggable="true"][title="Third"]').click();
  check(await showing("Third body"), "clicking a card opens the note");
});

await step("graph", async () => {
  await palette("Open Graph View");
  const canvas = page.locator("canvas").last();
  await canvas.waitFor();
  await pause(2500);
  const b = await canvas.boundingBox();
  let hit = null;
  outer: for (let y = b.y + 20; y < b.y + b.height - 20; y += 9) {
    for (let x = b.x + 20; x < b.x + b.width - 20; x += 9) {
      await page.mouse.move(x, y);
      if ((await canvas.evaluate((c) => c.style.cursor)) === "pointer") { hit = { x, y }; break outer; }
    }
  }
  check(hit, "notes are drawn in the graph");
  if (hit) await page.mouse.click(hit.x, hit.y);
  check(await until(async () => !(await page.locator('[title="Zoom in"]').isVisible())), "clicking a note opens it and closes the graph");
});

await step("home dashboard", async () => {
  await page.locator('[title="Home dashboard"]').click();
  await page.getByText("Open Tasks", { exact: true }).waitFor();
  await page.locator('button[title="Third"]').last().click();
  check(await showing("Third body"), "a recent note opens from the dashboard");
  await page.locator('[title="Home dashboard"]').click();
  await prose.waitFor({ state: "hidden" });
  await palette("Open Random Note");
  check(await until(() => prose.isVisible()), "random note opens a note");
});

await step("quick capture", async () => {
  await kb.press(`${mod}+Shift+g`);
  await page.getByPlaceholder(/Capture a quick note/).waitFor();
  await kb.type("remember this");
  await kb.press(`${mod}+Enter`);
  check(await until(() => vaultFiles("daily", ".md").some((f) => read(`daily/${f}`).includes("remember this"))), "quick capture lands in the daily note");
  await kb.press(`${mod}+Shift+g`);
  await page.getByPlaceholder(/Capture a quick note/).waitFor();
  await kb.type("inbox idea");
  await page.locator("select").filter({ hasText: "Create Inbox Note" }).selectOption("inbox");
  await page.getByRole("button", { name: "Capture", exact: true }).click();
  check(await until(() => vaultFiles("Inbox", ".md").some((f) => read(`Inbox/${f}`).includes("inbox idea"))), "quick capture can create an inbox note");
});

await step("split preview and sidebar", async () => {
  await open("Third");
  await kb.press(`${mod}+e`);
  await pause(600);
  check((await page.getByText("Third body").count()) >= 2, "Ctrl+E shows the preview beside the editor");
  await prose.locator("p").first().click();
  await kb.press("End");
  await kb.type(" live");
  check(await until(async () => (await page.getByText("Third body live").count()) >= 2), "the preview follows typing");
  await kb.press(`${mod}+e`);
  await kb.press(`${mod}+\\`);
  check(await until(async () => !(await page.locator(".grimoire-sidebar").first().isVisible()) || (await page.locator(".grimoire-sidebar").first().boundingBox()).width < 60), "Ctrl+\\ hides the sidebar");
  await kb.press(`${mod}+\\`);
  check(await until(async () => (await page.locator(".grimoire-sidebar").first().boundingBox())?.width > 100), "and brings it back");
});

await step("privacy glasses", async () => {
  await palette("Enable Privacy Glasses");
  await page.mouse.move(5, 5);
  await pause(400);
  check(await prose.evaluate((el) => {
    for (const n of [...el.querySelectorAll("p, li, pre"), ...(function* up(e) { while (e) { yield e; e = e.parentElement; } })(el)]) if (/blur/.test(getComputedStyle(n).filter)) return true;
    return false;
  }), "privacy glasses blur the note");
  await palette("Disable Privacy Glasses");
});

await step("settings", async () => {
  await open("Third");
  const bg = await css(page.locator("body"), "backgroundColor");
  await page.locator('[title="Light mode"]').click();
  check(await until(async () => (await css(page.locator("body"), "backgroundColor")) !== bg), "light mode changes the colours");
  await page.locator('[title="Dark mode"]').click();
  await section("Appearance");
  await settings.getByText("Nord", { exact: true }).click();
  check(await until(async () => (await css(page.locator("body"), "backgroundColor")) === "rgb(46, 52, 64)"), "choosing a theme applies it", await css(page.locator("body"), "backgroundColor"));
  await section("Editor");
  const size = control("Font size", "input");
  await size.fill("20");
  await closeSettings();
  check(await until(async () => (await css(prose, "fontSize")) === "20px"), "the editor font size applies", await css(prose, "fontSize"));
  await section("Hotkeys");
  await settings.getByText("New note", { exact: true }).first().click();
  await kb.press("Control+Alt+n");
  await pause(200);
  await kb.press("Enter");
  await closeSettings();
  const before = vaultFiles("", ".md").length;
  await kb.press("Control+Alt+n");
  check(await until(() => vaultFiles("", ".md").length > before), "a rebound hotkey works");
});

await step("settings survive a restart", async () => {
  await page.reload();
  await page.locator(".grimoire-sidebar").first().waitFor({ timeout: 15000 });
  await open("Third");
  check((await css(page.locator("body"), "backgroundColor")) === "rgb(46, 52, 64)", "the theme is kept");
  check((await css(prose, "fontSize")) === "20px", "the font size is kept");
});

await step("canvas", async () => {
  await palette("New Spatial Canvas");
  await page.locator('[title="Add Text Card"]').waitFor();
  await page.locator('[title="Add Text Card"]').click();
  const area = page.locator("textarea").last();
  await area.click();
  await area.fill("card on canvas");
  await page.locator('[title="Add Vault Note Card"]').click();
  await page.getByPlaceholder("Filter notes…").fill("Third");
  await page.locator('button[title="Third.md"]').click();
  await kb.press(`${mod}+s`);
  check(await until(() => vaultFiles("", ".canvas").some((f) => { const s = read(f); return s.includes("card on canvas") && s.includes("Third.md"); })), "canvas cards are saved");
});

await step("html visual", async () => {
  await palette("New HTML Visual");
  await page.locator('[title="HTML source only"]').click();
  await page.getByLabel("HTML source editor").fill("<h1>made here</h1>");
  await kb.press(`${mod}+s`);
  check(await until(() => vaultFiles("", ".html").some((f) => read(f).includes("made here"))), "the HTML source is saved");
  await page.locator('[title="Preview only"]').click();
  check(await until(async () => (await Promise.all(page.frames().map((f) => f.locator("body").innerText({ timeout: 500 }).catch(() => "")))).some((s) => s.includes("made here"))), "and the preview shows it");
});

await step("drop a file into a note", async () => {
  await open("Third");
  // A real file on disk, so the app sees a path as it would from a file manager.
  const file = path.join(t.root, "my picture (1).png");
  writeFileSync(file, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  await page.evaluate(() => { const i = document.createElement("input"); i.type = "file"; i.id = "e2e-drop"; document.body.append(i); });
  await page.locator("#e2e-drop").setInputFiles(file);
  const data = await page.evaluateHandle(() => { const d = new DataTransfer(); d.items.add(document.querySelector("#e2e-drop").files[0]); return d; });
  const b = await prose.locator("p").first().boundingBox();
  const at = { clientX: b.x + 5, clientY: b.y + 5, dataTransfer: data };
  for (const type of ["dragenter", "dragover", "drop"]) await prose.locator("p").first().dispatchEvent(type, at);
  check(await until(async () => (await save("Third.md")).includes("](<attachments/my picture (1).png>)")), "a dropped picture is linked in the note", JSON.stringify(read("Third.md")));
  check(vaultFiles("attachments", ".png").length > 0, "and stored in the attachments folder");
  check(await until(() => prose.locator("img").evaluateAll((els) => els.some((e) => e.naturalWidth > 0))), "and shown");
  await page.locator('button:has-text("Reading")').first().click();
  check(await until(() => page.locator(".grimoire-reading-view img").evaluateAll((els) => els.some((e) => e.naturalWidth > 0))), "in Reading mode too");
});

await t.finish();
