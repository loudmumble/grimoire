// Code blocks in Edit mode, driven only with the mouse and keyboard: create one,
// change its language every way a user can, and press Backspace/Delete at every
// edge. The code, its line breaks and its indentation must survive all of it.
//
//   npm run build:all
//   xvfb-run -a node e2e/code-blocks.mjs
import { launch } from "./lib/harness.mjs";

const CODE = "const a = 1;\nif (a) {\n  b();\n}";
const fence = (lang, code = CODE) => `\`\`\`${lang}\n${code}\n\`\`\``;
const NOTE = `# T\n\nBefore\n\n${fence("js")}\n\nAfter\n`;
const withLang = (lang) => NOTE.replace("```js", "```" + lang);

const t = await launch("code-blocks", {
  "typed.md": "# Typed\n\nstart\n",
  "rules.md": "x\n",
  "click.md": NOTE, "backspace.md": NOTE, "keys.md": NOTE, "menu.md": NOTE,
  "undo.md": NOTE, "ctrls.md": NOTE, "edges.md": NOTE, "modes.md": NOTE,
  "bare.md": NOTE.replace("```js", "```"),
  "first.md": `${fence("py", "x = 1\n  y = 2")}\n`,
  "list.md": `- item\n\n  ${fence("js", "a\n  b").replace(/\n/g, "\n  ")}\n- next\n`,
  "meta.md": "```js {1,3} title=\"x\"\na\n```\n\nend\n",
  "empty.md": "Before\n\n```js\n```\n\nAfter\n",
  "stacked.md": `${fence("js", "one")}\n\n${fence("py", "two")}\n\nend\n`,
  "switch.md": NOTE.replace("After", "Other"),
});
const { page, prose, pause, check, open, save, step, mod } = t;
const kb = page.keyboard;
const lang = page.locator(".grimoire-prose .grimoire-custom-codeblock-lang");
const code = page.locator(".grimoire-prose .codeblock-editable");
const langFocused = () => page.evaluate(() => document.activeElement?.classList.contains("grimoire-custom-codeblock-lang") ?? false);
const same = (got, want, label) => check(got === want, label, JSON.stringify(got));
/** Click into the code and go to its very first character. */
const toCodeStart = async (n = 0) => {
  await code.nth(n).click({ position: { x: 4, y: 8 } });
  await kb.press("Home");
};
const toEndOf = async (text) => {
  await prose.locator("p", { hasText: new RegExp(`^${text}$`) }).click();
  await kb.press("End");
};

await step("create by typing", async () => {
  await open("typed");
  await toEndOf("start");
  await kb.press("Enter");
  await kb.type("```", { delay: 20 });
  await kb.press("Enter");
  await kb.type("def f():", { delay: 10 });
  await kb.press("Enter");
  await kb.type("  return 1", { delay: 10 });
  same(await save("typed.md"), "# Typed\n\nstart\n\n```\ndef f():\n  return 1\n```\n", "typing ``` + Enter makes a code block");
  const color = await lang.evaluate((el) => getComputedStyle(el, "::placeholder").color);
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector(".grimoire-prose .codeblock-highlight-wrapper")).backgroundColor);
  check(color !== bg && (await lang.boundingBox()).width > 40, "an unlabelled block shows a visible language field");
  // The path from the bug report: the block exists, now set its language.
  await toCodeStart();
  await kb.press("Backspace");
  check(await langFocused(), "Backspace at the first character moves to the language field");
  await kb.type("python", { delay: 20 });
  await kb.press("Enter");
  check(!(await langFocused()), "Enter goes back to the code");
  await kb.type("# hi ", { delay: 10 });
  same(await save("typed.md"), "# Typed\n\nstart\n\n```python\n# hi def f():\n  return 1\n```\n", "the language is set and the code is intact");
  check((await code.locator(".hljs-keyword").count()) > 0, "the code is highlighted as the new language");
});

await step("fence shortcuts", async () => {
  await open("rules");
  await toEndOf("x");
  let want = "x\n";
  for (const l of ["c++", "C#", "python3", "objective-c", "js"]) {
    await kb.press(`${mod}+End`);
    if (l === "c++") await kb.press("Enter");
    await kb.type("```" + l, { delay: 10 });
    await kb.press("Enter");
    await kb.type("z", { delay: 10 });
    await kb.press("Enter");
    await kb.type("```", { delay: 20 });
    want += `\n\`\`\`${l}\nz\n\`\`\`\n`;
  }
  same(await save("rules.md"), want, "```c++, ```C#, ```python3 and ```objective-c all start a block");
});

await step("language by clicking", async () => {
  await open("click");
  await lang.click();
  await kb.press(`${mod}+a`);
  await kb.type("python", { delay: 20 });
  await prose.locator("p", { hasText: "After" }).click();
  same(await save("click.md"), withLang("python"), "click the label, type, click away");
  await page.locator(".grimoire-custom-codeblock-header span").first().click();
  check(await langFocused(), "clicking the ``` also opens the language field");
  await kb.press("End");
  for (let i = 0; i < 8; i++) await kb.press("Backspace");
  await kb.press("Enter");
  same(await save("click.md"), withLang(""), "the language can be cleared");
  await open("bare");
  await lang.click();
  await kb.type("rust");
  await kb.press("Enter");
  same(await save("bare.md"), withLang("rust"), "a language can be added to a block without one");
});

await step("language with Backspace", async () => {
  await open("backspace");
  await toCodeStart();
  for (let i = 0; i < 6; i++) await kb.press("Backspace", { delay: 20 });
  same(await save("backspace.md"), withLang(""), "holding Backspace clears the language and never touches the code");
  await kb.type("go");
  await kb.press("ArrowDown");
  same(await save("backspace.md"), withLang("go"), "then typing sets a new one");
});

