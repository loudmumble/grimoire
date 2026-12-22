// Drawings, pictures, sound, PDFs and links to files, plus the settings that
// change how notes are saved and shown.
//
//   npm run build:all
//   xvfb-run -a node e2e/attachments.mjs
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launch } from "./lib/harness.mjs";

const t = await launch("attachments", { "Host.md": "host text\n", "Third.md": "Third body\n", ".hidden/Secret.md": "x\n" });
const { page, prose, pause, check, open, read, save, step, until, mod } = t;
const kb = page.keyboard;
const tree = page.locator(".grimoire-sidebar");
const palette = async (label) => { await kb.press(`${mod}+p`); await kb.type(label, { delay: 5 }); await pause(100); await kb.press("Enter"); await pause(500); };
const settings = page.locator(".settings-modal");
const section = async (name) => {
  if (!(await settings.isVisible())) await palette("Open Settings");
  await settings.locator(".settings-sidebar").getByText(name, { exact: true }).click();
  await pause(150);
};
const closeSettings = async () => { await settings.locator('[title="Close settings"]').click(); await settings.waitFor({ state: "hidden" }); };
/** The control sitting in the row of the setting called `label`. */
const control = (label, sel = "button") => settings.locator(".settings-content").getByText(label, { exact: true }).first().locator(`xpath=ancestor::*[.//${sel}][1]//${sel}`).first();
const drawings = () => readdirSync(t.vault, { recursive: true }).map(String).filter((f) => f.endsWith(".excalidraw"));

await step("drawing", async () => {
  await open("Host");
  await prose.locator("p").first().click();
  await kb.press("End");
  await page.locator('[title="Excalidraw: New drawing"]').first().click();
  const canvas = page.locator("canvas.interactive").first();
  await canvas.waitFor({ timeout: 15000 });
  await pause(500);
  const b = await canvas.boundingBox();
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
  await kb.press("r");
  await page.mouse.move(b.x + 250, b.y + 250);
  await page.mouse.down();
  await page.mouse.move(b.x + 420, b.y + 360, { steps: 6 });
  await page.mouse.up();
  check(await until(() => drawings().some((f) => read(f).includes('"rectangle"'))), "a drawn shape is saved to the drawing");
  check(/!\[\[.*drawing.*\]\]/.test(read("Host.md")) && read("Host.md").includes("host text"), "the drawing is embedded in the note", JSON.stringify(read("Host.md")));
  await open("Host");
  await prose.locator(".grimoire-excalidraw-card").first().click();
  check(await until(() => canvas.isVisible()), "clicking the embed opens the drawing again");
  await open("Host");
  await page.locator('button:has-text("Reading")').first().click();
  check(await until(() => page.locator(".grimoire-reading-view .grimoire-excalidraw-embed canvas, .grimoire-reading-view .grimoire-excalidraw-embed svg").first().isVisible(), 10000), "Reading mode shows the drawing");
  await page.locator('button:has-text("Edit")').first().click();
});

