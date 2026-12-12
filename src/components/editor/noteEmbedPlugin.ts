import { $prose } from "@milkdown/utils";
import { Plugin, PluginKey } from "@milkdown/prose/state";
import { Decoration, DecorationSet } from "@milkdown/prose/view";
import type { Node } from "@milkdown/prose/model";
import { useStore, type Note } from "@/store";
import { resolveHeadingSection, resolveBlockById } from "@/lib/blockRefs";
import { isHtmlFile } from "@/lib/fileTypes";
import { createSandboxedHtmlIframe } from "@/lib/htmlSandbox";
import { invoke } from "@/lib/bridge";

const NOTE_EMBED_RE = /!\[\[([^\]\n]+)\]\]/g;
const MEDIA_EXT_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ico|avif|tiff?|mp4|mkv|avi|mov|webm|flv|mp3|wav|ogg|flac|aac|m4a|wma|pdf|excalidraw|canvas)$/i;
const NOTE_EMBED_KEY = new PluginKey<{ decos: DecorationSet; enabled: boolean }>("grimoire-note-embeds");

function extractEmbedTarget(content: string, frag: string): { text: string; line?: number } {
  if (frag.startsWith("^")) {
    const resolved = resolveBlockById(content, frag.slice(1));
    return resolved ?? { text: `(Block ^${frag.slice(1)} not found)` };
  }
  const resolved = resolveHeadingSection(content, frag);
  return resolved ?? { text: `(Heading "${frag}" not found)` };
}

function findNoteByRef(notes: Note[], target: string): Note | undefined {
  const lower = target.toLowerCase();
  if (isHtmlFile(target)) {
    return (
      notes.find((n) => isHtmlFile(n.path) && n.path.toLowerCase() === lower) ??
      notes.find((n) => isHtmlFile(n.path) && n.path.toLowerCase().endsWith("/" + lower))
    );
  }
  const withMd = lower.endsWith(".md") ? lower : `${lower}.md`;
  return (
    notes.find(
      (n) =>
        n.path.toLowerCase() === lower ||
        n.path.toLowerCase() === withMd ||
        n.title.toLowerCase() === lower,
    ) ??
    notes.find((n) => n.path.toLowerCase().endsWith("/" + lower))
  );
}

