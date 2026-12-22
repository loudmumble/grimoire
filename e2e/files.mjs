// Files, tabs and navigation, the way a user does them: the sidebar, tabs,
// menus, palette and prompts, checked against what is on disk afterwards.
//
//   npm run build:all
//   xvfb-run -a node e2e/files.mjs
import { launch } from "./lib/harness.mjs";

const t = await launch("files", {
  "alpha.md": "# Alpha\n\nSee [[beta]] and [[beta#Part|the part]] and [[sub/deep]].\n\n![[beta]]\n",
  "beta.md": "---\nstatus: todo\ntags: [x]\n---\n\n# Beta\n\n## Part\n\nbeta body text\n",
  "gamma.md": "# Gamma\n\nplain alpha mention\n",
  "sub/deep.md": "# Deep\n\ndeep body\n",
  "zdel.md": "# Delete me\n",
  "zmove.md": "# Move me\n",
});
const { app, page, prose, pause, check, open, read, exists, save, step, until, pick, mod } = t;
const kb = page.keyboard;
const side = page.locator(".grimoire-sidebar");
const inTree = (name) => side.getByText(name, { exact: true });
const tabs = () => page.locator('[role="tab"]').evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
const active = () => page.locator('[role="tab"][aria-selected="true"]').first().getAttribute("aria-label");
const answer = async (text) => {
  const input = page.locator('[role="dialog"] input, .app-dialog input').last();
  await input.waitFor({ state: "visible", timeout: 4000 });
  await input.fill(text);
  await kb.press("Enter");
  await pause(500);
};
const palette = async (label) => {
  await kb.press(`${mod}+p`);
  await kb.type(label, { delay: 5 });
  await pause(100);
  await kb.press("Enter");
  await pause(500);
};

await step("new note", async () => {
  await kb.press(`${mod}+n`);
  await pause(900);
  const names = await tabs();
  check(names.length === 1, "Ctrl+N opens a new note", names.join());
  await kb.type("My Title", { delay: 15 });
  await kb.press("Enter");
  await kb.type("first line", { delay: 10 });
  const marked = () => page.getByText(/^(Modified|\d+ unsaved)$/).first().isVisible();
  check(await until(marked), "typing marks the note as modified");
  await kb.press(`${mod}+s`);
  await pause(700);
  const f = `${await active()}.md`;
  check(exists(f) && read(f) === "# My Title\n\nfirst line\n", "typing goes straight into the title and body", exists(f) ? JSON.stringify(read(f)) : f);
  check(await until(async () => !(await marked()), 4000), "saving with Ctrl+S clears the mark");
});

await step("autosave", async () => {
  await open("gamma");
  await prose.locator("p").first().click();
  await pause(80);
  await kb.press("End");
  await kb.type(" AUTO", { delay: 10 });
  check(await until(() => read("gamma.md").includes("AUTO"), 8000), "edits are saved without Ctrl+S");
});

await step("same text after an external change", async () => {
  const saved = read("gamma.md");
  await pause(3200); // changes to a file we saved in the last 3 seconds count as our own
  t.write("gamma.md", "changed elsewhere\n");
  check(await until(async () => (await prose.innerText()).includes("changed elsewhere"), 15000), "an external change shows in the open note");
  await page.locator('button:has-text("Source")').first().click();
  await page.locator(".cm-content:visible").first().click();
  await kb.press(`${mod}+a`);
  await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), saved);
  await kb.press(`${mod}+v`);
  check(await until(() => read("gamma.md") === saved, 8000), "going back to the text saved before is written to disk", JSON.stringify(read("gamma.md")));
  await page.locator('button:has-text("Edit")').first().click();
});

await step("follow links", async () => {
  await open("alpha");
  await prose.locator(".grimoire-wikilink", { hasText: "beta" }).first().click();
  await pause(600);
  check((await active()) === "beta", "clicking a [[link]] opens the note", await active());
  check((await page.locator(".grimoire-prose:visible").count()) === 1, "and the hover preview goes away");
  await page.getByTitle("Go back").click();
  await pause(500);
  check((await active()) === "alpha", "Go back returns", await active());
  await page.getByTitle("Go forward").click();
  await pause(500);
  check((await active()) === "beta", "Go forward goes on", await active());
});

await step("link autocomplete", async () => {
  await open("gamma");
  await prose.locator("p").first().click();
  await pause(80);
  await kb.press("End");
  await kb.type(" [[dee", { delay: 40 });
  await pause(400);
  await kb.press("Enter");
  await kb.type(" ok", { delay: 10 });
  const out = await save("gamma.md");
  check(/\[\[(sub\/)?deep\]\] ok\n$/.test(out), "typing [[ suggests notes and Enter completes the link", JSON.stringify(out));
});

