/**
 * Local Audio Watch-Folder Auto-Pipeline (Plaud Route C).
 *
 * Scans a configurable vault folder (default: `inbox/audio/`) for new audio
 * recordings (`.mp3`, `.m4a`, `.wav`, `.ogg`, `.flac`, `.webm`), transcribes
 * them via the user's configured `transcribeAI` (e.g. local Whisper), optionally
 * generates a structured summary + action items via `agentAI`, and writes an
 * idempotent Markdown note with an embedded audio player (`![[...]]`).
 *
 * Processed files are recorded in `.grimoire/audio-ingested.json` so they are
 * never transcribed twice.
 */

import { invoke } from "@/lib/bridge";
import { transcribeAudio, streamChat, type AIRoleConfig } from "@/lib/aiClient";
import { formatIngestedNote, sanitizeVaultFolder } from "@/lib/connectors/ingestNote";
import {
  buildUntrustedDataSystemRule,
  createPromptBoundary,
  encapsulateUntrustedData,
  stripRemoteMarkdownImages,
} from "@/lib/security";

export const AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".m4a",
  ".wav",
  ".ogg",
  ".flac",
  ".aac",
  ".webm",
  ".mp4",
]);

export interface AudioInboxConfig {
  vaultPath: string;
  inboxFolder: string;
  targetFolder: string;
  summarize: boolean;
  transcribeAI: AIRoleConfig;
  agentAI: AIRoleConfig;
}

export interface AudioInboxDeps {
  listVaultFiles: (vault: string) => Promise<Array<{ path: string; size?: number; modified?: number }>>;
  readBinary: (vault: string, relPath: string) => Promise<{ base64: string; name: string }>;
  readManifest: (vault: string) => Promise<Record<string, string>>;
  writeManifest: (vault: string, manifest: Record<string, string>) => Promise<void>;
  readNote?: (vault: string, relPath: string) => Promise<string | undefined>;
  writeNote: (vault: string, relPath: string, content: string) => Promise<void>;
  transcribe: (cfg: AIRoleConfig, base64: string, filename: string) => Promise<string>;
  summarizeText: (cfg: AIRoleConfig, transcript: string, title: string) => Promise<string>;
}

const MANIFEST_PATH = ".grimoire/audio-ingested.json";

export function isAudioPath(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  if (dot < 0) return false;
  return AUDIO_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

async function defaultSummarize(cfg: AIRoleConfig, transcript: string, title: string): Promise<string> {
  const boundary = createPromptBoundary("grimoire_audio_transcript");
  const enc = encapsulateUntrustedData(
    transcript,
    boundary,
    { title, trust: "external-ingested", source: "audio-inbox", kind: "transcript" },
    { sanitize: true, redact: true, maxChars: 24_000 },
  );
  const systemPrompt =
    "You summarize audio transcripts into concise Markdown bullet-point key takeaways and action items as Markdown checkboxes (- [ ] ...).\n\n" +
    buildUntrustedDataSystemRule(boundary);
  const userPrompt =
    "Summarize the enclosed audio transcript. Return only concise takeaways and action items.\n\n" +
    enc.wrapped;
  let out = "";
  for await (const chunk of streamChat(cfg, [
    { role: "system", content: systemPrompt },
    { role: "user", content: userPrompt },
  ])) {
    out += chunk;
  }
  return stripRemoteMarkdownImages(out.trim());
}

export function createDefaultAudioInboxDeps(): AudioInboxDeps {
  return {
    listVaultFiles: async (vault) => {
      const files = await invoke<Array<{ path: string; size?: number; modified?: number; is_dir?: boolean }>>("list_vault_files", {
        path: vault,
        detectAllExtensions: true,
        showHiddenFolders: false,
        showHiddenFiles: false,
      });
      return Array.isArray(files) ? files.filter((f) => !f.is_dir) : [];
    },
    readBinary: async (vault, relPath) => {
      return invoke<{ base64: string; name: string }>("read_binary_file", { vault, path: relPath });
    },
    readManifest: async (vault) => {
      try {
        const raw = await invoke<string>("read_file", { vault, path: MANIFEST_PATH });
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
      } catch {
        return {};
      }
    },
    writeManifest: async (vault, manifest) => {
      await invoke("write_file", {
        vault,
        path: MANIFEST_PATH,
        content: JSON.stringify(manifest, null, 2),
      });
    },
    readNote: async (vault, relPath) => {
      try {
        return await invoke<string>("read_file", { vault, path: relPath });
      } catch {
        return undefined;
      }
    },
    writeNote: async (vault, relPath, content) => {
      await invoke("write_file", { vault, path: relPath, content });
    },
    transcribe: transcribeAudio,
    summarizeText: defaultSummarize,
  };
}

export interface AudioInboxRunResult {
  processed: number;
  skipped: number;
  notes: string[];
  errors: Array<{ file: string; error: string }>;
}

/**
 * Scan `config.inboxFolder` inside `config.vaultPath` and process all
 * un-ingested audio files into Markdown notes under `config.targetFolder`.
 */
export async function processAudioInbox(
  config: AudioInboxConfig,
  deps: AudioInboxDeps = createDefaultAudioInboxDeps(),
): Promise<AudioInboxRunResult> {
  const inboxPrefix = sanitizeVaultFolder(config.inboxFolder, "inbox/audio") + "/";
  const targetFolder = sanitizeVaultFolder(config.targetFolder, "Plaud");

  const allFiles = await deps.listVaultFiles(config.vaultPath);
  const audioFiles = allFiles.filter(
    (f) => f.path.startsWith(inboxPrefix) && isAudioPath(f.path),
  );

  const manifest = await deps.readManifest(config.vaultPath);
  const notes: string[] = [];
  const errors: Array<{ file: string; error: string }> = [];
  let skipped = 0;

  for (const file of audioFiles) {
    const fingerprint = `${file.size ?? 0}:${file.modified ?? 0}`;
    if (manifest[file.path] === fingerprint) {
      skipped++;
      continue;
    }

    try {
      const { base64, name } = await deps.readBinary(config.vaultPath, file.path);
      const transcript = await deps.transcribe(config.transcribeAI, base64, name);
      if (!transcript.trim()) {
        errors.push({ file: file.path, error: "Empty transcript returned" });
        continue;
      }

      const stem = name.replace(/\.[^.]+$/, "");
      let summary = "";
      if (config.summarize) {
        try {
          summary = await deps.summarizeText(config.agentAI, transcript, stem);
        } catch (sumErr) {
          // Don't drop the transcript if summarization fails
          console.warn(`[audioInbox] Summary failed for ${file.path}:`, sumErr);
        }
      }

      const ingestInput = {
        source: "audio-inbox" as const,
        externalId: `audio:${file.path}`,
        title: stem,
        folder: targetFolder,
        createdAt: new Date().toISOString(),
        tags: ["audio", "transcript"],
        audioEmbedPath: file.path,
        summary: summary || undefined,
        transcript,
      };
      const preview = formatIngestedNote(ingestInput);
      const existingContent = deps.readNote
        ? await deps.readNote(config.vaultPath, preview.relativePath).catch(() => undefined)
        : undefined;
      const { relativePath, markdown } = existingContent
        ? formatIngestedNote(ingestInput, existingContent)
        : preview;

      await deps.writeNote(config.vaultPath, relativePath, markdown);
      manifest[file.path] = fingerprint;
      await deps.writeManifest(config.vaultPath, manifest);
      notes.push(relativePath);
    } catch (err) {
      errors.push({
        file: file.path,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    processed: notes.length,
    skipped,
    notes,
    errors,
  };
}
