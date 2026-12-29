import { Sparkles, Expand, PenLine, Wand2, SpellCheck, Hash, MessageSquarePlus } from "lucide-react";
import type { MenuItemDef } from "@/components/ContextMenu";
import { streamChat, type AIRoleConfig, type ChatMessage } from "@/lib/aiClient";
import { buildGuardedTemplateMessages } from "@/lib/aiTemplates";
import { stripRemoteMarkdownImages } from "@/lib/security";
import { appPrompt } from "@/components/ui/AppDialog";

const ICON_SIZE = 14;

export interface EditorAIAdapter {
  /** Capture current selection (and any editor-specific coordinates) before async AI call. */
  capture: () => {
    hasSelection: boolean;
    selectionText: string;
    fallbackText: string;
    apply: (result: string, mode: "replace-or-insert" | "append-after") => boolean;
  } | null;
}

export interface EditorAIMenuOptions {
  presets: { id: string; name: string; prompt: string }[];
  inlineAI: AIRoleConfig;
  noteTitle?: string;
  noteContent?: string;
  noteFilename?: string;
  addToast?: (message: string, type?: "info" | "success" | "error" | "loading", duration?: number) => number;
  removeToast?: (id: number) => void;
}

async function runAIAction(
  label: string,
  adapter: EditorAIAdapter,
  inlineAI: AIRoleConfig,
  buildMessages: (text: string, hasSelection: boolean) => ChatMessage[],
  mode: "replace-or-insert" | "append-after",
  addToast?: EditorAIMenuOptions["addToast"],
  removeToast?: EditorAIMenuOptions["removeToast"],
): Promise<void> {
  const captured = adapter.capture();
  if (!captured) return;

  const targetText = captured.hasSelection ? captured.selectionText : captured.fallbackText;
  const messages = buildMessages(targetText, captured.hasSelection);
  if (messages.length === 0) return;

  const toastId = addToast?.(`Running ${label}…`, "loading");
  try {
    let result = "";
    for await (const chunk of streamChat(inlineAI, messages)) {
      result += chunk;
    }
    if (toastId !== undefined) removeToast?.(toastId);
    const trimmed = stripRemoteMarkdownImages(result.trim());
    if (!trimmed) {
      addToast?.(`${label} returned empty output.`, "info", 2500);
      return;
    }
    const applied = captured.apply(trimmed, mode);
    if (applied) {
      addToast?.(`${label} complete`, "success", 2000);
    } else {
      addToast?.(`${label} was not applied because the note changed. Please retry.`, "info", 3500);
    }
  } catch (err) {
    if (toastId !== undefined) removeToast?.(toastId);
    console.error(`AI ${label} error:`, err);
    addToast?.(`AI ${label} failed: ${err instanceof Error ? err.message : String(err)}`, "error", 4500);
  }
}

/**
 * Shared AI Agent & Custom Commands submenu used by WYSIWYG, Source, and Vim
 * editor context menus. Works both with a text selection (replacing selection)
 * and without a selection (operating on the current paragraph / note and
 * inserting at the cursor).
 */
