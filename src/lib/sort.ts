import type { Note } from "@/store";

export type SortOrder = "name-asc" | "name-desc" | "modified-newest" | "modified-oldest" | "created-newest";

// One shared collator. localeCompare() with options sets one up again for every
// comparison, which froze the window for seconds on vaults with 50,000 files.
const nameCollator = new Intl.Collator(undefined, { sensitivity: "base" });

/** Case-insensitive name order; same result as localeCompare(…, { sensitivity: "base" }). */
export const compareNames = (a: string, b: string): number => nameCollator.compare(a, b);

export function sortNotes(notes: Note[], order: SortOrder): Note[] {
  const sorted = [...notes];
  switch (order) {
    case "name-asc": return sorted.sort((a, b) => compareNames(a.title, b.title));
    case "name-desc": return sorted.sort((a, b) => compareNames(b.title, a.title));
    case "modified-newest": return sorted.sort((a, b) => b.updatedAt - a.updatedAt);
    case "modified-oldest": return sorted.sort((a, b) => a.updatedAt - b.updatedAt);
    case "created-newest": return sorted.sort((a, b) => b.createdAt - a.createdAt);
    default: return sorted;
  }
}