await step("rename from the sidebar", async () => {
  await inTree("beta").click({ button: "right" });
  await pick("Rename...");
  await pause(200);
  await kb.press(`${mod}+a`);
  await kb.type("beta two");
  await kb.press("Enter");
  await until(() => exists("beta two.md"));
  check(exists("beta two.md") && !exists("beta.md"), "Rename renames the file");
  const a = await until(() => (read("alpha.md").includes("[[beta two]]") ? read("alpha.md") : ""), 5000) || read("alpha.md");
  check(a === "# Alpha\n\nSee [[beta two]] and [[beta two#Part|the part]] and [[sub/deep]].\n\n![[beta two]]\n", "links to it are updated", JSON.stringify(a));
});

await step("new folder and move", async () => {
  await side.getByTitle("New folder").first().click();
  await pause(200);
  await kb.type("Box");
  await kb.press("Enter");
  await until(() => exists("Box"));
  check(exists("Box"), "New folder creates it");
  await inTree("zmove").click({ button: "right" });
  await pick("Move file to...");
  await pause(400);
  await kb.type("Box");
  await pause(150);
  await kb.press("Enter");
  check(await until(() => exists("Box/zmove.md") && !exists("zmove.md")), "Move file to... moves it");
});

await step("drag into a folder", async () => {
  await inTree("gamma").dragTo(inTree("sub"));
  check(await until(() => exists("sub/gamma.md") && !exists("gamma.md")), "dragging a note onto a folder moves it");
});

await step("make a copy", async () => {
  await inTree("alpha").click({ button: "right" });
  await pick("Make a copy");
  const copy = await until(async () => (await side.innerText()).match(/alpha.*copy.*/i)?.[0]);
  check(copy && exists(`${copy}.md`) && read(`${copy}.md`) === read("alpha.md"), "Make a copy keeps the text", String(copy));
});

await step("delete", async () => {
  await inTree("zdel").click({ button: "right" });
  await pick("Delete");
  await pause(300);
  await page.getByRole("button", { name: /^Confirm$/ }).last().click();
  check(await until(() => !exists("zdel.md")), "Delete removes the file");
  await palette("File Recovery");
  await page.getByRole("button", { name: /^Trash/ }).click();
  check(await until(async () => (await page.locator("body").innerText()).includes("zdel")), "and it is listed in File Recovery");
  const restore = page.getByRole("button", { name: /restore/i }).first();
  await restore.click();
  await pause(600);
  const ok = page.getByRole("button", { name: /^(OK|Restore|Confirm)$/i });
  if (!exists("zdel.md") && await ok.count()) await ok.last().click();
  check(await until(() => exists("zdel.md")), "and can be restored");
  await kb.press("Escape");
  await pause(300);
});

await step("bookmark", async () => {
  await inTree("alpha").click({ button: "right" });
  await pick("Bookmark");
  const edge = async (loc) => { const b = await loc.boundingBox(); return b.x + b.width; };
  const tab = side.getByRole("button", { name: /^\s*Bookmarks/ });
  check((await edge(tab)) <= (await edge(side)), "the Bookmarks tab fits in the sidebar");
  await tab.click();
  await pause(300);
  check((await inTree("alpha").count()) > 0, "a bookmarked note is in the Bookmarks tab");
  await side.getByText("Recent", { exact: true }).first().click();
  await pause(300);
  check((await inTree("alpha").count()) > 0, "and in Recent");
  await side.getByText("Tree", { exact: true }).first().click();
  await pause(300);
});

await step("sidebar filter", async () => {
  await side.getByPlaceholder("Search notes...").fill("two");
  await pause(500);
  check((await side.getByText("beta two").count()) > 0 && (await inTree("alpha").count()) === 0, "the filter narrows the list");
  await side.getByTitle("Clear search").click();
  await pause(300);
  check((await inTree("alpha").count()) > 0, "clearing brings everything back");
});

await step("tabs", async () => {
  await open("alpha");
  await open("beta two");
  await page.locator('[role="tab"][aria-label="alpha"]').click({ button: "right" });
  await pick("Pin");
  await page.locator('[role="tab"][aria-label="beta two"]').click({ button: "right" });
  await pick("Close others");
  let names = await tabs();
  check(names.includes("alpha") && names.includes("beta two") && names.length === 2, "Close others keeps the pinned tab", names.join());
  await page.locator('[role="tab"][aria-label="beta two"]').click();
  await kb.press(`${mod}+w`);
  await pause(300);
  names = await tabs();
  check(names.join() === "alpha", "Ctrl+W closes the current tab", names.join());
  await page.locator('[role="tab"][aria-label="alpha"]').click({ button: "right" });
  await pick("Unpin");
});

await step("split pane", async () => {
  await inTree("beta two").click({ button: "right" });
  await pick("Open to the right");
  await pause(900);
  check((await page.locator("body").innerText()).includes("beta body text"), "Open to the right shows the second note");
  const panes = page.locator(".grimoire-prose");
  check((await panes.count()) >= 2, "both notes are on screen", await panes.count());
  await page.locator(".grimoire-prose", { hasText: "beta body text" }).last().locator("p").last().click();
  await kb.press("End");
  await kb.type(" SPLIT", { delay: 10 });
  check(await until(() => read("beta two.md").includes("beta body text SPLIT"), 8000), "typing in the right pane saves to that note");
  check(!read("alpha.md").includes("SPLIT"), "and not to the other");
});

