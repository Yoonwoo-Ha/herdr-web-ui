import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Check, Columns2, Copy, CopySlash, FileText, FoldVertical, MessageSquarePlus, Rows3, Search, TriangleAlert, X } from "lucide-react";

import { RenderBoundary } from "./RenderBoundary.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, framePanelClasses } from "./ui/Frame.tsx";
import { segmentedClasses } from "./ui/segmented.ts";
import { UiDialog } from "./ui/Dialog.tsx";

import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { RepoDiffFilePatch } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import { copyText } from "../lib/clipboard.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { capturedComparison, diffNoteQuote, lineAtRow, noteOverflows } from "../lib/diffLineNotes.ts";
import { replyComments, replyCommentsKey } from "../lib/replyComments.ts";
import { pathParts } from "../lib/filePaths.ts";
import { canHighlight, languageForPath } from "../lib/highlight.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { useMachineApi } from "../lib/machineContext.tsx";
import { comparisonChangedWord, comparisonWord, diffColorable, diffErrorMessage, diffStyleFor, repositoryFilePath, sameComparison, statusWord, unavailableMessage, type RepoDiffTarget } from "../lib/repoDiff.ts";
import { diffReviewScopeKey, useDiffFileViewed } from "../lib/repoDiffReview.ts";
import { DIFF_FIND_MAX_QUERY, diffFindLines, findInDiff, stepMatch, type DiffFindLine } from "../lib/repoDiffFind.ts";
import { useSettings } from "../lib/settings.ts";
import { SHEET_QUERY } from "../lib/sheets.ts";
import { skeletonRows } from "../lib/skeleton.ts";
import { focusInOtherModal, nativeModalOver } from "../lib/useFocusTrap.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useWideEnough } from "../lib/useWideEnough.ts";

const RepoDiff = lazy(() => import("./RepoDiff.tsx"));

export interface RepoDiffViewerProps {
  target: RepoDiffTarget;
  onClose: () => void;
  onOpenFile: (path: string) => void;
  keyboardActive?: boolean;
  note?: { machine: string; blocked: string | null };
  /**
   * A tab of the pane's document panel (components/DocPanel.tsx): the same viewer with no dialog around it and no name
   * or close of its own, which the panel's tab row has. It takes keys only while the focus is in it, and decides its
   * one-column layout by its own width, not the window's.
   */
  pane?: boolean;
  /** a new value reads the patch again */
  revision?: number;
}

interface Writing { line: DiffFindLine; quote: string }

interface DiffNoteDraft {
  writing: Writing;
  text: string;
  open: boolean;
}

const diffTargetDrafts = new Map<string, DiffNoteDraft>();
interface DiffLineDraft { text: string; quote: string }
const diffLineDrafts = new Map<string, DiffLineDraft>();

function diffTargetDraftKey(target: RepoDiffTarget): string {
  return `${target.machineId}\n${target.paneId ?? ""}\n${target.directory ?? ""}\n${target.scope}\n${target.base ?? ""}\n${target.head ?? ""}\n${target.path}`;
}

function diffLineDraftKey(target: RepoDiffTarget, line: Pick<DiffFindLine, "side" | "line">): string {
  return `${diffTargetDraftKey(target)}\n${line.side}:${line.line}`;
}

function readDiffTargetDraft(target: RepoDiffTarget): DiffNoteDraft | null {
  const key = diffTargetDraftKey(target);
  const mem = diffTargetDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:diff-note-target:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffNoteDraft>;
    if (parsed.writing && typeof parsed.text === "string") {
      return { writing: parsed.writing, text: parsed.text, open: parsed.open === true };
    }
  } catch {}
  return null;
}

function writeDiffTargetDraft(target: RepoDiffTarget, draft: DiffNoteDraft | null): void {
  const key = diffTargetDraftKey(target);
  if (draft === null || draft.text.trim() === "") {
    diffTargetDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:diff-note-target:${key}`); } catch {}
    return;
  }
  diffTargetDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:diff-note-target:${key}`, JSON.stringify(draft)); } catch {}
}