await step("language keys", async () => {
  await open("keys");
  await lang.click();
  await kb.type("XX");
  await kb.press("Escape");
  await pause(300);
  same(await t.read("keys.md"), NOTE, "Escape cancels");
  check((await lang.inputValue()) === "js", "and restores the label");
  await kb.type("Q");
  same(await save("keys.md"), NOTE.replace("const", "Qconst"), "Escape leaves the caret in the code");
});

await step("Ctrl+S from the field", async () => {
  await open("ctrls");
  await lang.click();
  await kb.press(`${mod}+a`);
  await kb.type("ts");
  same(await save("ctrls.md"), withLang("ts"), "Ctrl+S while typing a language saves it");
});

await step("context menu", async () => {
  await open("menu");
  await code.click({ button: "right", position: { x: 40, y: 10 } });
  await page.getByText("Change code language", { exact: true }).click();
  await pause(150);
  check(await langFocused(), "right-click > Change code language opens the field");
  await kb.press(`${mod}+a`);
  await kb.type("sql");
  await kb.press("Enter");
  same(await save("menu.md"), withLang("sql"), "and sets the language");
});

await step("undo", async () => {
  await open("undo");
  await lang.click();
  await kb.press(`${mod}+a`);
  await kb.type("css");
  await kb.press("Enter");
  await kb.press(`${mod}+z`);
  await pause(200);
  check((await lang.inputValue()) === "js", "Ctrl+Z undoes a language change");
  same(await save("undo.md"), NOTE, "back to the original note");
});

await step("edges", async () => {
  await open("edges");
  await toEndOf("Before");
  await kb.press("Delete");
  await kb.type("1");
  same(await save("edges.md"), NOTE.replace("const", "1const"), "Delete above the block steps into the code");
  await prose.locator("p", { hasText: "After" }).click();
  await kb.press("Home");
  await kb.press("Backspace");
  await kb.type("2");
  same(await save("edges.md"), NOTE.replace("const", "1const").replace("\n}\n", "\n}2\n"), "Backspace below the block steps into the code");
  await kb.press("Delete");
  same(await save("edges.md"), NOTE.replace("const", "1const").replace("\n}\n", "\n}2\n"), "Delete at the end of the code pulls nothing in");
  await toEndOf("Before");
  await kb.press("Enter");
  await kb.press("Delete");
  same(await save("edges.md"), NOTE.replace("const", "1const").replace("\n}\n", "\n}2\n"), "an empty line above the block can be deleted");
  await code.click({ position: { x: 4, y: 8 } });
  await kb.press("Home");
  await kb.press("Shift+End");
  await kb.press("Backspace");
  same(await save("edges.md"), NOTE.replace("const a = 1;", "").replace("\n}\n", "\n}2\n"), "deleting a selected line keeps the block");
});

await step("first block in the note", async () => {
  await open("first");
  await toCodeStart();
  await kb.press("Backspace");
  check(await langFocused(), "Backspace works with nothing above the block");
  await kb.press("Backspace"); await kb.press("Backspace");
  await kb.type("rb");
  await kb.press("Enter");
  same(await save("first.md"), fence("rb", "x = 1\n  y = 2") + "\n", "first block keeps its code");
});

await step("block in a list", async () => {
  await open("list");
  await toCodeStart();
  await kb.press("Backspace");
  await kb.type("x");
  await kb.press("Enter");
  const out = await save("list.md");
  check(/^- item\n\n? {2}```jsx\n {2}a\n {4}b\n {2}```\n- next\n$/.test(out), "Backspace in a list item's code keeps the list and the code", JSON.stringify(out));
});

await step("fence options", async () => {
  await open("meta");
  await lang.click();
  await kb.press("End");
  await kb.type("x");
  await kb.press("Enter");
  same(await save("meta.md"), "```jsx {1,3} title=\"x\"\na\n```\n\nend\n", "text after the language is kept");
});

await step("empty block", async () => {
  await open("empty");
  await toCodeStart();
  await kb.press("Backspace");
  await kb.type("text");
  same(await save("empty.md"), "Before\n\ntext\n\nAfter\n", "Backspace in an empty block removes it");
});

await step("stacked blocks", async () => {
  await open("stacked");
  await toCodeStart(1);
  await kb.press("Backspace");
  await kb.press(`${mod}+a`);
  await kb.type("go");
  await kb.press("Enter");
  same(await save("stacked.md"), `${fence("js", "one")}\n\n${fence("go", "two")}\n\nend\n`, "only the right block changes");
  await code.nth(0).click();
  await kb.press("End");
  await kb.press("ArrowDown");
  await kb.type("mid");
  same(await save("stacked.md"), `${fence("js", "one")}\n\nmid\n\n${fence("go", "two")}\n\nend\n`, "a line can be typed between two blocks");
});

await step("switching away mid-edit", async () => {
  await open("modes");
  await lang.click();
  await kb.press(`${mod}+a`);
  await kb.type("lua");
  await open("switch");
  check((await lang.inputValue()) === "js", "the next note shows its own language");
  await open("modes");
  same(await save("modes.md"), withLang("lua"), "a language typed just before switching notes is kept");
  same(t.read("switch.md"), NOTE.replace("After", "Other"), "and never lands in the other note");
  await page.locator('button:has-text("Source")').first().click();
  await pause(500);
  check((await page.locator(".cm-content").first().innerText()).includes("```lua"), "Source mode shows it");
  await page.locator('button:has-text("Reading")').first().click();
  await pause(500);
  check((await page.locator(".grimoire-reading-view pre[data-language=lua]").count()) === 1, "Reading mode shows it");
});

await t.finish();
