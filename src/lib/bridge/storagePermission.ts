/**
 * Wrapper around the native StoragePermission Capacitor plugin (Android).
 *
 * The vault lives on shared external storage, which on Android 11+ needs the
 * "All files access" (MANAGE_EXTERNAL_STORAGE) grant. This isn't covered by
 * @capacitor/filesystem's requestPermissions() — it requires a dedicated Settings
 * screen, which the native plugin launches. On non-Android platforms (or if the
 * plugin is missing) these resolve to granted so desktop/web are unaffected.
 */
import { registerPlugin } from "@capacitor/core";

interface StoragePermissionPlugin {
  hasAllFilesAccess(): Promise<{ granted: boolean }>;
  requestAllFilesAccess(): Promise<{ granted: boolean }>;
  openAllFilesAccessSettings(): Promise<{ granted: boolean }>;
}

const StoragePermission = registerPlugin<StoragePermissionPlugin>("StoragePermission");

/** True if the app can read/write the shared-storage vault folder. */
export async function hasAllFilesAccess(): Promise<boolean> {
  try {
    const { granted } = await StoragePermission.hasAllFilesAccess();
    return granted;
  } catch {
    // Plugin unavailable (desktop/web) — nothing to gate.
    return true;
  }
}

/**
 * Ensures all-files access, sending the user to the system grant screen if
 * needed. Resolves with the final grant state after the user returns.
 */
export async function ensureAllFilesAccess(): Promise<boolean> {
  try {
    const { granted } = await StoragePermission.requestAllFilesAccess();
    return granted;
  } catch {
    return true;
  }
}

/**
 * Always opens the all-files-access settings screen, even if the permission
 * already reports as granted (needed to escape GrapheneOS Storage Scopes, which
 * can spoof "granted" while real access is limited). Resolves with the grant
 * state after the user returns.
 */
export async function openAllFilesAccessSettings(): Promise<boolean> {
  try {
    const { granted } = await StoragePermission.openAllFilesAccessSettings();
    return granted;
  } catch {
    return true;
  }
}
