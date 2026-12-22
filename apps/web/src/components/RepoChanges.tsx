import { Autocomplete } from "@base-ui/react/autocomplete";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, FlaskConical, FlaskConicalOff, Folder, FolderOpen, GitBranch, GitMerge, RefreshCw } from "lucide-react";

import { FileGlyph } from "./FileGlyph.tsx";
import { Skeleton } from "./Skeleton.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { Button } from "./ui/Button.tsx";
import { cn } from "./ui/cn.ts";
import { frameClasses, UiFramePanel } from "./ui/Frame.tsx";
import { menuItemClasses, menuSurfaceClasses } from "./ui/menuClasses.ts";
import { segmentedClasses } from "./ui/segmented.ts";

import type { RepoDiffFile, RepoDiffFileList, RepoDiffRefs, RepoDiffScope } from "../../../../packages/protocol/protocol.ts";
import { changeTree, changeTreeFolders, type ChangeTreeEntry } from "../lib/changeTree.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { diffErrorMessage, nothingChangedWord, refName, shortHash, STATUS_MARK, statusWord, type RepoComparison } from "../lib/repoDiff.ts";
import { diffReviewScopeKey, isTestDiffFile, useDiffReviewScope, useHideTestDiffFiles } from "../lib/repoDiffReview.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { skeletonRows } from "../lib/skeleton.ts";

export interface RepoChangesProps {
  paneId: string;
  directory: string;
  onOpenDiff: (comparison: RepoComparison, file: RepoDiffFile) => void;
  /** false while it is kept behind something else: it reads nothing then, and reads again as it comes back */
  shown?: boolean;
}

type Load = { status: "pending" } | { status: "failed"; error: unknown } | { status: "ready"; listing: RepoDiffFileList };
const PENDING: Load = { status: "pending" };

type Refs = { status: "idle" } | { status: "pending" } | { status: "failed"; error: unknown } | { status: "ready"; listing: RepoDiffRefs };
const NO_REFS: Refs = { status: "idle" };

function statusMarkClass(status: RepoDiffFile["status"]): string {
  switch (status) {
    case "added":
      return badgeClasses(undefined, { tone: "success", radius: "sm" });
    case "untracked":
      return badgeClasses("border-dashed [&.repo-change-mark]:text-[var(--syntax-inserted)]", { tone: "outline", radius: "sm" });
    case "deleted":
    case "unmerged":
      return badgeClasses(undefined, { tone: "danger", radius: "sm" });
    case "modified":
      return badgeClasses(undefined, { tone: "info", radius: "sm" });
    case "copied":
    case "renamed":
    case "type_changed":
      return badgeClasses(undefined, { tone: "neutral", radius: "sm" });
  }
}

const REFS_NOTE_CLASS = "repo-changes-refs-note p-2 text-text-dim text-md [@media(pointer:coarse)]:text-lg";
const LIST_NOTE_CLASS = "repo-changes-note m-0 py-2 px-3 text-text-dim text-sm [@media(pointer:coarse)]:text-dense-row";
const ROW_INTERACTION_CLASS = "min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] py-0 pl-[calc(var(--space-3)+var(--depth,0)*var(--repo-change-indent))] flex items-center gap-2 border-0 bg-transparent text-text text-sm text-left cursor-pointer hover:enabled:bg-hover hover:enabled:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong";

/**
 * What changed in the repository the pane sits in: the working tree, the index, two commits, or
 * the branch against a base of the reader's choosing (the working tree against the merge base of
 * that base and HEAD, as Codex's review pane compares a branch), one file per row with its status
 * and counts, each opened as its diff, under the folders they sit in (lib/changeTree.ts): every
 * folder starts open, and what the reader folds stays folded across refreshes and comparisons.
 */
