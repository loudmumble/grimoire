import type { Note } from "@/store";

export type SortOrder = "name-asc" | "name-desc" | "modified-newest" | "modified-oldest" | "created-newest";

export function sortNotes(notes: Note[], order: SortOrder): Note[] {
  const sorted = [...notes];
  switch (order) {
    case "name-asc": return sorted.sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }));
    case "name-desc": return sorted.sort((a, b) => b.title.localeCompare(a.title, undefined, { sensitivity: "base" }));
    case "modified-newest": return sorted.sort((a, b) => b.updatedAt - a.updatedAt);
    case "modified-oldest": return sorted.sort((a, b) => a.updatedAt - b.updatedAt);
    case "created-newest": return sorted.sort((a, b) => b.createdAt - a.createdAt);
    default: return sorted;
  }
}
