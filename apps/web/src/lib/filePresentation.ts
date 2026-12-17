import { fileLineTarget, pathParts } from "./filePaths.ts";

export type FilePresentation = "panel" | "popup";
/**
 * Where Settings opens a file: a popup, the panel beside the pane column, or `split`, a panel of the pane's own tab
 * (lib/docPanels.ts). The first two are the viewer's own presentations; a file opened in a split is not the viewer's
 * to present, so one that does not go there (a picture, a folder, a narrow window) is a popup.
 */
export type FileOpenTarget = FilePresentation | "split";
export const FILE_OPEN_TARGETS = ["popup", "panel", "split"] as const satisfies readonly FileOpenTarget[];

export function filePresentation(path: string): FilePresentation {
  const { extension } = pathParts(fileLineTarget(path.trim()).path);
  return /^\.(?:txt|text|md|markdown|mdx|html?|xhtml|css|scss|sass|less|js|jsx|mjs|cjs|ts|tsx|json|jsonc|jsonl|ya?ml|toml|xml|csv|tsv|log|ini|conf|cfg|sh|bash|zsh|fish|py|pyi|rb|php|go|rs|c|h|cc|cpp|hpp|cs|java|kt|kts|swift|sql|vue|svelte|astro|ex|exs|erl|hrl|hs|lua|pl|r|jl|diff|patch|env|lock)$/i.test(extension) ? "panel" : "popup";
}

export function openPresentation(path: string, open: FileOpenTarget): FilePresentation {
  return open === "panel" ? filePresentation(path) : "popup";
}
