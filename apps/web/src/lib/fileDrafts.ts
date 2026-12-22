/**
 * The text typed into a file and not saved, by PC and full path, for as long as the page lives. The editor writes it
 * (components/TextFileEditor.tsx); a document panel asks it before a tab goes to make room (lib/docPanels.ts).
 */
import type { EditableText } from "../../../../packages/protocol/files.ts";

export interface FileDraft { file: EditableText; draft: string }
const drafts = new Map<string, FileDraft>();
export const draftKey = (machineId: string, path: string): string => `${machineId}\u0000${path}`;
export const draftOf = (key: string): FileDraft | undefined => drafts.get(key);

/** A reload or a closed tab would lose every draft kept: while one is, the browser asks first. */
const askBeforeUnload = (event: BeforeUnloadEvent): void => event.preventDefault();
export function keepDraft(key: string, kept: FileDraft | null): void {
  const had = drafts.size > 0;
  if (kept === null) drafts.delete(key);
  else drafts.set(key, kept);
  if (!had && drafts.size > 0) window.addEventListener("beforeunload", askBeforeUnload);
  if (had && drafts.size === 0) window.removeEventListener("beforeunload", askBeforeUnload);
}

export function hasDraft(machineId: string, path: string): boolean {
  return drafts.has(draftKey(machineId, path));
}