export function buildEditorAISubmenu(
  adapter: EditorAIAdapter,
  opts: EditorAIMenuOptions,
): MenuItemDef[] {
  const { presets, inlineAI, noteTitle, noteContent, noteFilename, addToast, removeToast } = opts;

  const items: MenuItemDef[] = [
    {
      label: "Ask AI (Custom prompt)…",
      icon: <MessageSquarePlus size={ICON_SIZE} />,
      onClick: async () => {
        const captured = adapter.capture();
        if (!captured) return;
        const instruction = await appPrompt(
          captured.hasSelection
            ? "Custom AI instruction for selected text:"
            : "Custom AI instruction (inserts at cursor):",
        );
        if (!instruction?.trim()) return;
        const targetText = captured.hasSelection ? captured.selectionText : captured.fallbackText;
        const messages = buildGuardedTemplateMessages(instruction.trim(), {
          selection: targetText,
          title: noteTitle,
          content: noteContent,
          filename: noteFilename,
        });
        const toastId = addToast?.("Running custom AI prompt…", "loading");
        try {
          let result = "";
          for await (const chunk of streamChat(inlineAI, messages)) {
            result += chunk;
          }
          if (toastId !== undefined) removeToast?.(toastId);
          const trimmed = stripRemoteMarkdownImages(result.trim());
          if (!trimmed) {
            addToast?.("AI returned empty output.", "info", 2500);
            return;
          }
          const applied = captured.apply(trimmed, "replace-or-insert");
          if (applied) {
            addToast?.("Custom AI prompt complete", "success", 2000);
          } else {
            addToast?.("Custom AI prompt was not applied because the note changed. Please retry.", "info", 3500);
          }
        } catch (err) {
          if (toastId !== undefined) removeToast?.(toastId);
          console.error("Custom AI prompt error:", err);
          addToast?.(`AI prompt failed: ${err instanceof Error ? err.message : String(err)}`, "error", 4500);
        }
      },
    },
    { separator: true, label: "" },
    {
      label: "Summarize",
      icon: <Sparkles size={ICON_SIZE} />,
      onClick: () =>
        void runAIAction(
          "Summarize",
          adapter,
          inlineAI,
          (text) =>
            buildGuardedTemplateMessages("Summarize the following text concisely:\n\n{{selection}}", {
              selection: text,
              title: noteTitle,
              filename: noteFilename,
            }),
          "replace-or-insert",
          addToast,
          removeToast,
        ),
    },
    {
      label: "Expand",
      icon: <Expand size={ICON_SIZE} />,
      onClick: () =>
        void runAIAction(
          "Expand",
          adapter,
          inlineAI,
          (text) =>
            buildGuardedTemplateMessages("Expand and elaborate on the following text while keeping the same style:\n\n{{selection}}", {
              selection: text,
              title: noteTitle,
              filename: noteFilename,
            }),
          "replace-or-insert",
          addToast,
          removeToast,
        ),
    },
    {
      label: "Rewrite",
      icon: <PenLine size={ICON_SIZE} />,
      onClick: () =>
        void runAIAction(
          "Rewrite",
          adapter,
          inlineAI,
          (text) =>
            buildGuardedTemplateMessages("Rewrite the following text to improve clarity and flow while preserving the meaning:\n\n{{selection}}", {
              selection: text,
              title: noteTitle,
              filename: noteFilename,
            }),
          "replace-or-insert",
          addToast,
          removeToast,
        ),
    },
    {
      label: "Fix grammar & spelling",
      icon: <SpellCheck size={ICON_SIZE} />,
      onClick: () =>
        void runAIAction(
          "Fix grammar",
          adapter,
          inlineAI,
          (text) =>
            buildGuardedTemplateMessages(
              "Fix any grammar, spelling, and punctuation mistakes in the following text while preserving its meaning and Markdown formatting. Return only the corrected text:\n\n{{selection}}",
              {
                selection: text,
                title: noteTitle,
                filename: noteFilename,
              },
            ),
          "replace-or-insert",
          addToast,
          removeToast,
        ),
    },
    {
      label: "Suggest tags",
      icon: <Hash size={ICON_SIZE} />,
      onClick: () =>
        void runAIAction(
          "Suggest tags",
          adapter,
          inlineAI,
          (text) =>
            buildGuardedTemplateMessages(
              "Suggest 3 to 5 concise lowercase Markdown #tags for the following text. Return only the space-separated #tags:\n\n{{selection}}",
              {
                selection: text,
                title: noteTitle,
                filename: noteFilename,
              },
            ),
          "append-after",
          addToast,
          removeToast,
        ),
    },
  ];

  if (presets.length > 0) {
    items.push({ separator: true, label: "" });
    for (const preset of presets) {
      items.push({
        label: preset.name,
        icon: <Wand2 size={ICON_SIZE} />,
        onClick: () =>
          void runAIAction(
            preset.name,
            adapter,
            inlineAI,
            (text) =>
              buildGuardedTemplateMessages(preset.prompt, {
                selection: text,
                title: noteTitle,
                content: noteContent,
                filename: noteFilename,
              }),
            "replace-or-insert",
            addToast,
            removeToast,
          ),
      });
    }
  }

  return items;
}
