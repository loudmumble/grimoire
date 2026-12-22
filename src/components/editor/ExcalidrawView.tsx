import { createElement as h, useState, useCallback, useEffect, useRef } from "react";
import { loadExcalidraw } from "@/lib/loadExcalidraw";
import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import { isLightTheme } from "@/lib/lazyRender";

interface ExcalidrawScene {
  version: number;
  type?: string;
  source?: string;
  elements: unknown[];
  appState: {
    viewBackgroundColor: string;
    gridSize: number;
    theme?: string;
    currentItemFontFamily?: number;
    [key: string]: unknown;
  };
  files?: Record<string, unknown>;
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

export default function ExcalidrawView({ noteId }: { noteId: string }) {
  const [ExcalidrawComponent, setExcalidrawComponent] = useState<unknown>(null);
  const [scene, setScene] = useState<ExcalidrawScene | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const excalidrawAPIRef = useRef<unknown>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const vaultPath = useStore((s) => s.vaultPath);
  const note = useStore((s) => s.notes.find((n) => n.id === noteId) ?? null);
  const notePath = note?.path ?? null;
  const noteTitle = note?.title || "Untitled";
  const theme = useStore((s) => s.theme);
  const isDark = !isLightTheme(theme);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const excalidraw = await loadExcalidraw();
        if (!cancelled) setExcalidrawComponent(() => excalidraw.Excalidraw);
      } catch {
        if (!cancelled) setLoadError("Failed to load Excalidraw library");
      }
    };
    load();
    return () => { cancelled = true; };
  }, []);

  const loadScene = useCallback(async () => {
    if (!vaultPath || !notePath) return;
    setScene(null);
    setSceneError(null);
    setSaveError(null);
    try {
      const raw = await invoke<string>("read_file", { vault: vaultPath, path: notePath });
      if (!raw || !raw.trim()) {
        setScene(defaultScene());
        return;
      }
      const parsed = JSON.parse(raw) as ExcalidrawScene;
      if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.elements)) {
        throw new Error("Invalid Excalidraw scene format");
      }
      setScene(parsed);
    } catch (err) {
      setSceneError(err instanceof Error ? err.message : String(err));
    }
  }, [vaultPath, notePath]);

  useEffect(() => {
    void loadScene();
  }, [loadScene]);

  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const pendingSnapshotRef = useRef<string | null>(null);
  const dirtyRevRef = useRef(0);
  const savedRevRef = useRef(0);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const serializeCurrentScene = useCallback((): string | null => {
    if (!excalidrawAPIRef.current || sceneError) return null;
    const api = excalidrawAPIRef.current as {
      getSceneElements: () => unknown[];
      getAppState: () => Record<string, unknown>;
      getFiles?: () => Record<string, unknown>;
    };
    const elements = api.getSceneElements();
    const appState = api.getAppState();
    const files = typeof api.getFiles === "function" ? api.getFiles() : scene?.files;

    const sceneData: ExcalidrawScene = {
      version: 2,
      type: "excalidraw",
      source: "grimoire",
      elements,
      appState: {
        viewBackgroundColor: String(appState.viewBackgroundColor || "#ffffff"),
        gridSize: Number(appState.gridSize) || 20,
        theme: String(appState.theme || "light"),
        currentItemFontFamily: Number(appState.currentItemFontFamily),
      },
      ...(files && Object.keys(files).length > 0 ? { files } : {}),
    };
    return JSON.stringify(sceneData, null, 2);
  }, [scene, sceneError]);

  const handleSave = useCallback(async (preSerialized?: string | null) => {
    if (!vaultPath || !notePath || sceneError) return;
    if (useStore.getState().readOnlyNoteIds.includes(noteId)) return;

    if (savingRef.current) {
      // Queue another pass behind the active write so newer edits are never lost.
      pendingSaveRef.current = true;
      if (preSerialized != null) pendingSnapshotRef.current = preSerialized;
      return;
    }

    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    let overrideContent: string | null | undefined = preSerialized;
    try {
      while (true) {
        pendingSaveRef.current = false;
        const targetRev = dirtyRevRef.current;
        const snap = overrideContent ?? pendingSnapshotRef.current;
        overrideContent = undefined;
        pendingSnapshotRef.current = null;
        const content = snap ?? serializeCurrentScene();
        if (content == null) break;

        await invoke("write_file", { vault: vaultPath, path: notePath, content });
        if (targetRev > savedRevRef.current) savedRevRef.current = targetRev;
        const st = useStore.getState();
        if (st.vaultPath === vaultPath) {
          st.updateNote(noteId, { content, updatedAt: Date.now() });
          st.forceSetNoteContent(noteId, content);
        }

        if (!pendingSaveRef.current && pendingSnapshotRef.current == null && dirtyRevRef.current <= savedRevRef.current) {
          break;
        }
      }
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [vaultPath, notePath, noteId, sceneError, serializeCurrentScene]);

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const serializeRef = useRef(serializeCurrentScene);
  serializeRef.current = serializeCurrentScene;

  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
        autoSaveTimerRef.current = null;
      }
      if (dirtyRevRef.current > savedRevRef.current) {
        // Snapshot synchronously before Excalidraw unmounts so queued writes have the latest scene.
        const snapshot = serializeRef.current();
        void handleSaveRef.current(snapshot);
      }
    };
  }, [noteId]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        // Only intercept Ctrl+S if focus is inside an Excalidraw surface
        const active = document.activeElement as HTMLElement | null;
        if (!active?.closest(".excalidraw")) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (autoSaveTimerRef.current) {
          clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = null;
        }
        void handleSave();
      }
    };
    window.addEventListener("keydown", handler, true);
    return () => window.removeEventListener("keydown", handler, true);
  }, [handleSave]);

  if (loadError) {
    return h("div", {
      style: { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--red)", fontSize: 14 },
    }, loadError);
  }

  if (sceneError) {
    return h("div", {
      style: { flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 10, color: "var(--red)", fontSize: 13, padding: 20 },
    },
      h("div", null, `Failed to load "${noteTitle}.excalidraw": ${sceneError}`),
      h("button", {
        type: "button",
        onClick: () => { void loadScene(); },
        style: {
          padding: "5px 12px",
          borderRadius: 6,
          border: "1px solid var(--overlay)",
          background: "var(--surface0, var(--surface))",
          color: "var(--text)",
          cursor: "pointer",
          fontSize: 12,
        },
      }, "Retry"),
    );
  }

  if (!scene || !ExcalidrawComponent) {
    return h("div", {
      style: { flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 13 },
    }, "Loading Excalidraw...");
  }

  const Comp = ExcalidrawComponent as React.ComponentType<Record<string, unknown>>;

  return h("div", {
    ref: containerRef,
    style: {
      display: "flex",
      flexDirection: "column",
      width: "100%",
      height: "100%",
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
    },
  },
    h("div", {
      style: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "4px 12px",
        borderBottom: "1px solid var(--overlay)",
        background: "var(--surface)",
        fontSize: 11,
        color: "var(--muted)",
        zIndex: 10,
        flexShrink: 0,
        gap: 8,
      },
    },
      h("span", null, `${noteTitle}.excalidraw`),
      h("div", { style: { display: "flex", alignItems: "center", gap: 8 } },
        saveError
          ? h("span", { style: { color: "var(--red)", fontSize: 11 }, title: saveError }, `Save failed: ${saveError}`)
          : null,
        h("button", {
          type: "button",
          onClick: () => { void handleSave(); },
          disabled: saving,
          style: {
            fontSize: 11,
            padding: "2px 10px",
            borderRadius: 4,
            cursor: saving ? "wait" : "pointer",
            border: "1px solid var(--overlay)",
            background: "var(--surface0, var(--surface))",
            color: "var(--text)",
            opacity: saving ? 0.6 : 1,
          },
        }, saving ? "Saving..." : "Save (Ctrl+S)"),
      ),
    ),
    h("div", {
      style: {
        flex: 1,
        position: "relative",
        overflow: "hidden",
        minHeight: 0,
      },
    },
      h(Comp, {
        key: noteId,
        excalidrawAPI: (api: unknown) => {
          excalidrawAPIRef.current = api;
        },
        initialData: {
          elements: scene.elements,
          appState: {
            viewBackgroundColor: scene.appState.viewBackgroundColor,
            gridSize: scene.appState.gridSize,
            theme: isDark ? "dark" : "light",
            collaborators: new Map(),
          },
          ...(scene.files ? { files: scene.files } : {}),
        },
        onChange: () => {
          const st = useStore.getState();
          if (st.readOnlyNoteIds.includes(noteId)) return;
          dirtyRevRef.current += 1;
          if (!st.autoSaveEnabled) return;
          if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
          autoSaveTimerRef.current = setTimeout(() => {
            autoSaveTimerRef.current = null;
            if (dirtyRevRef.current <= savedRevRef.current) return;
            void handleSaveRef.current();
          }, Math.max(1000, st.autoSaveInterval || 1500));
        },
        UIOptions: {
          canvasActions: {
            loadScene: false,
            saveToActiveFile: false,
            toggleTheme: true,
            export: { saveFileToDisk: false },
          },
        },
      })
    )
  );
}
