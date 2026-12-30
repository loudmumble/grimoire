/**
 * Encrypted secret storage abstraction.
 *
 * On Electron desktop, secrets (AI API keys, Grip sync keys) are encrypted via
 * Electron's OS-keychain-backed `safeStorage` (`secrets:get/set/delete` IPC)
 * instead of being persisted in plaintext inside `~/.grimoire/config.json`.
 *
 * On Capacitor / browser environments, falls back to localStorage with a
 * dedicated prefix so mobile continues to work seamlessly.
 */

import { invoke, getBridge } from "@/lib/bridge";

const FALLBACK_PREFIX = "grimoire_secret_";

function isDesktopElectron(): boolean {
  try {
    return typeof window !== "undefined" && getBridge().platform === "electron";
  } catch {
    return false;
  }
}

export type SecretKey =
  | "ai:inline:apiKey"
  | "ai:agent:apiKey"
  | "ai:embed:apiKey"
  | "ai:transcribe:apiKey"
  | "grip:apiKey"
  | "plaud:token"
  | "webhook:bearerToken"
  | "imap:password"
  | "cal:protonUrl"
  | "cal:googleUrl"
  | "mcp:bearerToken"
  | "cloud:gdrive:clientSecret"
  | "cloud:gdrive:refreshToken"
  | "cloud:onedrive:refreshToken"
  | `outbound:${string}:url`
  | `outbound:${string}:auth`
  | `plugin:${string}:${string}`;

export async function getSecret(key: SecretKey): Promise<string> {
  if (isDesktopElectron()) {
    try {
      const val = await invoke<string | null>("secrets:get", { key });
      return typeof val === "string" ? val : "";
    } catch (err) {
      console.warn(`[secrets] Failed to read "${key}" from safeStorage:`, err);
      return "";
    }
  }
  try {
    return localStorage.getItem(FALLBACK_PREFIX + key) ?? "";
  } catch {
    return "";
  }
}

export async function setSecret(
  key: SecretKey,
  value: string,
  opts?: { throwOnError?: boolean },
): Promise<void> {
  if (!value) {
    await deleteSecret(key, opts);
    return;
  }
  if (isDesktopElectron()) {
    try {
      const ok = await invoke<boolean | undefined>("secrets:set", { key, value });
      if (ok === false && opts?.throwOnError) {
        throw new Error(`Failed to save "${key}" to safeStorage`);
      }
      return;
    } catch (err) {
      console.warn(`[secrets] Failed to save "${key}" to safeStorage:`, err);
      if (opts?.throwOnError) throw err;
      return;
    }
  }
  try {
    localStorage.setItem(FALLBACK_PREFIX + key, value);
  } catch (err) {
    if (opts?.throwOnError) throw err;
    // ignore storage quota errors
  }
}

export async function deleteSecret(
  key: SecretKey,
  opts?: { throwOnError?: boolean },
): Promise<void> {
  if (isDesktopElectron()) {
    try {
      await invoke("secrets:delete", { key });
      return;
    } catch (err) {
      console.warn(`[secrets] Failed to delete "${key}" from safeStorage:`, err);
      if (opts?.throwOnError) throw err;
      return;
    }
  }
  try {
    localStorage.removeItem(FALLBACK_PREFIX + key);
  } catch (err) {
    if (opts?.throwOnError) throw err;
    // ignore
  }
}
