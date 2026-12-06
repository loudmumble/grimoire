import { useStore } from "@/store";
import { useShallow } from "zustand/react/shallow";
import { SettingRow, Toggle, Dropdown, NumberInput, SectionHeader, TextInput } from "./shared";

export default function GeneralSettings() {
  const {
    autoSaveEnabled, setAutoSaveEnabled,
    autoSaveInterval, setAutoSaveInterval,
    spellCheck, setSpellCheck,
    openNotesInNewTab, setOpenNotesInNewTab,
    openInNewWindowByDefault, setOpenInNewWindowByDefault,
    openVaultsInNewWindow, setOpenVaultsInNewWindow,
    newTabBehavior, setNewTabBehavior,
    gripSyncEnabled, setGripSyncEnabled,
    gripUrl, setGripUrl,
    gripApiKey, setGripApiKey,
  } = useStore(useShallow((s) => ({
    autoSaveEnabled: s.autoSaveEnabled, setAutoSaveEnabled: s.setAutoSaveEnabled,
    autoSaveInterval: s.autoSaveInterval, setAutoSaveInterval: s.setAutoSaveInterval,
    spellCheck: s.spellCheck, setSpellCheck: s.setSpellCheck,
    openNotesInNewTab: s.openNotesInNewTab, setOpenNotesInNewTab: s.setOpenNotesInNewTab,
    openInNewWindowByDefault: s.openInNewWindowByDefault, setOpenInNewWindowByDefault: s.setOpenInNewWindowByDefault,
    openVaultsInNewWindow: s.openVaultsInNewWindow, setOpenVaultsInNewWindow: s.setOpenVaultsInNewWindow,
    newTabBehavior: s.newTabBehavior, setNewTabBehavior: s.setNewTabBehavior,
    gripSyncEnabled: s.gripSyncEnabled, setGripSyncEnabled: s.setGripSyncEnabled,
    gripUrl: s.gripUrl, setGripUrl: s.setGripUrl,
    gripApiKey: s.gripApiKey, setGripApiKey: s.setGripApiKey,
  })));

  return (
    <div>
      <SectionHeader title="General" />

      <SettingRow label="Auto-save" description="Automatically save notes as you type">
        <Toggle value={autoSaveEnabled} onChange={setAutoSaveEnabled} />
      </SettingRow>

      {autoSaveEnabled && (
        <SettingRow label="Auto-save interval" description="Delay in milliseconds before saving after last keystroke">
          <NumberInput
            value={autoSaveInterval}
            onChange={setAutoSaveInterval}
            min={200}
            max={10000}
            step={100}
            suffix="ms"
            width={80}
          />
        </SettingRow>
      )}

      <SettingRow label="Spell check" description="Enable browser spell checking in the editor">
        <Toggle value={spellCheck} onChange={setSpellCheck} />
      </SettingRow>
      <SettingRow label="Open in new tab" description="Open notes in a new tab by default when clicked">
        <Toggle value={openNotesInNewTab} onChange={setOpenNotesInNewTab} />
      </SettingRow>
      <SettingRow label="Open in new window" description="Open notes in a new window by default when clicked (via context menu or double-click)">
        <Toggle value={openInNewWindowByDefault} onChange={setOpenInNewWindowByDefault} />
      </SettingRow>
      <SettingRow label="Open vaults in new window" description="Open selected notebooks in a new window when a vault is already open">
        <Toggle value={openVaultsInNewWindow} onChange={setOpenVaultsInNewWindow} />
      </SettingRow>
      <SettingRow label="New tab button" description="What the + button in the tab bar does">
        <Dropdown
          value={newTabBehavior}
          options={[
            { value: "new-note", label: "Create note" },
            { value: "home-dashboard", label: "Go to home" },
          ]}
          onChange={(v) => setNewTabBehavior(v as "new-note" | "home-dashboard")}
          width={140}
        />
      </SettingRow>

      <SectionHeader title="Grip Sync" />
      <SettingRow label="Enable Grip auto-sync" description="Connect to your Grip server via WebSocket and reload the vault whenever files are pushed or synced">
        <Toggle value={gripSyncEnabled} onChange={setGripSyncEnabled} />
      </SettingRow>
      {gripSyncEnabled && (
        <>
          <SettingRow label="Grip server URL" description="Base URL of your Grip server, e.g. http://localhost:8430">
            <TextInput value={gripUrl} onChange={setGripUrl} placeholder="http://localhost:8430" width={260} />
          </SettingRow>
          <SettingRow label="Grip API key" description="Optional — required if your Grip server has device authentication enabled. Get this from Grip › Devices after pairing.">
            <TextInput value={gripApiKey} onChange={setGripApiKey} placeholder="grip_key_…" type="password" width={260} />
          </SettingRow>
        </>
      )}
    </div>
  );
}
