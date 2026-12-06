import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import type { PrivacyRevealMode } from "@/store";
import { SettingRow, Toggle, Dropdown, NumberInput, SectionHeader } from "./shared";

const ACCENTS = [
  { value: "mauve", label: "Mauve" },
  { value: "blue", label: "Blue" },
  { value: "green", label: "Green" },
  { value: "red", label: "Red" },
  { value: "peach", label: "Peach" },
  { value: "yellow", label: "Yellow" },
  { value: "teal", label: "Teal" },
  { value: "lavender", label: "Lavender" },
  { value: "pink", label: "Pink" },
  { value: "flamingo", label: "Flamingo" },
  { value: "sky", label: "Sky" },
  { value: "sapphire", label: "Sapphire" },
];

const THEMES: { value: string; label: string; swatch: string[] }[] = [
  { value: "catppuccin-mocha", label: "Catppuccin Mocha", swatch: ["#1e1e2e", "#cba6f7", "#89b4fa"] },
  { value: "catppuccin-latte", label: "Catppuccin Latte", swatch: ["#eff1f5", "#8839ef", "#1e66f5"] },
  { value: "dracula", label: "Dracula", swatch: ["#282a36", "#bd93f9", "#ff79c6"] },
  { value: "nord", label: "Nord", swatch: ["#2e3440", "#b48ead", "#88c0d0"] },
  { value: "sweet-dark", label: "Sweet Dark", swatch: ["#161925", "#c4a7e7", "#9ccfd8"] },
  { value: "glass", label: "Glass", swatch: ["#14141e", "#c49bff", "#7ee8d0"] },
  { value: "wasp", label: "Wasp", swatch: ["#1a1a14", "#f0c030", "#e8a040"] },
  { value: "rose-pine", label: "Ros\u00e9 Pine", swatch: ["#191724", "#c4a7e7", "#eb6f92"] },
  { value: "tokyo-night", label: "Tokyo Night", swatch: ["#1a1b26", "#bb9af7", "#7aa2f7"] },
  { value: "gruvbox-dark", label: "Gruvbox Dark", swatch: ["#282828", "#d3869b", "#fabd2f"] },
  { value: "gruvbox-light", label: "Gruvbox Light", swatch: ["#fbf1c7", "#8f3f71", "#b57614"] },
  { value: "everforest-dark", label: "Everforest Dark", swatch: ["#2d353b", "#d699b6", "#a7c080"] },
  { value: "solarized-light", label: "Solarized Light", swatch: ["#fdf6e3", "#6c71c4", "#268bd2"] },
];

