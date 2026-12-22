import { invoke } from "@/lib/bridge";
import { useStore } from "@/store";
import { appAlert } from "@/components/ui/AppDialog";

/**
 * The file path a Markdown link or image points at. Markdown targets are URLs,
 * so other apps write "my%20picture.png" for a file called "my picture.png".
 */
export function decodeLinkPath(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target; // a literal "%", as in "50% off.png"
  }
}

/** Vault-relative path of `target` seen from `folder`, or null if it leaves the vault. */
export function resolveVaultPath(folder: string, target: string): string | null {
  const out: string[] = [];
  const base = target.startsWith("/") ? [] : folder.split("/");
  for (const part of [...base, ...target.split("/")]) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else out.push(part);
  }
  return out.length > 0 ? out.join("/") : null;
}

/** True for a link to a file in the vault, as opposed to a web address or "#heading". */
export function isVaultFileLink(href: string): boolean {
  return href !== "" && !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(href);
}

/**
 * Open what a plain Markdown link such as [report](attachments/report.pdf)
 * points at: in Grimoire when the vault lists it, else in the default app.
 */
export async function openVaultFileLink(href: string, fromNoteId: string): Promise<void> {
  const { notes, vaultPath, openNoteRespectingSetting } = useStore.getState();
  if (!vaultPath || !isVaultFileLink(href)) return;
  const target = decodeLinkPath(href.split(/[?#]/)[0]);
  const from = notes.find((n) => n.id === fromNoteId)?.path ?? "";
  const folder = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
  // Grimoire writes links from the vault root; other editors, from the note's folder.
  const candidates = [resolveVaultPath("", target), resolveVaultPath(folder, target)].filter((p): p is string => p !== null);
  for (const path of candidates) {
    const lower = path.toLowerCase();
    const note = notes.find((n) => n.path.toLowerCase() === lower)
      ?? notes.find((n) => n.path.toLowerCase() === `${lower}.md`);
    if (note) {
      openNoteRespectingSetting(note.id);
      return;
    }
  }
  for (const path of candidates) {
    try {
      await invoke("open_in_default_app", { path: `${vaultPath}/${path}` });
      return;
    } catch {
      // Not there: try the next place it could be.
    }
  }
  void appAlert(`Couldn't open "${target}". The file isn't in this vault, or it is a type Grimoire doesn't launch.`);
}
