import { describe, it, expect } from "vitest";
import { processAudioInbox, isAudioPath, type AudioInboxDeps } from "../connectors/audioInbox";
import type { AIRoleConfig } from "../aiClient";

const DUMMY_AI: AIRoleConfig = {
  provider: { type: "ollama", baseUrl: "http://localhost:11434", apiKey: "" },
  model: "llama3.2",
};

describe("Local Audio Watch-Folder Auto-Pipeline (Route C)", () => {
  it("recognizes supported audio extensions", () => {
    expect(isAudioPath("inbox/audio/meeting.m4a")).toBe(true);
    expect(isAudioPath("inbox/audio/clip.MP3")).toBe(true);
    expect(isAudioPath("inbox/audio/notes.md")).toBe(false);
  });

  it("transcribes, summarizes, writes notes, and skips already-processed audio files", async () => {
    const writtenNotes = new Map<string, string>();
    let manifest: Record<string, string> = {};
    let transcribeCalls = 0;

    const deps: AudioInboxDeps = {
      listVaultFiles: async () => [
        { path: "inbox/audio/standup.m4a", size: 1024, modified: 100 },
        { path: "inbox/audio/readme.md", size: 50, modified: 100 },
        { path: "other/voice.mp3", size: 2048, modified: 100 },
      ],
      readBinary: async (_v, rel) => ({
        base64: "UklGRg==",
        name: rel.split("/").pop() ?? "audio.m4a",
      }),
      readManifest: async () => ({ ...manifest }),
      writeManifest: async (_v, m) => { manifest = { ...m }; },
      writeNote: async (_v, rel, content) => { writtenNotes.set(rel, content); },
      transcribe: async () => {
        transcribeCalls++;
        return "We need to finish the Q4 launch checklist by Friday.";
      },
      summarizeText: async () => "- [ ] Finish Q4 launch checklist by Friday",
    };

    const config = {
      vaultPath: "/tmp/vault",
      inboxFolder: "inbox/audio",
      targetFolder: "Plaud",
      summarize: true,
      transcribeAI: DUMMY_AI,
      agentAI: DUMMY_AI,
    };

    // First run processes standup.m4a (ignores readme.md and other/voice.mp3)
    const run1 = await processAudioInbox(config, deps);
    expect(run1.processed).toBe(1);
    expect(run1.skipped).toBe(0);
    expect(run1.errors).toEqual([]);
    expect(transcribeCalls).toBe(1);
    expect(writtenNotes.size).toBe(1);

    const [notePath, markdown] = Array.from(writtenNotes.entries())[0];
    expect(notePath).toMatch(/^Plaud\/\d{4}-\d{2}-\d{2} - standup\.md$/);
    expect(markdown).toContain("![[inbox/audio/standup.m4a]]");
    expect(markdown).toContain("- [ ] Finish Q4 launch checklist by Friday");
    expect(markdown).toContain("We need to finish the Q4 launch checklist by Friday.");

    // Second run skips the already-processed file without calling Whisper again
    const run2 = await processAudioInbox(config, deps);
    expect(run2.processed).toBe(0);
    expect(run2.skipped).toBe(1);
    expect(transcribeCalls).toBe(1);
  });
});
