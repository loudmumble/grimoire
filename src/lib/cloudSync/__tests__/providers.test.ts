import { describe, it, expect } from "vitest";
import { ApiClient } from "../api";
import { fromUtf8, utf8 } from "../bytes";
import { GoogleDriveProvider } from "../googleDrive";
import { OneDriveProvider } from "../oneDrive";
import { startDeviceFlow, waitForDeviceFlow, TokenSource } from "../oauth";
import type { HttpRequest, HttpResponse } from "../types";
import { RemoteChangedError } from "../types";

type Handler = (req: HttpRequest) => HttpResponse | undefined;

function json(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, headers, body: utf8(JSON.stringify(body)) };
}

function fakeHttp(handlers: Handler[]) {
  const log: HttpRequest[] = [];
  const http = async (req: HttpRequest) => {
    log.push(req);
    for (const h of handlers) {
      const r = h(req);
      if (r) return r;
    }
    throw new Error(`unhandled ${req.method} ${req.url}`);
  };
  return { http, log };
}

const staticToken = { get: async () => "tok" };
const noSleep = async () => { /* no real waiting in tests */ };

describe("GoogleDriveProvider", () => {
  it("lists the vault tree and ignores files outside it", async () => {
    const files = [
      { id: "root1", name: "Grimoire", mimeType: "application/vnd.google-apps.folder", parents: ["myroot"] },
      { id: "v1", name: "Vault", mimeType: "application/vnd.google-apps.folder", parents: ["root1"] },
      { id: "d1", name: "Daily", mimeType: "application/vnd.google-apps.folder", parents: ["v1"] },
      { id: "f1", name: "a.md", mimeType: "text/markdown", parents: ["v1"], md5Checksum: "m1", size: "3", version: "4" },
      { id: "f2", name: "b.md", mimeType: "text/markdown", parents: ["d1"], md5Checksum: "m2", size: "5", version: "2" },
      { id: "f3", name: "other.md", mimeType: "text/markdown", parents: ["elsewhere"], md5Checksum: "m3" },
      // duplicate name from a race: newest version wins
      { id: "f4", name: "a.md", mimeType: "text/markdown", parents: ["v1"], md5Checksum: "m4", size: "3", version: "9" },
    ];
    const { http } = fakeHttp([
      (r) => r.url.includes("name%3D'Grimoire'") || r.url.includes(encodeURIComponent("name='Grimoire'"))
        ? json(200, { files: [{ id: "root1" }] }) : undefined,
      (r) => r.url.includes(encodeURIComponent("name='Vault'")) ? json(200, { files: [{ id: "v1" }] }) : undefined,
      (r) => r.url.includes(encodeURIComponent("trashed=false")) && r.url.includes("pageSize=1000")
        ? json(200, { files }) : undefined,
    ]);
    const p = new GoogleDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "Vault");
    const list = await p.list();
    expect([...list.keys()].sort()).toEqual(["Daily/b.md", "a.md"]);
    expect(list.get("a.md")).toEqual({ id: "f4", rev: "m4", size: 3 });
  });

  it("creates each missing folder once even with parallel uploads", async () => {
    let created = 0;
    let n = 0;
    const { http, log } = fakeHttp([
      (r) => r.method === "GET" && r.url.includes("/drive/v3/files?q=") && !r.url.includes("pageSize=1000")
        ? json(200, { files: r.url.includes("Grimoire") ? [{ id: "root1" }] : r.url.includes("Vault") ? [{ id: "v1" }] : [] })
        : undefined,
      (r) => r.method === "POST" && r.url.startsWith("https://www.googleapis.com/drive/v3/files?fields=id")
        ? (created++, json(200, { id: `folder${created}` })) : undefined,
      (r) => r.method === "POST" && r.url.includes("/upload/drive/v3/files?uploadType=multipart")
        ? json(200, { id: `file${++n}`, md5Checksum: `md5-${n}`, size: "1" }) : undefined,
    ]);
    const p = new GoogleDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "Vault");
    await Promise.all([
      p.upload("Notes/Sub/a.md", utf8("a")),
      p.upload("Notes/Sub/b.md", utf8("b")),
      p.upload("Notes/c.md", utf8("c")),
    ]);
    expect(created).toBe(2); // Notes, Notes/Sub
    const up = log.find((r) => r.url.includes("uploadType=multipart"))!;
    const body = fromUtf8(up.body as Uint8Array);
    expect(body).toContain('"parents":["folder');
    expect(up.headers!["Content-Type"]).toMatch(/^multipart\/related; boundary=/);
    expect(up.headers!.Authorization).toBe("Bearer tok");
  });

  it("refuses to overwrite a file another device changed", async () => {
    const { http } = fakeHttp([
      (r) => r.method === "GET" && r.url.includes("/files/f1?") ? json(200, { id: "f1", md5Checksum: "newer" }) : undefined,
    ]);
    const p = new GoogleDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "Vault");
    await expect(p.upload("a.md", utf8("x"), { id: "f1", rev: "old", size: 1 })).rejects.toBeInstanceOf(RemoteChangedError);
  });
});

