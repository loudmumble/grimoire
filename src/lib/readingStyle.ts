/**
 * Reading-mode typography.
 *
 * Reading mode should look like Edit mode with editing removed. By default
 * (`readingMatchEditor`) it reuses the editor's font size and line height and
 * the editor's paragraph spacing, so toggling Edit <-> Reading does not move
 * the text. Turning "match editor" off lets the user tune Reading mode alone;
 * those values never touch the editor.
 */

/** Paragraph spacing (em) used by the editor's `.grimoire-prose p` rule. */
export const EDITOR_PARAGRAPH_SPACING_EM = 0.45;

export interface ReadingStyleInput {
  editorFontSize: number;
  lineHeight: number;
  readingMatchEditor: boolean;
  readingFontSize: number;
  readingLineHeight: number;
  readingParagraphSpacing: number;
}

export interface ReadingStyleVars {
  "--reading-font-size": string;
  "--reading-line-height": string;
  "--reading-paragraph-spacing": string;
}

export function computeReadingVars(s: ReadingStyleInput): ReadingStyleVars {
  if (s.readingMatchEditor) {
    return {
      "--reading-font-size": `${s.editorFontSize}px`,
      "--reading-line-height": `${s.lineHeight}`,
      "--reading-paragraph-spacing": `${EDITOR_PARAGRAPH_SPACING_EM}em`,
    };
  }
  return {
    "--reading-font-size": `${s.readingFontSize}px`,
    "--reading-line-height": `${s.readingLineHeight}`,
    "--reading-paragraph-spacing": `${s.readingParagraphSpacing}em`,
  };
}
