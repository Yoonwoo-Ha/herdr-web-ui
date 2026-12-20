import { lazyComponent } from "../lib/lazyChunk.ts";

export const SetupGuide = lazyComponent(() => import("./SetupGuide.tsx").then((m) => m.SetupGuide));
export const MachineDialog = lazyComponent(() => import("./MachineDialog.tsx").then((m) => m.MachineDialog));
export const SessionHistory = lazyComponent(() => import("./SessionHistory.tsx").then((m) => m.SessionHistory));
export const SettingsDialog = lazyComponent(() => import("./SettingsDialog.tsx").then((m) => m.SettingsDialog));
export const FilesDialog = lazyComponent(() => import("./FilesDialog.tsx").then((m) => m.FilesDialog));
export const WorkspacePullRequestsDialog = lazyComponent(() => import("./WorkspacePullRequestsDialog.tsx").then((m) => m.WorkspacePullRequestsDialog));
export const FapWorkspace = lazyComponent(() => import("./FapWorkspace.tsx").then((m) => m.FapWorkspace));
export const NewSessionDialog = lazyComponent(() => import("./NewSessionDialog.tsx").then((m) => m.NewSessionDialog));
export const PullRequestsOverviewDialog = lazyComponent(() => import("./PullRequestsOverviewDialog.tsx").then((m) => m.PullRequestsOverviewDialog));
export const WorktreeRequestDialog = lazyComponent(() => import("./WorktreeDialog.tsx").then((m) => m.WorktreeRequestDialog));
export const KeyBarMic = lazyComponent(() => import("./KeyBarMic.tsx").then((m) => m.KeyBarMic));
export const SideQuestions = lazyComponent(() => import("./SideQuestions.tsx").then((m) => m.SideQuestions));