describe("OneDriveProvider", () => {
  it("walks folders with paging; missing vault folder is empty", async () => {
    const { http } = fakeHttp([
      (r) => r.url.includes("approot:/Vault?") ? json(200, { id: "root" }) : undefined,
      (r) => r.url.includes("/items/root/children")
        ? json(200, {
          value: [{ id: "d", name: "Daily", folder: {} }, { id: "a", name: "a.md", file: {}, size: 1, cTag: "c1", eTag: "e1" }],
          "@odata.nextLink": "https://graph.microsoft.com/v1.0/next-page",
        })
        : undefined,
      (r) => r.url.endsWith("next-page") ? json(200, { value: [{ id: "z", name: "z.md", file: {}, size: 2, cTag: "c9" }] }) : undefined,
      (r) => r.url.includes("/items/d/children") ? json(200, { value: [{ id: "b", name: "b.md", file: {}, size: 3, cTag: "c2" }] }) : undefined,
    ]);
    const p = new OneDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "Vault");
    const list = await p.list();
    expect([...list.keys()].sort()).toEqual(["Daily/b.md", "a.md", "z.md"]);
    expect(list.get("a.md")).toEqual({ id: "a", rev: "c1", size: 1, etag: "e1" });

    const empty = fakeHttp([() => json(404, { error: { message: "itemNotFound" } })]);
    const p2 = new OneDriveProvider(new ApiClient(empty.http, staticToken, { sleep: noSleep }), "New");
    expect((await p2.list()).size).toBe(0);
  });

  it("uploads with If-Match and maps 412 to RemoteChangedError", async () => {
    const { http, log } = fakeHttp([(r) => r.method === "PUT" ? json(412, { error: { message: "precondition" } }) : undefined]);
    const p = new OneDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "My Vault");
    await expect(p.upload("Daily/a b.md", utf8("x"), { id: "a", rev: "c1", size: 1, etag: "e1" }))
      .rejects.toBeInstanceOf(RemoteChangedError);
    expect(log[0].headers!["If-Match"]).toBe("e1");
    expect(log[0].url).toContain("approot:/My%20Vault/Daily/a%20b.md:/content?@microsoft.graph.conflictBehavior=replace");
  });

  it("downloads via the pre-authenticated URL without the bearer token", async () => {
    const { http, log } = fakeHttp([
      (r) => r.url.includes("/items/a?") ? json(200, { id: "a", "@microsoft.graph.downloadUrl": "https://public.1drv.com/dl" }) : undefined,
      (r) => r.url === "https://public.1drv.com/dl" ? { status: 200, headers: {}, body: utf8("hello") } : undefined,
    ]);
    const p = new OneDriveProvider(new ApiClient(http, staticToken, { sleep: noSleep }), "Vault");
    expect(fromUtf8(await p.download("a.md", { id: "a", rev: "c", size: 5 }))).toBe("hello");
    expect(log[1].headers?.Authorization).toBeUndefined();
  });
});

describe("ApiClient", () => {
  it("retries 429 and refreshes once on 401", async () => {
    let calls = 0;
    let forced = 0;
    const tokens = { get: async (force?: boolean) => { if (force) forced++; return "t"; } };
    const { http } = fakeHttp([() => {
      calls++;
      if (calls === 1) return json(429, {}, { "retry-after": "1" });
      if (calls === 2) return json(401, {});
      return json(200, { ok: true });
    }]);
    const api = new ApiClient(http, tokens, { sleep: noSleep });
    expect(await api.json({ method: "GET", url: "https://graph.microsoft.com/x" })).toEqual({ ok: true });
    expect(forced).toBe(1);
  });
});

describe("device-code OAuth", () => {
  it("polls through pending and slow_down to tokens", async () => {
    let polls = 0;
    const { http, log } = fakeHttp([
      (r) => r.url.endsWith("/device/code")
        ? json(200, { device_code: "dc", user_code: "ABCD-EFGH", verification_url: "https://www.google.com/device", interval: 5, expires_in: 1800 })
        : undefined,
      (r) => {
        if (!r.url.endsWith("/token")) return undefined;
        polls++;
        if (polls === 1) return json(428, { error: "authorization_pending" });
        if (polls === 2) return json(400, { error: "slow_down" });
        return json(200, { access_token: "at", refresh_token: "rt", expires_in: 3600 });
      },
    ]);
    const client = { clientId: "cid", clientSecret: "sec" };
    const ch = await startDeviceFlow(http, "gdrive", client);
    expect(ch.userCode).toBe("ABCD-EFGH");
    const waits: number[] = [];
    const tokens = await waitForDeviceFlow(http, "gdrive", client, ch, undefined, async (ms) => { waits.push(ms); });
    expect(tokens.refreshToken).toBe("rt");
    expect(waits).toEqual([5000, 5000, 10000]);
    const poll = log.find((r) => r.url.endsWith("/token"))!;
    expect(poll.body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code");
    expect(poll.body).toContain("client_secret=sec");
    expect(log[0].body).toContain(encodeURIComponent("https://www.googleapis.com/auth/drive.file"));
  });

  it("stores rotated Microsoft refresh tokens", async () => {
    const rotated: string[] = [];
    const { http, log } = fakeHttp([() => json(200, { access_token: "at2", refresh_token: "rt2", expires_in: 3600 })]);
    const ts = new TokenSource(http, "onedrive", { clientId: "cid" }, "rt1", (r) => { rotated.push(r); });
    expect(await ts.get()).toBe("at2");
    expect(await ts.get()).toBe("at2"); // cached
    expect(log).toHaveLength(1);
    expect(rotated).toEqual(["rt2"]);
    expect(log[0].body).not.toContain("client_secret");
    expect(log[0].body).toContain("offline_access");
  });
});
