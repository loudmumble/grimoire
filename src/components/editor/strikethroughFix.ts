import { $inputRule } from "@milkdown/utils";
import { markRule } from "@milkdown/prose";
import { strikethroughSchema } from "@milkdown/preset-gfm";

/**
 * Replacement for preset-gfm's strikethroughInputRule.
 *
 * The stock rule uses /(?<![\w:/])(~{1,2})(.+?)\1(?!\w|\/)/ — the `~{1,2}`
 * alternation fires on SINGLE tildes and on partial states while the user is
 * still typing the closing pair (e.g. after `~~word~` it matches `~word~`
 * with content `~word`), deleting/marking the wrong range and "swallowing"
 * text around the closing tildes.
 *
 * This rule only fires on a completed double-tilde pair with no tildes in the
 * content, so nothing happens until `~~text~~` is fully typed.
 */
export const strikethroughFixInputRule = $inputRule((ctx) =>
  markRule(/(?<![\w:/~])~~([^~]+)~~(?!\w|~|\/)/, strikethroughSchema.type(ctx))
);
