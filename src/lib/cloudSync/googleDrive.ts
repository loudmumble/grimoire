/**
 * Google Drive provider (Drive API v3, drive.file scope).
 *
 * Layout in the user's Drive:  My Drive / Grimoire / <remote folder> / …vault tree
 * The drive.file scope only exposes files this OAuth client created, so the
 * same client ID must be used on every device that syncs the vault.
 */

import { ApiClient } from "./api";
import { concatBytes, utf8 } from "./bytes";
import type { RemoteEntry, RemoteProvider } from "./types";
import { RemoteChangedError } from "./types";

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const FILE_FIELDS = "id,name,mimeType,parents,md5Checksum,size,version";
const SIMPLE_UPLOAD_MAX = 5 * 1024 * 1024;
export const GDRIVE_ROOT_FOLDER = "Grimoire";

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  parents?: string[];
  md5Checksum?: string;
  size?: string;
  version?: string;
}

function q(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
}

function toEntry(f: DriveFile): RemoteEntry {
  return { id: f.id, rev: f.md5Checksum ?? `v${f.version ?? ""}`, size: Number(f.size ?? 0) };
}

export class GoogleDriveProvider implements RemoteProvider {
  readonly id = "gdrive" as const;
  private vaultFolderId: string | null = null;
  /** vault-relative folder path ("" = vault root) → Drive folder id */
  private folders = new Map<string, Promise<string>>();

  constructor(private api: ApiClient, private remoteFolder: string) {
    if (!remoteFolder || /[\\/]/.test(remoteFolder)) throw new Error("Remote folder name must be a single folder name");
  }

  private async findFolder(name: string, parent: string): Promise<string | null> {
    const query = `mimeType='${FOLDER_MIME}' and name='${q(name)}' and '${q(parent)}' in parents and trashed=false`;
    const res = await this.api.json<{ files: DriveFile[] }>({
      method: "GET",
      url: `${API}/files?q=${encodeURIComponent(query)}&fields=files(id)&spaces=drive&pageSize=10`,
    });
    return res.files[0]?.id ?? null;
  }

