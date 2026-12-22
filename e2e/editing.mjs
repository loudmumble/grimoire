// Everyday editing in Edit mode with real keyboard and mouse input. Every case
// starts from its own note and compares the exact Markdown that reaches disk.
//
//   npm run build:all
//   xvfb-run -a node e2e/editing.mjs
import { launch } from "./lib/harness.mjs";

const P = "one two three\n\nEND\n";
const TABLE = "| a | b |\n| --- | --- |\n| 1 | 2 |\n\nEND\n";

// name → [start text, actions, expected text (string, RegExp or predicate)]
const cases = {};
const add = (name, start, run, want) => { cases[name] = { start, run, want }; };

const typed = (name, keys, want) => add(name, "", async ({ kb }) => {
  for (const k of keys) {
    if (k.startsWith("<")) await kb.press(k.slice(1, -1));
    else await kb.type(k, { delay: 8 });
  }
}, want);

// ── Typing Markdown ──
typed("type heading", ["## Head", "<Enter>", "body"], "## Head\n\nbody\n");
typed("type bold italic code strike", ["a **b** *i* `c` ~~s~~ z"], "a **b** *i* `c` ~~s~~ z\n");
typed("type bullets", ["- a", "<Enter>", "b", "<Enter>", "<Tab>", "c", "<Enter>", "<Enter>", "<Enter>", "out"], "- a\n- b\n  - c\n\nout\n");
typed("type numbers", ["1. a", "<Enter>", "b"], "1. a\n2. b\n");
typed("type tasks", ["- [ ] a", "<Enter>", "b"], "- [ ] a\n- [ ] b\n");
typed("type task without dash", ["[ ] a"], (s) => s === "- [ ] a\n" || s === "[ ] a\n");
typed("type quote", ["> q", "<Enter>", "r"], "> q\n>\n> r\n");
typed("type rule", ["a", "<Enter>", "--- ", "b"], "a\n\n---\n\nb\n");
typed("type rule with Enter", ["a", "<Enter>", "---", "<Enter>", "b"], "a\n\n---\n\nb\n");
typed("type tag", ["#tag and #a/b_c"], "#tag and #a/b_c\n");
typed("type wikilink", ["see [[Other Note]] ok"], "see [[Other Note]] ok\n");
typed("type web link", ["see [x](https://e.com/a_b) ok"], "see [x](https://e.com/a_b) ok\n");
typed("type url", ["see https://e.com/a_b?x=1&y=2 ok"], "see https://e.com/a_b?x=1&y=2 ok\n");
typed("type math", ["a $x_1^2$ b, costs $5 and $6"], "a $x_1^2$ b, costs $5 and $6\n");
typed("type math block", ["$$ ", "\\frac{a_1}{b}"], "$$\n\\frac{a_1}{b}\n$$\n");
typed("type highlight", ["a ==hi== b"], "a ==hi== b\n");
typed("type table", ["|2x2| "], (s) => /^\| +\| +\|\n\| :?-+ \| :?-+ \|\n\| +\| +\|\n/.test(s));
typed("type punctuation", ["5 * 3 * 2, a_b_c, (x) [y] {z} <3 a<b & c>d ~5 50% \"q\" 'r' C:\\dir"], "5 * 3 * 2, a_b_c, (x) [y] {z} <3 a<b & c>d ~5 50% \"q\" 'r' C:\\dir\n");
typed("type soft break", ["a", "<Shift+Enter>", "b"], (s) => /^a(\\| {2})?\nb\n$/.test(s));
typed("blank lines", ["a", "<Enter>", "<Enter>", "<Enter>", "b"], "a\n\n\n\nb\n");
typed("backspace undoes list", ["- a", "<Enter>", "<Backspace>", "b"], (s) => s === "- a\n\nb\n");
typed("callout", ["> [!tip] T", "<Enter>", "body"], /^> \[!tip\] T\n>?\n?> body\n$/);

