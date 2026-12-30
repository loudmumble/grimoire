import { describe, it, expect, vi, beforeEach } from "vitest";
import { useStore, type Note } from "@/store";

const mockInvoke = vi.fn();
const mockGetSecret = vi.fn();
const mockGetLiveNoteContent = vi.fn();

vi.mock("@/lib/bridge", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
  getBridge: () => ({ platform: "electron" }),
}));

vi.mock("@/lib/secrets", () => ({
  getSecret: (...args: unknown[]) => mockGetSecret(...args),
}));

vi.mock("@/lib/liveContent", () => ({
  getLiveNoteContent: (...args: unknown[]) => mockGetLiveNoteContent(...args),
}));

vi.mock("@/components/ui/AppDialog", () => ({
  appConfirm: vi.fn().mockResolvedValue(true),
}));

import {
  clearAutoTriggerCache,
  triggerAutoTagWebhooks,
} from "@/lib/connectors/outboundDispatch";

describe("outboundDispatch triggerAutoTagWebhooks", () => {
  const note: Note = {
    id: "note-1",
    title: "Standup",
    content: "",
    path: "Standup.md",
    tags: ["share"],
    createdAt: 1,
    updatedAt: 1,
    wordCount: 5,
  };

  beforeEach(() => {
    clearAutoTriggerCache();
    mockInvoke.mockReset();
    mockGetSecret.mockReset();
    mockGetLiveNoteContent.mockReset();
    mockGetSecret.mockResolvedValue("https://hooks.slack.com/services/T1/B1/XYZ");
    mockGetLiveNoteContent.mockResolvedValue("# Mutated live content #private");

    useStore.setState({
      vaultPath: "/vault",
      vaultName: "TestVault",
      outboundRedactSecrets: true,
      outboundWebhooks: [
        {
          id: "wh-1",
          name: "Slack",
          format: "slack",
          mode: "summary",
          enabled: true,
          autoTriggerTag: "share",
          hasAuthHeader: false,
        },
      ],
    });
  });

  it("uses savedContent snapshot rather than reading live content and retries after failure", async () => {
    const saved = "# Standup\n\n## Summary\n\nShipped v1 #share\n";

    // First attempt fails (ok: false) -> should NOT permanently cache hash
    let resolveFirst!: (val: unknown) => void;
    mockInvoke.mockImplementationOnce(
      () => new Promise((r) => { resolveFirst = r; }),
    );

    await triggerAutoTagWebhooks("/vault", note, saved);
    // Concurrent duplicate while first is still in flight is suppressed
    await triggerAutoTagWebhooks("/vault", note, saved);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockGetLiveNoteContent).not.toHaveBeenCalled();
    expect(mockInvoke.mock.calls[0][1].content).toBe(saved);

    resolveFirst({ ok: false, status: 500, format: "slack", redactedCount: 0, error: "HTTP 500" });
    await new Promise((r) => setTimeout(r, 10));

    // Retry with same savedContent should proceed after failure
    mockInvoke.mockResolvedValueOnce({ ok: true, status: 200, format: "slack", redactedCount: 0 });
    await triggerAutoTagWebhooks("/vault", note, saved);
    await new Promise((r) => setTimeout(r, 10));
    expect(mockInvoke).toHaveBeenCalledTimes(2);

    // Subsequent trigger with same savedContent is now deduplicated after ok: true
    await triggerAutoTagWebhooks("/vault", note, saved);
    await new Promise((r) => setTimeout(r, 10));
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it("does not let an older out-of-order completion overwrite the newest delivered hash", async () => {
    const contentA = "# Standup\n\nSnapshot A #share\n";
    const contentB = "# Standup\n\nSnapshot B #share\n";

    let resolveA!: (val: unknown) => void;
    let resolveB!: (val: unknown) => void;
    mockInvoke
      .mockImplementationOnce(() => new Promise((r) => { resolveA = r; }))
      .mockImplementationOnce(() => new Promise((r) => { resolveB = r; }));

    await triggerAutoTagWebhooks("/vault", note, contentA);
    await triggerAutoTagWebhooks("/vault", note, contentB);
    expect(mockInvoke).toHaveBeenCalledTimes(2);

    // B succeeds first, then A succeeds out-of-order later
    resolveB({ ok: true, status: 200, format: "slack", redactedCount: 0 });
    await new Promise((r) => setTimeout(r, 10));
    resolveA({ ok: true, status: 200, format: "slack", redactedCount: 0 });
    await new Promise((r) => setTimeout(r, 10));

    // Re-triggering with newest delivered content B must still be skipped
    await triggerAutoTagWebhooks("/vault", note, contentB);
    await new Promise((r) => setTimeout(r, 10));
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });
});
