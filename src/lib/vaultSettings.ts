import { invoke } from "./bridge";

export interface VaultSettings {
  theme?: string;
  accentColor?: string;
  fontFamily?: string;
  compactMode?: boolean;
  vimMode?: boolean;
  tabStackingEnabled?: boolean;
  outlineAutoScroll?: boolean;
  tasksAutoFollow?: boolean;
  defaultAttachmentFolder?: string;
  excludeAttachmentsFromSearch?: boolean;
}

const SETTINGS_FILE = ".grimoire/settings.json";

export async function loadVaultSettings(vaultPath: string): Promise<VaultSettings> {
  try {
    const content = await invoke<string>("read_file", { vault: vaultPath, path: SETTINGS_FILE });
    return JSON.parse(content) as VaultSettings;
  } catch {
    return {};
  }
}

export async function saveVaultSettings(vaultPath: string, settings: VaultSettings): Promise<void> {
  try {
    await invoke("write_file", {
      vault: vaultPath,
      path: SETTINGS_FILE,
      content: JSON.stringify(settings, null, 2),
    });
  } catch (err) {
    console.error("Failed to save vault settings:", err);
  }
}
