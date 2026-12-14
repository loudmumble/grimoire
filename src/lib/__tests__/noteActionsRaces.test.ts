import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/components/ui/AppDialog", () => ({ appPrompt: vi.fn(), appConfirm: vi.fn(), appAlert: vi.fn() }));
vi.mock("@/components/ui/FolderPicker", () => ({ openFolderPicker: vi.fn() }));
vi.mock("@/components/ui/VersionHistory", () => ({ openVersionHistory: vi.fn() }));
vi.mock("@/lib/bridge", () => ({ getBridge: () => ({ isMobile: false }), invoke: vi.fn(), WebviewWindow: vi.fn() }));
vi.mock("@/lib/vault", () => ({ deleteNoteFile: vi.fn(), writeNote: vi.fn() }));
vi.mock("@/lib/liveContent", () => ({ renameNoteAndLinks: vi.fn(), getLiveNoteContent: vi.fn(), applyNoteContentChange: vi.fn() }));

const store = {
  vaultPath: "/vault-a" as string | null,
  notes: [] as { id: string; path: string; title: string }[],
  readOnlyNoteIds: [] as string[],
  addNote: vi.fn(),
  openNoteRespectingSetting: vi.fn(),
  ensureFoldersExpanded: vi.fn(),
  markSaved: vi.fn(),
  noteContent: new Map<string, string>(),
  loadNoteContent: vi.fn(),
  setSplitNoteId: vi.fn(),
  navigateToNote: vi.fn(),
  openTab: vi.fn(),
  vaultName: "A",
};
vi.mock("@/store", () => ({ useStore: { getState: () => store, setState: (patch: object) => Object.assign(store, patch) } }));

import { invoke, WebviewWindow } from "@/lib/bridge";
import { writeNote } from "@/lib/vault";
import { getLiveNoteContent } from "@/lib/liveContent";
import { appPrompt, appAlert } from "@/components/ui/AppDialog";
import { createNoteForLink, createCanvasInFolder, mergeNoteWithPrompt, openLinkTarget } from "@/lib/noteActions";
import type { Note } from "@/store";

const asNote = (path: string) => ({ id: path, path, title: path.replace(/\.md$/, "") }) as unknown as Note;

beforeEach(() => {
  vi.clearAllMocks();
  store.vaultPath = "/vault-a";
  store.notes = [];
  store.readOnlyNoteIds = [];
});

describe("creation when the vault switches mid-write", () => {
  it("POSITIVE: a create in the same vault adds and opens the note", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await createNoteForLink("Target");
    expect(store.addNote).toHaveBeenCalledTimes(1);
    expect(store.openNoteRespectingSetting).toHaveBeenCalledWith("Target.md");
  });

  it("NEGATIVE: a note created in the old vault is not added to the new one", async () => {
    vi.mocked(invoke).mockImplementationOnce(async () => { store.vaultPath = "/vault-b"; });
    await createNoteForLink("Target");
    expect(invoke).toHaveBeenCalledWith("create_file_exclusive", expect.objectContaining({ vault: "/vault-a" }));
    expect(store.addNote).not.toHaveBeenCalled();
    expect(store.openNoteRespectingSetting).not.toHaveBeenCalled();
  });

  it("NEGATIVE: a canvas created in the old vault is not added, expanded or opened", async () => {
    vi.mocked(invoke).mockImplementationOnce(async () => { store.vaultPath = "/vault-b"; });
    await createCanvasInFolder("folder");
    expect(store.addNote).not.toHaveBeenCalled();
    expect(store.ensureFoldersExpanded).not.toHaveBeenCalled();
    expect(store.openNoteRespectingSetting).not.toHaveBeenCalled();
  });
});

describe("merge and the note lock", () => {
  beforeEach(() => {
    store.notes = [asNote("a.md"), asNote("b.md")];
    vi.mocked(appPrompt).mockResolvedValue("1");
  });

  it("POSITIVE: an unlocked note gets the merged text", async () => {
    vi.mocked(getLiveNoteContent).mockResolvedValue("text");
    await mergeNoteWithPrompt(asNote("a.md"));
    expect(writeNote).toHaveBeenCalledTimes(1);
  });

  it("NEGATIVE: locking the note while the reads are pending prevents the write", async () => {
    vi.mocked(getLiveNoteContent).mockImplementation(async () => { store.readOnlyNoteIds = ["a.md"]; return "text"; });
    await mergeNoteWithPrompt(asNote("a.md"));
    expect(writeNote).not.toHaveBeenCalled();
    expect(appAlert).toHaveBeenCalled();
  });
});

describe("opening a link keeps its #heading in every place", () => {
  const target = { id: "t.md", path: "t.md", title: "t", content: "# Top\n\ntext\n\n## Details\n\nmore\n" };
  beforeEach(() => {
    store.notes = [target] as never;
    store.noteContent = new Map([["t.md", target.content]]);
    (store as Record<string, unknown>).pendingScrollLine = undefined;
  });
  const scroll = () => (store as Record<string, unknown>).pendingScrollLine;

  it("POSITIVE: Open to the right opens the split pane scrolled to the heading", async () => {
    await openLinkTarget("t#Details", "right");
    expect(store.setSplitNoteId).toHaveBeenCalledWith("t.md");
    expect(scroll()).toBe(5); // same 1-based line a normal click scrolls to
    expect((store as Record<string, unknown>).pendingScrollNoteId).toBe("t.md");
  });

  it("POSITIVE: Open in new window passes the heading's line to the window", async () => {
    await openLinkTarget("t#Details", "window");
    const url = vi.mocked(WebviewWindow).mock.calls[0][1].url as string;
    expect(new URLSearchParams(url.split("?")[1]).get("line")).toBe("5");
  });

  it("NEGATIVE: a plain link opens a new window with no line", async () => {
    await openLinkTarget("t", "window");
    const url = vi.mocked(WebviewWindow).mock.calls[0][1].url as string;
    expect(new URLSearchParams(url.split("?")[1]).has("line")).toBe(false);
  });
});