  private async createFolder(name: string, parent: string): Promise<string> {
    const f = await this.api.json<DriveFile>({
      method: "POST",
      url: `${API}/files?fields=id`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, parents: [parent] }),
    });
    return f.id;
  }

  private async ensureVaultFolder(): Promise<string> {
    if (this.vaultFolderId) return this.vaultFolderId;
    const root = (await this.findFolder(GDRIVE_ROOT_FOLDER, "root")) ??
      (await this.createFolder(GDRIVE_ROOT_FOLDER, "root"));
    const vault = (await this.findFolder(this.remoteFolder, root)) ??
      (await this.createFolder(this.remoteFolder, root));
    this.vaultFolderId = vault;
    this.folders.set("", Promise.resolve(vault));
    return vault;
  }

  /** Memoised per path so parallel uploads never create duplicate folders. */
  private ensureFolder(dir: string): Promise<string> {
    const known = this.folders.get(dir);
    if (known) return known;
    const p = (async () => {
      const slash = dir.lastIndexOf("/");
      const parentDir = slash < 0 ? "" : dir.slice(0, slash);
      const name = dir.slice(slash + 1);
      const parent = parentDir ? await this.ensureFolder(parentDir) : await this.ensureVaultFolder();
      return (await this.findFolder(name, parent)) ?? (await this.createFolder(name, parent));
    })();
    p.catch(() => this.folders.delete(dir));
    this.folders.set(dir, p);
    return p;
  }

  async list(): Promise<Map<string, RemoteEntry>> {
    const vaultId = await this.ensureVaultFolder();
    const all: DriveFile[] = [];
    let pageToken = "";
    do {
      const res = await this.api.json<{ files: DriveFile[]; nextPageToken?: string }>({
        method: "GET",
        url: `${API}/files?q=${encodeURIComponent("trashed=false")}&spaces=drive&pageSize=1000` +
          `&fields=${encodeURIComponent(`nextPageToken,files(${FILE_FIELDS})`)}` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""),
      });
      all.push(...res.files);
      pageToken = res.nextPageToken ?? "";
    } while (pageToken);

    const byId = new Map(all.map((f) => [f.id, f]));
    const pathCache = new Map<string, string | null>([[vaultId, ""]]);
    const pathOf = (id: string, depth = 0): string | null => {
      if (pathCache.has(id)) return pathCache.get(id)!;
      const f = byId.get(id);
      const parent = f?.parents?.[0];
      if (!f || !parent || depth > 64) return null;
      const parentPath = pathOf(parent, depth + 1);
      const p = parentPath === null ? null : parentPath ? `${parentPath}/${f.name}` : f.name;
      pathCache.set(id, p);
      return p;
    };

    const out = new Map<string, RemoteEntry & { version: number }>();
    for (const f of all) {
      const p = pathOf(f.id);
      if (p === null || p === "") continue;
      if (f.mimeType === FOLDER_MIME) {
        if (!this.folders.has(p)) this.folders.set(p, Promise.resolve(f.id));
        continue;
      }
      if (f.mimeType.startsWith("application/vnd.google-apps.")) continue; // Docs/Sheets: no bytes
      // Two devices racing can leave duplicate names; keep the newest.
      const version = Number(f.version ?? 0);
      const prev = out.get(p);
      if (!prev || version > prev.version) out.set(p, { ...toEntry(f), version });
    }
    return new Map([...out].map(([p, { version: _v, ...e }]) => [p, e]));
  }

  async download(_path: string, entry: RemoteEntry): Promise<Uint8Array> {
    const res = await this.api.request({ method: "GET", url: `${API}/files/${encodeURIComponent(entry.id)}?alt=media` });
    return res.body;
  }

  async upload(path: string, bytes: Uint8Array, existing?: RemoteEntry): Promise<RemoteEntry> {
    const slash = path.lastIndexOf("/");
    const name = path.slice(slash + 1);
    if (existing) {
      // Drive has no If-Match on media updates: check nobody else wrote first.
      const cur = await this.api.json<DriveFile>({
        method: "GET",
        url: `${API}/files/${encodeURIComponent(existing.id)}?fields=${FILE_FIELDS}`,
      });
      if (toEntry(cur).rev !== existing.rev) throw new RemoteChangedError(path);
      return this.send("PATCH", `${UPLOAD}/files/${encodeURIComponent(existing.id)}`, {}, bytes);
    }
    const parent = await this.ensureFolder(slash < 0 ? "" : path.slice(0, slash));
    return this.send("POST", `${UPLOAD}/files`, { name, parents: [parent] }, bytes);
  }

  private async send(
    method: "POST" | "PATCH",
    base: string,
    meta: Record<string, unknown>,
    bytes: Uint8Array,
  ): Promise<RemoteEntry> {
    const fields = `fields=${encodeURIComponent(FILE_FIELDS)}`;
    if (bytes.length <= SIMPLE_UPLOAD_MAX) {
      const boundary = `grimoire-${Math.random().toString(36).slice(2)}`;
      const body = concatBytes([
        utf8(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
          `--${boundary}\r\nContent-Type: application/octet-stream\r\n\r\n`),
        bytes,
        utf8(`\r\n--${boundary}--`),
      ]);
      const f = await this.api.json<DriveFile>({
        method,
        url: `${base}?uploadType=multipart&${fields}`,
        headers: { "Content-Type": `multipart/related; boundary=${boundary}` },
        body,
      });
      return toEntry(f);
    }
    // Resumable session for large attachments.
    const start = await this.api.request({
      method,
      url: `${base}?uploadType=resumable&${fields}`,
      headers: {
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Type": "application/octet-stream",
        "X-Upload-Content-Length": String(bytes.length),
      },
      body: JSON.stringify(meta),
    });
    const location = start.headers["location"];
    if (!location) throw new Error("Drive didn't return an upload session");
    const f = await this.api.json<DriveFile>({
      method: "PUT",
      url: location,
      headers: { "Content-Type": "application/octet-stream" },
      body: bytes,
    });
    return toEntry(f);
  }

  async remove(_path: string, entry: RemoteEntry): Promise<void> {
    await this.api.request({
      method: "PATCH",
      url: `${API}/files/${encodeURIComponent(entry.id)}`,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trashed: true }),
    });
  }
}