// ── Shortcuts on a selection ──
const sel = (name, act, want, start = P) => add(name, start, async (c) => { await c.t.selectWord("two"); await act(c); }, want);
const two = (s) => `one ${s} three\n\nEND\n`;
sel("Ctrl+B", ({ kb, mod }) => kb.press(`${mod}+b`), two("**two**"));
sel("Ctrl+I", ({ kb, mod }) => kb.press(`${mod}+i`), two("*two*"));
sel("Ctrl+K", ({ kb, mod }) => kb.press(`${mod}+k`), two("[[two]]"));
sel("* on selection", ({ kb }) => kb.type("*"), two("*two*"));
sel("** on selection", ({ kb }) => kb.type("**"), two("**two**"));
sel("~ on selection", ({ kb }) => kb.type("~"), two("~~two~~"));
sel("backtick on selection", ({ kb }) => kb.type("`"), two("`two`"));
sel("== on selection", ({ kb }) => kb.type("=="), two("==two=="));
sel("replace selection", ({ kb }) => kb.type("2"), two("2"));
sel("cut and paste", async ({ kb, mod }) => { await kb.press(`${mod}+x`); await kb.press("End"); await kb.press(`${mod}+v`); }, "one  threetwo\n\nEND\n");
sel("undo redo", async ({ kb, mod }) => { await kb.press(`${mod}+b`); await kb.press(`${mod}+z`); await kb.press(`${mod}+Shift+z`); }, two("**two**"));
sel("undo after redo", async ({ kb, mod }) => { await kb.press(`${mod}+b`); await kb.press(`${mod}+z`); await kb.press(`${mod}+Shift+z`); await kb.press(`${mod}+z`); }, P);

// ── Context menu on a selection ──
const menu = (name, path, want, start = P, after = async () => {}) => add(`menu ${name}`, start, async (c) => {
  const at = await c.t.selectWord("two");
  await c.page.mouse.click(at.x, at.y, { button: "right" });
  await c.t.pick(...path);
  await after(c);
}, want);
menu("Bold", ["Format", "Bold"], two("**two**"));
menu("Italic", ["Format", "Italic"], two("*two*"));
menu("Strikethrough", ["Format", "Strikethrough"], two("~~two~~"));
menu("Highlight", ["Format", "Highlight"], two("==two=="));
menu("Code", ["Format", "Code"], two("`two`"));
menu("Math", ["Format", "Math"], two("$two$"));
menu("Comment", ["Format", "Comment"], two("%%two%%"));
menu("Clear formatting", ["Format", "Clear formatting"], two("two"), "one **two** three\n\nEND\n");
menu("Add link", ["Add link"], two("[[two]]"));
menu("Add external link", ["Add external link"], two("[two](https://)"));
menu("Add embed", ["Add embed"], two("![[two]]"));
menu("Bullet list", ["Paragraph", "Bullet list"], "- one two three\n\nEND\n");
menu("Numbered list", ["Paragraph", "Numbered list"], "1. one two three\n\nEND\n");
menu("Task list", ["Paragraph", "Task list"], "- [ ] one two three\n\nEND\n");
menu("Heading 1", ["Paragraph", "Heading 1"], "# one two three\n\nEND\n");
menu("Heading 3 from bullet", ["Paragraph", "Heading 3"], "### one two three\n\nEND\n", "- one two three\n\nEND\n");
menu("Body", ["Paragraph", "Body"], P, "## one two three\n\nEND\n");
menu("Quote", ["Paragraph", "Quote"], "> one two three\n\nEND\n");
menu("Unquote", ["Paragraph", "Quote"], P, "> one two three\n\nEND\n");
menu("Table", ["Insert", "Table"], /^one two three\n\n\| Column 1 \| Column 2 \|\n\| --- \| --- \|\n\| +\| +\|\n\nEND\n$/);
menu("Code block", ["Insert", "Code block"], "one two three\n\n```\nx\n```\n\nEND\n", P, ({ kb }) => kb.type("x"));
menu("Horizontal rule", ["Insert", "Horizontal rule"], "one two three\n\n---\n\nEND\n");
menu("Callout", ["Insert", "Callout"], /^one two three\n\n> \[!info\] Note\n>\n> Details\.\.\.\n\nEND\n$/);
menu("Math block", ["Insert", "Math block"], "one two three\n\n$$\nx\n$$\n\nEND\n", P, ({ kb }) => kb.type("x"));
menu("Footnote", ["Insert", "Footnote"], (s) => s.includes("[^1]") && s.includes("[^1]:") && s.includes("two"));
menu("Date", ["Insert", "Current date"], /^one \d{4}-\d\d-\d\d three\n\nEND\n$/);
menu("Cut", ["Cut"], "one  three\n\nEND\n");
menu("Copy", ["Copy"], "one two three\n\nENDtwo\n", P, async ({ kb, t, mod }) => { await t.pause(150); await t.selectWord("END"); await kb.press("End"); await kb.press(`${mod}+v`); });
menu("Select all", ["Select all"], "x\n", P, ({ kb }) => kb.type("x"));

