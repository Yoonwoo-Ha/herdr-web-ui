import { lazyComponent } from "../lib/lazyChunk.ts";

export const SetupGuide = lazyComponent(() => import("./SetupGuide.tsx").then((m) => m.SetupGuide));
export const SettingsDialog = lazyComponent(() => import("./SettingsDialog.tsx").then((m) => m.SettingsDialog));
export const FilesDialog = lazyComponent(() => import("./FilesDialog.tsx").then((m) => m.FilesDialog));
export const FileViewer = lazyComponent(() => import("./FileViewer.tsx").then((m) => m.FileViewer));
export const RepoDiffViewer = lazyComponent(() => import("./RepoDiffViewer.tsx").then((m) => m.RepoDiffViewer));
