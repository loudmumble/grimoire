// Search and the side panels, used the way a person uses them: open the panel,
// click what it lists, and check both the editor and the file on disk.
//
//   npm run build:all
//   xvfb-run -a node e2e/panels.mjs
import { execFileSync } from "node:child_process";
import { launch } from "./lib/harness.mjs";

const filler = Array.from({ length: 40 }, (_, i) => `filler ${i}`).join("\n\n");
const t = await launch("panels", {
  "Alpha.md": `---\ntags: [project]\n---\n# Alpha\n\nSee [[Beta]] and [[Gamma|the third]].\n\n${filler}\n\n## Deep Section\n\nneedle in alpha\n\n## Last Section\n\nend\n`,
  "Beta.md": "# Beta\n\nBeta talks about Alpha in plain words. #idea\n",
  "Gamma.md": "# Gamma\n\nLinks to [[Alpha]].\n\nNeedle Again\n",
  "todo.md": "# Chores\n\n- [ ] wash car\n- [x] buy milk\n    - [ ] nested job\n\n```\n- [ ] not a task\n```\n",
  "hist.md": "first version\n",
}, { env: { GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined } });
const { page, prose, pause, check, open, read, save, step, until, mod } = t;
const kb = page.keyboard;
const side = page.locator(".grimoire-right-sidebar");
const palette = async (label) => { await kb.press(`${mod}+p`); await kb.type(label, { delay: 5 }); await pause(100); await kb.press("Enter"); await pause(500); };
const panel = async (label) => {
  // The palette toggles, and Outline is open on a fresh vault.
  if (!(await side.isVisible()) || !(await side.innerText()).startsWith(label)) await palette(`Panel: ${label}`);
  await side.getByText(label, { exact: true }).first().waitFor();
};
const showing = (text) => until(async () => (await prose.innerText().catch(() => "")).includes(text));
const inView = (loc) => loc.evaluate((el) => {
  const b = el.getBoundingClientRect();
  return b.top >= 0 && b.bottom <= innerHeight;
});

await step("vault search", async () => {
  await open("Beta");
  await kb.press(`${mod}+Shift+f`);
  const box = page.locator(".grimoire-vault-search");
  await box.waitFor({ state: "visible" });
  await kb.type("needle", { delay: 20 });
  check(await until(async () => /Alpha/.test(await box.innerText()) && /Gamma/.test(await box.innerText())), "search finds both notes, ignoring case");
  await box.locator('[title="Case sensitive"]').click();
  check(await until(async () => !/Gamma/.test(await box.innerText())), "case sensitive search drops the capitalised match");
  await box.locator('[title^="Line "]').first().click();
  check(await showing("needle in alpha"), "clicking a result opens the note");
  check(await until(() => inView(prose.getByText("needle in alpha"))), "and scrolls to the match");
  if (await box.isVisible()) { await box.locator("input").first().click(); await kb.press("Escape"); }
  check(await until(async () => !(await box.isVisible())), "Escape closes the search");
});

await step("outline", async () => {
  await open("Alpha");
  await pause(300);
  await panel("Outline");
  check(/Alpha[\s\S]*Deep Section[\s\S]*Last Section/.test(await side.innerText()), "outline lists the headings");
  await side.locator('[title="Deep Section"]').click();
  check(await until(() => inView(prose.locator("h2").first())), "clicking a heading scrolls to it");
  await prose.locator("h2").first().click();
  await kb.press("End");
  await kb.type(" Two");
  check(await until(async () => (await side.innerText()).includes("Deep Section Two")), "outline follows edits");
  await save("Alpha.md");
});

await step("backlinks", async () => {
  await open("Alpha");
  await panel("Backlinks");
  check(await until(async () => (await side.innerText()).includes("Gamma")), "backlinks lists the linking note");
  await side.locator(`[title='Link "Alpha" in this note']`).click();
  check(await until(() => read("Beta.md").includes("about [[Alpha]] in")), "Link turns a mention into a link", JSON.stringify(read("Beta.md")));
  check(await until(async () => !(await side.innerText()).toUpperCase().includes("UNLINKED")), "the mention moves to the backlinks");
  await side.locator('button[title="Gamma"]').click();
  check(await showing("Needle Again"), "clicking a backlink opens it");
});

await step("outgoing links", async () => {
  await open("Alpha");
  await panel("Outgoing Links");
  check(await until(async () => /Beta/.test(await side.innerText()) && /the third/.test(await side.innerText())), "outgoing links are listed with aliases");
  await side.locator('button[title="Beta"]').click();
  check(await showing("Beta talks"), "clicking an outgoing link opens it");
});

