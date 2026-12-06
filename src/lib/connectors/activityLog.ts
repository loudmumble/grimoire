/**
 * Persisted ring-buffer activity log for connector syncs (Plaud, Webhook,
 * Audio Inbox, Calendars, Mail, Agent Bridge).
 */

export type ConnectorKind = "plaud" | "webhook" | "audio" | "calendar" | "mail" | "agent-bridge";

export interface ConnectorActivityEntry {
  id: string;
  connector: ConnectorKind;
  status: "ok" | "error";
  summary: string;
  timestamp: string;
  notePath?: string;
}

const STORAGE_KEY = "grimoire:connector-activity";
const MAX_ENTRIES = 50;

function loadPersisted(): ConnectorActivityEntry[] {
  try {
    if (typeof localStorage === "undefined") return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ConnectorActivityEntry[]).slice(0, MAX_ENTRIES) : [];
  } catch {
    return [];
  }
}

function savePersisted(list: ConnectorActivityEntry[]): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
    }
  } catch {
    // quota or unavailable storage
  }
}

let entries: ConnectorActivityEntry[] = loadPersisted();
const listeners = new Set<() => void>();

export function recordConnectorActivity(entry: Omit<ConnectorActivityEntry, "id" | "timestamp">): void {
  const next: ConnectorActivityEntry = {
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
  };
  entries = [next, ...entries].slice(0, MAX_ENTRIES);
  savePersisted(entries);
  for (const fn of listeners) fn();
}

export function getConnectorActivity(): ConnectorActivityEntry[] {
  return entries;
}

export function subscribeConnectorActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function clearConnectorActivity(): void {
  entries = [];
  savePersisted(entries);
  for (const fn of listeners) fn();
}
