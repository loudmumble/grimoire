import type { MenuItemDef } from "@/components/ContextMenu";

/**
 * Tidy a menu before it is shown: drop hidden items and empty submenus, and
 * remove leading, trailing and repeated separators (which appear when an
 * optional group is hidden). Applied to every menu by ContextMenu.
 */
export function normalizeMenuItems(items: MenuItemDef[]): MenuItemDef[] {
  const out: MenuItemDef[] = [];
  for (const raw of items) {
    if (raw.hidden) continue;
    let item = raw;
    if (raw.submenu) {
      const sub = normalizeMenuItems(raw.submenu);
      if (sub.length === 0) continue;
      item = { ...raw, submenu: sub };
    }
    if (item.separator) {
      if (out.length === 0 || out[out.length - 1].separator) continue;
    }
    out.push(item);
  }
  while (out.length && out[out.length - 1].separator) out.pop();
  return out;
}

export const SEP: MenuItemDef = { label: "", separator: true };

/** Flatten a menu (depth-first) to its actionable items, for tests and audits. */
export function flattenMenu(items: MenuItemDef[], path: string[] = []): { item: MenuItemDef; path: string[] }[] {
  const out: { item: MenuItemDef; path: string[] }[] = [];
  for (const item of items) {
    if (item.separator) continue;
    out.push({ item, path });
    if (item.submenu) out.push(...flattenMenu(item.submenu, [...path, item.label]));
  }
  return out;
}
