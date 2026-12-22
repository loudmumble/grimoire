import { createElement as h, useState, useEffect } from "react";
import type React from "react";
import { loadExcalidraw } from "@/lib/loadExcalidraw";
import type { GrimoirePlugin } from "@/lib/plugins";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import { getActiveEditorView, getActiveMarkdown } from "@/components/editor/editorViewRef";
import { cleanContent } from "@/lib/cleanContent";
import { isLightTheme } from "@/lib/lazyRender";
import { appPrompt } from "@/components/ui/AppDialog";

/**
 * Insert an `![[name]]` embed for a drawing into the active note and persist
 * it to the store AND disk immediately.
 *
 * Milkdown's markdownUpdated listener is debounced 200ms; if the caller
 * navigates to another tab right after inserting (the "new drawing" flow),
 * the editor unmounts before the debounce fires and the insertion is lost.
 * So we serialize the document synchronously via getActiveMarkdown() and
 * write through ourselves instead of relying on the listener.
 */
async function insertDrawingRef(
  note: { id: string; path: string; content: string },
  displayName: string,
  vaultPath: string,
): Promise<void> {
  const refText = `![[${displayName}]]`;
  const view = getActiveEditorView();
  let newContent: string | null = null;

  if (view) {
    try {
      const { $from } = view.state.selection;
      // Insert as a proper paragraph block after the block containing the
      // cursor — raw text nodes with embedded \n serialize unpredictably.
      const insertPos = $from.depth >= 1 ? $from.after(1) : view.state.doc.content.size;
      const paragraph = view.state.schema.nodes.paragraph.create(null, view.state.schema.text(refText));
      view.dispatch(view.state.tr.insert(insertPos, paragraph));
      const md = getActiveMarkdown();
      if (md !== null) newContent = cleanContent(md);
    } catch (err) {
      console.warn("[grimoire] excalidraw: editor insert failed, falling back to append:", err);
      newContent = null;
    }
  }

  if (newContent === null) {
    const currentContent = useStore.getState().noteContent.get(note.id) ?? note.content;
    newContent = currentContent.trimEnd() + `\n\n${refText}\n`;
  }

  const store = useStore.getState();
  const words = newContent.trim().split(/\s+/).filter(Boolean).length;
  store.updateNote(note.id, { content: newContent, wordCount: words });
  store.forceSetNoteContent(note.id, newContent);

  try {
    await invoke("write_file", { vault: vaultPath, path: note.path, content: newContent });
    useStore.getState().markSaved(note.id);
  } catch (err) {
    console.warn(`[grimoire] excalidraw: failed to persist "${note.id}":`, err);
    useStore.getState().markUnsaved(note.id);
  }
}

interface ExcalidrawScene {
  version: number;
  type?: string;
  source?: string;
  elements: unknown[];
  appState: {
    viewBackgroundColor: string;
    gridSize: number;
    theme?: string;
    [key: string]: unknown;
  };
}

function defaultScene(): ExcalidrawScene {
  return {
    version: 2,
    type: "excalidraw",
    source: "grimoire",
    elements: [],
    appState: {
      viewBackgroundColor: "#ffffff",
      gridSize: 20,
      theme: "light",
    },
  };
}

function sceneToMarkdown(scene: ExcalidrawScene): string {
  return JSON.stringify(scene, null, 2);
}

export function ExcalidrawInlineRenderer({ filePath, theme }: { filePath: string; theme: string }) {
  const [ExcalidrawComponent, setExcalidrawComponent] = useState<unknown>(null);
  const [scene, setScene] = useState<ExcalidrawScene | null>(null);
  const [error, setError] = useState<string | null>(null);
  const vaultPath = useStore((s) => s.vaultPath);

  useEffect(() => {
    const load = async () => {
      try {
        const excalidraw = await loadExcalidraw();
        setExcalidrawComponent(() => excalidraw.Excalidraw);
      } catch {
        setError("Failed to load Excalidraw");
      }
    };
    load();
  }, []);

  useEffect(() => {
    if (!filePath) return;
    let cancelled = false;
    const loadScene = async () => {
      try {
        const store = useStore.getState();
        const candidates = [filePath, filePath.replace(/\.excalidraw$/, "")];
        let scene: ExcalidrawScene | null = null;

        for (const id of candidates) {
          const note = store.notes.find((n) => n.id === id);
          if (note) {
            const content = store.noteContent.get(note.id) ?? note.content;
            if (content) {
              try {
                scene = JSON.parse(content) as ExcalidrawScene;
                if (scene?.elements) break;
              } catch { /* not valid JSON, skip */ }
            }
          }
        }

        if (!scene && vaultPath) {
          for (const p of candidates) {
            try {
              const raw = await invoke<string>("read_file", { vault: vaultPath, path: p });
              if (cancelled) return;
              scene = JSON.parse(raw) as ExcalidrawScene;
              if (scene?.elements) break;
            } catch { /* try next candidate */ }
          }
        }

        if (cancelled) return;
        if (scene) {
          setScene(scene);
        } else {
          setError(`Drawing not found: ${filePath}`);
        }
      } catch (err) {
        if (!cancelled) {
          console.error(`[grimoire] ExcalidrawInlineRenderer: failed to load "${filePath}":`, err);
          setError(`Drawing not found: ${filePath}`);
        }
      }
    };
    loadScene();
    return () => { cancelled = true; };
  }, [vaultPath, filePath]);

  // Dark unless the theme is a known light one — a hardcoded dark-list
  // missed "glass" and every newly added dark theme.
  const isDark = !isLightTheme(theme);

  if (error) {
    return h("div", {
      style: { padding: "16px", background: "rgba(235,111,146,0.1)", border: "1px solid var(--red)", borderRadius: 6, color: "var(--red)", fontSize: 13 },
    }, error);
  }

  if (!scene || !ExcalidrawComponent) {
    return h("div", {
      style: { padding: "40px", textAlign: "center", color: "var(--muted)", fontSize: 12 },
    }, "Loading drawing...");
  }

  const comp = ExcalidrawComponent as React.ComponentType<Record<string, unknown>>;

  return h("div", {
    style: { border: "1px solid var(--overlay)", borderRadius: 6, overflow: "hidden", height: 500 },
  },
    h(comp, {
      viewModeEnabled: true,
      initialData: {
        elements: scene.elements,
        appState: {
          viewBackgroundColor: scene.appState.viewBackgroundColor,
          gridSize: scene.appState.gridSize,
          theme: isDark ? "dark" : "light",
          collaborators: [],
        },
      },
      UIOptions: {
        canvasActions: {
          loadScene: false,
          saveToActiveFile: false,
          toggleTheme: false,
          export: false,
        },
      },
    })
  );
}


