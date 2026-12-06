import { keymap } from "@codemirror/view";
import { EditorView } from "@codemirror/view";

/**
 * Returns true if the cursor is inside a markdown table row (line starts with |).
 */
function isInTable(view: EditorView): boolean {
  const { state } = view;
  const line = state.doc.lineAt(state.selection.main.head);
  return line.text.trimStart().startsWith("|");
}

/**
 * Move to the next table cell (next | ... | segment).
 * If on the last cell of the last row, insert a new row.
 */
function nextCell(view: EditorView): boolean {
  if (!isInTable(view)) return false;
  const { state } = view;
  const pos = state.selection.main.head;
  const text = state.doc.toString();

  // Find the next | after current position
  const nextPipe = text.indexOf("|", pos + 1);
  if (nextPipe === -1) return false;

  const line = state.doc.lineAt(nextPipe);
  const lineText = line.text;

  // If this line is a separator row (---), skip to the next cell
  if (/^\|[-| :]+\|$/.test(lineText.trim())) {
    if (line.number >= state.doc.lines) return false;
    const nextLine = state.doc.line(line.number + 1);
    if (!nextLine.text.trimStart().startsWith("|")) return false;
    const firstCell = nextLine.from + nextLine.text.indexOf("|") + 1;
    view.dispatch({
      selection: { anchor: firstCell, head: firstCell },
      scrollIntoView: true,
    });
    return true;
  }

  // Position after the pipe, skipping any whitespace
  let cellStart = nextPipe + 1;
  while (cellStart < line.to && text[cellStart] === " ") cellStart++;

  // Find end of cell (next |)
  let cellEnd = text.indexOf("|", cellStart);
  if (cellEnd === -1 || cellEnd > line.to) cellEnd = line.to;
  // Trim trailing space
  while (cellEnd > cellStart && text[cellEnd - 1] === " ") cellEnd--;

  // If the "next pipe" is at the end of the line (closing pipe), go to next row
  const isClosingPipe = nextPipe >= line.to - 1 || text.slice(nextPipe, line.to).trim() === "|";
  if (isClosingPipe || cellStart >= line.to) {
    // Check if next line is a table row
    const nextLineNum = line.number + 1;
    if (nextLineNum > state.doc.lines) {
      // Insert new row
      const cols = Math.max(1, lineText.split("|").length - 2);
      const newRow = "|" + "   |".repeat(cols);
      view.dispatch({
        changes: { from: line.to, insert: "\n" + newRow },
        selection: { anchor: line.to + 2, head: line.to + 2 },
        scrollIntoView: true,
      });
      return true;
    }
    const nextLine = state.doc.line(nextLineNum);
    if (!nextLine.text.trimStart().startsWith("|")) {
      // Insert new row at end of table
      const newRow = lineText.replace(/[^|]+/g, s => " ".repeat(s.length));
      view.dispatch({
        changes: { from: line.to, insert: "\n" + newRow },
        selection: { anchor: line.to + 2, head: line.to + 2 },
        scrollIntoView: true,
      });
      return true;
    }
    // Move to first cell of next row
    const firstPipe = nextLine.from + nextLine.text.indexOf("|") + 1;
    let start = firstPipe;
    while (start < nextLine.to && text[start] === " ") start++;
    let end = text.indexOf("|", start);
    if (end === -1 || end > nextLine.to) end = nextLine.to;
    while (end > start && text[end - 1] === " ") end--;
    view.dispatch({ selection: { anchor: start, head: end }, scrollIntoView: true });
    return true;
  }

  view.dispatch({ selection: { anchor: cellStart, head: cellEnd }, scrollIntoView: true });
  return true;
}

/**
 * Move to the previous table cell.
 */
function prevCell(view: EditorView): boolean {
  if (!isInTable(view)) return false;
  const { state } = view;
  const pos = state.selection.main.head;
  const text = state.doc.toString();

  // Find the | before current position
  const prevPipe = text.lastIndexOf("|", pos - 2);
  if (prevPipe === -1) return false;

  const line = state.doc.lineAt(prevPipe);
  if (!line.text.trimStart().startsWith("|")) return false;

  // Go to cell before this pipe
  const prePipe = text.lastIndexOf("|", prevPipe - 1);
  if (prePipe === -1) return false;

  let cellStart = prePipe + 1;
  while (cellStart < line.to && text[cellStart] === " ") cellStart++;
  let cellEnd = prevPipe;
  while (cellEnd > cellStart && text[cellEnd - 1] === " ") cellEnd--;

  view.dispatch({ selection: { anchor: cellStart, head: cellEnd }, scrollIntoView: true });
  return true;
}

export const advancedTablesExtension = keymap.of([
  { key: "Tab",       run: nextCell },
  { key: "Shift-Tab", run: prevCell },
]);
