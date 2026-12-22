// Source, Vim and Reading modes, rich blocks, attachments and exports, with
// real input and exact checks of the files on disk.
//
//   npm run build:all
//   xvfb-run -a node e2e/modes.mjs
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { launch } from "./lib/harness.mjs";

const BASE = "one two three\n\nEND\n";
const RICH = [
  "# Rich", "- [ ] first\n- [x] second", "```js\nconst a = 1;\n```", "```mermaid\ngraph TD; Apple-->Pear\n```", "$$\nx^2\n$$",
  "> [!warning] Careful\n> callout body", "| a | b |\n| --- | --- |\n| x<br>y | 2 |", "H<sub>2</sub>O and ==marked== and [[other]]",
  "![[other]]", "foot[^1]", "- [ ] third", "[^1]: the note",
].join("\n\n") + "\n";
const files = { "other.md": "# Other\n\nother body\n", "rich.md": RICH, "lock.md": BASE, "undo.md": BASE, "paste.md": "start\n", "long.md": `# Long\n\n${Array.from({ length: 80 }, (_, i) => `para ${i}`).join("\n\n")}\n`, "vim.md": BASE, "hist.md": "v1\n" };
for (let i = 0; i < 12; i++) files[`s${i}.md`] = BASE;

const t = await launch("modes", files);
const { app, page, prose, pause, check, open, read, save, step, until, pick, mod } = t;
const kb = page.keyboard;
const cm = page.locator(".cm-content").first();
const reader = page.locator(".grimoire-reading-view").first();
const mode = async (m) => { await page.locator(`button:has-text("${m}")`).first().click(); await pause(500); };
const same = (got, want, label) => check(got === want, label, JSON.stringify(got));
const palette = async (label) => { await kb.press(`${mod}+p`); await kb.type(label, { delay: 5 }); await pause(100); await kb.press("Enter"); await pause(500); };
const cmWord = async (word) => {
  const at = await page.evaluate((w) => {
    const walker = document.createTreeWalker(document.querySelector(".cm-content"), NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent.indexOf(w);
      if (i < 0) continue;
      const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length);
      const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
    }
    return null;
  }, word);
  await page.mouse.dblclick(at.x, at.y);
  await pause(80);
  return at;
};

await step("source mode", async () => {
  const S = [
    ["Ctrl+B", () => kb.press(`${mod}+b`), "one **two** three\n\nEND\n"],
    ["Ctrl+I", () => kb.press(`${mod}+i`), "one *two* three\n\nEND\n"],
    ["Ctrl+K", () => kb.press(`${mod}+k`), "one [[two]] three\n\nEND\n"],
    ["Bold", ["Format", "Bold"], "one **two** three\n\nEND\n"],
    ["Highlight", ["Format", "Highlight"], "one ==two== three\n\nEND\n"],
    ["Heading 2", ["Paragraph", "Heading 2"], "## one two three\n\nEND\n"],
    ["Task list", ["Paragraph", "Task list"], "- [ ] one two three\n\nEND\n"],
    ["Footnote", ["Insert", "Footnote"], "one two[^1] three\n\nEND\n\n[^1]: "],
    ["Cut", ["Cut"], "one  three\n\nEND\n"],
  ];
  for (const [i, [name, act, want]] of S.entries()) {
    await open(`s${i}`, { editor: false });
    await mode("Source"); // notes open in the default view, which is Edit
    const at = await cmWord("two");
    if (Array.isArray(act)) { await page.mouse.click(at.x, at.y, { button: "right" }); await pick(...act); } else await act();
    same(await save(`s${i}.md`), want, `source: ${name}`);
  }
  await open("s9", { editor: false });
  await mode("Source");
  await cm.click();
  await kb.press(`${mod}+End`);
  await kb.type("raw \\* <b>x</b>", { delay: 8 });
  same(await save("s9.md"), `${BASE}raw \\* <b>x</b>`, "source: text is saved exactly as typed");
  await mode("Edit");
  await pause(300);
  check((await prose.innerText()).includes("raw * <b>x</b>"), "Edit mode shows what Source mode wrote");
});

await step("mode switch keeps edits", async () => {
  await open("undo");
  await t.selectWord("two");
  await kb.type("2");
  await mode("Source");
  check((await cm.innerText()).includes("one 2 three"), "an edit typed right before switching to Source is kept");
  await cmWord("three");
  await kb.type("3");
  await mode("Reading");
  check((await reader.innerText()).includes("one 2 3"), "and Reading shows both");
  await mode("Edit");
  same(await save("undo.md"), "one 2 3\n\nEND\n", "and both reach the disk");
});