// ── Tables ──
const table = (name, cell, path, want) => add(`table ${name}`, TABLE, async ({ page, prose, t }) => {
  await prose.locator("td,th", { hasText: new RegExp(`^${cell}$`) }).click({ button: "right" });
  await t.pick("Table", path);
}, want);
table("row below", "1", "Add row below", /^\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|\n\| +\| +\|\n\nEND\n$/);
table("column after", "a", "Add column after", /^\| a \| +\| b \|\n\| --- \| --- \| --- \|\n\| 1 \| +\| 2 \|\n\nEND\n$/);
table("delete column", "b", "Delete column", "| a |\n| --- |\n| 1 |\n\nEND\n");
table("delete", "1", "Delete table", "END\n");
add("table typing and Tab", TABLE, async ({ prose, kb }) => {
  await prose.locator("td", { hasText: "1" }).click();
  await kb.press("End"); await kb.type("x"); await kb.press("Tab"); await kb.type("y");
}, (s) => s === TABLE.replace("| 1 | 2 |", "| 1x | y |") || s === TABLE.replace("| 1 | 2 |", "| 1x | y2 |"));
add("table Tab in the last cell adds a row", TABLE, async ({ prose, kb }) => {
  await prose.locator("td", { hasText: "2" }).click();
  await kb.press("End"); await kb.press("Tab"); await kb.type("n");
}, /\| 1 \| 2 \|\n\| n \| +\|\n\nEND\n$/);
add("table line break", TABLE, async ({ prose, kb }) => {
  await prose.locator("td", { hasText: "1" }).click();
  await kb.press("End"); await kb.press("Shift+Enter"); await kb.type("z");
}, (s) => /^\| 1 ?<br ?\/?> ?z \| 2 \|$/m.test(s));