function buildDecorations(doc: Node, notes: Note[], enabled: boolean): DecorationSet {
  if (!enabled || notes.length === 0) return DecorationSet.empty;
  const decorations: Decoration[] = [];

  doc.descendants((node, pos) => {
    if (node.type.name === "code_block") return false;
    if (!node.isText || !node.text) return;
    NOTE_EMBED_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = NOTE_EMBED_RE.exec(node.text)) !== null) {
      const fullRef = match[1].trim();
      const pipeIdx = fullRef.indexOf("|");
      const targetPart = (pipeIdx >= 0 ? fullRef.slice(0, pipeIdx) : fullRef).trim();
      const alias = pipeIdx >= 0 ? fullRef.slice(pipeIdx + 1).trim() || null : null;
      const hashIdx = targetPart.indexOf("#");
      const title = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
      const frag = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() || null : null;
      if (!title || MEDIA_EXT_RE.test(title)) continue;

      const from = pos + match.index;
      const to = from + match[0].length;
      const linkedNote = findNoteByRef(notes, title);
      const displayTitle = alias ?? (frag ? title + " \u203a " + frag : title);

      const capturedNote = linkedNote;
      const capturedFrag = frag;
      const isHtmlEmbed = Boolean(capturedNote && isHtmlFile(capturedNote.path));

      decorations.push(
        Decoration.widget(from, () => {
          const card = document.createElement("div");
          card.className = "grimoire-note-embed";
          const header = document.createElement("div");
          header.className = "grimoire-note-embed-header";
          header.textContent = (isHtmlEmbed ? "\uD83C\uDF10 " : "\uD83D\uDCC4 ") + displayTitle;
          let resolvedLine: number | undefined;
          if (capturedNote) {
            header.style.cursor = "pointer";
            header.title = isHtmlEmbed ? "Open HTML visual" : "Open embedded target";
            header.addEventListener("click", () => {
              useStore.getState().navigateToNote(capturedNote.id, resolvedLine);
            });
          }
          card.appendChild(header);
          if (capturedNote && isHtmlEmbed) {
            const body = document.createElement("div");
            body.className = "grimoire-note-embed-body";
            body.style.padding = "0";
            body.textContent = "Loading HTML visual\u2026";
            card.appendChild(body);
            const vp = useStore.getState().vaultPath;
            if (vp) {
              void invoke<string>("read_file", {
                vault: vp,
                path: capturedNote.path,
                expectedExtensions: [".html", ".htm"],
              })
                .then((htmlText) => {
                  if (!body.isConnected) return;
                  body.textContent = "";
                  const handle = createSandboxedHtmlIframe(htmlText, {
                    minHeight: 80,
                    maxHeight: 1200,
                    title: capturedNote.title || capturedNote.path,
                  });
                  body.appendChild(handle.iframe);
                  const obs = new MutationObserver(() => {
                    if (!card.isConnected) {
                      handle.destroy();
                      obs.disconnect();
                    }
                  });
                  if (card.parentNode) {
                    obs.observe(document.body, { childList: true, subtree: true });
                  }
                })
                .catch(() => {
                  if (body.isConnected) body.textContent = "Failed to load HTML visual";
                });
            }
          } else if (capturedNote) {
            const body = document.createElement("div");
            body.className = "grimoire-note-embed-body";
            const renderText = (fullContent: string) => {
              let raw: string;
              if (capturedFrag) {
                const res = extractEmbedTarget(fullContent, capturedFrag);
                raw = res.text;
                resolvedLine = res.line;
              } else {
                raw = fullContent.replace(/^---[\s\S]*?---\r?\n?/, "").trim();
              }
              body.textContent = raw.slice(0, 300) + (raw.length > 300 ? "\u2026" : "");
            };
            const st = useStore.getState();
            const live = st.noteContent.get(capturedNote.id) ?? capturedNote.content;
            if (live) {
              renderText(live);
            } else {
              const metaSnippet = st.noteMeta.get(capturedNote.id)?.snippet;
              body.textContent = metaSnippet ? metaSnippet.slice(0, 300) : "Loading\u2026";
              void st.loadNoteContent(capturedNote.id).then(() => {
                const loaded = useStore.getState().noteContent.get(capturedNote.id);
                if (loaded) renderText(loaded);
              });
            }
            card.appendChild(body);
          } else {
            const miss = document.createElement("div");
            miss.className = "grimoire-note-embed-missing";
            miss.textContent = "Note not found";
            card.appendChild(miss);
          }
          return card;
        }, { side: -1 })
      );

      decorations.push(Decoration.inline(from, to, { nodeName: "span", style: "display: none" }));
    }
  });

  return DecorationSet.create(doc, decorations);
}

export function makeNoteEmbedPlugin(
  notesRef: { current: Note[] },
  enabledRef: { current: boolean }
) {
  return $prose(() =>
    new Plugin<{ decos: DecorationSet; enabled: boolean }>({
      key: NOTE_EMBED_KEY,
      state: {
        init(_, state) {
          return {
            decos: buildDecorations(state.doc, notesRef.current, enabledRef.current),
            enabled: enabledRef.current,
          };
        },
        apply(tr, old) {
          if (!tr.docChanged && old.enabled === enabledRef.current) return old;
          return {
            decos: buildDecorations(tr.doc, notesRef.current, enabledRef.current),
            enabled: enabledRef.current,
          };
        },
      },
      props: {
        decorations(state) { return NOTE_EMBED_KEY.getState(state)?.decos ?? DecorationSet.empty; },
      },
    })
  );
}