export function RepoChanges({ paneId, directory, onOpenDiff, shown: inView = true }: RepoChangesProps) {
  const t = useT();
  const locale = useLocale();
  const machineId = useMachineId();
  const { fetchRepoDiffFiles, fetchRepoDiffRefs } = useMachineApi();
  const [scope, setScope] = useState<RepoDiffScope>("workspace");
  const [base, setBase] = useState("");
  const [head, setHead] = useState("");
  const [asked, setAsked] = useState<RepoComparison | null>({ scope: "workspace", base: null, head: null, comparison: null });
  const [load, setLoad] = useState<Load>(PENDING);
  const [last, setLast] = useState<RepoDiffFileList | null>(null);
  const request = useRef(0);

  const [baseRef, setBaseRef] = useState("");
  const [picked, setPicked] = useState<RepoDiffRefs["refs"][number] | null>(null);
  const [refs, setRefs] = useState<Refs>(NO_REFS);
  const [pickerOpen, setPickerOpen] = useState(false);
  usePhoneSheetBack(() => setPickerOpen(false), pickerOpen);
  const refsRequest = useRef(0);
  const pickerRef = useRef<HTMLDivElement>(null);
  const refsRef = useRef<HTMLDivElement>(null);
  const baseInputRef = useRef<HTMLInputElement>(null);
  const highlighted = useRef<RepoDiffRefs["refs"][number] | undefined>(undefined);
  const baseLabelId = useId();

  // Reset while rendering, so the read below never starts the last target's branch comparison here.
  const target = useMemo(() => ({ paneId, directory }), [fetchRepoDiffFiles, fetchRepoDiffRefs, paneId, directory]);
  const [shownTarget, setShownTarget] = useState(target);
  if (shownTarget !== target) {
    setShownTarget(target);
    setLast(null);
    setRefs(NO_REFS);
    setPickerOpen(false);
    setBaseRef("");
    setPicked(null);
    setLoad(PENDING);
    if (scope === "branch") setAsked(null);
  }
  useEffect(() => () => { request.current += 1; refsRequest.current += 1; }, [target]);

  const read = useCallback((comparison: RepoComparison) => {
    const id = ++request.current;
    setLoad(PENDING);
    fetchRepoDiffFiles({ paneId, directory, ...comparison }).then(
      (listing) => {
        if (id !== request.current) return;
        setLoad({ status: "ready", listing });
        setLast(listing);
      },
      (error: unknown) => { if (id === request.current) setLoad({ status: "failed", error }); },
    );
  }, [fetchRepoDiffFiles, paneId, directory]);

  useEffect(() => { if (asked !== null && inView) read(asked); }, [asked, read, inView]);

  const openPicker = (open: boolean): void => {
    setPickerOpen(open);
    if (!open) return;
    const id = ++refsRequest.current;
    setRefs({ status: "pending" });
    fetchRepoDiffRefs({ paneId, directory }).then(
      (listing) => { if (id === refsRequest.current) setRefs({ status: "ready", listing }); },
      (error: unknown) => { if (id === refsRequest.current) setRefs({ status: "failed", error }); },
    );
  };

  useEffect(() => {
    if (!pickerOpen) return;
    // a click anywhere else closes it once the click is done: closing on the press would move Compare
    // (and what is under it) away from the pointer before it is released
    const onClick = (event: MouseEvent): void => {
      const target = event.target as Node;
      if (!pickerRef.current?.contains(target) && !refsRef.current?.contains(target)) setPickerOpen(false);
    };
    document.addEventListener("click", onClick);
    return () => document.removeEventListener("click", onClick);
  }, [pickerOpen]);

  const refsListing = refs.status === "ready" ? refs.listing : null;
  const typed = baseRef.trim();
  const query = typed.toLowerCase();
  const options = useMemo(() => refsListing === null ? [] : refsListing.refs.filter((ref) => query === "" || refName(ref.name).toLowerCase().includes(query)), [refsListing, query]);

  const pick = (ref: RepoDiffRefs["refs"][number]): void => {
    setBaseRef(refName(ref.name));
    setPicked(ref);
    setPickerOpen(false);
    baseInputRef.current?.focus();
  };

  const choose = (next: RepoDiffScope): void => {
    setScope(next);
    setPickerOpen(false);
    if (next === "commit" || next === "branch") { request.current += 1; setAsked(null); setLoad(PENDING); return; }
    setAsked({ scope: next, base: null, head: null, comparison: null });
  };
  const compare = (event: FormEvent): void => {
    event.preventDefault();
    const from = base.trim();
    if (from === "") return;
    setAsked({ scope: "commit", base: from, head: head.trim() || null, comparison: null });
  };
  const compareBranch = (event: FormEvent): void => {
    event.preventDefault();
    if (typed === "") return;
    setPickerOpen(false);
    // a row picked from the list goes by its full refname, so `main` is the branch and never a tag of that name
    setAsked({ scope: "branch", base: picked !== null && refName(picked.name) === typed ? picked.name : typed, head: null, comparison: null });
  };

  const listing = load.status === "ready" ? load.listing : null;
  const awaitingBase = scope === "branch" && asked === null;
  const answered: RepoComparison | null = listing === null ? null
    : listing.scope === "branch" ? { scope: "branch", base: refName(asked?.base ?? ""), head: null, comparison: listing.comparison ?? null }
    : { scope: listing.scope, base: listing.base, head: listing.head, comparison: null };
  const repository = listing?.repository ?? last?.repository ?? null;
  const branch = repository === null ? null : repository.branch ?? (repository.unborn ? t("No commits yet") : t("Detached HEAD"));
  const shown = listing ?? last;
  const [hideTests, setHideTests] = useHideTestDiffFiles();
  const allFiles = shown === null ? [] : shown.files;
  const testFilesCount = useMemo(() => allFiles.reduce((count, file) => count + (isTestDiffFile(file.path) ? 1 : 0), 0), [allFiles]);
  const visibleFiles = useMemo(() => (hideTests ? allFiles.filter((file) => !isTestDiffFile(file.path)) : allFiles), [allFiles, hideTests]);
  const hiddenTestCount = allFiles.length - visibleFiles.length;
  const reviewScopeKey = answered === null ? null : diffReviewScopeKey(machineId, repository?.root ?? directory, answered);
  const review = useDiffReviewScope(reviewScopeKey);
  const viewedCount = listing === null ? 0 : visibleFiles.reduce((count, file) => count + (review.isViewed(file) ? 1 : 0), 0);
  const tree = useMemo(() => changeTree(visibleFiles.map((file) => file.path)), [visibleFiles]);
  const folders = useMemo(() => changeTreeFolders(tree), [tree]);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const allOpen = folders.every((path) => !folded.has(path));
  const toggle = (path: string): void => setFolded((current) => {
    const next = new Set(current);
    if (!next.delete(path)) next.add(path);
    return next;
  });

  const rows = (entries: readonly ChangeTreeEntry[], files: readonly RepoDiffFile[], comparison: RepoComparison): ReactNode[] => entries.map((entry) => {
    const indent = { "--depth": entry.depth } as CSSProperties;
    if (entry.kind === "folder") {
      const open = !folded.has(entry.path);
      return <li key={`folder:${entry.path}`}>
        <button type="button" className={cn("repo-change-folder w-full pr-3", ROW_INTERACTION_CLASS)} style={indent} aria-expanded={open} onClick={() => toggle(entry.path)}>
          <span className="repo-change-caret flex-none w-[calc(var(--chip-h)+var(--space-1))] inline-flex items-center justify-center text-text-dim [&_svg]:w-[var(--fs-md)] [&_svg]:h-[var(--fs-md)]" aria-hidden="true">{open ? <ChevronDown /> : <ChevronRight />}</span>
          {open ? <FolderOpen className="repo-change-glyph flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-text-dim" aria-hidden="true" /> : <Folder className="repo-change-glyph flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-text-dim" aria-hidden="true" />}
          <span className="repo-change-folder-name flex-auto min-w-0 truncate font-mono text-xs font-medium">{entry.name}</span>
          <span className="repo-change-folder-count flex-none ml-auto text-text-dim font-mono text-meta [font-variant-numeric:var(--font-numeric)]" aria-hidden="true">{entry.files.toLocaleString(locale)}</span>
        </button>
        {open && <ul className="repo-change-children m-0 p-0 list-none">{rows(entry.entries, files, comparison)}</ul>}
      </li>;
    }
    const file = files[entry.index]!;
    const word = statusWord(t, file.status);
    const viewed = review.isViewed(file);
    const folder = file.path.slice(0, file.path.length - entry.name.length);
    const sameFolder = file.old_path !== null && file.old_path.slice(0, file.old_path.lastIndexOf("/") + 1) === folder;
    return <li key={file.path} className="repo-change-item flex items-stretch min-w-0" data-viewed={viewed || undefined}>
      <button type="button" className={cn("repo-change flex-auto w-auto min-w-0 pr-2", ROW_INTERACTION_CLASS)} style={indent} onClick={() => onOpenDiff(comparison, file)}>
        <span className={cn("repo-change-mark w-[calc(var(--chip-h)+var(--space-1))] [&.repo-change-mark]:px-0 [&.repo-change-mark]:font-mono [&.repo-change-mark]:font-semibold", statusMarkClass(file.status))} data-status={file.status} aria-hidden="true">{STATUS_MARK[file.status]}</span>
        <span className="visually-hidden">{word}</span>
        <FileGlyph name={file.path} className="repo-change-glyph flex-none w-[var(--icon-size)] h-[var(--icon-size)] text-text-dim" />
        <span className={cn("repo-change-path flex-auto min-w-0 truncate font-mono text-xs", viewed && "text-text-dim")} title={file.old_path === null ? file.path : t("Renamed from {path}", { path: file.old_path })}>
          {file.old_path !== null && <span className="repo-change-old text-text-dim">{sameFolder && folder !== "" && <span className="visually-hidden">{folder}</span>}{sameFolder ? file.old_path.slice(folder.length) : file.old_path} → </span>}{folder !== "" && <span className="visually-hidden">{folder}</span>}{entry.name}
        </span>
        {file.binary === true
          ? <span className="repo-change-counts flex-none ml-auto inline-flex items-center gap-[var(--space-1-5)] text-text-dim font-mono text-meta tabular-nums [font-variant-numeric:var(--font-numeric)]">{t("Binary")}</span>
          : file.additions !== null && file.deletions !== null && <span className="repo-change-counts flex-none ml-auto inline-flex items-center gap-[var(--space-1-5)] text-text-dim font-mono text-meta tabular-nums [font-variant-numeric:var(--font-numeric)]">
            <span className="repo-change-added text-[var(--syntax-inserted)]">+{file.additions.toLocaleString(locale)}</span>
            <span className="repo-change-deleted text-[var(--syntax-deleted)]">−{file.deletions.toLocaleString(locale)}</span>
          </span>}
      </button>
      <button
        type="button"
        role="checkbox"
        aria-checked={viewed}
        className="repo-change-viewed flex-none w-[var(--control-h)] min-h-[var(--control-h)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] inline-flex items-center justify-center p-0 border-0 bg-transparent text-text-dim cursor-pointer hover:bg-hover hover:text-text-strong focus-visible:bg-hover focus-visible:text-text-strong"
        aria-label={viewed ? t("Mark {path} unviewed", { path: entry.name }) : t("Mark {path} viewed", { path: entry.name })}
        title={viewed ? t("Viewed") : t("Mark as viewed")}
        onClick={() => review.toggle(file)}
      >
        <span className={cn("repo-change-checkbox w-[var(--icon-size-md)] h-[var(--icon-size-md)] inline-flex items-center justify-center border rounded-xs [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [&_svg]:[stroke-width:2.5]", viewed ? "border-status-done bg-status-done-tint text-status-done" : "border-border-strong bg-transparent text-transparent")} aria-hidden="true">{viewed && <Check />}</span>
      </button>
    </li>;
  });

  const hasIdentity = Boolean(listing?.comparison && answered?.scope === "branch");
  const hasReview = listing !== null && (viewedCount > 0 || hiddenTestCount > 0);
  const hasMetaStrip = repository !== null || hasIdentity || hasReview;

  return (
    <div className={frameClasses("repo-changes @container/repo-changes flex-auto min-h-0 overflow-hidden")} role="group" aria-label={t("Changes")} aria-busy={load.status === "pending" && !awaitingBase}>
      <div className="repo-changes-bar flex items-center justify-between gap-[var(--space-2)] px-[var(--space-1)] py-[var(--space-half)] [@container_repo-changes_(max-width:480px)]:flex-wrap">
        <div className={segmentedClasses("repo-changes-scopes [@container_repo-changes_(max-width:480px)]:flex-[1_1_100%] [@container_repo-changes_(max-width:480px)]:[&>button]:flex-auto [@container_repo-changes_(max-width:480px)]:[&>button]:px-2")} role="group" aria-label={t("Compare")}>
          <button type="button" aria-pressed={scope === "workspace"} onClick={() => choose("workspace")}>{t("Working tree")}</button>
          <button type="button" aria-pressed={scope === "staged"} onClick={() => choose("staged")}>{t("Staged")}</button>
          <button type="button" aria-pressed={scope === "commit"} onClick={() => choose("commit")}>{t("Commits")}</button>
          <button type="button" aria-pressed={scope === "branch"} onClick={() => choose("branch")}>{t("Branch")}</button>
        </div>
        <div className="repo-changes-tools flex-none flex items-center gap-[var(--space-1)] [@container_repo-changes_(max-width:480px)]:ml-auto">
          <Button
            variant="icon"
            className="repo-changes-filter-tests aria-pressed:text-accent aria-pressed:bg-accent-tint [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]"
            aria-pressed={hideTests}
            aria-label={hideTests ? t("Show test files") : t("Hide test files")}
            title={testFilesCount === 0 && !hideTests ? t("No test files in this comparison") : hideTests ? t("Show test files") : t("Hide test files")}
            disabled={testFilesCount === 0 && !hideTests}
            onClick={() => setHideTests(!hideTests)}
          >
            {hideTests ? <FlaskConicalOff aria-hidden="true" /> : <FlaskConical aria-hidden="true" />}
          </Button>
          <Button variant="icon" className="[@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" aria-label={allOpen ? t("Collapse all folders") : t("Expand all folders")} title={allOpen ? t("Collapse all folders") : t("Expand all folders")} disabled={folders.length === 0} onClick={() => setFolded(allOpen ? new Set(folders) : new Set())}>
            {allOpen ? <ChevronsDownUp aria-hidden="true" /> : <ChevronsUpDown aria-hidden="true" />}
          </Button>
          <Button variant="icon" className="[@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" aria-label={t("Refresh changes")} title={t("Refresh changes")} disabled={asked === null || load.status === "pending"} onClick={() => asked !== null && read(asked)}>
            <RefreshCw aria-hidden="true" />
          </Button>
        </div>
      </div>
      {scope === "commit" && (
        <form className="repo-changes-commits grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] [@container_repo-changes_(max-width:480px)]:grid-cols-[minmax(0,1fr)] gap-[var(--space-2)] items-end px-[var(--space-1)] pb-[var(--space-1)]" onSubmit={compare}>
          <label className="field">
            <span className="field-label">{t("From commit")}</span>
            <input className="input font-mono" value={base} onChange={(event) => setBase(event.target.value)} placeholder="HEAD~1" autoComplete="off" spellCheck={false} required />
          </label>
          <label className="field">
            <span className="field-label">{t("To commit")}</span>
            <input className="input font-mono" value={head} onChange={(event) => setHead(event.target.value)} placeholder="HEAD" autoComplete="off" spellCheck={false} />
          </label>
          <Button type="submit" variant="primary" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" disabled={base.trim() === ""}>{t("Compare")}</Button>
        </form>
      )}
      {scope === "branch" && (
        <Autocomplete.Root items={options} filter={null} itemToStringValue={(ref) => refName(ref.name)}
          value={baseRef} onValueChange={setBaseRef} required openOnInputClick autoHighlight="always" keepHighlight loopFocus={false}
          onItemHighlighted={(ref) => { highlighted.current = ref; }}
          open={pickerOpen} onOpenChange={(open, details) => {
            if (details.reason === "outside-press") details.cancel();
            // A drag from the trigger commits the highlighted row on mouseup without a click.
            else if (details.reason === "item-press" && details.event.type === "mouseup" && highlighted.current) pick(highlighted.current);
            else openPicker(open);
          }}>
          <form className="repo-changes-commits repo-changes-base-form grid grid-cols-[minmax(0,1fr)_auto] gap-[var(--space-2)] items-end px-[var(--space-1)] pb-[var(--space-1)]" onSubmit={compareBranch}>
            <div className="field mb-0">
              <span className="field-label" id={baseLabelId}>{t("Base branch")}</span>
              <div className="repo-changes-base relative flex items-center" ref={pickerRef}>
                <Autocomplete.Input ref={baseInputRef} className="input repo-changes-base-input flex-auto min-w-0 font-mono pr-[calc(var(--control-h)+var(--space-1))] [@media(pointer:coarse)]:h-[var(--touch-target)] [@media(pointer:coarse)]:pr-[calc(var(--touch-target)+var(--space-1))]" aria-labelledby={baseLabelId}
                  placeholder={t("Branch or commit")} onKeyDown={(event) => {
                    if (event.key === "Tab") setPickerOpen(false);
                    if (event.key === "Escape" && pickerOpen) { event.stopPropagation(); setPickerOpen(false); }
                  }} />
                <Autocomplete.Trigger tabIndex={0} className="icon-button repo-changes-base-toggle absolute right-0 text-text-dim active:bg-transparent active:border-transparent active:text-accent aria-expanded:bg-transparent aria-expanded:border-transparent aria-expanded:text-accent [@media(pointer:coarse)]:w-[var(--touch-target)]" aria-label={t("Choose a branch")} title={t("Choose a branch")}>
                  <ChevronDown aria-hidden="true" />
                </Autocomplete.Trigger>
              </div>
            </div>
            <Button type="submit" variant="primary" className="[@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" disabled={typed === ""}>{t("Compare")}</Button>
            {pickerOpen && (
              <Autocomplete.List ref={refsRef} className={menuSurfaceClasses("repo-changes-refs col-span-full max-h-[20rem] overscroll-contain shadow-none", { shadow: "none", overflow: "y-auto" })} aria-labelledby={baseLabelId} aria-busy={refs.status === "pending"}>
                {refs.status === "pending" && <div className={REFS_NOTE_CLASS} role="status">{t("Loading…")}</div>}
                {refs.status === "failed" && <div className="repo-changes-refs-note repo-changes-error p-2 text-status-blocked text-md [@media(pointer:coarse)]:text-lg" role="alert">{diffErrorMessage(t, refs.error)}</div>}
                {refsListing !== null && refsListing.refs.length === 0 && <div className={REFS_NOTE_CLASS}>{t("This repository has no branches yet; a commit can still be typed.")}</div>}
                {refsListing !== null && refsListing.refs.length > 0 && options.length === 0 && <div className={REFS_NOTE_CLASS}>{t("No branch matches; Compare takes the name as typed.")}</div>}
                {options.map((ref, index) => (
                  <Autocomplete.Item key={ref.name} value={ref} index={index} title={ref.name} onClick={() => pick(ref)}
                    className={menuItemClasses("repo-changes-ref [@media(pointer:coarse)]:min-h-[var(--touch-target)]")}
                    render={(props, state) => <div {...props} aria-selected={state.highlighted} />}>
                    <GitBranch aria-hidden="true" />
                    <span className="menu-item-main flex-auto min-w-0 truncate font-mono text-md [@media(pointer:coarse)]:text-xl">{refName(ref.name)}</span>
                    <span className="menu-item-hint flex-none font-mono text-md [font-variant-numeric:var(--font-numeric)] text-text-dim [@media(pointer:coarse)]:text-lg">{shortHash(ref.oid)}</span>
                  </Autocomplete.Item>
                ))}
                {refsListing?.truncated && <div className={REFS_NOTE_CLASS} role="status">{t("Only the first {count} branches are listed; another can be typed by name.", { count: refsListing.limits.max_refs.toLocaleString(locale) })}</div>}
              </Autocomplete.List>
            )}
          </form>
        </Autocomplete.Root>
      )}
      <UiFramePanel className="flex-auto min-h-0 flex flex-col overflow-hidden">
        {hasMetaStrip && (
          <div className="repo-changes-meta flex flex-col gap-[var(--space-1)] px-[var(--space-2-5)] py-[var(--space-1-5)] bg-surface-well border-b border-border-hairline text-meta text-text-dim">
            {(repository !== null || hasReview) && (
              <div className="flex flex-wrap items-center gap-x-[var(--space-2)] gap-y-[var(--space-1)] min-w-0">
                {repository !== null && (
                  <p className="repo-changes-repo m-0 flex items-center gap-[var(--space-2)] min-w-0 flex-1 text-text-dim font-mono text-meta whitespace-nowrap" title={repository.root}>
                    <span className={cn("repo-changes-branch", badgeClasses("[&.repo-changes-branch]:bg-surface-frame-panel [&.repo-changes-branch]:border-border-hairline [&.repo-changes-branch]:font-mono [&.repo-changes-branch]:text-text-strong", { tone: "neutral", radius: "pill" }))}>
                      <GitBranch aria-hidden="true" />{branch}
                    </span>
                    <span className="repo-changes-root flex-auto min-w-0 overflow-hidden [direction:rtl] text-left text-ellipsis"><span dir="ltr">{repository.root}</span></span>
                  </p>
                )}
                {hasReview && (
                  <div className="repo-changes-review flex items-center flex-wrap gap-[var(--space-1-5)] ms-auto text-text-dim text-meta" role="status">
                    {viewedCount > 0 && (
                      <span className={cn("repo-changes-viewed-count", badgeClasses(undefined, { tone: "success", radius: "pill" }))}>
                        {t("{viewed} of {total} viewed", { viewed: viewedCount.toLocaleString(locale), total: visibleFiles.length.toLocaleString(locale) })}
                      </span>
                    )}
                    {hiddenTestCount > 0 && (
                      <span className="repo-changes-hidden-tests inline-flex items-center gap-[var(--space-1)]">
                        <span>{t(hiddenTestCount === 1 ? "{count} test file hidden" : "{count} test files hidden", { count: hiddenTestCount.toLocaleString(locale) })}</span>
                        <button type="button" className="repo-changes-show-tests inline-flex items-center justify-center py-0 px-[var(--space-2)] min-h-[var(--pointer-target)] border-0 bg-transparent text-accent font-medium cursor-pointer hover-fine:hover:underline [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:min-h-[var(--touch-target)]" onClick={() => setHideTests(false)}>{t("Show")}</button>
                      </span>
                    )}
                  </div>
                )}
              </div>
            )}
            {hasIdentity && listing?.comparison && answered && (
              <p className="repo-changes-identity m-0 flex items-start gap-[var(--space-1)] text-text-dim font-mono text-meta whitespace-normal [&_svg]:flex-none [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [&_svg]:mt-[var(--space-half)]" title={`${listing.comparison.base_oid}\n${listing.comparison.merge_base_oid}`}>
                <GitMerge aria-hidden="true" />
                <span>{t("Compared from {hash}, the merge base with {base}", { hash: shortHash(listing.comparison.merge_base_oid), base: answered.base ?? "" })}</span>
              </p>
            )}
          </div>
        )}
        {load.status === "failed"
          ? <p className="repo-changes-note repo-changes-error m-0 py-2 px-3 text-status-blocked text-sm [@media(pointer:coarse)]:text-dense-row" role="alert">{diffErrorMessage(t, load.error)}</p>
          : <ul className="repo-changes-list [--repo-change-indent:var(--space-4)] flex-auto min-h-0 max-h-[min(60dvh,calc(var(--control-h)*14))] m-0 py-1 px-0 overflow-y-auto overscroll-contain list-none has-[.repo-change-viewed]:[&_.repo-change-folder]:pr-[calc(var(--control-h)+var(--space-2))] [@media(pointer:coarse)]:has-[.repo-change-viewed]:[&_.repo-change-folder]:pr-[calc(var(--touch-target)+var(--space-2))]" aria-label={t("Changed files")} data-scope={listing?.scope} data-merge-base={listing?.comparison?.merge_base_oid}>
            {awaitingBase && <li className={LIST_NOTE_CLASS}>{t("Choose a base, then Compare.")}</li>}
            {load.status === "pending" && !awaitingBase && <li className="repo-changes-loading" role="status">
              <span className="visually-hidden">{t("Loading…")}</span>
              {skeletonRows(last === null ? null : last.files.length).map((width, index) => <span key={index} className="repo-change-skeleton flex items-center gap-2 min-h-[var(--control-h)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] py-0 px-3" aria-hidden="true">
                <Skeleton className="repo-change-skeleton-mark w-[calc(var(--chip-h)+var(--space-1))] h-[var(--chip-h)] rounded-sm" />
                <Skeleton className="repo-change-skeleton-glyph w-[var(--icon-size)] h-[var(--icon-size)] rounded-sm" />
                <Skeleton width={width} />
                <Skeleton className="repo-change-skeleton-counts w-[3em] ml-auto" />
              </span>)}
            </li>}
            {listing !== null && answered !== null && rows(tree, visibleFiles, answered)}
            {listing !== null && listing.files.length > 0 && visibleFiles.length === 0 && (
              <li className={LIST_NOTE_CLASS}>
                {t("Only test files changed here.")}
                <span className="repo-changes-hint block mt-1">
                  <Button className="[@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:h-[var(--touch-target)]" onClick={() => setHideTests(false)}>{t("Show test files")}</Button>
                </span>
              </li>
            )}
            {listing !== null && listing.files.length === 0 && (
              <li className={LIST_NOTE_CLASS}>
                {nothingChangedWord(t, listing.scope)}
                <span className="repo-changes-hint block mt-1">{t("Choose another comparison or refresh.")}</span>
              </li>
            )}
            {listing?.truncated && <li className={LIST_NOTE_CLASS} role="status">
              {listing.total === null
                ? t("The list was cut short; only the first {count} files are shown.", { count: listing.files.length.toLocaleString(locale) })
                : t("Showing the first {count} of {total} changed files.", { count: listing.files.length.toLocaleString(locale), total: listing.total.toLocaleString(locale) })}
            </li>}
          </ul>}
      </UiFramePanel>
    </div>
  );
}
