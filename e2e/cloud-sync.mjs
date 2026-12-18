/* eslint-disable no-console -- e2e harness output is intentional */
// End-to-end check of cloud sync in the production Electron build, against a
// fake OneDrive served from the main process (the cloud:http proxy handler is
// swapped for an in-memory Graph + identity platform):
//   1. Settings → Cloud Sync: enter a client ID, sign in with the device code
//   2. turn on OneDrive sync for the vault → the vault uploads
//   3. a note added "on another device" downloads and shows in the sidebar
//   4. the same note edited on both sides keeps both (conflict copy)
//   5. the cloud:http proxy refuses hosts outside the allowlist
//
//   npm run build:all
//   xvfb-run -a node e2e/cloud-sync.mjs
import { _electron as electron } from "playwright";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const log = (...a) => console.log("[cloud-sync]", ...a);
let failures = 0;
const check = (ok, name, extra = "") => {
  if (ok) log(`OK   — ${name}`);
  else { log(`FAIL — ${name}${extra ? ` (${extra})` : ""}`); failures++; }
};

const root = mkdtempSync(path.join(tmpdir(), "grimoire-cloud-"));
const home = path.join(root, "home");
const parent = path.join(root, "vaults");
mkdirSync(home, { recursive: true });
mkdirSync(parent, { recursive: true });
const vault = path.join(parent, "Cloud Vault");

const app = await electron.launch({
  args: [".", ...(process.getuid?.() === 0 ? ["--no-sandbox"] : [])],
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, ".config"), NODE_ENV: "production" },
});

await app.evaluate(({ dialog, shell, ipcMain }, dir) => {
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
  shell.openExternal = async () => {};
  // ── Fake OneDrive ──
  const files = new Map(); // name → { id, bytes: Buffer, rev }
  let nextId = 1;
  let polls = 0;
  globalThis.__fakeOneDrive = files;
  const json = (status, body) => ({ status, headers: { "content-type": "application/json" }, bodyBase64: Buffer.from(JSON.stringify(body)).toString("base64") });
  const item = (name, f) => ({ id: f.id, name, size: f.bytes.length, file: {}, cTag: `c${f.rev}`, eTag: `e${f.rev}` });
  globalThis.__fakePut = (name, text) => {
    const cur = files.get(name);
    files.set(name, { id: cur?.id ?? `i${nextId++}`, bytes: Buffer.from(text), rev: (cur?.rev ?? 0) + 1 });
  };
  const realHttp = ipcMain._invokeHandlers?.get?.("cloud:http");
  ipcMain.removeHandler("cloud:http");
  ipcMain.handle("cloud:http", async (_e, a) => {
    const u = new URL(a.url);
    if (!/(^|\.)(microsoftonline\.com|graph\.microsoft\.com|1drv\.com)$/.test(u.hostname)) {
      throw new Error(`Cloud sync can't reach ${u.hostname}`);
    }
    if (u.pathname.endsWith("/devicecode")) {
      return json(200, { device_code: "dc", user_code: "FAKE-CODE", verification_uri: "https://microsoft.com/devicelogin", interval: 1, expires_in: 900 });
    }
    if (u.pathname.endsWith("/token")) {
      if (a.bodyText.includes("device_code") && polls++ === 0) return json(400, { error: "authorization_pending" });
      return json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
    }
    const p = decodeURIComponent(u.pathname);
    if (p.endsWith("approot:/Cloud Vault")) return json(200, { id: "root", folder: {} });
    if (p.endsWith("/items/root/children")) return json(200, { value: [...files].map(([n, f]) => item(n, f)) });
    const put = p.match(/approot:\/Cloud Vault\/(.+):\/content$/);
    if (put && a.method === "PUT") {
      const name = put[1];
      const cur = files.get(name);
      if (a.headers["If-Match"] && cur && a.headers["If-Match"] !== `e${cur.rev}`) return json(412, { error: { message: "precondition" } });
      const f = { id: cur?.id ?? `i${nextId++}`, bytes: Buffer.from(a.bodyBase64, "base64"), rev: (cur?.rev ?? 0) + 1 };
      files.set(name, f);
      return json(201, item(name, f));
    }
    const meta = p.match(/\/items\/([^/]+)$/);
    if (meta && a.method === "GET") {
      return json(200, { id: meta[1], "@microsoft.graph.downloadUrl": `https://public.1drv.com/dl/${meta[1]}` });
    }
    if (meta && a.method === "DELETE") {
      for (const [n, f] of files) if (f.id === meta[1]) files.delete(n);
      return { status: 204, headers: {}, bodyBase64: "" };
    }
    const dl = p.match(/^\/dl\/(.+)$/);
    if (dl) {
      for (const f of files.values()) if (f.id === dl[1]) return { status: 200, headers: {}, bodyBase64: f.bytes.toString("base64") };
    }
    return json(404, { error: { message: `fake: no route ${a.method} ${p}` } });
  });
  void realHttp;
}, parent);