export const excalidrawPlugin: GrimoirePlugin = {
  id: "excalidraw",
  name: "Excalidraw",
  version: "3.0.0",
  onLoad(api) {
    api.registerRibbonIcon(
      "excalidraw-ribbon",
      `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>`,
      "Excalidraw: New drawing",
      async () => {
        const vaultPath = api.getVaultPath();
        if (!vaultPath) {
          api.showNotice("No vault open");
          return;
        }

        const scene = defaultScene();
        const content = sceneToMarkdown(scene);
        const timestamp = Date.now();
        const activeNote = api.getActiveNote();
        const loc = useStore.getState().excalidrawLocation;
        let folder: string;
        if (loc === "specific-folder") {
          folder = useStore.getState().excalidrawFolderPath;
        } else if (loc === "same-folder" && activeNote?.path.includes("/")) {
          folder = activeNote.path.split("/").slice(0, -1).join("/");
        } else {
          folder = "";
        }
        const filename = folder ? `${folder}/drawing-${timestamp}.excalidraw` : `drawing-${timestamp}.excalidraw`;

        try {
          await invoke("write_file", { vault: vaultPath, path: filename, content });
        } catch {
          api.showNotice("Failed to create drawing file");
          return;
        }

        const words = content.trim().split(/\s+/).filter(Boolean).length;
        const now = Date.now();
        useStore.getState().addNote({
          id: filename,
          title: `drawing-${timestamp}`,
          content,
          path: filename,
          tags: [],
          createdAt: now,
          updatedAt: now,
          wordCount: words,
        });

        if (activeNote && activeNote.id !== filename) {
          const displayName = filename.replace(/\.excalidraw$/, "");
          // Persist the embed to store + disk BEFORE navigating — openTab
          // unmounts the editor and would otherwise discard the insertion.
          await insertDrawingRef(activeNote, displayName, vaultPath);
        }

        useStore.getState().openNoteRespectingSetting(filename);

        api.showNotice("Excalidraw drawing created");
      }
    );

    api.registerCommand(
      "excalidraw-insert",
      "Excalidraw: Insert drawing reference",
      async () => {
        const activeNote = api.getActiveNote();
        if (!activeNote) {
          api.showNotice("No active note");
          return;
        }
        const vaultPath = api.getVaultPath();
        if (!vaultPath) {
          api.showNotice("No vault open");
          return;
        }

        const input = await appPrompt("Enter drawing filename (without .excalidraw):");
        if (!input) return;

        const filename = input.endsWith(".excalidraw") ? input : `${input}.excalidraw`;
        const displayName = filename.replace(/\.excalidraw$/, "");
        await insertDrawingRef(activeNote, displayName, vaultPath);
        getActiveEditorView()?.focus();
      }
    );

    api.registerCommand(
      "excalidraw-open",
      "Excalidraw: Open drawing",
      async () => {
        const notes = api.getNotes().filter((n) => n.path.endsWith(".excalidraw"));
        if (notes.length === 0) {
          api.showNotice("No Excalidraw drawings found");
          return;
        }
        const names = notes.map((n) => n.path).join("\n");
        const input = await appPrompt(`Enter drawing filename:\n\nAvailable:\n${names}`);
        if (input) {
          const filename = input.endsWith(".excalidraw") ? input : `${input}.excalidraw`;
          const note = notes.find((n) => n.path === filename);
          if (note) {
            useStore.getState().openNoteRespectingSetting(note.id);
          } else {
            api.showNotice(`Drawing "${filename}" not found`);
          }
        }
      }
    );
  },
};