await step("reading mode", async () => {
  await open("rich");
  await pause(1200);
  check((await prose.innerText()).includes("callout body"), "edit: callout body is visible");
  check(!(await prose.innerText()).includes("<br>"), "edit: <br> in a table is a line break");
  const labels = async (root) => until(async () => ((await root.locator("svg").allTextContents()).join(" ").includes("Apple")), 8000);
  check(await labels(prose.locator(".grimoire-codeblock-preview")), "edit: diagram boxes have their labels");
  await mode("Reading");
  check(await labels(reader), "reading: diagram boxes have their labels");
  const text = await reader.innerText();
  for (const s of ["const a = 1;", "callout body", "other body", "the note"]) check(text.includes(s), `reading: shows "${s}"`);
  check((await reader.locator("sub", { hasText: "2" }).count()) > 0, "reading: HTML renders");
  check((await reader.locator(".katex").count()) > 0, "reading: math renders");
  check((await reader.locator("mark").count()) > 0, "reading: highlight renders");
  await reader.locator('input[type="checkbox"]').nth(2).click();
  check(await until(() => read("rich.md") === RICH.replace("- [ ] third", "- [x] third")), "reading: ticking a box changes only that box", JSON.stringify(read("rich.md")));
  await kb.press(`${mod}+f`);
  await page.getByPlaceholder("Find in note").fill("callout");
  await pause(300);
  check(/1\s*(\/|of)\s*1/.test(await page.locator("body").innerText()), "reading: find counts matches");
  await kb.press("Escape");
  await mode("Edit");
});

await step("lock", async () => {
  await open("lock");
  await page.getByTitle("Lock note (read-only)").click();
  await pause(400);
  await reader.click();
  await kb.type("nope");
  await pause(500);
  same(await save("lock.md"), BASE, "a locked note can't be typed in");
  await page.getByTitle(/unlock/i).first().click();
  await pause(500);
  await prose.locator("p").first().click();
  await pause(80);
  await kb.press("End");
  await kb.type("!");
  same(await save("lock.md"), "one two three!\n\nEND\n", "and can after unlocking");
});

await step("scroll position", async () => {
  await open("long");
  await prose.hover();
  await page.mouse.wheel(0, 1500);
  await pause(400);
  const top = () => prose.evaluate((el) => { let p = el; while (p && p.scrollTop === 0) p = p.parentElement; return p?.scrollTop ?? 0; });
  const was = await top();
  await open("other");
  await open("long");
  await pause(400);
  check(was > 500 && Math.abs((await top()) - was) < 30, "a note reopens where it was scrolled to", `${was} -> ${await top()}`);
});

await step("vim", async () => {
  await open("vim");
  await palette("Enable Vim");
  await page.locator(".cm-content").first().click();
  await kb.type("gg0wcwTWO", { delay: 20 });
  await kb.press("Escape");
  await kb.type("Gonew", { delay: 20 });
  await kb.press("Escape");
  same(await save("vim.md"), "one TWO three\n\nEND\n\nnew", "vim: gg, cw, G, o work and save");
  await palette("Disable Vim");
  await prose.waitFor();
  check(true, "vim: turning it off brings Edit mode back");
});

await step("paste", async () => {
  await open("paste");
  await prose.locator("p").first().click();
  await pause(80);
  await kb.press("End");
  await kb.press("Enter");
  await app.evaluate(({ clipboard }) => clipboard.writeText("## Pasted\n\n- a\n- b\n\n```py\nx = 1\n  y\n```"));
  await kb.press(`${mod}+v`);
  await pause(300);
  same(await save("paste.md"), "start\n\n## Pasted\n\n- a\n- b\n\n```py\nx = 1\n  y\n```\n", "pasted Markdown becomes formatting");
  await page.locator(".grimoire-prose .codeblock-editable").first().click({ position: { x: 4, y: 8 } });
  await kb.press("Home");
  await app.evaluate(({ clipboard }) => clipboard.writeText("**raw**\n# x\n"));
  await kb.press(`${mod}+v`);
  await pause(200);
  check((await save("paste.md")).includes("```py\n**raw**\n# x\nx = 1\n  y\n```"), "pasting into a code block stays plain text", JSON.stringify(read("paste.md")));
  // Electron's clipboard follows the W3C API: items built from Blobs.
  await app.evaluate(async ({ clipboard, nativeImage, ClipboardItem }) => {
    const png = nativeImage.createFromBitmap(Buffer.alloc(16 * 16 * 4, 200), { width: 16, height: 16 }).toPNG();
    await clipboard.write([new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })]);
  });
  await kb.press(`${mod}+End`);
  await kb.press(`${mod}+v`);
  const m = await until(async () => (await save("paste.md")).match(/!\[\[([^\]]+\.png)[^\]]*\]\]|!\[[^\]]*\]\(([^)]+\.png)\)/));
  const img = m && (m[1] ?? m[2]);
  check(img && (t.exists(img) || t.exists(`attachments/${img}`)), "a pasted screenshot is saved as an attachment", JSON.stringify(read("paste.md")));
  check(await until(() => prose.locator("img").evaluateAll((els) => els.some((e) => e.naturalWidth > 0))), "and is shown in the note");
});

await step("exports", async () => {
  await open("other");
  for (const [label, ext, want] of [["Export Note as HTML", "html", "other body"], ["Export Note as Markdown", "md", "# Other"]]) {
    const out = path.join(t.root, `out.${ext}`);
    await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, out);
    await palette(label);
    check(await until(() => existsSync(out) && readFileSync(out, "utf8").includes(want)), label);
  }
  const pdf = path.join(t.root, "out.pdf");
  await app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath: f }); }, pdf);
  await palette("Export to PDF");
  await page.getByRole("button", { name: /^(Export|Save|Export PDF|Export to PDF)$/i }).last().click();
  check(await until(() => existsSync(pdf) && readFileSync(pdf).subarray(0, 4).toString() === "%PDF", 15000), "Export to PDF writes a PDF");
  await kb.press("Escape");
});

await t.finish();