function readDiffLineDraft(target: RepoDiffTarget, line: Pick<DiffFindLine, "side" | "line">): DiffLineDraft | null {
  const key = diffLineDraftKey(target, line);
  const mem = diffLineDrafts.get(key);
  if (mem !== undefined) return mem;
  try {
    const raw = window.sessionStorage?.getItem(`ovis:diff-note-line:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiffLineDraft>;
    if (typeof parsed.text === "string" && typeof parsed.quote === "string") return { text: parsed.text, quote: parsed.quote };
  } catch {}
  return null;
}

function writeDiffLineDraft(target: RepoDiffTarget, writing: Writing, text: string): void {
  const key = diffLineDraftKey(target, writing.line);
  if (text.trim() === "") {
    diffLineDrafts.delete(key);
    try { window.sessionStorage?.removeItem(`ovis:diff-note-line:${key}`); } catch {}
    return;
  }
  const draft = { text, quote: writing.quote };
  diffLineDrafts.set(key, draft);
  try { window.sessionStorage?.setItem(`ovis:diff-note-line:${key}`, JSON.stringify(draft)); } catch {}
}

type Load = { status: "pending" } | { status: "failed"; error: unknown } | { status: "stale" } | { status: "ready"; answer: RepoDiffFilePatch };
const PENDING: Load = { status: "pending" };

type Shown = { kind: "patch" | "path"; text: string };

const ACTION_CLASS =
  "icon-button repo-diff-action flex-none text-text-dim hover:enabled:text-text-strong aria-pressed:bg-hover aria-pressed:text-accent [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]";
const ACTION_PANE_CLASS = `${ACTION_CLASS} w-[var(--bar-control-h)] h-[var(--bar-control-h)] rounded-sm [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)]`;
/** The width under which a diff drawn in a pane shows one column, as a window under the sheet width does. */
const PANE_SPLIT_MIN_PX = 640;
const NOTE_CLASS = "repo-diff-note m-0 mt-3 text-text-dim text-sm text-center";

function statusBadgeClass(status: RepoDiffFilePatch["file"]["status"]): string {
  switch (status) {
    case "added":
      return badgeClasses(undefined, { tone: "success", radius: "pill" });
    case "untracked":
      return badgeClasses("border-dashed [&.repo-diff-status]:text-[var(--syntax-inserted)]", { tone: "outline", radius: "pill" });
    case "deleted":
    case "unmerged":
      return badgeClasses(undefined, { tone: "danger", radius: "pill" });
    case "modified":
      return badgeClasses(undefined, { tone: "info", radius: "pill" });
    case "copied":
    case "renamed":
    case "type_changed":
      return badgeClasses(undefined, { tone: "neutral", radius: "pill" });
  }
}

function CopyButton({ text, label, doneLabel, icon, onShowText, className = ACTION_CLASS }: { text: string | null; label: string; doneLabel: string; icon: ReactNode; onShowText: (text: string) => void; className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const name = copied ? doneLabel : label;
  const copy = async (): Promise<void> => {
    if (text === null) return;
    if (await copyText(text)) setCopied(true);
    else onShowText(text);
  };
  return <button type="button" className={className} aria-label={name} title={name} disabled={text === null} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : icon}
  </button>;
}

function matchPlace(t: Translate, match: DiffFindLine): string {
  const line = match.line.toLocaleString();
  switch (match.kind) {
    case "addition": return t("Added line {line}", { line });
    case "deletion": return t("Removed line {line}", { line });
    case "context": return t("Unchanged line {line}", { line });
  }
}

function DiffNoteForm({ writing, path, text, error, disabled, onText, onSave, onCancel }: {
  writing: Writing; path: string; text: string; error: string | null; disabled: boolean;
  onText: (value: string) => void; onSave: () => void; onCancel: () => void;
}) {
  const t = useT();
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { field.current?.focus({ preventScroll: true }); }, []);
  return <form className="repo-diff-line-note-form flex-none grid gap-2 p-3 border-t border-border-hairline bg-elevated" aria-label={t("Note on {place}", { place: matchPlace(t, writing.line) })}
    onSubmit={(event) => { event.preventDefault(); onSave(); }}>
    <p className="repo-diff-line-note-place flex flex-wrap gap-2 m-0 text-text-dim text-sm"><span>{matchPlace(t, writing.line)}</span><span className="repo-diff-line-note-path min-w-0 [overflow-wrap:anywhere] font-mono text-xs" dir="ltr">{path}</span></p>
    <pre className="repo-diff-line-note-line m-0 max-h-[calc(var(--fs-xs)*var(--lh-code)*3)] overflow-auto py-1 px-2 border border-border-hairline rounded-sm bg-bg font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]" data-kind={writing.line.kind}><code>{writing.line.text === "" ? " " : writing.line.text}</code></pre>
    <textarea ref={field} className="input repo-diff-line-note-field min-h-[calc(var(--control-h)*2)] resize-y text-[length:var(--fs-input)]" rows={2} value={text} placeholder={t("What should the agent know about this line?")}
      aria-label={t("Note")} onChange={(event) => onText(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSave(); }
      }} />
    {error !== null && <p className="repo-diff-line-note-error m-0 text-[var(--syntax-deleted)] text-sm" role="alert">{error}</p>}
    <div className="repo-diff-line-note-actions flex justify-end gap-2">
      <Button className="[@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" onClick={onCancel}>{t("Cancel")}</Button>
      <Button type="submit" variant="primary" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" disabled={disabled || text.trim() === ""}>{t("Add to next message")}</Button>
    </div>
  </form>;
}

const DIFF_SKELETON_ROWS = 6;

function DiffSkeleton({ label }: { label: string }) {
  return <div className="repo-diff-loading flex flex-col gap-2 max-w-[var(--content-w)] py-2 px-3" role="status">
    <span className="visually-hidden">{label}</span>
    {skeletonRows(DIFF_SKELETON_ROWS).map((width, index) => <div key={index} className="repo-diff-loading-row flex items-center gap-3 h-[calc(var(--fs-xs)*var(--lh-code))]" aria-hidden="true">
      <Skeleton className="repo-diff-loading-number w-6" />
      <Skeleton width={width} />
    </div>)}
  </div>;
}

export function RepoDiffViewer({ target, onClose, onOpenFile, keyboardActive = true, note, pane = false, revision = 0 }: RepoDiffViewerProps) {
  const t = useT();
  const { settings, update, resolvedEntry } = useSettings();
  const { fetchRepoDiffFile } = useMachineApi();
  const surface = useRef<HTMLDivElement>(null);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const setPaneFrame = useCallback((node: HTMLDivElement | null) => { surface.current = node; setFrame(node); }, []);
  const sheet = useMediaQuery(SHEET_QUERY);
  const roomy = useWideEnough(pane ? frame : null, PANE_SPLIT_MIN_PX);
  const narrow = pane ? !roomy : sheet;
  const [load, setLoad] = useState<Load>(PENDING);
  const [folded, setFolded] = useState(false);
  const [shown, setShown] = useState<Shown | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [finding, setFinding] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [findRequest, setFindRequest] = useState(0);
  const findInput = useRef<HTMLInputElement>(null);
  const findButton = useRef<HTMLButtonElement>(null);
  const findOpener = useRef<HTMLElement | null>(null);
  const findingRef = useRef(finding);
  findingRef.current = finding;
  const initialDraft = readDiffTargetDraft(target);
  const [cursor, setCursor] = useState<{ index: number; quiet: boolean } | null>(null);
  const [writing, setWriting] = useState<Writing | null>(() => initialDraft?.open ? initialDraft.writing : null);
  const [noteText, setNoteText] = useState(() => initialDraft?.open ? initialDraft.text : "");
  const [noteError, setNoteError] = useState<string | null>(null);
  const [noteAdded, setNoteAdded] = useState(false);
  const writingRef = useRef<{ open: boolean; empty: boolean }>({ open: false, empty: true });
  writingRef.current = { open: writing !== null, empty: noteText.trim() === "" };
  const bodyRef = useRef<HTMLDivElement>(null);
  const beginNoteRef = useRef<(line: DiffFindLine) => void>(() => {});

  const { machineId, paneId, directory, scope, base, head, comparison, path, oldPath } = target;
  useEffect(() => {
    const saved = readDiffTargetDraft(target);
    if (saved?.open) {
      setWriting(saved.writing);
      setNoteText(saved.text);
    } else {
      setWriting(null);
      setNoteText("");
    }
    setNoteError(null);
    setNoteAdded(false);
  }, [machineId, paneId, directory, scope, base, head, path]);
  useEffect(() => {
    let live = true;
    setLoad(PENDING);
    setShown(null);
    fetchRepoDiffFile({ paneId, directory, scope, base, head, comparison }, path, oldPath).then(
      (answer) => { if (live) setLoad(sameComparison(answer.comparison ?? null, comparison) ? { status: "ready", answer } : { status: "stale" }); },
      (error: unknown) => { if (live) setLoad({ status: "failed", error }); },
    );
    return () => { live = false; };
  }, [fetchRepoDiffFile, paneId, directory, scope, base, head, comparison, path, oldPath, revision]);

  const patchText = load.status === "ready" ? load.answer.patch : null;
  useEffect(() => {
    setQuery("");
    setActiveIndex(null);
    setCursor(null);
  }, [patchText]);

  const openFind = useCallback((): void => {
    const focused = document.activeElement;
    if (!findingRef.current || findOpener.current?.isConnected !== true) findOpener.current = focused instanceof HTMLElement && focused !== findInput.current ? focused : findButton.current;
    setShown(null);
    setFinding(true);
    setFindRequest((request) => request + 1);
  }, []);
  useLayoutEffect(() => {
    if (findRequest === 0) return;
    findInput.current?.focus();
    findInput.current?.select();
  }, [findRequest]);
  const closeFind = useCallback((): void => {
    setFinding(false);
    const opener = findOpener.current;
    findOpener.current = null;
    (opener?.isConnected === true ? opener : findButton.current)?.focus();
  }, []);

  useEffect(() => {
    if (!keyboardActive) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.isComposing || event.keyCode === 229 || nativeModalOver(surface.current) || focusInOtherModal(surface.current)) return;
      if (pane && surface.current?.contains(document.activeElement) !== true) return;
      // Ctrl/Cmd+F is this dialog's: the browser's own find cannot reach the rows not mounted
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
        const focused = document.activeElement;
        const owner = focused instanceof Element && surface.current?.contains(focused) !== true ? focused.closest("dialog, [aria-modal='true']") : null;
        if (owner !== null && surface.current !== null && !owner.contains(surface.current)) return;
        event.preventDefault();
        if (patchText !== null || findingRef.current) openFind();
        return;
      }
      if (event.key !== "Escape") return;
      const inFind = document.activeElement instanceof Element && document.activeElement.closest(".repo-diff-find") !== null;
      if (findingRef.current && inFind) { event.preventDefault(); event.stopPropagation(); closeFind(); return; }
      if (writingRef.current.open) {
        event.preventDefault();
        event.stopPropagation();
        if (writingRef.current.empty) { setWriting(null); bodyRef.current?.focus({ preventScroll: true }); }
        return;
      }
      if (findingRef.current) { event.preventDefault(); event.stopPropagation(); closeFind(); return; }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [keyboardActive, patchText, openFind, closeFind, pane]);

  useLayoutEffect(() => {
    if (shown === null) return;
    textRef.current?.focus();
    textRef.current?.select();
  }, [shown]);

  const answer = load.status === "ready" ? load.answer : null;
  const file = answer?.file ?? null;
  const patch = answer?.patch ?? null;
  const style = diffStyleFor(settings.diffStyle, narrow);
  const wantsColor = canHighlight(languageForPath(path));
  const colored = patch !== null && diffColorable(path, patch);
  const notes = [
    wantsColor && patch !== null && !colored ? t("Too long to highlight") : null,
    narrow && settings.diffStyle === "split" ? t("Split view needs a wider screen; showing one column.") : null,
  ].filter((note): note is string => note !== null);
  const { stem, extension } = pathParts(path);
  const { folder } = pathParts(path);
  const openable = answer !== null && file !== null && file.status !== "deleted";
  const findLines = useMemo(() => diffFindLines(patch), [patch]);
  const matches = useMemo(() => findInDiff(findLines, query), [findLines, query]);
  const current = activeIndex !== null && activeIndex < matches.length ? activeIndex : null;
  const activeMatch = current === null ? null : matches[current] ?? null;
  const step = (direction: 1 | -1): void => { setActiveIndex(stepMatch(current, matches.length, direction)); setCursor(null); };
  const cursorLine = cursor === null ? null : findLines[cursor.index] ?? null;
  const pointed: DiffFindLine | null = finding && activeMatch !== null && cursor === null ? activeMatch : cursorLine;
  const indexOf = (line: DiffFindLine): number => findLines.findIndex((item) => item.side === line.side && item.line === line.line);
  const blocked = note?.blocked ?? null;
  const commentsKey = target.paneId === null ? null : replyCommentsKey(paneStorageId(target.machineId, target.paneId));
  const beginNote = (line: DiffFindLine): void => {
    if (note === undefined || answer === null || patch === null || blocked !== null || (writing !== null && noteText.trim() !== "")) return;
    const quote = diffNoteQuote({ machine: note.machine, repository: answer.repository.root, comparison: capturedComparison(answer, patch), path, line });
    const restored = readDiffLineDraft(target, line);
    const nextWriting = { line, quote: restored?.quote ?? quote };
    const text = restored?.text ?? "";
    setWriting(nextWriting);
    setNoteText(text);
    writeDiffTargetDraft(target, { writing: nextWriting, text, open: text.trim() !== "" });
    setNoteError(null);
    setNoteAdded(false);
  };
  beginNoteRef.current = beginNote;
  const closeNote = (): void => {
    if (writing !== null) writeDiffLineDraft(target, writing, noteText);
    writeDiffTargetDraft(target, null);
    setWriting(null);
    setNoteError(null);
    bodyRef.current?.focus({ preventScroll: true });
  };
  const updateNoteText = (value: string): void => {
    setNoteText(value);
    setNoteError(null);
    if (writing !== null) {
      writeDiffLineDraft(target, writing, value);
      writeDiffTargetDraft(target, { writing, text: value, open: value.trim() !== "" });
    }
  };
  const saveNote = (): void => {
    if (writing === null || commentsKey === null || target.paneId === null || noteText.trim() === "" || blocked !== null) return;
    const draft = composerDrafts.read(`ovis:composer-draft:${paneStorageId(target.machineId, target.paneId)}`).text;
    if (noteOverflows(replyComments.unreserved(replyComments.read(commentsKey)), draft, writing.quote, noteText)) {
      setNoteError(t("This note would make your next message too long. Shorten the note or the message, or remove a waiting comment."));
      return;
    }
    if (!replyComments.add(commentsKey, writing.quote, noteText, "diff")) {
      setNoteError(t("This note could not be saved on this device."));
      return;
    }
    writeDiffLineDraft(target, writing, "");
    writeDiffTargetDraft(target, null);
    setNoteAdded(true);
    setWriting(null);
    setNoteText("");
    setNoteError(null);
    bodyRef.current?.focus({ preventScroll: true });
  };
  const onLine = useCallback((side: "deletions" | "additions", lineNumber: number, open: boolean): void => {
    const line = lineAtRow(findLines, side, lineNumber);
    if (line === null) return;
    setCursor({ index: findLines.indexOf(line), quiet: true });
    setNoteAdded(false);
    if (open) beginNoteRef.current(line);
  }, [findLines]);
  const moveCursor = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (note === undefined || findLines.length === 0 || !(event.target instanceof Element) || event.target.closest("input, textarea, button, a") !== null || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const from = pointed === null ? -1 : indexOf(pointed);
      const index = from < 0 ? (event.key === "ArrowDown" ? 0 : findLines.length - 1) : Math.min(Math.max(from + (event.key === "ArrowDown" ? 1 : -1), 0), findLines.length - 1);
      setCursor({ index, quiet: false });
      setNoteAdded(false);
    } else if (event.key === "Enter" && pointed !== null) {
      event.preventDefault();
      beginNote(pointed);
    }
  };
  const mark = finding && cursor === null ? activeMatch : cursorLine === null || cursor === null ? null : { side: cursorLine.side, line: cursorLine.line, start: 0, end: 0, quiet: cursor.quiet };
  const unfold = useCallback(() => setFolded(false), []);
  const findCount = query === "" ? "" : current !== null ? t("{current} of {total}", { current: current + 1, total: matches.length }) : matches.length === 0 ? t("No matches") : "";
  const reviewScopeKey = answer === null ? null : diffReviewScopeKey(machineId, answer.repository.root, target);
  const [viewed, toggleViewed] = useDiffFileViewed(reviewScopeKey, path, file);

  const body = (() => {
    if (shown !== null) return <textarea ref={textRef} className={cn(
      "repo-diff-select-source flex-auto min-h-0 w-full m-0 p-3 bg-input text-text font-mono text-xs leading-[var(--lh-base)] whitespace-pre resize-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-offset)]",
      pane ? "border border-border-hairline rounded-md" : "border-0 rounded-none",
    )} readOnly value={shown.text} aria-label={shown.kind === "patch" ? t("Patch") : t("Path")} spellCheck={false} />;
    if (load.status === "pending") return <DiffSkeleton label={t("Opening…")} />;
    if (load.status === "stale") return <p className={NOTE_CLASS} role="alert">{comparisonChangedWord(t)}</p>;
    if (load.status === "failed") {
      const stale = load.error instanceof ApiError && load.error.status === 404 && load.error.code === "not_found";
      return <p className={NOTE_CLASS} role="alert">{stale ? t("This file has no changes here any more; the list is out of date.") : diffErrorMessage(t, load.error)}</p>;
    }
    const unavailable = unavailableMessage(t, load.answer);
    if (unavailable !== null || patch === null) return <p className={NOTE_CLASS}>{unavailable ?? t("No lines changed.")}</p>;
    return <RenderBoundary resetKey={patch} fallback={() => <p className={NOTE_CLASS} role="alert">{t("This change can't be shown.")}</p>}>
      <Suspense fallback={<DiffSkeleton label={t("Opening…")} />}>
        <RepoDiff patch={patch} style={style} folded={folded} wrap={settings.wrapCode} theme={resolvedEntry.mode} colored={colored} active={mark} onUnfold={unfold}
          onLine={note === undefined ? undefined : onLine} noteBlocked={blocked} />
      </Suspense>
    </RenderBoundary>;
  })();

  const action = pane ? ACTION_PANE_CLASS : ACTION_CLASS;
  const meta = (
    <p className="repo-diff-meta m-0 flex items-center gap-[var(--space-2)] text-text-dim font-mono text-meta whitespace-nowrap [@media(max-width:600px)]:flex-wrap [@media(max-width:600px)]:gap-y-[var(--space-1)]" title={oldPath === null ? path : t("Renamed from {path}", { path: oldPath })}>
      {load.status === "pending" && <>
        <Skeleton className="repo-diff-skeleton-status w-[6em] h-[var(--chip-h)] rounded-pill" />
        <Skeleton className="repo-diff-skeleton-counts w-[4em]" />
      </>}
      {file !== null && <span className={cn("repo-diff-status", statusBadgeClass(file.status))} data-status={file.status}>{statusWord(t, file.status)}</span>}
      {file !== null && file.additions !== null && file.deletions !== null && <span className="repo-diff-counts flex-none inline-flex items-center gap-[var(--space-1-5)] font-mono text-meta tabular-nums [font-variant-numeric:var(--font-numeric)]">
        <span className="repo-diff-added text-[var(--syntax-inserted)]">+{file.additions.toLocaleString()}</span>
        <span className="repo-diff-deleted text-[var(--syntax-deleted)]">−{file.deletions.toLocaleString()}</span>
      </span>}
      {file?.binary === true && <span className="repo-diff-binary flex-none font-ui">{t("Binary")}</span>}
      {notes.length > 0 && <span className="repo-diff-notice flex-none inline-flex items-center gap-1 cursor-help text-notice font-ui font-medium [&_svg]:flex-none [&_svg]:w-[1.1em] [&_svg]:h-[1.1em]" title={notes.join("\n")}>
        <TriangleAlert aria-hidden="true" />
        <span>{notes[0]}</span>
        <span className="visually-hidden">{notes.join(". ")}</span>
      </span>}
      <span className="repo-diff-compare flex-none font-ui">{comparisonWord(t, target)}</span>
      {folder !== "" && <span className="repo-diff-path @container flex-[1_1_0] min-w-0 overflow-hidden [direction:rtl] text-left text-ellipsis [@media(max-width:600px)]:basis-full"><span dir="ltr" className="[@container(max-width:64px)]:invisible">{folder}</span></span>}
    </p>
  );
  const viewedButton = (
    <button
      type="button"
      role="checkbox"
      aria-checked={viewed}
      className={cn(
        "btn repo-diff-viewed flex-none gap-[var(--space-1-5)] px-[var(--space-2)] text-meta font-medium [@media(max-width:600px)]:[grid-area:viewed] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]",
        pane ? "h-[var(--bar-control-h)]" : "h-[var(--control-h)]",
        viewed
          ? "border-status-done bg-status-done-tint text-status-done"
          : "text-text-dim",
      )}
      data-viewed={viewed || undefined}
      disabled={file === null}
      aria-label={viewed ? t("Mark {path} unviewed", { path: `${stem}${extension}` }) : t("Mark {path} viewed", { path: `${stem}${extension}` })}
      title={viewed ? t("Viewed") : t("Mark as viewed")}
      onClick={toggleViewed}
    >
      <span
        className={cn(
          "repo-diff-viewed-box flex-none w-[var(--icon-size-sm)] h-[var(--icon-size-sm)] inline-flex items-center justify-center border [border-width:var(--hairline)] rounded-xs [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [&_svg]:[stroke-width:2.5]",
          viewed ? "border-status-done bg-status-done text-status-ink" : "border-border-strong bg-transparent text-transparent",
        )}
        aria-hidden="true"
      >
        {viewed && <Check />}
      </span>
      <span>{t("Viewed")}</span>
    </button>
  );
  const styles = (
    <div className={pane
      ? segmentedClasses("repo-diff-styles flex-none self-center m-0", { surface: "elevated", shadow: "thumb", size: "toolbar" })
      : segmentedClasses("repo-diff-styles flex-none self-center m-0 [@media(max-width:380px)]:[&.repo-diff-styles]:gap-0 [@media(max-width:380px)]:[&.repo-diff-styles]:p-0", { surface: "elevated", shadow: "thumb", size: "toolbar" })} role="group" aria-label={t("Diff layout")}>
      <button type="button" aria-pressed={style === "unified"} title={t("Unified")} onClick={() => update({ diffStyle: "unified" })}><Rows3 aria-hidden="true" /><span className={cn("repo-diff-style-word [@media(max-width:600px)]:sr-only", pane && "sr-only")}>{t("Unified")}</span></button>
      <button type="button" aria-pressed={style === "split"} disabled={narrow} title={narrow ? t("Split view needs a wider screen") : t("Split")} onClick={() => update({ diffStyle: "split" })}><Columns2 aria-hidden="true" /><span className={cn("repo-diff-style-word [@media(max-width:600px)]:sr-only", pane && "sr-only")}>{t("Split")}</span></button>
    </div>
  );
  const tools = (
    <div className="repo-diff-group flex items-center gap-1 [@media(max-width:380px)]:[&.repo-diff-group]:gap-0">
      <button ref={findButton} type="button" className={action} aria-pressed={finding} aria-label={t("Find in diff")} title={patch === null && !finding ? t("There is no loaded patch to search.") : t("Find in diff")} disabled={patch === null && !finding} onClick={() => (finding ? closeFind() : openFind())}><Search aria-hidden="true" /></button>
      <button type="button" className={action} aria-pressed={folded} aria-label={t("Fold context")} title={folded ? t("Showing one line around each change") : t("Fold context")} disabled={patch === null} onClick={() => setFolded((value) => !value)}><FoldVertical aria-hidden="true" /></button>
      <button type="button" className={action} aria-label={t("Open file")} title={t("Open file")} disabled={!openable} onClick={() => answer !== null && onOpenFile(repositoryFilePath(answer.repository.root, path))}><FileText aria-hidden="true" /></button>
      {shown === null && <>
        <CopyButton text={path} label={t("Copy path")} doneLabel={t("Path copied")} icon={<CopySlash aria-hidden="true" />} className={action} onShowText={(text) => setShown({ kind: "path", text })} />
        {(load.status === "pending" || patch !== null) && <CopyButton text={patch} label={t("Copy patch")} doneLabel={t("Patch copied")} icon={<Copy aria-hidden="true" />} className={action} onShowText={(text) => setShown({ kind: "patch", text })} />}
      </>}
    </div>
  );
  const header = pane ? (
    <header className="repo-diff-header repo-diff-header-pane flex-none flex flex-wrap items-center min-w-0 gap-x-[var(--space-3)] gap-y-[var(--space-1)] min-h-[calc(var(--control-h)-var(--space-1))] py-[var(--space-1)] pr-[var(--space-2)] pl-[var(--space-3)] border-b border-border-hairline bg-panel">
      <div className="repo-diff-title flex-auto min-w-0">{meta}</div>
      {viewedButton}
      <div className="repo-diff-actions flex-none flex items-center gap-[var(--space-2)]">{styles}{tools}</div>
    </header>
  ) : (
    <header className="modal-header repo-diff-header flex-none flex items-center min-w-0 gap-4 px-5 py-4 border-b border-border-hairline [@media(max-width:600px)]:grid [@media(max-width:600px)]:grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:600px)]:[grid-template-areas:'title_viewed_close'_'actions_actions_actions'] [@media(max-width:600px)]:gap-2 [@media(max-width:380px)]:[&.repo-diff-header]:px-1">
      <div className="repo-diff-title flex-auto min-w-0 [@media(max-width:600px)]:[grid-area:title]">
        <h2 className="modal-title m-0 flex flex-1 min-w-0 whitespace-nowrap text-lg font-semibold leading-[var(--lh-tight)] tracking-[var(--tracking-tight)] text-text-strong"><span className="repo-diff-stem min-w-0 overflow-hidden text-ellipsis">{stem}</span>{extension}</h2>
        {meta}
      </div>
      {viewedButton}
      <div className="repo-diff-actions flex-none flex items-center gap-4 [@media(max-width:600px)]:[grid-area:actions] [@media(max-width:600px)]:gap-2 [@media(max-width:600px)]:min-w-0 [@media(max-width:600px)]:flex-wrap [@media(max-width:600px)]:justify-between [@media(max-width:380px)]:[&.repo-diff-actions]:gap-0">{styles}{tools}</div>
      <button type="button" className={cn(ACTION_CLASS, "repo-diff-close [@media(max-width:600px)]:[grid-area:close] [@media(max-width:600px)]:self-start")} aria-label={t("Close diff")} title={t("Close diff")} onClick={onClose}><X aria-hidden="true" /></button>
    </header>
  );
  const content = <>
    {header}
    {finding && <form className="find-bar repo-diff-find flex-none py-[var(--space-2)] px-[var(--space-3)] bg-panel border-b [border-bottom-width:var(--hairline)] border-border-hairline" role="search" aria-label={t("Find in diff")} onSubmit={(event) => { event.preventDefault(); step(1); }}>
      <div className="find-bar-controls flex items-center gap-2 [@media(max-width:480px)]:flex-wrap">
        <label className="find-bar-query flex items-center gap-[var(--space-2)] flex-auto min-w-0 text-text-dim [&>svg]:flex-none [@media(max-width:480px)]:basis-full">
          <Search size={16} aria-hidden="true" />
          <span className="repo-diff-find-label flex-none whitespace-nowrap text-md [@media(max-width:600px)]:text-chat">{t("Find in diff")}</span>
          <input ref={findInput} className="input w-full min-w-0 [@media(min-width:641px)]:[--field-fs:var(--fs-md)] [@media(min-width:641px)]:[&:not([data-armed])]:text-md [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" type="search" value={query} maxLength={DIFF_FIND_MAX_QUERY} disabled={patch === null} spellCheck={false}
            onChange={(event) => { setQuery(event.target.value); setActiveIndex(0); setCursor(null); }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
              if (event.key === "Enter") { event.preventDefault(); step(event.shiftKey ? -1 : 1); }
            }} />
        </label>
        <span className="find-bar-count inline-flex flex-none flex-wrap gap-x-2 me-2 text-text-dim text-md tabular-nums [@media(max-width:600px)]:text-chat [@media(max-width:480px)]:mr-auto" role="status">
          {findCount}
          {activeMatch !== null && <span className="repo-diff-find-place text-text">{matchPlace(t, activeMatch)}</span>}
        </span>
        <button className={ACTION_CLASS} type="button" aria-label={t("Previous match")} title={t("Previous match")} disabled={matches.length === 0} onClick={() => step(-1)}><ArrowUp size={16} aria-hidden="true" /></button>
        <button className={ACTION_CLASS} type="button" aria-label={t("Next match")} title={t("Next match")} disabled={matches.length === 0} onClick={() => step(1)}><ArrowDown size={16} aria-hidden="true" /></button>
        <button className={ACTION_CLASS} type="button" aria-label={t("Close search")} title={t("Close search")} onClick={closeFind}><X size={16} aria-hidden="true" /></button>
      </div>
      <p className="find-bar-hint mt-[var(--space-1)] mb-0 text-text-dim text-md [@media(max-width:600px)]:text-chat">{patch === null ? t("There is no loaded patch to search.") : t("Searches this loaded patch, including context. Content outside the patch is not searched.")}</p>
    </form>}
    <div className={cn(
      "repo-diff-body flex-auto min-w-0 min-h-0 flex flex-col overflow-hidden focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[calc(var(--ring-offset)*-1)]",
      pane ? "p-0 bg-surface-canvas" : "p-[var(--space-2)] bg-panel pointer-coarse:p-0",
    )} ref={bodyRef} onKeyDown={moveCursor}
      {...(note !== undefined && patch !== null && shown === null ? { tabIndex: 0, "aria-label": t("Diff lines: the arrow keys pick a line, Enter adds a note on it") } : {})}>
      {pane ? body : (
        <div className={frameClasses("flex-auto min-w-0 min-h-0 overflow-hidden pointer-coarse:p-0 pointer-coarse:rounded-none")}>
          <div className={framePanelClasses("flex-auto min-w-0 min-h-0 flex flex-col overflow-hidden pointer-coarse:rounded-none pointer-coarse:border-0 pointer-coarse:shadow-none")}>
            {body}
          </div>
        </div>
      )}
    </div>
    {note !== undefined && patch !== null && shown === null && writing === null && <div className="repo-diff-line-bar flex-none flex items-center gap-3 min-w-0 py-2 px-3 border-t border-border-hairline bg-elevated">
      <p className="repo-diff-line-place flex-auto min-w-0 m-0 text-text-dim text-sm" role="status">
        {noteAdded ? t("Note added. It goes first in the next message you send from this pane's Chat (not with a slash command, a ! line or an answer to a question).")
          : blocked !== null ? blocked
          : pointed !== null ? matchPlace(t, pointed)
          : t("Pick a line to add a note.")}
      </p>
      <button type="button" className="btn repo-diff-line-note-open flex-none gap-1 [@media(pointer:coarse)]:min-h-[var(--touch-target)]" disabled={pointed === null || blocked !== null} title={blocked ?? undefined}
        onClick={() => pointed !== null && beginNote(pointed)}>
        <MessageSquarePlus aria-hidden="true" />{t("Add a note")}
      </button>
    </div>}
    {writing !== null && <DiffNoteForm writing={writing} path={path} text={noteText} error={noteError ?? blocked} disabled={blocked !== null}
      onText={updateNoteText} onSave={saveNote} onCancel={closeNote} />}
  </>;
  if (pane) return <div ref={setPaneFrame} className="repo-diff-viewer repo-diff-pane flex-auto flex flex-col w-full min-w-0 min-h-0" role="group" aria-label={t("Changes to {name}", { name: `${stem}${extension}` })}>{content}</div>;
  return (
    <UiDialog
      open
      onClose={onClose}
      paused={!keyboardActive}
      manageBack={false}
      render={<section />}
      zIndex={keyboardActive ? "calc(var(--z-modal) + 1)" : "var(--z-modal)"}
      surfaceRef={surface}
      aria-label={t("Changes to {name}", { name: `${stem}${extension}` })}
      scrimClassName="repo-diff-scrim [@media(pointer:coarse)]:[&.repo-diff-scrim]:p-0 [@media(pointer:coarse)]:[&.repo-diff-scrim]:bottom-auto [@media(pointer:coarse)]:[&.repo-diff-scrim]:h-[var(--app-height,100dvh)] [@media(pointer:coarse)]:[&.repo-diff-scrim]:items-stretch"
      className="repo-diff-viewer w-[min(96vw,var(--dialog-w-xl))] max-w-full min-w-0 h-[min(92dvh,100%)] [@media(pointer:coarse)]:[&.repo-diff-viewer]:w-full [@media(pointer:coarse)]:[&.repo-diff-viewer]:max-h-full [@media(pointer:coarse)]:[&.repo-diff-viewer]:h-full [@media(pointer:coarse)]:[&.repo-diff-viewer]:rounded-none [@media(pointer:coarse)]:[&.repo-diff-viewer]:pt-[env(safe-area-inset-top,0px)] [@media(pointer:coarse)]:[&.repo-diff-viewer]:pr-[env(safe-area-inset-right,0px)] [@media(pointer:coarse)]:[&.repo-diff-viewer]:pb-[env(safe-area-inset-bottom,0px)] [@media(pointer:coarse)]:[&.repo-diff-viewer]:pl-[env(safe-area-inset-left,0px)]"
    >
      {content}
    </UiDialog>
  );
}
