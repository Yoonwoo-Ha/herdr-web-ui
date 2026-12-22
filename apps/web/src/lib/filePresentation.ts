import { fileIconKind } from "./fileIcons.ts";
import { fileLineTarget, pathParts } from "./filePaths.ts";

/**
 * Where Settings opens a file: `split`, a tab of the panel beside its pane (lib/docPanels.ts), or a popup. What cannot
 * stand beside a pane (a folder, any file on a narrow window or in a zoomed tab) is a popup either way.
 */
export const FILE_OPEN_TARGETS = ["split", "popup"] as const;
export type FileOpenTarget = (typeof FILE_OPEN_TARGETS)[number];

/** Whether a path's name says the file is text. */
function namesText(path: string): boolean {
  const { extension } = pathParts(fileLineTarget(path.trim()).path);
  return /^\.(?:txt|text|md|markdown|mdx|html?|xhtml|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|json|jsonc|jsonl|ya?ml|toml|xml|csv|tsv|log|ini|conf|cfg|sh|bash|zsh|fish|py|pyi|rb|php|go|rs|c|h|cc|cpp|hpp|cs|java|kt|kts|swift|sql|vue|svelte|astro|ex|exs|erl|hrl|hs|lua|pl|r|jl|diff|patch|env|lock)$/i.test(extension);
}

/** What the viewer found at a path: a file it shows as text, a file of any other kind, or a folder. */
export type ViewedKind = "text" | "file" | "folder";

/**
 * Whether a path's name alone says it is a file, so that it goes to the split at once. Any other is looked at in a popup
 * first: a folder put in the split would take the pane's room and give it back a moment later.
 */
export function namesFile(path: string): boolean {
  return namesText(path) || fileIconKind(fileLineTarget(path.trim()).path) !== "file";
}
