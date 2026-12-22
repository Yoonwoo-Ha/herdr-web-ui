/**
 * The notes being written on a diff's lines and not added yet, kept for this window over a reload. The viewer writes
 * them (components/RepoDiffViewer.tsx); a document panel asks before a tab goes to make room (lib/docPanels.ts).
 */
import type { RepoDiffTarget } from "./repoDiff.ts";
import type { DiffFindLine } from "./repoDiffFind.ts";

/** The line a note is being written on, and the quote it goes with. */
export interface Writing { line: DiffFindLine; quote: string }

interface DiffNoteDraft {
  writing: Writing;
  text: string;
  open: boolean;
}

const diffTargetDrafts = new Map<string, DiffNoteDraft>();
interface DiffLineDraft { text: string; quote: string }
const diffLineDrafts = new Map<string, DiffLineDraft>();

type NoteTarget = Pick<RepoDiffTarget, "machineId" | "paneId" | "directory" | "scope" | "base" | "head" | "path">;

function diffTargetDraftKey(target: NoteTarget): string {
  return `${target.machineId}\n${target.paneId ?? ""}\n${target.directory ?? ""}\n${target.scope}\n${target.base ?? ""}\n${target.head ?? ""}\n${target.path}`;
}

function diffLineDraftKey(target: NoteTarget, line: Pick<DiffFindLine, "side" | "line">): string {
  return `${diffTargetDraftKey(target)}\n${line.side}:${line.line}`;
}

const TARGET_STORAGE = "ovis:diff-note-target:", LINE_STORAGE = "ovis:diff-note-line:";

function targetDraftAt(key: string): DiffNoteDraft | null {
  const mem = diffTargetDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(TARGET_STORAGE + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffNoteDraft>;
    if (parsed.writing && typeof parsed.text === "string") {
      return { writing: parsed.writing, text: parsed.text, open: parsed.open === true };
    }
  } catch {}
  return null;
}

function lineDraftAt(key: string): DiffLineDraft | null {
  const mem = diffLineDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(LINE_STORAGE + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffLineDraft>;
    if (typeof parsed.text === "string" && typeof parsed.quote === "string") return { text: parsed.text, quote: parsed.quote };
  } catch {}
  return null;
}

function keepAt<T extends { text: string }>(drafts: Map<string, T>, storage: string, key: string, draft: T | null): void {
  if (draft === null || draft.text.trim() === "") {
    drafts.delete(key);
    try { window.sessionStorage?.removeItem(storage + key); } catch {}
    return;
  }
  drafts.set(key, draft);
  try { window.sessionStorage?.setItem(storage + key, JSON.stringify(draft)); } catch {}
}

export const readDiffTargetDraft = (target: NoteTarget): DiffNoteDraft | null => targetDraftAt(diffTargetDraftKey(target));

export function writeDiffTargetDraft(target: NoteTarget, draft: DiffNoteDraft | null): void {
  keepAt(diffTargetDrafts, TARGET_STORAGE, diffTargetDraftKey(target), draft);
}

export const readDiffLineDraft = (target: NoteTarget, line: Pick<DiffFindLine, "side" | "line">): DiffLineDraft | null => lineDraftAt(diffLineDraftKey(target, line));

export function writeDiffLineDraft(target: NoteTarget, writing: Writing, text: string): void {
  keepAt(diffLineDrafts, LINE_STORAGE, diffLineDraftKey(target, writing.line), { text, quote: writing.quote });
}

/** Whether a note stands open on the diff with words in it. */
export function hasDiffNote(target: NoteTarget): boolean {
  const draft = readDiffTargetDraft(target);
  return draft !== null && draft.open && draft.text.trim() !== "";
}

/**
 * The draft under `from` goes to `to`, in this page and in storage. The stored copy makes room for the new one first,
 * and goes back where storage refuses that. A draft that `to` has already stays, and so does the one under `from`.
 */
function rekey<T>(drafts: Map<string, T>, storage: string, from: string, to: string, at: (key: string) => T | null): void {
  const draft = at(from);
  if (draft === null || at(to) !== null) return;
  drafts.set(to, draft);
  drafts.delete(from);
  try {
    const kept = window.sessionStorage, raw = kept.getItem(storage + from);
    if (raw === null) return;
    kept.removeItem(storage + from);
    try { kept.setItem(storage + to, raw); } catch { kept.setItem(storage + from, raw); }
  } catch {}
}

/**
 * The notes on a diff, once the terminal they were written beside has pane ID `to`. Only that terminal's: a note is for
 * the agent it was written to, so one whose pane closed stays under its own ID (`origin`, lib/docPanels.ts).
 */
export function carryDiffNotes(target: NoteTarget, to: string): void {
  const from = diffTargetDraftKey(target), there = diffTargetDraftKey({ ...target, paneId: to });
  const lines = new Set([...diffLineDrafts.keys()].filter((key) => key.startsWith(`${from}\n`)));
  try {
    const kept = window.sessionStorage;
    for (let index = 0; index < kept.length; index++) {
      const key = kept.key(index);
      if (key?.startsWith(`${LINE_STORAGE}${from}\n`)) lines.add(key.slice(LINE_STORAGE.length));
    }
  } catch {}
  for (const key of lines) rekey(diffLineDrafts, LINE_STORAGE, key, there + key.slice(from.length), lineDraftAt);
  rekey(diffTargetDrafts, TARGET_STORAGE, from, there, targetDraftAt);
}