export default function AppearanceSettings() {
  const {
    theme, setTheme,
    accentColor, setAccentColor,
    interfaceFontSize, setInterfaceFontSize,
    showNoteHealth, setShowNoteHealth,
    compactMode, setCompactMode,
    tabStackingEnabled, setTabStackingEnabled,
    privacyGlassesEnabled, setPrivacyGlassesEnabled,
    privacyRevealMode, setPrivacyRevealMode,
    privacyBlurSidebar, setPrivacyBlurSidebar,
    privacyBlurStrength, setPrivacyBlurStrength,
    outlineAutoScroll, setOutlineAutoScroll,
    tasksAutoFollow, setTasksAutoFollow,
  } = useStore(useShallow((s) => ({
    theme: s.theme, setTheme: s.setTheme,
    accentColor: s.accentColor, setAccentColor: s.setAccentColor,
    interfaceFontSize: s.interfaceFontSize, setInterfaceFontSize: s.setInterfaceFontSize,
    showNoteHealth: s.showNoteHealth, setShowNoteHealth: s.setShowNoteHealth,
    compactMode: s.compactMode, setCompactMode: s.setCompactMode,
    tabStackingEnabled: s.tabStackingEnabled, setTabStackingEnabled: s.setTabStackingEnabled,
    privacyGlassesEnabled: s.privacyGlassesEnabled, setPrivacyGlassesEnabled: s.setPrivacyGlassesEnabled,
    privacyRevealMode: s.privacyRevealMode, setPrivacyRevealMode: s.setPrivacyRevealMode,
    privacyBlurSidebar: s.privacyBlurSidebar, setPrivacyBlurSidebar: s.setPrivacyBlurSidebar,
    privacyBlurStrength: s.privacyBlurStrength, setPrivacyBlurStrength: s.setPrivacyBlurStrength,
    outlineAutoScroll: s.outlineAutoScroll, setOutlineAutoScroll: s.setOutlineAutoScroll,
    tasksAutoFollow: s.tasksAutoFollow, setTasksAutoFollow: s.setTasksAutoFollow,
  })));

  return (
    <div>
      <SectionHeader title="Appearance" />

      <SettingRow label="Theme" description="Color scheme for the entire application">
        <div style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 220 }}>
          {THEMES.map((t) => (
            <button
              key={t.value}
              onClick={() => setTheme(t.value)}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                padding: "5px 10px",
                borderRadius: 6,
                cursor: "pointer",
                border: theme === t.value ? "1px solid var(--mauve)" : "1px solid var(--overlay0, var(--overlay))",
                background: theme === t.value ? "var(--surface0, var(--overlay))" : "transparent",
                color: "var(--text)",
                fontSize: 12,
                width: "100%",
                textAlign: "left",
              }}
            >
              <div style={{ display: "flex", gap: 2, flexShrink: 0 }}>
                {t.swatch.map((c, i) => (
                  <span
                    key={i}
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: "50%",
                      background: c,
                      border: "1px solid rgba(255,255,255,0.15)",
                    }}
                  />
                ))}
              </div>
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </SettingRow>

      <SettingRow label="Accent color" description="Primary accent color used throughout the interface">
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", maxWidth: 220 }}>
          {ACCENTS.map(({ value }) => (
            <button
              key={value}
              title={value}
              onClick={() => setAccentColor(value)}
              style={{
                width: 24, height: 24, borderRadius: "50%",
                background: `var(--${value})`, cursor: "pointer",
                border: accentColor === value
                  ? "2px solid var(--text)"
                  : "2px solid transparent",
                transition: "border-color 0.15s",
              }}
            />
          ))}
        </div>
      </SettingRow>

      <SettingRow label="Interface font size" description="Base font size for the UI (12-20px)">
        <NumberInput
          value={interfaceFontSize}
          onChange={setInterfaceFontSize}
          min={12}
          max={20}
          step={1}
          suffix="px"
          width={60}
        />
      </SettingRow>

      <SettingRow label="Show note health indicators" description="Display colored dots indicating note freshness">
        <Toggle value={showNoteHealth} onChange={setShowNoteHealth} />
      </SettingRow>

      <SettingRow label="Compact mode" description="Reduce padding throughout the interface">
        <Toggle value={compactMode} onChange={setCompactMode} />
      </SettingRow>

      <SettingRow label="Stacked tabs" description="Display tabs vertically instead of horizontally">
        <Toggle value={tabStackingEnabled} onChange={setTabStackingEnabled} />
      </SettingRow>
      
      <SectionHeader title="Behavior" />
      <SettingRow label="Outline auto-follow" description="Automatically highlight and scroll to the current heading while reading">
        <Toggle value={outlineAutoScroll} onChange={setOutlineAutoScroll} />
      </SettingRow>
      <SettingRow label="Tasks auto-follow" description="Only show tasks from the currently active note in the Tasks panel">
        <Toggle value={tasksAutoFollow} onChange={setTasksAutoFollow} />
      </SettingRow>

      <SectionHeader title="Privacy Glasses" />

      <SettingRow label="Enable Privacy Glasses" description="Blur all note content — reveal on hover. Great for working in public.">
        <Toggle value={privacyGlassesEnabled} onChange={setPrivacyGlassesEnabled} />
      </SettingRow>

      <SettingRow label="Reveal mode" description="How much content is revealed when you hover">
        <Dropdown<PrivacyRevealMode>
          value={privacyRevealMode}
          options={[
            { value: "line", label: "Line" },
            { value: "paragraph", label: "Paragraph" },
            { value: "note", label: "Entire note" },
          ]}
          onChange={setPrivacyRevealMode}
          width={160}
        />
      </SettingRow>

      <SettingRow label="Blur sidebar / file tree" description="Also blur note titles in the sidebar">
        <Toggle value={privacyBlurSidebar} onChange={setPrivacyBlurSidebar} />
      </SettingRow>

      <SettingRow label="Blur strength" description="How aggressively content is obscured (2-20px)">
        <NumberInput
          value={privacyBlurStrength}
          onChange={setPrivacyBlurStrength}
          min={2}
          max={20}
          step={1}
          suffix="px"
          width={60}
        />
      </SettingRow>
    </div>
  );
}