// ── Lists, tasks, links, selection ──
add("click a checkbox", "- [ ] a\n- [x] b\n", async ({ prose }) => {
  await prose.locator('input[type="checkbox"]').first().click();
}, "- [x] a\n- [x] b\n");
add("Shift+Tab outdents", "- a\n  - b\n", async ({ prose, kb }) => {
  await prose.locator("li li p").click(); await kb.press("Shift+Tab");
}, "- a\n- b\n");
add("Tab in code", "```js\na\nb\n```\n", async ({ page, kb }) => {
  await page.locator(".grimoire-prose .codeblock-editable").click({ position: { x: 3, y: 30 } });
  await kb.press("Home"); await kb.press("Tab");
}, /^```js\na\n {2,8}b\n```\n$/);
add("Shift+Tab in code outdents the line", "```js\n    a\n    b\n```\n", async ({ page, kb }) => {
  await page.locator(".grimoire-prose .codeblock-editable").click({ position: { x: 3, y: 30 } });
  await kb.press("Shift+Tab");
}, "```js\n    a\nb\n```\n");
add("Tab indents selected code lines", "```js\na\nb\nc\n```\n", async ({ page, kb }) => {
  await page.locator(".grimoire-prose .codeblock-editable").click({ position: { x: 3, y: 8 } });
  await kb.press("Home"); await kb.press("Shift+ArrowDown"); await kb.press("Shift+End"); await kb.press("Tab");
}, /^```js\n( {2,8})a\n\1b\nc\n```\n$/);
add("Tab in code inside a list item indents the code", "- a\n- b\n  ```js\n  x\n  ```\n", async ({ page, kb }) => {
  await page.locator(".grimoire-prose .codeblock-editable").click({ position: { x: 3, y: 8 } });
  await kb.press("Home"); await kb.press("Tab");
}, /^- a\n- b\n {2}```js\n {4,10}x\n {2}```\n$/);
add("Shift+Tab in code inside a list item outdents the code", "- a\n- b\n  ```js\n      x\n  ```\n", async ({ page, kb }) => {
  await page.locator(".grimoire-prose .codeblock-editable").click({ position: { x: 3, y: 8 } });
  await kb.press("Shift+Tab");
}, "- a\n- b\n  ```js\n  x\n  ```\n");
add("--- in front of text keeps the text", "foo\n", async ({ prose, kb }) => {
  await prose.locator("p").first().click(); await kb.press("Home"); await kb.type("--- ");
}, "--- foo\n");
add("Backspace in a second list paragraph", "- a\n\n  para\n- b\n", async ({ prose, kb }) => {
  await prose.locator("p", { hasText: "para" }).click(); await kb.press("Home"); await kb.press("Backspace");
}, "- apara\n- b\n");
add("Ctrl+A then type", "# a\n\n- b\n\n```\nc\n```\n", async ({ prose, kb, mod }) => {
  await prose.locator("h1").click(); await kb.press(`${mod}+a`); await kb.type("new");
}, "new\n");
add("Ctrl+End types at the end", "a\n\nb\n", async ({ prose, kb, mod }) => {
  await prose.locator("p").first().click(); await kb.press(`${mod}+End`); await kb.type("Z");
}, (s) => s === "a\n\nbZ\n" || s === "a\n\nb\n\nZ\n");
add("Ctrl+Home types at the start", "a\n\nb\n", async ({ prose, kb, mod }) => {
  await prose.locator("p").nth(1).click(); await kb.press(`${mod}+Home`); await kb.type("Z");
}, "Za\n\nb\n");
add("multi-line selection to code block", "aa\n\n**bb**\n\nEND\n", async ({ prose, kb }) => {
  await prose.locator("p", { hasText: "aa" }).click(); await kb.press("Home"); await kb.press("Shift+ArrowDown"); await kb.press("Shift+End"); await kb.type("`");
}, "```\naa\nbb\n```\n\nEND\n");

// ── Find and replace ──
add("find and replace all", "cat dog cat\n\ncat\n", async ({ page, prose, kb, mod, t }) => {
  await prose.locator("p").first().click(); await kb.press(`${mod}+h`);
  await page.getByPlaceholder("Find in note").fill("cat");
  await page.getByPlaceholder(/^Replace/).fill("cow");
  await t.pause(300);
  await page.locator("button", { hasText: /^All$|Replace all/i }).or(page.locator('button[title*="Replace all" i]')).first().click();
  await t.pause(200); await kb.press("Escape");
}, "cow dog cow\n\ncow\n");

const only = process.argv[2];
const list = Object.entries(cases).filter(([n]) => !only || n.includes(only));
const file = (i) => `c${String(i).padStart(3, "0")}`;
const files = { "Other Note.md": "# Other Note\n" };
list.forEach(([, c], i) => { files[`${file(i)}.md`] = c.start; });

const t = await launch("editing", files);
const { page, prose, mod } = t;
const ctx = { t, page, prose, mod, kb: page.keyboard };
for (const [i, [name, c]] of list.entries()) {
  await t.step(name, async () => {
    // Quick switcher, the way a keyboard user gets around a long file list.
    await page.keyboard.press(`${mod}+p`);
    await page.keyboard.type(file(i));
    await t.pause(80);
    await page.keyboard.press("Enter");
    // On a slow machine the previous note is still up: typing would go there.
    await page.locator(`[data-loaded-note^="${file(i)}"]`).waitFor();
    await prose.waitFor({ state: "visible", timeout: 5000 });
    await t.pause(250);
    if (c.start === "") await prose.click();
    await c.run(ctx);
    await t.pause(60);
    await page.keyboard.press(`${mod}+s`);
    await t.pause(180);
    let got;
    const ok = await t.until(() => {
      got = t.read(`${file(i)}.md`);
      return typeof c.want === "string" ? got === c.want : c.want instanceof RegExp ? c.want.test(got) : c.want(got);
    }, 2000);
    t.check(ok, name, JSON.stringify(got));
  });
}
await t.finish();