const page = await app.firstWindow();
page.on("pageerror", (e) => log("page error:", e.message));
await page.waitForLoadState("domcontentloaded");
const fake = () => app.evaluate(() => Object.fromEntries([...globalThis.__fakeOneDrive].map(([n, f]) => [n, f.bytes.toString()])));

try {
  // New vault
  await page.getByText("New Vault", { exact: true }).first().click();
  const nameInput = page.locator("input").first();
  await nameInput.waitFor({ state: "visible", timeout: 5000 });
  await nameInput.fill("Cloud Vault");
  await page.getByRole("button", { name: "OK", exact: true }).click();
  await page.waitForTimeout(2500);
  writeFileSync(path.join(vault, "Local.md"), "# Local\n\nwritten on this laptop\n");
  check(existsSync(path.join(vault, "Welcome.md")), "vault created");

  // 1. Settings → Cloud Sync, sign in.
  await page.keyboard.press("Control+p");
  await page.keyboard.type("Open Settings", { delay: 10 });
  await page.keyboard.press("Enter");
  await page.getByText("Cloud Sync", { exact: true }).first().click();
  const odClient = page.locator('input[placeholder="00000000-0000-…"]');
  await odClient.fill("11111111-2222-3333-4444-555555555555");
  // Second "Sign in" button belongs to the OneDrive block.
  await page.getByRole("button", { name: "Sign in" }).nth(1).click();
  await page.getByText("FAKE-CODE").waitFor({ timeout: 5000 });
  check(true, "device code shown");
  await page.getByText("Signed in to OneDrive.").waitFor({ timeout: 10000 });
  check(true, "sign-in completed");

  // 2. Turn sync on.
  await page.locator("select").first().selectOption("onedrive");
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.waitForTimeout(5000);
  let remote = await fake();
  check(remote["Local.md"]?.includes("written on this laptop") && !!remote["Welcome.md"], "vault uploaded to OneDrive", JSON.stringify(Object.keys(remote)));
  const stateDir = path.join(vault, ".grimoire", "cloud-sync");
  check(existsSync(stateDir) && readdirSync(stateDir).length === 1, "sync state saved in .grimoire/cloud-sync");
  check(!remote[".grimoire"], "the .grimoire folder is not uploaded");

  // 3. A note from "another device" downloads.
  await app.evaluate(() => globalThis.__fakePut("From Phone.md", "# From Phone\n\nhello from the phone\n"));
  await page.getByRole("button", { name: "Sync now" }).click();
  await page.waitForTimeout(3000);
  check(existsSync(path.join(vault, "From Phone.md")), "remote note downloaded");
  await page.screenshot({ path: path.join(root, "cloud-sync-settings.png") });
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  check((await page.locator(".grimoire-sidebar").getByText("From Phone", { exact: true }).count()) > 0, "downloaded note shows in the sidebar");

  // 4. Same note edited on both sides → keep both.
  writeFileSync(path.join(vault, "Local.md"), "# Local\n\nedited on the laptop\n");
  await app.evaluate(() => globalThis.__fakePut("Local.md", "# Local\n\nedited on the phone\n"));
  await page.evaluate(() => window.dispatchEvent(new CustomEvent("grimoire:cloud-sync-now", { detail: {} })));
  await page.waitForTimeout(3000);
  const conflict = readdirSync(vault).find((n) => n.startsWith("Local.conflict-"));
  check(readFileSync(path.join(vault, "Local.md"), "utf8").includes("edited on the laptop"), "local edit kept at the original path");
  check(!!conflict && readFileSync(path.join(vault, conflict), "utf8").includes("edited on the phone"), "phone edit kept as a conflict copy", conflict);
  remote = await fake();
  check(!!conflict && remote[conflict]?.includes("edited on the phone"), "conflict copy uploaded for other devices");

  // 5. Proxy allowlist (real handler logic is unit-tested; here: renderer can't reach other hosts).
  const err = await page.evaluate(() => window.electronAPI.invoke("cloud:http", { method: "GET", url: "https://example.com/" }).then(() => "", (e) => String(e)));
  check(err.includes("can't reach"), "proxy refuses hosts outside the allowlist", err);

  // Raw fs commands stay inside the vault.
  const esc = await page.evaluate((v) => window.electronAPI.invoke("cloud:fs-read", { vault: v, path: "../outside.txt" }).then(() => "", (e) => String(e)), vault);
  check(esc.includes(".."), "fs commands refuse paths outside the vault", esc);

  await page.screenshot({ path: path.join(root, "cloud-sync.png") });
  log("screenshot:", path.join(root, "cloud-sync.png"));
} catch (e) {
  log("error:", e);
  failures++;
}

await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
