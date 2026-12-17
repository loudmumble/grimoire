import { describe, it, expect, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));

import { isAllowedSyncUrl } from "../cloudSync";

describe("cloud sync HTTPS proxy allowlist", () => {
  it("allows only the Google / Microsoft sync hosts over https", () => {
    expect(isAllowedSyncUrl("https://www.googleapis.com/drive/v3/files")).toBe(true);
    expect(isAllowedSyncUrl("https://oauth2.googleapis.com/token")).toBe(true);
    expect(isAllowedSyncUrl("https://login.microsoftonline.com/common/oauth2/v2.0/token")).toBe(true);
    expect(isAllowedSyncUrl("https://graph.microsoft.com/v1.0/me/drive")).toBe(true);
    expect(isAllowedSyncUrl("https://public.am.files.1drv.com/x")).toBe(true);
    expect(isAllowedSyncUrl("https://contoso-my.sharepoint.com/upload")).toBe(true);

    expect(isAllowedSyncUrl("http://www.googleapis.com/drive/v3/files")).toBe(false);
    expect(isAllowedSyncUrl("https://evilgoogleapis.com/")).toBe(false);
    expect(isAllowedSyncUrl("https://googleapis.com.evil.net/")).toBe(false);
    expect(isAllowedSyncUrl("https://user:pw@graph.microsoft.com/")).toBe(false);
    expect(isAllowedSyncUrl("https://graph.microsoft.com:8443/")).toBe(false);
    expect(isAllowedSyncUrl("https://127.0.0.1/")).toBe(false);
    expect(isAllowedSyncUrl("not a url")).toBe(false);
  });
});