await step("tasks", async () => {
  await panel("Tasks");
  if (!(await side.innerText()).includes("wash car")) await side.locator('[title="Follow current note"]').click();
  check(await until(async () => (await side.innerText()).includes("wash car")), "tasks from the whole vault are listed");
  check(!(await side.innerText()).includes("not a task"), "a checkbox inside a code block is not a task");
  await side.getByLabel('Mark "wash car" complete').click();
  check(await until(() => read("todo.md").includes("- [x] wash car")), "ticking a task in a closed note writes the file", JSON.stringify(read("todo.md")));
  check(read("todo.md") === "# Chores\n\n- [x] wash car\n- [x] buy milk\n    - [ ] nested job\n\n```\n- [ ] not a task\n```\n", "and changes nothing else");
  await open("todo");
  await side.getByLabel('Mark "nested job" complete').click();
  check(await until(async () => (await prose.locator('li[data-checked="true"]').count()) === 3), "ticking a task in the open note updates the editor");
  await side.getByRole("button", { name: /^Done/ }).click();
  await open("Gamma");
  await side.getByText("buy milk").click();
  check(await showing("Chores"), "clicking a task opens its note");
});

await step("tags", async () => {
  await panel("Tags");
  check(await until(async () => /project/.test(await side.innerText()) && /idea/.test(await side.innerText())), "frontmatter and inline tags are listed");
  await side.getByPlaceholder("Filter tags...").fill("proj");
  await side.getByRole("button", { name: /project/ }).click();
  await side.getByRole("button", { name: "Alpha", exact: true }).click();
  check(await showing("the third"), "clicking a tag and a note opens the note");
});

await step("calendar", async () => {
  await panel("Calendar");
  await side.locator('[title="Next month"]').click();
  const day = side.locator('button[title$="-15"]');
  const date = await day.getAttribute("title");
  await day.click();
  check(await until(() => t.exists(`daily/${date}.md`)), "clicking a day creates its daily note");
  check(await showing(date), "and opens it");
  await open("Alpha");
  await side.locator(`button[title="Open ${date}"]`).click();
  check(await showing(date), "clicking it again opens the same note");
});

await step("git and version history", async () => {
  await open("hist");
  await panel("Git");
  await side.getByRole("button", { name: "Initialise repository" }).click();
  check(await until(async () => (await side.innerText()).includes("hist.md")), "a new repository lists the vault files");
  await side.locator('button[title="Stage hist.md"]').click();
  await side.locator('button[title="Unstage hist.md"]').waitFor();
  await side.getByPlaceholder("Commit message…").fill("one file");
  await side.locator('[title="Commit changes"]').click();
  // A machine where Git has never been set up: the panel must say what to do.
  check(await until(async () => (await side.innerText()).includes("git config --global user.name")), "committing without a Git identity explains the fix");
  for (const [k, v] of [["user.name", "Test"], ["user.email", "test@example.com"]]) execFileSync("git", ["-C", t.vault, "config", k, v]);
  await side.locator('[title="Commit changes"]').click();
  check(await until(async () => (await side.innerText()).includes("one file") && (await side.locator('button[title="View diff: hist.md"]').count()) === 0), "commit staged works", (await side.innerText()).slice(0, 300));
  check((await side.innerText()).includes("Alpha.md"), "and leaves unstaged files alone");
  await prose.locator("p").first().click();
  await kb.press("End");
  await kb.type(" plus more");
  await save("hist.md");
  await side.locator('[title="Refresh"]').click();
  await side.locator('[title="View diff: hist.md"]').click();
  check(await until(async () => (await side.innerText()).includes("+first version plus more")), "the diff shows the edit");
  await side.getByText("← Back").click();
  await side.getByPlaceholder("Commit message…").fill("second commit");
  await kb.press(`${mod}+Enter`);
  check(await until(async () => (await side.innerText()).includes("Working tree clean")), "Ctrl+Enter commits everything");

  await page.locator('[title="Note actions"]').first().click();
  await page.getByText("Open version history", { exact: true }).click();
  const dlg = page.getByText("Version History — hist");
  await dlg.waitFor();
  await page.getByRole("button", { name: /one file/ }).click();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("button", { name: /^(OK|Confirm|Yes|Restore)$/ }).click();
  check(await until(() => read("hist.md") === "first version\n"), "restoring a version writes it back", JSON.stringify(read("hist.md")));
  check(await until(async () => (await prose.innerText()).trim() === "first version"), "and the open editor shows it");
});

await t.finish();
