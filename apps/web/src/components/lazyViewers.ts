/** The file and diff viewers, and the lists of changes and a pull request, loaded when first opened, one wrapper each. */
import { lazyComponent } from "../lib/lazyChunk.ts";

export const FileViewer = lazyComponent(() => import("./FileViewer.tsx").then((m) => m.FileViewer));
export const RepoDiffViewer = lazyComponent(() => import("./RepoDiffViewer.tsx").then((m) => m.RepoDiffViewer));
export const RepoChanges = lazyComponent(() => import("./RepoChanges.tsx").then((m) => m.RepoChanges));
export const PullRequestPanel = lazyComponent(() => import("./PullRequestPanel.tsx").then((m) => m.PullRequestPanel));
