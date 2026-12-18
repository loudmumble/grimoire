/**
 * OneDrive provider (Microsoft Graph, Files.ReadWrite.AppFolder scope).
 *
 * Layout: OneDrive / Apps / <app name> / <remote folder> / …vault tree.
 * The app folder ("special/approot") is created by OneDrive on first use and
 * is the only part of the drive this app can see. Works with personal and
 * work/school accounts.
 */

import { ApiClient } from "./api";
import type { RemoteEntry, RemoteProvider } from "./types";
import { HttpError, RemoteChangedError } from "./types";

const GRAPH = "https://graph.microsoft.com/v1.0";
const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024;
const CHUNK = 320 * 1024 * 10; // must be a multiple of 320 KiB

interface DriveItem {
  id: string;
  name: string;
  size?: number;
  cTag?: string;
  eTag?: string;
  file?: unknown;
  folder?: { childCount?: number };
  "@microsoft.graph.downloadUrl"?: string;
}

const SELECT = "id,name,size,file,folder,cTag,eTag";

function enc(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

function toEntry(i: DriveItem): RemoteEntry {
  return { id: i.id, rev: i.cTag ?? i.eTag ?? "", size: i.size ?? 0, etag: i.eTag };
}

export class OneDriveProvider implements RemoteProvider {
  readonly id = "onedrive" as const;

  constructor(private api: ApiClient, private remoteFolder: string) {
    if (!remoteFolder || /[\\/]/.test(remoteFolder)) throw new Error("Remote folder name must be a single folder name");
  }

  private itemUrl(path: string): string {
    return `${GRAPH}/me/drive/special/approot:/${enc(`${this.remoteFolder}/${path}`)}:`;
  }

  async list(): Promise<Map<string, RemoteEntry>> {
    const out = new Map<string, RemoteEntry>();
    let root: DriveItem;
    try {
      root = await this.api.json<DriveItem>({
        method: "GET",
        url: `${GRAPH}/me/drive/special/approot:/${enc(this.remoteFolder)}?$select=id,folder`,
      });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return out; // nothing synced yet
      throw err;
    }
    const queue: { id: string; prefix: string }[] = [{ id: root.id, prefix: "" }];
    while (queue.length) {
      const { id, prefix } = queue.shift()!;
      let url: string | undefined = `${GRAPH}/me/drive/items/${encodeURIComponent(id)}/children?$top=200&$select=${SELECT}`;
      while (url) {
        const page: { value: DriveItem[]; "@odata.nextLink"?: string } = await this.api.json({ method: "GET", url });
        for (const item of page.value) {
          const p = prefix ? `${prefix}/${item.name}` : item.name;
          if (item.folder) queue.push({ id: item.id, prefix: p });
          else if (item.file) out.set(p, toEntry(item));
        }
        url = page["@odata.nextLink"];
      }
    }
    return out;
  }

  async download(_path: string, entry: RemoteEntry): Promise<Uint8Array> {
    const item = await this.api.json<DriveItem>({
      method: "GET",
      url: `${GRAPH}/me/drive/items/${encodeURIComponent(entry.id)}?$select=id,@microsoft.graph.downloadUrl`,
    });
    const url = item["@microsoft.graph.downloadUrl"];
    if (!url) throw new Error("OneDrive didn't return a download link");
    // Pre-authenticated short-lived URL: must be fetched WITHOUT the bearer token.
    return (await this.api.raw({ method: "GET", url })).body;
  }

  async upload(path: string, bytes: Uint8Array, existing?: RemoteEntry): Promise<RemoteEntry> {
    // If-Match on replace / "fail" on create: lose the race loudly, never silently.
    const guard: Record<string, string> = existing?.etag ? { "If-Match": existing.etag } : {};
    try {
      if (bytes.length <= SIMPLE_UPLOAD_MAX) {
        const behavior = existing ? "replace" : "fail";
        const item = await this.api.json<DriveItem>({
          method: "PUT",
          url: `${this.itemUrl(path)}/content?@microsoft.graph.conflictBehavior=${behavior}`,
          headers: { "Content-Type": "application/octet-stream", ...guard },
          body: bytes,
        });
        return toEntry(item);
      }
      const session = await this.api.json<{ uploadUrl: string }>({
        method: "POST",
        url: `${this.itemUrl(path)}/createUploadSession`,
        headers: { "Content-Type": "application/json", ...guard },
        body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": existing ? "replace" : "fail" } }),
      });
      let last: DriveItem | null = null;
      for (let start = 0; start < bytes.length; start += CHUNK) {
        const end = Math.min(start + CHUNK, bytes.length);
        const res = await this.api.raw({
          method: "PUT",
          url: session.uploadUrl,
          headers: { "Content-Range": `bytes ${start}-${end - 1}/${bytes.length}` },
          body: bytes.subarray(start, end),
        });
        if (end === bytes.length) last = JSON.parse(new TextDecoder().decode(res.body)) as DriveItem;
      }
      if (!last) throw new Error("OneDrive upload session ended without an item");
      return toEntry(last);
    } catch (err) {
      if (err instanceof HttpError && (err.status === 409 || err.status === 412)) throw new RemoteChangedError(path);
      throw err;
    }
  }

  async remove(_path: string, entry: RemoteEntry): Promise<void> {
    try {
      await this.api.request({ method: "DELETE", url: `${GRAPH}/me/drive/items/${encodeURIComponent(entry.id)}` });
    } catch (err) {
      if (err instanceof HttpError && err.status === 404) return; // already gone
      throw err;
    }
  }
}