await step("files inside notes", async () => {
  const wav = Buffer.alloc(44 + 8000);
  wav.write("RIFF", 0); wav.writeUInt32LE(36 + 8000, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(8000, 24); wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32); wav.writeUInt16LE(8, 34); wav.write("data", 36); wav.writeUInt32LE(8000, 40);
  writeFileSync(path.join(t.vault, "sound.wav"), wav);
  mkdirSync(path.join(t.vault, "attachments"), { recursive: true });
  writeFileSync(path.join(t.vault, "attachments/my picture (1).png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  writeFileSync(path.join(t.vault, "doc one.zip"), "zip");
  t.write("sub/Deep.md", "deep body\n");
  t.write("Media.md", "![x](attachments/my%20picture%20%281%29.png)\n\n![[sound.wav]]\n\n[the zip](<doc one.zip>)\n\n[the note](sub/Deep.md)\n");
  // Record what would be handed to the desktop instead of launching it.
  await t.app.evaluate(({ shell }) => { globalThis.opened = []; shell.openPath = async (p) => { globalThis.opened.push(p); return ""; }; });
  const opened = () => t.app.evaluate(() => globalThis.opened.splice(0));
  await until(() => page.locator(".grimoire-sidebar").getByText("Media", { exact: true }).first().isVisible());
  for (const [name, button, root] of [["Edit", "Edit", ".milkdown .grimoire-prose"], ["Reading", "Reading", ".grimoire-reading-view"]]) {
    await open("Media", { editor: false });
    await page.locator(`button:has-text("${button}")`).first().click();
    const view = page.locator(root).first();
    await view.waitFor();
    check(await until(() => view.locator("img").evaluateAll((els) => els.some((e) => e.naturalWidth > 0))), `${name}: a %20 picture path is shown`);
    check(await until(() => view.locator("audio").evaluateAll((els) => els.some((e) => e.duration > 0))), `${name}: an audio embed plays`);
    await view.getByText("the zip").click();
    check(await until(async () => (await opened()).some((p) => p.endsWith("doc one.zip"))), `${name}: a file link opens in the default app`);
    await view.getByText("the note").click();
    check(await until(() => page.getByText("deep body").first().isVisible()), `${name}: a .md link opens the note`);
  }
  await t.app.evaluate(({ shell }) => { shell.openPath = async () => "no application found"; });
  await tree.getByText("doc one.zip", { exact: true }).first().click();
  const alert = page.getByText(/Couldn't open "doc one\.zip"/);
  check(await until(() => alert.isVisible()), "a file that no app opens says so");
  await kb.press("Enter");
  await until(async () => !(await alert.isVisible()));
});

await step("PDF", async () => {
  const pdf = await t.app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.printToPDF({})).toString("base64"));
  writeFileSync(path.join(t.vault, "paper.pdf"), Buffer.from(pdf, "base64"));
  t.write("Cites.md", "![[paper.pdf]]\n\n[the paper](paper.pdf)\n");
  await until(() => tree.getByText("Cites", { exact: true }).first().isVisible());
  // Chromium's viewer only starts when the frame is allowed to show the PDF.
  const viewers = () => page.frames().filter((f) => f.url().startsWith("chrome-extension://") || f.url().includes("paper.pdf")).length;
  await open("Cites", { editor: false });
  await page.locator('button:has-text("Reading")').first().click();
  const frame = page.locator(".grimoire-reading-view iframe").first();
  await frame.waitFor();
  check((await frame.getAttribute("src"))?.includes("paper.pdf") && (await frame.getAttribute("sandbox")) === null && (await until(viewers)), "a PDF embed is shown in Reading mode");
  await page.locator(".grimoire-reading-view").getByText("the paper").click();
  check(await until(() => page.getByText("Annotate Page").isVisible()), "a link to a PDF opens the PDF viewer");
  await page.getByText("Annotate Page").click();
  check(await until(() => t.exists("Annotations/paper.md")), "Annotate Page creates the annotation note");
  await open("Third", { editor: false });
  await page.locator('button:has-text("Edit")').first().click();
  await open("paper.pdf", { editor: false });
  check(await until(() => page.getByText("Annotate Page").isVisible()), "a PDF opens from the sidebar");
});

await step("autosave setting", async () => {
  await section("General");
  await control("Auto-save").click();
  await closeSettings();
  await open("Third");
  await prose.locator("p").first().click();
  await kb.press("End");
  await kb.type(" manual");
  await pause(2500);
  check(read("Third.md") === "Third body\n", "with autosave off nothing is written until Ctrl+S", JSON.stringify(read("Third.md")));
  check((await save("Third.md")) === "Third body manual\n", "and Ctrl+S writes it", JSON.stringify(read("Third.md")));
  await section("General");
  await control("Auto-save").click();
  await closeSettings();
});

await step("display settings", async () => {
  const width = async () => (await prose.locator("p").first().boundingBox()).width;
  await palette("Hide Sidebar");
  const before = await width();
  await section("Editor");
  await control("Readable line length").click();
  await closeSettings();
  check(await until(async () => Math.abs((await width()) - before) > 20), "readable line length changes the text width", `${before} ${await width()}`);
  await palette("Show Sidebar");
  await section("Files & Links");
  await control("Show hidden folders").click();
  await closeSettings();
  check(await until(() => tree.getByText(".hidden", { exact: true }).isVisible()), "hidden folders can be shown");
  await section("Core Plugins");
  await control("Excalidraw").click();
  await closeSettings();
  check(await until(async () => (await page.locator('[title="Excalidraw: New drawing"]').count()) === 0), "a core plugin can be turned off");
  await section("Core Plugins");
  await control("Excalidraw").click();
  await closeSettings();
  check(await until(() => page.locator('[title="Excalidraw: New drawing"]').first().isVisible()), "and on again");
});

await t.finish();
