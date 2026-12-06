import { $inputRule } from "@milkdown/utils";
import { markRule } from "@milkdown/prose";
import { emphasisSchema, strongSchema } from "@milkdown/preset-commonmark";

/**
 * Replacements for preset-commonmark's emphasis-star and strong input rules.
 *
 * The stock rules have NO flanking checks:
 *   emphasis: /(?:^|[^*])\*([^*]+)\*$/        — typing "5 * 3 * 2" italicizes
 *                                               " 3 " (space-adjacent markers),
 *                                               which CommonMark/Obsidian never do
 *   strong:   /(?:\*\*|__)([^*_]+?)(?:\*\*|__)/ — accepts MISMATCHED delimiters
 *                                               (**text__) and space-padded content
 *
 * These versions require the content to start and end with non-whitespace
 * (CommonMark left/right-flanking) and matched delimiter pairs, so unrelated
 * characters are never combined into formatting.
 *
 * The underscore emphasis rule in the preset already has proper \b +
 * non-whitespace guards and is kept as-is.
 */
export const emphasisStarFixInputRule = $inputRule((ctx) =>
  markRule(/(?:^|[^*\\])\*(?!\s)([^*]*[^\s*])\*$/, emphasisSchema.type(ctx), {
    getAttr: () => ({ marker: "*" }),
    updateCaptured: ({ fullMatch, start }) =>
      !fullMatch.startsWith("*") ? { fullMatch: fullMatch.slice(1), start: start + 1 } : {},
  })
);

export const strongStarFixInputRule = $inputRule((ctx) =>
  markRule(/(?:^|[^*\\])\*\*(?!\s)([^*]*[^\s*])\*\*$/, strongSchema.type(ctx), {
    getAttr: () => ({ marker: "*" }),
    updateCaptured: ({ fullMatch, start }) =>
      !fullMatch.startsWith("**") ? { fullMatch: fullMatch.slice(1), start: start + 1 } : {},
  })
);

export const strongUnderscoreFixInputRule = $inputRule((ctx) =>
  markRule(/\b__(?![_\s])(.*?[^_\s])__\b$/, strongSchema.type(ctx), {
    getAttr: () => ({ marker: "_" }),
  })
);
