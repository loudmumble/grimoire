import { useEffect, useState } from "react";
import {
  X, Settings, Type, FileText, Palette, Keyboard, Bot, Puzzle, Plug, Cloud,
} from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import GeneralSettings from "./settings/GeneralSettings";
import EditorSettings from "./settings/EditorSettings";
import FilesLinksSettings from "./settings/FilesLinksSettings";
import AppearanceSettings from "./settings/AppearanceSettings";
import HotkeySettings from "./settings/HotkeySettings";
import AIPluginSettings from "./settings/AIPluginSettings";
import CorePluginsSettings from "./settings/CorePluginsSettings";
import ConnectorsSettings from "./settings/ConnectorsSettings";
import CloudSyncSettings from "./settings/CloudSyncSettings";

type Category =
  | "general"
  | "editor"
  | "files-links"
  | "appearance"
  | "hotkeys"
  | "core-plugins"
  | "ai-plugins"
  | "connectors"
  | "cloud-sync";

interface NavItem {
  id: Category;
  label: string;
  icon: React.ReactNode;
}

const NAV_ITEMS: NavItem[] = [
  { id: "general", label: "General", icon: <Settings size={16} /> },
  { id: "editor", label: "Editor", icon: <Type size={16} /> },
  { id: "files-links", label: "Files & Links", icon: <FileText size={16} /> },
  { id: "appearance", label: "Appearance", icon: <Palette size={16} /> },
  { id: "hotkeys", label: "Hotkeys", icon: <Keyboard size={16} /> },
  { id: "core-plugins", label: "Core Plugins", icon: <Puzzle size={16} /> },
  { id: "ai-plugins", label: "AI & Plugins", icon: <Bot size={16} /> },
  { id: "connectors", label: "Connectors & Agents", icon: <Plug size={16} /> },
  { id: "cloud-sync", label: "Cloud Sync", icon: <Cloud size={16} /> },
];

export type SettingsCategory = Category;

export default function SettingsModal({ initialCategory = "general" }: { initialCategory?: Category }) {
  const { setSettingsOpen, compactMode } = useStore(useShallow((s) => ({ setSettingsOpen: s.setSettingsOpen, compactMode: s.compactMode })));
  const [activeCategory, setActiveCategory] = useState<Category>(initialCategory);

  useEffect(() => {
    setActiveCategory(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setSettingsOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [setSettingsOpen]);

  return (
    <div style={S.overlay} onClick={() => setSettingsOpen(false)}>
      <div
        className="settings-modal"
        style={{
          ...S.modal,
          ...(compactMode ? { padding: 0 } : {}),
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Close button */}
        <button
          style={S.closeBtn}
          onClick={() => setSettingsOpen(false)}
          title="Close settings"
        >
          <X size={18} />
        </button>

        <div className="settings-inner" style={S.inner}>
          {/* Left sidebar */}
          <nav className="settings-sidebar" style={S.sidebar}>
            <h2 className="settings-sidebar-title" style={S.sidebarTitle}>Settings</h2>
            {NAV_ITEMS.map((item) => (
              <button
                key={item.id}
                onClick={() => setActiveCategory(item.id)}
                style={{
                  ...S.navItem,
                  ...(activeCategory === item.id ? S.navItemActive : {}),
                }}
              >
                <span style={{
                  color: activeCategory === item.id
                    ? "var(--accent, var(--mauve))"
                    : "var(--subtext0, var(--muted))",
                  display: "flex", alignItems: "center",
                }}>
                  {item.icon}
                </span>
                <span>{item.label}</span>
              </button>
            ))}
          </nav>

          {/* Right content */}
          <main className="settings-content" style={S.content}>
            {activeCategory === "general" && <GeneralSettings />}
            {activeCategory === "editor" && <EditorSettings />}
            {activeCategory === "files-links" && <FilesLinksSettings />}
            {activeCategory === "appearance" && <AppearanceSettings />}
            {activeCategory === "hotkeys" && <HotkeySettings />}
            {activeCategory === "core-plugins" && <CorePluginsSettings />}
            {activeCategory === "ai-plugins" && <AIPluginSettings />}
            {activeCategory === "connectors" && <ConnectorsSettings />}
            {activeCategory === "cloud-sync" && <CloudSyncSettings />}
          </main>
        </div>
      </div>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const S: Record<string, React.CSSProperties> = {
  overlay: {
    position: "fixed",
    inset: 0,
    background: "rgba(0, 0, 0, 0.6)",
    zIndex: 1000,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  modal: {
    width: "min(90vw, 780px)",
    height: "min(85vh, 640px)",
    background: "var(--surface)",
    border: "1px solid var(--overlay)",
    borderRadius: 12,
    overflow: "hidden",
    boxShadow: "0 24px 60px rgba(0,0,0,0.5)",
    display: "flex",
    flexDirection: "column",
    position: "relative",
  },
  closeBtn: {
    position: "absolute",
    top: 12,
    right: 12,
    zIndex: 10,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: 32,
    height: 32,
    borderRadius: 6,
    cursor: "pointer",
    color: "var(--subtext0, var(--muted))",
    background: "transparent",
    border: "none",
    transition: "background 0.15s, color 0.15s",
  },
  inner: {
    display: "flex",
    flex: 1,
    overflow: "hidden",
  },
  sidebar: {
    width: 200,
    flexShrink: 0,
    background: "var(--bg)",
    borderRight: "1px solid var(--overlay)",
    display: "flex",
    flexDirection: "column",
    padding: "20px 0",
    overflowY: "auto",
  },
  sidebarTitle: {
    fontSize: 13,
    fontWeight: 700,
    color: "var(--text)",
    padding: "0 16px",
    marginBottom: 16,
    letterSpacing: "-0.01em",
  },
  navItem: {
    display: "flex",
    alignItems: "center",
    gap: 10,
    padding: "8px 16px",
    fontSize: 13,
    color: "var(--muted)",
    cursor: "pointer",
    border: "none",
    background: "transparent",
    textAlign: "left",
    width: "100%",
    borderRadius: 0,
    transition: "background 0.1s, color 0.1s",
  },
  navItemActive: {
    color: "var(--text)",
    background: "var(--overlay)",
    borderRight: "2px solid var(--accent, var(--mauve))",
  },
  content: {
    flex: 1,
    overflowY: "auto",
    padding: "20px 32px 32px",
    minWidth: 0,
  },
};
