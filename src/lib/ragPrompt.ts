/**
 * Retrieval-augmented generation (RAG) prompt construction for "Chat with your
 * vault". Pure + side-effect free so the grounding/citation contract is
 * unit-tested (the model must answer ONLY from retrieved notes and cite them).
 */

export interface RagSource {
  title: string;
  content: string;
}

/**
 * Build the system prompt for a whole-vault question from the retrieved notes.
 * With no sources, instructs the model to admit it found nothing (never invent).
 */
export function buildVaultRagPrompt(sources: RagSource[]): string {
  if (sources.length === 0) {
    return (
      "You are a knowledge-base assistant. A search of the user's vault returned no " +
      "relevant notes for this question. Tell the user you couldn't find anything " +
      "relevant in their notes, and suggest they rephrase or index more notes."
    );
  }
  let ctx = "";
  for (const s of sources) ctx += `\n\n### ${s.title}\n${s.content}`;
  return (
    'You are a knowledge-base assistant answering questions using the user\'s personal ' +
    'notes (their "vault"). Answer ONLY using the note excerpts below. Cite each note ' +
    `you draw from inline using its title as a wikilink, e.g. [[${sources[0].title}]]. ` +
    "If the excerpts do not contain the answer, say you could not find it in the vault — " +
    "do not invent facts.\n\n--- VAULT EXCERPTS ---" +
    ctx
  );
}
