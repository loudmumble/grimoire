import { Puzzle } from "lucide-react";
import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { Toggle, SectionHeader } from "./shared";
import { wordCountPlugin } from "@/plugins/wordCount";
import { calendarPlugin } from "@/plugins/calendar";
import { vimModePlugin } from "@/plugins/vimMode";
import { grimoireQueryPlugin } from "@/plugins/grimoireQuery";
import { excalidrawPlugin } from "@/plugins/excalidraw";

const BUILTIN_PLUGINS = [
  wordCountPlugin,
  calendarPlugin,
  vimModePlugin,
  grimoireQueryPlugin,
  excalidrawPlugin,
];

export default function CorePluginsSettings() {
  const { disabledPlugins, togglePlugin } = useStore(useShallow((s) => ({
    disabledPlugins: s.disabledPlugins,
    togglePlugin: s.togglePlugin,
  })));

  return (
    <div>
      <SectionHeader title="Core Plugins" />
      <p style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginBottom: 14, lineHeight: 1.5 }}>
        Built-in features that can be toggled on or off.
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        {BUILTIN_PLUGINS.map((p) => (
          <div key={p.id} style={{
            display: "flex", alignItems: "center", gap: 10, padding: "8px 10px",
            background: "var(--surface0, var(--overlay))", borderRadius: 6,
          }}>
            <Puzzle size={13} color="var(--accent, var(--mauve))" />
            <div style={{ flex: 1 }}>
              <span style={{ fontSize: 13, color: "var(--text)", fontWeight: 500 }}>{p.name}</span>
              <span style={{ fontSize: 11, color: "var(--subtext0, var(--muted))", marginLeft: 8 }}>v{p.version}</span>
            </div>
            <Toggle value={!disabledPlugins.includes(p.id)} onChange={() => togglePlugin(p.id)} />
          </div>
        ))}
      </div>
    </div>
  );
}