await step("properties", async () => {
  await open("beta two");
  await page.getByTitle("Expand properties").first().click();
  await pause(300);
  await page.getByPlaceholder("property").first().waitFor({ timeout: 3000 });
  await page.getByText(/add property/i).first().click();
  await pause(200);
  await page.getByPlaceholder("property").last().fill("owner");
  await kb.press("Tab");
  const vals = page.locator('input:not([placeholder="property"])');
  await pause(100);
  await page.getByPlaceholder("property").last().locator("xpath=../..").locator("input").last().fill("me");
  await kb.press("Tab");
  await pause(300);
  const out = await until(() => (/owner: me/.test(read("beta two.md")) ? read("beta two.md") : ""), 8000) || read("beta two.md");
  check(/^---\nstatus: todo\ntags: \[?.*x.*\]?\nowner: me\n---\n\n# Beta\n/s.test(out), "a property added in the panel lands in the frontmatter", JSON.stringify(out) + (await vals.count()));
});

await step("daily note", async () => {
  await kb.press(`${mod}+d`);
  await pause(900);
  const d = new Date();
  const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  check((await active())?.includes(iso), "Ctrl+D opens today's daily note", await active());
});

await step("templates", async () => {
  await palette("New Note: Meeting");
  await pause(500);
  check(/meeting/i.test(await prose.innerText()), "New Note: Meeting Notes fills in the template");
  await palette("New Spatial Canvas");
  await pause(300);
  const input = page.locator('[role="dialog"] input');
  if (await input.count()) await answer("board");
  await pause(500);
  check((await tabs()).some((n) => /board|canvas/i.test(n)), "New Spatial Canvas opens a canvas", (await tabs()).join());
});

await step("external change", async () => {
  await open("alpha");
  t.write("alpha.md", "# Alpha\n\nchanged outside\n");
  check(await until(async () => (await prose.innerText()).includes("changed outside"), 6000), "a change made by another program shows up");
  t.write("fresh.md", "# Fresh\n");
  check(await until(async () => (await inTree("fresh").count()) > 0, 6000), "a file added by another program shows up");
});

await step("code and text files", async () => {
  const code = {
    "data.json": '{\n  "a_b": [1, 2],\n  "u": "x*y*z"\n}\n',
    "run.py": "def f_x(a):\n    # note\n    return a * 2 * 3\n\n\nx = f_x(1)\n",
    "plain.txt": "one\n    two\n* three *\n",
    "conf.yaml": "- a: 1\n",
  };
  for (const [name, text] of Object.entries(code)) t.write(name, text);
  t.write("blob.zip", "PK");
  t.write("board.canvas", JSON.stringify({ nodes: [{ id: "n1", type: "text", text: "canvas card", x: 0, y: 0, width: 200, height: 80 }], edges: [] }));
  const tree = page.locator(".grimoire-sidebar");
  for (const [name, text] of Object.entries(code)) {
    await until(() => tree.getByText(name, { exact: true }).first().isVisible());
    await open(name, { editor: false });
    const editor = page.locator(".cm-content:visible").first();
    await editor.click();
    await kb.press(`${mod}+End`);
    await kb.type("Z");
    const got = await save(name);
    check(got === `${text}Z`, `${name} keeps its exact text when edited`, JSON.stringify(got));
  }
  await open("run.py", { editor: false });
  await page.locator('button:has-text("Reading")').first().click();
  check(await until(async () => (await page.locator(".grimoire-reading-view pre").first().innerText()).includes("    return a * 2 * 3")), "Reading mode shows code as code");
  await page.locator('button:has-text("Edit")').first().click();
  await open("board.canvas", { editor: false });
  check(await until(() => page.locator('[title="Add Text Card"]').isVisible()), "a canvas opens from the sidebar");
  await app.evaluate(({ shell }) => { globalThis.opened = []; shell.openPath = async (p) => { globalThis.opened.push(p); return ""; }; });
  await open("blob.zip", { editor: false });
  check(await until(async () => (await app.evaluate(() => globalThis.opened)).some((p) => p.endsWith("blob.zip"))), "other files open in their default app");
  await open("alpha");
});

await step("new window", async () => {
  const wait = app.waitForEvent("window", { timeout: 8000 });
  await inTree("alpha").click({ button: "right" });
  await pick("Open in new window");
  const w = await wait;
  await w.locator(".grimoire-prose").first().waitFor({ timeout: 15000 });
  check((await w.locator(".grimoire-prose").first().innerText()).includes("changed outside"), "Open in new window shows the note");
  await w.close();
});

await t.finish();
