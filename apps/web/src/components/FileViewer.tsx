import { Menu } from "@base-ui/react/menu";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { Braces, Check, CircleStop, Code, Copy, Download, Ellipsis, ExternalLink as ExternalLinkIcon, FileLock, FileX, Link2, PanelRight, Pencil, RotateCw, TableOfContents, TriangleAlert, X } from "lucide-react";

import "./FileViewer.css";
import { segmentedClasses } from "./ui/segmented.ts";
import { DirectoryBrowser } from "./DirectoryBrowser.tsx";
import { useHighlightedLines } from "./HighlightedCode.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { flushSync } from "react-dom";
import { RelayRenderedPage } from "./RelayRenderedPage.tsx";
import { usePageFocusGuard } from "../lib/usePageFocusGuard.ts";
import { TextFileEditor } from "./TextFileEditor.tsx";
import { TextFileView } from "./TextFileView.tsx";
import { MarkdownImageContext } from "./Markdown.tsx";
import { MarkdownOutline, OUTLINE_COLUMN_MIN_PX } from "./MarkdownOutline.tsx";
import { Button } from "./ui/Button.tsx";
import { UiDialog } from "./ui/Dialog.tsx";
import { renderMenuButton, UiMenu, UiMenuSeparator, UiMenuTrigger } from "./ui/Menu.tsx";
import { cn } from "./ui/cn.ts";

import type { FileInfo } from "../../../../packages/protocol/protocol.ts";
import { MAX_EDITABLE_TEXT_BYTES } from "../../../../packages/protocol/files.ts";
import { ApiError } from "@ovis/sdk/host";
import { errorFrom } from "../lib/api.ts";
import { formatBytes } from "../lib/formatBytes.ts";
import { LOCAL_MACHINE, paneStorageId } from "../../../../packages/protocol/machines.ts";
import { useOpeningPaneLane } from "../lib/chatLane.ts";
import { useMachineApi, useMachineId } from "../lib/machineContext.tsx";
import { copyText, selectContents } from "../../../../next/bridge/lib/clipboard.ts";
import { hasDraft } from "../lib/fileDrafts.ts";
import { fileLineTarget, pathParts } from "../lib/filePaths.ts";
import { lineRequest, readBudget, shownSource, sourceLayout, virtualHighlightable } from "../lib/sourcePreview.ts";
import { canHighlight, countLines, languageForPath, normalizeCode } from "../lib/highlight.ts";
import { useLocale, useT } from "../lib/i18n.ts";
import { useAnnouncedText } from "../lib/useAnnouncedText.ts";
import { MAX_INLINE_IMAGE_BYTES, markdownImagePreview } from "../lib/markdownImages.ts";
import { useAppWindow } from "../lib/install.ts";
import { fileFromResponse, FileSaveTooLargeError, fileSaveRoute, pcFile, SAVE_MAX_BYTES, saveInApp, shareFile } from "../../../../next/bridge/lib/saveImage.ts";
import type { MarkdownBlock } from "../../../../packages/protocol/markdown.ts";
import { knownPreview, parsePreviewOffThread } from "../lib/markdownPreview.ts";
import { outlineOf } from "../lib/markdownOutline.ts";
import { hasPreview, type TextViewMode } from "../lib/textPreview.ts";
import { usePhoneSheetBack } from "../lib/sheetHistory.ts";
import { useSettingsSelector } from "../lib/settingsSelectors.ts";
import { readFilePreviewText, SOURCE_PREVIEW_LINES, type FilePreviewText } from "../lib/filePreviewText.ts";
import { readerHref } from "../lib/fileReader.ts";
import type { ViewedKind } from "../lib/filePresentation.ts";
import { keepScripts, scriptsKept } from "../lib/pageScripts.ts";
import { apiFetch } from "../../../../next/bridge/lib/host.ts";
import { getTransport, usesRelay } from "../../../../next/bridge/lib/transport.ts";
import { useResourceUrl, useResourceUrlState } from "../lib/useResourceUrl.ts";
import { RelayResourceTooLargeError } from "../../../../next/bridge/lib/relay/resources.ts";
import { fileFailure, fileFailureText, type FileFailure } from "../lib/fileFailure.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useWideEnough } from "../lib/useWideEnough.ts";
import PdfView from "./PdfView.tsx";

type Preview = { status: "none" | "pending" | "failed" } | { status: "ready"; blocks: MarkdownBlock[] };

const NO_PREVIEW: Preview = { status: "none" };
const PENDING_PREVIEW: Preview = { status: "pending" };
const FAILED_PREVIEW: Preview = { status: "failed" };

function useMarkdownPreview(text: string | null): Preview {
  const known = useMemo((): Preview | null => {
    if (text === null) return NO_PREVIEW;
    const blocks = knownPreview(text);
    if (blocks === undefined) return null;
    return blocks === null ? FAILED_PREVIEW : { status: "ready", blocks };
  }, [text]);
  const [answer, setAnswer] = useState<{ text: string; blocks: MarkdownBlock[] | null } | null>(null);
  useEffect(() => {
    if (known !== null || text === null) return;
    let live = true;
    const job = parsePreviewOffThread(text);
    void job.promise.then((blocks) => { if (live) setAnswer({ text, blocks }); });
    return () => { live = false; job.cancel(); };
  }, [known, text]);
  if (known !== null) return known;
  if (answer === null || answer.text !== text) return PENDING_PREVIEW;
  return answer.blocks === null ? FAILED_PREVIEW : { status: "ready", blocks: answer.blocks };
}

export interface FileViewerProps {
  path: string;
  paneId: string | null;
  onClose: () => void;
  /** Settings can open above this preview; its Escape must not also close the file. */
  keyboardActive?: boolean;
  onOpen?: (path: string) => void;
  page?: boolean;
  /**
   * A tab of the pane's document panel (components/DocPanel.tsx): a toolbar and the body with no frame, name or close
   * of their own, which the panel's tab row has. It is not a history entry, so Escape does not close it.
   */
  pane?: boolean;
  /** the file's full path, once the PC has named it */
  onLocated?: (path: string) => void;
  /** why the file could not be read, each time a read ends that way */
  onFailure?: (failure: FileFailure) => void;
  /** a new value reads the file again */
  revision?: number;
  /** a tab's More menu reads its file again, and closes every tab of its panel */
  onReload?: (() => void) | undefined;
  onCloseAll?: (() => void) | undefined;
  /** what was found, and the path it was asked for by: the one chosen where several files have the name */
  onKind?: (kind: ViewedKind, path: string) => void;
  /** moves a popup's file beside its pane, where it can stand there */
  onShowBeside?: (() => void) | undefined;
  /** this browser drives the PC (not a watching device or an open LAN window): with Settings → Edit text files on, a text file can be edited */
  editable?: boolean;
}

const ACTION_MODAL_CLASS =
  "icon-button file-viewer-action flex-none text-text-dim hover:text-text-strong aria-pressed:bg-hover aria-pressed:text-accent pointer-coarse:w-[max(44px,var(--touch-target))] pointer-coarse:h-[max(44px,var(--touch-target))]";
const ACTION_PANE_CLASS =
  "icon-button file-viewer-action flex-none text-text-dim hover:text-text-strong aria-pressed:bg-hover aria-pressed:text-accent w-[var(--bar-control-h)] h-[var(--bar-control-h)] rounded-sm [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] pointer-coarse:w-[var(--touch-target)] pointer-coarse:h-[var(--touch-target)]";
const MORE_ITEM_CLASS =
  "file-viewer-more-item flex items-center gap-[var(--space-2)] min-h-[var(--touch-target)] px-[var(--space-3)] py-0 w-full border-0 bg-transparent rounded-md text-text font-[inherit] text-sm text-start no-underline cursor-pointer hover:bg-hover focus-visible:bg-hover data-[highlighted]:bg-hover aria-disabled:opacity-55 aria-disabled:cursor-default [&_svg]:w-[var(--icon-size-md)] [&_svg]:h-[var(--icon-size-md)] [&_svg]:flex-none";
const NOTE_BASE_CLASS =
  "file-viewer-note mt-[var(--space-3)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center [&>p]:mt-0 [&>p]:mx-0 [&>p]:mb-[var(--space-2)]";
const NOTE_HINT_BASE_CLASS =
  "file-viewer-note file-viewer-note-hint mt-[var(--space-1)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center";

/**
 * When nothing copies it (no clipboard API on plain-HTTP LAN, and the browser's copy command
 * refused: copyText) it selects the source `<pre>` instead; in a Markdown Preview there is none,
 * and a virtualized source has no element holding the whole text, so `onShowSource` shows a
 * selectable source first and the viewer selects it once rendered.
 */
function CopyFileButton({ text, sourceRef, onShowSource, className }: { text: string; sourceRef: RefObject<HTMLElement | null>; onShowSource: () => void; className: string }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? t("File copied") : t("Copy file");
  const copy = async (): Promise<void> => {
    const source = sourceRef.current;
    if (await copyText(text, source)) setCopied(true);
    else if (!source) onShowSource();
  };
  return <button type="button" className={className} aria-label={label} title={label} onClick={() => void copy()}>
    {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
  </button>;
}

/**
 * In the installed app's window, where a new tab of this origin would open another app window,
 * the address is copied instead, to paste into a browser.
 */
function CopyLinkButton({ href, menuItem = false, className, onDone }: { href: string; menuItem?: boolean; className?: string; onDone?: () => void }) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1500);
    return () => window.clearTimeout(timer);
  }, [copied]);
  const label = copied ? t("Link copied") : t("Copy link");
  const copy = async (): Promise<void> => {
    if (await copyText(new URL(href, window.location.href).href)) setCopied(true);
    onDone?.();
  };
  return menuItem
    ? <Menu.Item render={renderMenuButton} nativeButton closeOnClick={false} className={className} onClick={() => void copy()}><Link2 aria-hidden="true" />{label}</Menu.Item>
    : <button type="button" className={className} aria-label={label} title={label} onClick={() => void copy()}>
      {copied ? <Check aria-hidden="true" /> : <Link2 aria-hidden="true" />}
    </button>;
}

/**
 * What a tab of the document panel shows where its file cannot be read: the reason in one sentence, the path it was
 * looked for at, and the one thing to do. A tab outlives the read that filled it (it comes back after a reload), so
 * its file may have been moved or deleted since, or the PC may refuse it now.
 */
function FileGone({ failure, path, onRetry }: { failure: FileFailure; path: string; onRetry: () => void }) {
  const t = useT();
  const Glyph = failure === "missing" ? FileX : failure === "forbidden" || failure === "signed-out" ? FileLock : TriangleAlert;
  return <div className="file-viewer-gone flex flex-col items-center gap-[var(--space-3)] my-auto py-[var(--space-6)] px-[var(--space-4)] max-w-[var(--popover-w)] text-center" role="alert" data-failure={failure}>
    <Glyph aria-hidden="true" className="flex-none w-[var(--avatar-size)] h-[var(--avatar-size)] text-text-dim" />
    <p className="m-0 text-text-strong text-md">{failure === "missing" ? t("No file at this path. It may have been moved or deleted.") : fileFailureText(failure, t)}</p>
    <p className="file-viewer-gone-path m-0 text-text-dim font-mono text-xs [overflow-wrap:anywhere] select-text" dir="ltr">{path}</p>
    <Button className="pointer-coarse:min-h-[var(--touch-target)]" onClick={onRetry}>{failure === "offline" ? t("Check again") : t("Try again")}</Button>
  </div>;
}

function selectSource(element: HTMLElement): void {
  if (element instanceof HTMLTextAreaElement) { element.focus(); element.select(); }
  else selectContents(element);
}

const failedSave = (error: unknown) => error instanceof FileSaveTooLargeError ? "too-large" : "failed";

export function FileViewer({ path: asked, paneId, onClose, onOpen, keyboardActive = true, page = false, pane = false, onLocated, onFailure, revision = 0, onReload, onCloseAll, onKind, onShowBeside, editable = false }: FileViewerProps) {
  const t = useT();
  const editTextFiles = useSettingsSelector((settings) => settings.editTextFiles);
  const [editing, setEditing] = useState(false);
  const [editChanged, setEditChanged] = useState(false);
  const [saves, setSaves] = useState(0);
  const locale = useLocale();
  const { fetchFileInfo, fileUrl, fetchDirectories } = useMachineApi();
  // a remote PC's bridge reads a relative folder from the pane's folder only from its next bundle
  // on; until then it would list the bridge's own folder, so only an absolute or ~/ one is listed there
  const machineId = useMachineId();
  const remote = machineId !== LOCAL_MACHINE;
  const [directory, setDirectory] = useState<string | null>(null);
  const [path, setPath] = useState(asked);
  const target = useMemo(() => fileLineTarget(path), [path]);
  const [info, setInfo] = useState<FileInfo | null>(null);
  const reportedKind = useRef<string | null>(null);
  const [candidates, setCandidates] = useState<string[] | null>(null);
  const [source, setSource] = useState(false);
  // A page is drawn without its scripts until the person asks for them: for the file named here, and for as long
  // as this viewer stays open (another file, a close or a reload starts without them again). A tab of a pane's panel
  // remembers the file instead (lib/pageScripts.ts). `stopped`: the file whose scripts were taken away again because
  // its frame took the keyboard (lib/usePageFocusGuard.ts). `askedHere`: they were asked for in this viewer.
  const [scriptsFor, setScriptsFor] = useState<string | null>(null);
  const [askedHere, setAskedHere] = useState<string | null>(null);
  const [stopped, setStopped] = useState<string | null>(null);
  const pageFrame = useRef<HTMLIFrameElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  usePhoneSheetBack(() => setMoreOpen(false), moreOpen);
  // the popup opens with the focus on its content, not its first button: Space then plays a video or
  // scrolls the text, where on the first button (Show beside the pane) it would press it
  const bodyRef = useRef<HTMLDivElement>(null);
  const mediaRef = useRef<HTMLMediaElement>(null);
  const surface = useRef<HTMLElement | null>(null);
  const [surfaceMounted, setSurfaceMounted] = useState(false);
  const setSurface = useCallback((node: HTMLElement | null) => {
    surface.current = node;
    setSurfaceMounted(node !== null);
  }, []);
  const appWindow = useAppWindow();
  useOpeningPaneLane(surface, surfaceMounted && paneId !== null ? paneStorageId(machineId, paneId) : null);
  const [error, setError] = useState<FileFailure | null>(null);
  const [loaded, setLoaded] = useState<FilePreviewText | null>(null);
  const [saveRoute] = useState(fileSaveRoute);
  const [prepared, setPrepared] = useState<{ info: FileInfo; result: File | "too-large" | "failed" } | null>(null);
  const [chosen, setChosen] = useState<{ path: string; mode: TextViewMode } | null>(null);
  const mode = chosen?.path === path ? chosen.mode : target.line === null ? "preview" : "code";
  const sourceRef = useRef<HTMLElement>(null);
  const [selectable, setSelectable] = useState(false);
  const selectSourceOnCode = useRef(false);
  const showSourceToSelect = (): void => {
    selectSourceOnCode.current = true;
    setSelectable(true);
    setChosen({ path, mode: "code" });
    setSource(true);
  };
  useLayoutEffect(() => {
    if (!selectSourceOnCode.current || mode !== "code") return;
    selectSourceOnCode.current = false;
    if (sourceRef.current) selectSource(sourceRef.current);
  }, [mode, loaded, source, selectable]);

  useEffect(() => setPath(asked), [asked]);
  // the same file under the PC's full path, or at another line, keeps the text typed into it in view
  useEffect(() => {
    if (hasDraft(machineId, target.path)) return;
    editAsked.current = false;
    setEditing(false);
    setEditChanged(false);
  }, [path]);
  useEffect(() => setSource(target.line !== null), [path, target.line]);

  // A tab that keeps the full path the PC named its file by (onLocated) hands that path back as the one to show. It
  // is the file already on its way or shown, so nothing is read again for it, while every later read asks by that path
  // and no longer depends on the folder the first spelling was read from. Any other path is another file: what was
  // read of the last one goes before anything is drawn or told of this one (onKind would tell the last file's kind).
  const [readFor, setReadFor] = useState(target.path);
  const [reads, setReads] = useState(0);
  if (readFor !== target.path) {
    setReadFor(target.path);
    if (info?.path !== target.path) {
      setReads((count) => count + 1);
      setInfo(null);
      setDirectory(null);
    }
  }

  useEffect(() => {
    let cancelled = false;
    const abort = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    editAsked.current = false;
    setInfo(null); setCandidates(null); setError(null); setLoaded(null); setDirectory(null); setSelectable(false);
    // what is read again may have changed: its scripts run only as a remembered file's do, and never as ones just asked for
    setScriptsFor(null); setAskedHere(null);
    fetchFileInfo(target.path, paneId).then(async (next) => {
      if (cancelled) return;
      if ("candidates" in next) { setCandidates(next.candidates); return; }
      setInfo(next);
      if (pane && next.mime === "text/html" && scriptsKept(machineId, next.path) && !hasDraft(machineId, next.path)) setScriptsFor(next.path);
      if (next.kind !== "text") return;
      const budget = readBudget(languageForPath(next.path), next.size);
      const started = Date.now();
      const shareText = saveRoute === "share" && next.size > 0 && next.size <= SAVE_MAX_BYTES;
      let preparing = false;
      deadline = setTimeout(() => abort.abort(), budget.timeoutMs);
      try {
        const response = await apiFetch(fileUrl(next.path, paneId), { signal: abort.signal, headers: { range: `bytes=0-${shareText ? SAVE_MAX_BYTES : budget.bytes - 1}` } });
        if (!response.ok && !(response.status === 416 && response.headers.get("content-range")?.trim() === "bytes */0")) {
          if (response.headers.get("content-type")?.includes("application/json")) throw await errorFrom(fileUrl(next.path, paneId), response);
          await response.body?.cancel();
          throw new ApiError(fileUrl(next.path, paneId), response.status, response.statusText, null);
        }
        clearTimeout(deadline);
        if (shareText) {
          // A second request can read a different revision. Keep the original bytes to share,
          // but let the preview still stop at its own byte, line and time budgets.
          const file = fileFromResponse(response.clone(), next.name, next.mime.split(";")[0]?.trim() ?? "");
          preparing = true;
          void file.then(
            (result) => { if (!cancelled) setPrepared({ info: next, result }); },
            (reason: unknown) => { if (!cancelled) setPrepared({ info: next, result: failedSave(reason) }); },
          );
        }
        const timeoutMs = Math.max(1, budget.timeoutMs - (Date.now() - started));
        const body = await readFilePreviewText(response, budget.bytes, { signal: abort.signal, maxLines: budget.lines, timeoutMs, partialOnTimeout: true });
        if (!cancelled) setLoaded(body);
      } catch (reason) {
        if (!cancelled && shareText && !preparing) setPrepared({ info: next, result: failedSave(reason) });
        throw reason;
      } finally { clearTimeout(deadline); }
    }).catch(async (reason: unknown) => {
      if (cancelled) return;
      if (reason instanceof ApiError && reason.status === 404 && (!remote || /^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/])/.test(target.path))) {
        try {
          const listing = await fetchDirectories(target.path, false, true, paneId);
          if (!cancelled) setDirectory(listing.path);
          return;
        } catch {  }
      }
      if (cancelled) return;
      setError(fileFailure(reason));
    });
    return () => { cancelled = true; clearTimeout(deadline); abort.abort(); };
  }, [reads, paneId, fetchFileInfo, fileUrl, fetchDirectories, remote, machineId, pane, saves, saveRoute, revision]);

  useEffect(() => {
    if ((info === null && directory === null) || reportedKind.current === path) return;
    reportedKind.current = path;
    onKind?.(info === null ? "folder" : info.kind === "text" ? "text" : "file", path);
  }, [info, directory, path, onKind]);

  const locatedPath = info?.path ?? null;
  const onLocatedRef = useRef(onLocated);
  onLocatedRef.current = onLocated;
  useEffect(() => { if (locatedPath !== null) onLocatedRef.current?.(locatedPath); }, [locatedPath]);
  const onFailureRef = useRef(onFailure);
  onFailureRef.current = onFailure;
  useEffect(() => { if (error !== null) onFailureRef.current?.(error); }, [error]);

  const mediaKind = info?.kind === "video" || info?.kind === "audio" ? info.kind : null;
  useEffect(() => {
    if (page || pane || mediaKind === null) return;
    if (document.activeElement === bodyRef.current) mediaRef.current?.focus({ preventScroll: true });
  }, [mediaKind, page, pane]);

  // a tab behind another, or behind another tab of the pane, plays nothing on: there would be a sound and no player to stop it
  useEffect(() => { if (pane && !keyboardActive) mediaRef.current?.pause(); }, [pane, keyboardActive]);

  useLayoutEffect(() => {
    if (!page || surface.current?.contains(document.activeElement)) return;
    bodyRef.current?.focus({ preventScroll: true });
  }, [page]);

  useEffect(() => {
    if (!moreOpen) return;
    const wide = window.matchMedia("(min-width: 601px)");
    const onWide = (): void => { if (wide.matches) setMoreOpen(false); };
    wide.addEventListener("change", onWide);
    return () => wide.removeEventListener("change", onWide);
  }, [moreOpen]);
  // Base UI starts a menu opened by touch on its popup, not its first item, and learns of a focus put there as it
  // mounts too late to count its arrow keys from it: both are the menu's own here.
  const focusMorePopup = useCallback((node: HTMLDivElement | null) => {
    if (!node) return;
    node.querySelector<HTMLElement>('[role^="menuitem"]')?.focus({ preventScroll: true });
  }, []);
  // what a tab's menu opened takes the keyboard itself (the editor, the outline as a drawer), and the menu's button does not get it back
  const menuLeft = useRef(false);
  // an editor that comes back by itself with unsaved text leaves the keyboard where it is
  const editAsked = useRef(false);
  const moveInMore = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')];
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const to = event.key === "ArrowDown" ? (at + 1) % items.length
      : event.key === "ArrowUp" ? (at - 1 + items.length) % items.length
      : event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : null;
    if (to === null) return;
    event.preventDefault();
    event.stopPropagation();
    items[to]?.focus();
  };

  const url = fileUrl(info?.path ?? target.path, paneId);
  // drawn by its own script in a sandbox with no origin and no network (apps/host/services/files/file-view.ts); a PC
  // whose bridge predates `render` answers with the source, which the frame shows as text
  const htmlPage = info !== null && info.kind === "text" && info.mime === "text/html";
  const pageUrl = `${url}&render=1`;
  const pageScripts = htmlPage && !source && scriptsFor === info.path;
  // beside the pane the app stays in reach, so a page with scripts must not take its keys; the popup holds the focus itself
  const runScripts = (run: boolean, took = false): void => {
    if (info === null) return;
    setScriptsFor(run ? info.path : null);
    setAskedHere(run ? info.path : null);
    setStopped(took ? info.path : null);
    if (pane) keepScripts(machineId, info.path, run);
  };
  // at once, not at the next render: only taking the frame away gives the keys back
  const guard = usePageFocusGuard(pageFrame, pane && pageScripts, () => flushSync(() => runScripts(false, true)), askedHere === info?.path);
  const relay = usesRelay(url);
  const resource = useResourceUrlState(info !== null && info.kind !== "text" && info.kind !== "image" ? url : null);
  const urlSrc = relay ? resource.url : url;
  const pageSrc = useResourceUrl(!relay && htmlPage && !source ? pageUrl : null);
  const image = useResourceUrlState(info?.kind === "image" && info.size <= MAX_INLINE_IMAGE_BYTES ? `${url}&revision=${encodeURIComponent(`${info.modified}:${info.size}`)}` : null);
  const imageSrc = image.url;
  const savedHere = saveRoute !== "link";
  // The same inert media body can be saved through the download attribute. In blob mode this
  // avoids fetching and retaining a second complete video/PDF merely to draw its download link.
  const mediaDownload = relay && (info?.kind === "video" || info?.kind === "audio" || info?.kind === "pdf");
  // A PDF is shown by the browser's own viewer (zoom, find, print) where that draws every page in a frame: a
  // desktop browser. Elsewhere PdfView draws the pages itself: Chrome on Android and Android's WebView have no
  // built-in viewer (pdfViewerEnabled false) and draw nothing in a frame, and iOS Safari and the app's WebKit
  // views (a touch screen) draw only the first page there.
  const touch = useMediaQuery("(pointer: coarse)");
  const builtInPdf = navigator.pdfViewerEnabled === true && !touch && (!relay || getTransport().kind === "relay");
  const download = useResourceUrlState(savedHere || info === null || mediaDownload ? null : fileUrl(info.path, paneId, true));
  const downloadHref = mediaDownload ? resource.url : download.url;
  // Where a download link saves nothing (the Android app's WebView drops it) or would load the file
  // over the app (the iOS app, a home-screen app), Download is a button: the file is read through
  // the transport, then saved by the Android app to Downloads or handed to the share sheet, as the
  // image viewer's Download does (next/bridge/lib/saveImage.ts). Its bytes cross the app's bridge at once, so a
  // file past SAVE_MAX_BYTES is not offered there: the viewer says to download it on the PC.
  const savePath = info?.path ?? null;
  const saveSrc = info === null ? null : fileUrl(info.path, paneId, false);
  const saveName = info?.name ?? "file";
  const saveType = info?.mime.split(";")[0]?.trim() ?? "";
  const saveFits = info !== null && info.size > 0 && info.size <= SAVE_MAX_BYTES;
  const [saveNote, setSaveNote] = useState<{ path: string; state: "saved" | "failed" | "too-large" | "update" } | null>(null);
  // a note is about the tap that made it: another file, or this one opened again, starts without it
  useEffect(() => setSaveNote(null), [savePath]);
  // The share sheet opens only within the tap. Non-text previews don't read their bytes here,
  // so prepare those files separately.
  const [prepareRetry, setPrepareRetry] = useState(0);
  const saving = useRef(false);
  useEffect(() => {
    if (saveRoute !== "share" || info === null || info.kind === "text" || saveSrc === null || !saveFits) return;
    const abort = new AbortController();
    pcFile(saveSrc, saveName, saveType, abort.signal).then(
      (file) => { if (!abort.signal.aborted) setPrepared({ info, result: file }); },
      (error: unknown) => { if (!abort.signal.aborted) setPrepared({ info, result: failedSave(error) }); },
    );
    return () => abort.abort();
  }, [saveRoute, info, saveSrc, saveName, saveType, saveFits, prepareRetry]);
  const shareReady = prepared?.info === info ? prepared : null;
  // on the share route Download waits for the read; a file it never reads (too large, empty) says why at once
  const saveWaits = saveRoute === "share" && saveFits && shareReady === null;
  const saveHere = (): void => {
    if (savePath === null || saveSrc === null || saving.current) return;
    const note = (state: "saved" | "failed" | "too-large" | "update" | null) => setSaveNote(state === null ? null : { path: savePath, state });
    if (saveRoute === "update") { note("update"); return; }
    if (!saveFits) { note(info !== null && info.size > SAVE_MAX_BYTES ? "too-large" : "failed"); return; }
    let file: Promise<File>;
    if (saveRoute === "share") {
      if (shareReady === null) return;
      if (shareReady.result === "failed") {
        note("failed");
        setPrepared(null);
        if (info?.kind === "text") setSaves((count) => count + 1);
        else setPrepareRetry((attempt) => attempt + 1);
        return;
      }
      if (shareReady.result === "too-large") { note("too-large"); return; }
      file = Promise.resolve(shareReady.result);
    } else file = pcFile(saveSrc, saveName, saveType);
    saving.current = true;
    note(null);
    void file.then((read) => saveRoute === "app" ? saveInApp(read, "saveFile") : shareFile(read), failedSave).then((result) => {
      saving.current = false;
      if (result === "saved" || result === "failed" || result === "too-large") note(result);
    });
  };
  const moreItemClass = pane ? cn(MORE_ITEM_CLASS, "min-h-[var(--control-h)] pointer-coarse:min-h-[var(--touch-target)]") : MORE_ITEM_CLASS;
  const actionClass = pane ? ACTION_PANE_CLASS : ACTION_MODAL_CLASS;
  const wideActionClass = cn(actionClass, "file-viewer-wide [@media(max-width:600px)]:hidden");
  const noteClass = cn(NOTE_BASE_CLASS, pane && "px-[var(--space-3)]");
  const noteHintClass = cn(NOTE_HINT_BASE_CLASS, pane && "px-[var(--space-3)]");
  const shownSaveNote = saveNote !== null && saveNote.path === savePath ? saveNote.state : null;
  const saveNoteLine = shownSaveNote === null ? null : shownSaveNote === "saved"
    ? <p className={`${noteClass} is-done`} role="status">{t("Saved to Downloads.")}</p>
    : <p className={noteClass} role="alert">{shownSaveNote === "update" ? t("Update the Ovis app to download files.")
      : shownSaveNote === "too-large" ? t("Too large to save on the phone - download on the PC") : t("Couldn't save the file.")}</p>;
  const modes = <div className={pane
    ? segmentedClasses("file-viewer-modes flex-none self-center m-0", { surface: "elevated", shadow: "thumb", size: "toolbar" })
    : segmentedClasses("file-viewer-modes flex-none self-start mb-[var(--space-2)]", { surface: "elevated", shadow: "thumb", size: "toolbar" })} role="group" aria-label={t("Show the HTML file as")}>
    <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>{t("Page")}</button>
    <button type="button" aria-pressed={source} onClick={() => setSource(true)}>{t("Source")}</button>
  </div>;
  const textFile = info?.kind === "text";
  const language = languageForPath(info?.path ?? target.path);
  const preview = useMarkdownPreview(textFile && loaded !== null && mode === "preview" && hasPreview(language) ? loaded.text : null);
  const previewRefused = preview.status === "failed";
  const previewable = hasPreview(language) && !previewRefused;
  const view = previewable && mode === "preview" ? "markdown" : "code";
  const previewBlocks = !editing && view === "markdown" && preview.status === "ready" ? preview.blocks : null;
  const outline = useMemo(() => previewBlocks !== null ? outlineOf(previewBlocks) : [], [previewBlocks]);
  const outlined = outline.length > 1;
  const [split, setSplit] = useState<HTMLDivElement | null>(null);
  const outlineColumn = useWideEnough(outlined ? split : null, OUTLINE_COLUMN_MIN_PX);
  const [outlineChoice, setOutlineChoice] = useState<boolean | null>(null);
  const outlineShown = outlined && (outlineChoice ?? outlineColumn);
  const outlineToggle = useRef<HTMLButtonElement>(null);
  const outlineId = useId();
  const closeOutline = useCallback((refocus: boolean) => {
    setOutlineChoice(null);
    if (refocus) outlineToggle.current?.focus();
  }, []);
  const outlineButton = !pane && outlined && <button ref={outlineToggle} type="button" className={cn(actionClass, "file-viewer-outline-toggle aria-expanded:bg-hover aria-expanded:text-accent")} aria-expanded={outlineShown} aria-controls={outlineShown ? outlineId : undefined} aria-label={t("Outline")} title={t("Outline")} onClick={() => setOutlineChoice(!outlineShown)}>
    <TableOfContents aria-hidden="true" />
  </button>;
  /** The wrapper is always there (`display: contents` without an outline), so the body is never remounted, its focus and scroll kept, as an outline comes and goes. */
  const withOutline = (box: ReactNode) => <div ref={setSplit} className={outlined ? "file-viewer-split is-outlined relative flex-auto flex min-w-0 min-h-0" : "file-viewer-split contents"}>
    {box}
    {outlineShown && <MarkdownOutline id={outlineId} entries={outline} scroller={bodyRef} drawer={!outlineColumn} toggle={outlineToggle} onClose={closeOutline} />}
  </div>;
  const codeShown = textFile && loaded !== null && view === "code" && (!htmlPage || source);
  const sourceText = useMemo(() => codeShown ? shownSource(normalizeCode(loaded.text), loaded.truncated) : "", [codeShown, loaded]);
  const sourceLines = useMemo(() => countLines(sourceText), [sourceText]);
  const layout = sourceLayout(sourceLines);
  const colorable = canHighlight(language);
  const virtual = useMemo(() => codeShown && layout === "virtual" ? { text: sourceText, colored: colorable && virtualHighlightable(sourceText.length, sourceLines) } : null, [codeShown, layout, sourceText, colorable, sourceLines]);
  const code = useHighlightedLines(codeShown && layout === "elements" ? sourceText : "", codeShown ? language : null);
  const shownPath = info?.path ?? target.path;
  const { stem, extension } = pathParts(info?.name ?? shownPath);
  const { folder } = pathParts(shownPath);
  const cutShort = textFile && (!htmlPage || source) && loaded !== null && loaded.truncated;
  const budget = textFile ? readBudget(language, info.size) : null;
  const cutBytes = cutShort && budget !== null && loaded.truncatedBy !== "lines" && loaded.truncatedBy !== "time" && (loaded.total ?? info.size) > budget.bytes ? { shown: budget.bytes, total: loaded.total ?? info.size } : null;
  const request = useMemo(() => codeShown ? lineRequest(target.line, sourceText, loaded.truncated, loaded.lines) : null, [codeShown, target.line, sourceText, loaded]);
  const requestNotice = (() => {
    if (request === null) return null;
    switch (request.kind) {
      case "shown": return null;
      case "past-preview": return t("Line {line} is past the part of this file shown here. Download it to read the rest.", { line: request.line });
      case "past-end": return t("This file has {count} lines; there is no line {line}.", { count: request.lines, line: request.line });
    }
  })();
  const notes = [
    requestNotice,
    cutShort && (loaded.truncatedBy === "lines"
      ? t("Showing the first {count} lines of this file. Download it to read the rest.", { count: SOURCE_PREVIEW_LINES.toLocaleString(locale) })
      : cutBytes !== null
        ? t("Showing the first {shown} of {total}.", { shown: formatBytes(cutBytes.shown), total: formatBytes(cutBytes.total) })
        : t("Only part of this file is shown. Download it to read the rest.")),
    textFile && loaded !== null && previewRefused && t("Too long to preview"),
    codeShown && (code.tooLong || (virtual !== null && colorable && !virtual.colored)) && t("Too long to highlight"),
  ].filter((note): note is string => typeof note === "string");
  const noticed = notes.length > 0;
  const copyable = textFile && loaded !== null && !loaded.truncated;
  // shown as text (an HTML page as its source), in a pane's folder the server checks it lies in, and small enough
  const editableFile = editable && editTextFiles && !page && paneId !== null && textFile && info.size <= MAX_EDITABLE_TEXT_BYTES;
  const canEdit = editableFile && (!htmlPage || source);
  const draftWaits = editableFile && hasDraft(machineId, info.path);
  useEffect(() => {
    if (!draftWaits) return;
    setSource(true);
    setEditing(true);
  }, [draftWaits]);
  const markdown = info?.kind === "text" && /\.(?:md|markdown)$/i.test(info.name);
  const previewUrl = readerHref(machineId, shownPath + (target.line === null ? "" : `#L${target.line}`));
  const imagePreview = useCallback((src: string) => markdownImagePreview(
    src, shownPath, (target) => fetchFileInfo(target, paneId), (target, download) => fileUrl(target, paneId, download),
  ), [shownPath, paneId, fetchFileInfo, fileUrl]);
  // "Opening…" while the file's info, or a text's content or preview, is on its way. The note is in the
  // viewer from its first render, clipped while empty (never display: none), and its words land a frame
  // after it (lib/useAnnouncedText.ts)
  const opening = directory === null && error === null && candidates === null
    && (info === null || (info.kind === "text" && (!htmlPage || source) && (loaded === null || (view === "markdown" && preview.status !== "ready"))));
  const openingWords = useAnnouncedText(opening ? t("Opening…") : null);
  const openingNote = <p className={openingWords === null ? "visually-hidden" : noteClass} role="status">{openingWords}</p>;
  const mediaClass = pane
    ? "file-viewer-media flex-none min-w-0 my-auto max-w-full max-h-full rounded-none object-contain"
    : "file-viewer-media flex-none min-w-0 my-auto max-w-full max-h-[78dvh] pointer-coarse:max-h-[max(0px,calc(var(--app-height,100dvh)-120px))] rounded-md object-contain";
  const body = (() => {
    if (directory !== null) return <DirectoryBrowser key={directory} start={directory} onOpenFile={onOpen ?? setPath} />;
    if (error !== null) return pane
      ? <FileGone failure={error} path={shownPath} onRetry={() => setSaves((count) => count + 1)} />
      : <>
        <p className={noteClass} role="alert">{fileFailureText(error, t)}</p>
        {error === "unreadable" && <p className={noteHintClass}>{t("Download it or open the raw file.")}</p>}
      </>;
    if (candidates !== null) return <div className={cn("file-viewer-choices", pane && "px-[var(--space-3)]")}>
      <p className={noteClass}>{t("Several files are named {name}:", { name: target.path.split("/").pop() ?? target.path })}</p>
      <ul className="mt-[var(--space-3)] mx-0 mb-0 p-0 list-none">{candidates.map((candidate) => <li key={candidate}><button type="button" className="btn btn-ghost max-w-full h-auto min-h-[var(--control-h)] font-mono text-xs text-left whitespace-normal [overflow-wrap:anywhere]" onClick={() => setPath(candidate + path.slice(target.path.length))}>{candidate}</button></li>)}</ul>
    </div>;
    if (info === null) return null;
    const resourceError = resource.error ?? image.error;
    if (resourceError) return resourceError instanceof RelayResourceTooLargeError
      ? <p className={noteClass} role="alert">{t("Too large to open on the phone - download on the PC")}</p>
      : <>
        <p className={noteClass} role="alert">{fileFailureText(fileFailure(resourceError), t)}</p>
        {fileFailure(resourceError) === "unreadable" && (savedHere || downloadHref !== null) && <p className={noteHintClass}>{t("Download it or open the raw file.")}</p>}
      </>;
    switch (info.kind) {
      case "image":
        return info.size > MAX_INLINE_IMAGE_BYTES
          ? <p className={noteClass}>{t("This image is {size}; download it to view.", { size: formatBytes(info.size) })}</p>
          : <img className={mediaClass} src={imageSrc ?? undefined} alt={info.name} />;
      case "video":
        return <video ref={(node) => { mediaRef.current = node; }} className={cn(mediaClass, pane && "w-full")} src={urlSrc ?? undefined} controls playsInline preload="metadata" />;
      case "audio":
        return <audio ref={(node) => { mediaRef.current = node; }} className={pane ? "file-viewer-audio my-auto w-[min(calc(100%-var(--space-6)),480px)]" : "file-viewer-audio my-auto w-[min(100%,480px)]"} src={urlSrc ?? undefined} controls preload="metadata" />;
      case "pdf":
        if (builtInPdf) return <iframe className={pane
          ? "file-viewer-pdf flex-auto w-full h-auto min-h-0 border-0 rounded-none bg-[var(--pdf-page)]"
          : "file-viewer-pdf w-full h-[78dvh] pointer-coarse:h-[max(0px,calc(var(--app-height,100dvh)-120px))] border-0 rounded-md bg-[var(--pdf-page)]"} src={urlSrc ?? undefined} title={info.name} />;
        return urlSrc === null ? <p className={noteClass}>{t("Opening…")}</p>
          : <PdfView key={`${info.path}:${info.modified}:${info.size}`} src={urlSrc} title={info.name} />;
      case "text":
        if (editing && paneId !== null) return <TextFileEditor path={info.path} paneId={paneId} name={info.name} docked={pane} takesKeyboard={editAsked.current} onChanged={setEditChanged}
          onDone={(saved) => { editAsked.current = false; setEditing(false); setEditChanged(false); if (saved) setSaves((count) => count + 1); }} />;
        if (htmlPage && !source) return <>
          {!pane && modes}
          {/* The line stays in the document while the scripts run, clipped and without words: a status line that
              appears together with its words is not announced, and "took the keyboard" has to be. */}
          <div className={pageScripts
            ? "visually-hidden"
            : pane
              ? "file-viewer-scripts flex items-center justify-between gap-[var(--space-3)] flex-none self-stretch m-0 py-[var(--space-2)] px-[var(--space-3)] border-b border-border-hairline bg-notice-tint text-notice text-sm"
              : "file-viewer-scripts flex items-center justify-between gap-[var(--space-3)] flex-none self-stretch mb-[var(--space-2)] py-[var(--space-2)] px-[var(--space-3)] rounded-md border border-border-hairline bg-notice-tint text-notice text-sm"}>
            <span role="status">{pageScripts ? null : stopped === info.path ? t("This page took the keyboard, so its scripts are off again.") : t("Scripts in this page are off.")}</span>
            {!pageScripts && <button type="button" className="btn btn-ghost flex-none" onClick={() => runScripts(true)}>{t("Run scripts")}</button>}
          </div>
          {/* The frame is a new one when the scripts come or go: a frame's sandbox is read as it loads. Without
              `allow-scripts` the page's HTML and CSS still draw, and nothing in it runs. */}
          {/* A press inside a frame is not seen from here. While the page with scripts does not have the focus by the
              person's doing, its frame takes no pointer (`data-page-shield`), so the press comes to this box instead and
              puts the focus in the page (usePageFocusGuard); the next press is the page's. */}
          <div className={pane
            ? "file-viewer-page-frame flex flex-col flex-auto h-auto min-h-0 w-full rounded-none data-[page-shield]:[&>.file-viewer-page]:pointer-events-none"
            : "file-viewer-page-frame flex flex-col flex-none w-full data-[page-shield]:[&>.file-viewer-page]:pointer-events-none"} data-page-shield={guard.shield ? "" : undefined} onClick={guard.shield ? guard.enter : undefined}>
            {relay ? <RelayRenderedPage key={pageScripts ? "scripts" : "static"} path={pageUrl} title={info.name} scripts={pageScripts} frame={pageFrame} docked={pane} />
              : <iframe key={pageScripts ? "scripts" : "static"} ref={pageFrame} className={pane
                ? "file-viewer-page flex-auto w-full h-auto min-h-0 border-0 rounded-none bg-[var(--pdf-page)]"
                : "file-viewer-page flex-none w-full h-[78dvh] pointer-coarse:h-[max(0px,calc(var(--app-height,100dvh)-170px))] border-0 rounded-md bg-[var(--pdf-page)]"} src={pageSrc ?? undefined} sandbox={pageScripts ? "allow-scripts" : ""}
                data-page-scripts={pageScripts ? "on" : "off"} title={info.name} />}
          </div>
        </>;
        return <>
          {htmlPage && !pane && modes}
          {loaded === null || (view === "markdown" && preview.status !== "ready")
          ? null
          : <RenderBoundary key={view} resetKey={loaded} fallback={() => view === "markdown"
            ? <div className={noteClass} role="alert">
              <p>{t("This preview can't be shown.")}</p>
              <button type="button" className="btn btn-ghost" onClick={() => setChosen({ path, mode: "code" })}>{t("Show source")}</button>
            </div>
            : <p className={noteClass} role="alert">{t("The file could not be opened.")}</p>}>
            <MarkdownImageContext.Provider value={imagePreview}><TextFileView path={info.path} blocks={view === "markdown" && preview.status === "ready" ? preview.blocks : null} lines={code.lines} virtual={virtual} selectable={selectable} onOpen={onOpen ?? setPath} sourceRef={sourceRef} markedLine={request?.kind === "shown" ? request.line : null} docked={pane} page={page} /></MarkdownImageContext.Provider>
          </RenderBoundary>}
        </>;
      case "binary":
      default:
        return <p className={noteClass}>{t("This file can't be previewed here. Download it to open it.")} <span className="file-viewer-note-meta block mt-[var(--space-1)] font-mono text-xs">{info.mime}, {formatBytes(info.size)}</span></p>;
    }
  })();

  const Heading = page ? "h1" : "h2";
  const locationTitle = remote ? `${machineId} · ${shownPath}` : shownPath;
  const meta = <p className={cn(
    "file-viewer-meta m-0 flex gap-[var(--space-2)] text-text-dim font-mono text-xs whitespace-nowrap",
    // a narrow tab of a pane's panel keeps its room for the controls: the size and folder go, a notice stays
    pane && "flex-auto min-w-0 overflow-hidden [@container_file-panel_(max-width:360px)]:[&>:not(.file-viewer-notice)]:hidden",
    !pane && !noticed && "[@media(max-width:600px)]:hidden",
  )} title={locationTitle}>
    {info && (noticed
      ? <span className="file-viewer-notice flex-none inline-flex items-center gap-[var(--space-1)] cursor-help text-notice font-medium [&_svg]:flex-none [&_svg]:w-[1.1em] [&_svg]:h-[1.1em]" title={notes.join("\n")}>
        <TriangleAlert aria-hidden="true" />
        <span>{cutBytes !== null ? t("{done} of {total}", { done: formatBytes(cutBytes.shown), total: formatBytes(cutBytes.total) }) : formatBytes(info.size)}</span>
        <span className="visually-hidden">{notes.join(". ")}</span>
      </span>
      : <span className="file-viewer-size flex-none">{formatBytes(info.size)}</span>)}
    {folder !== "" && <span className="file-viewer-path flex-1 basis-0 min-w-0 overflow-hidden [direction:rtl] text-left text-ellipsis @container"><span dir="ltr" className="[@container(max-width:64px)]:invisible">{info && <span className="file-viewer-dot me-[var(--space-2)]" aria-hidden="true">·</span>}{remote ? `${machineId}:${folder}` : folder}</span></span>}
  </p>;
  // the file itself: a Markdown tab is the reader; raw and download keep the original bytes
  // A saved shell link opens the reader, which can establish its own channel after a reload.
  // In particular, never navigate a blob containing HTML, SVG, XML or other active text.
  const newTabHref = relay ? previewUrl : htmlPage && !source ? pageUrl : markdown ? previewUrl : url;
  const newTabSrc = useResourceUrl(newTabHref);
  const rawSrc = relay ? readerHref(machineId, `${shownPath}#L1`) : urlSrc;
  const editButton = canEdit && !editing && error === null;
  // a tab whose file could not be found has nothing to open or save, and its menu keeps what is about the tab
  const found = !pane || error === null || info !== null;
  // a tab's bar keeps Copy and one menu; a popup and the reader have room for each action and put them in More on a narrow screen
  const wideActions = !pane && <>
    {!page && onShowBeside && <button type="button" className={actionClass} aria-label={t("Show beside the pane")} title={t("Show beside the pane")} onClick={onShowBeside}><PanelRight aria-hidden="true" /></button>}
    {/* in the installed app's window a new tab would be another app window: Copy link takes their place */}
    {!page && !appWindow && <ExternalLink kind="ovis" referrer className={wideActionClass} href={newTabSrc ?? undefined} aria-label={t("Open in a new tab")} title={t("Open in a new tab")}><ExternalLinkIcon aria-hidden="true" /></ExternalLink>}
    {(page || markdown) && !appWindow && <ExternalLink kind="ovis" referrer className={wideActionClass} href={rawSrc ?? undefined} aria-label={t("Open raw file")} title={t("Open raw file")}><Code aria-hidden="true" /></ExternalLink>}
    {!page && appWindow && <CopyLinkButton href={newTabHref} className={wideActionClass} />}
    {savedHere
      ? <button type="button" className={wideActionClass} onClick={saveHere} disabled={info === null || saveWaits} aria-label={t("Download")} title={t("Download")}><Download aria-hidden="true" /></button>
      : <a className={wideActionClass} href={downloadHref ?? undefined} download={info?.name ?? true} aria-label={t("Download")} title={t("Download")}><Download aria-hidden="true" /></a>}
    {editButton && <button type="button" className={actionClass} aria-label={t("Edit file")} title={t("Edit file")} onClick={() => setEditing(true)}><Pencil aria-hidden="true" /></button>}
  </>;
  const fileActions = <>
    {wideActions}
    {copyable && !editing && <CopyFileButton text={loaded.text} sourceRef={sourceRef} onShowSource={showSourceToSelect} className={actionClass} />}
    <div className={cn("file-viewer-more relative", !pane && "hidden [@media(max-width:600px)]:block")} ref={moreRef}>
      <UiMenu
        open={moreOpen}
        onOpenChange={(next, details) => {
          if (!next && details.reason === "escape-key") {
            details.event.stopPropagation();
            details.event.preventDefault();
          }
          setMoreOpen(next);
        }}
      >
        <UiMenuTrigger ref={pane ? outlineToggle : undefined} className={cn(actionClass, "aria-expanded:bg-hover aria-expanded:text-text-strong")} aria-label={t("More")} title={t("More")}>
          <Ellipsis aria-hidden="true" />
        </UiMenuTrigger>
        {/* a dialog keeps its menu inside its own focus; a panel would cut one at its edge */}
        <Menu.Portal container={pane ? undefined : moreRef}>
          <Menu.Positioner
            side="bottom"
            align="end"
            sideOffset={4}
            positionMethod="fixed"
            className="z-[calc(var(--z-modal)+2)]"
          >
            <Menu.Popup
              ref={focusMorePopup}
              finalFocus={() => { const left = menuLeft.current; menuLeft.current = false; return !left; }}
              onKeyDownCapture={moveInMore}
              className="file-viewer-more-menu flex flex-col min-w-0 w-max max-w-[min(88vw,var(--file-panel-min-w))] p-[var(--space-1)] bg-surface-overlay border border-border-hairline-active rounded-md shadow-menu"
              aria-label={t("More")}
            >
              <p className="file-viewer-more-path m-0 py-[var(--space-1)] px-[var(--space-3)] border-b border-border-hairline text-text-dim font-mono text-meta [overflow-wrap:anywhere] whitespace-normal select-text" title={locationTitle}><span dir="ltr">{locationTitle}</span></p>
              {pane && editButton && <Menu.Item render={renderMenuButton} nativeButton className={moreItemClass} onClick={() => { menuLeft.current = true; editAsked.current = true; setEditing(true); }}><Pencil aria-hidden="true" />{t("Edit file")}</Menu.Item>}
              {pane && outlined && <Menu.CheckboxItem render={renderMenuButton} nativeButton closeOnClick checked={outlineShown} className={moreItemClass} onCheckedChange={(next) => { menuLeft.current = next && !outlineColumn; setOutlineChoice(next); }}>
                <TableOfContents aria-hidden="true" />{t("Outline")}<Menu.CheckboxItemIndicator className="ms-auto inline-flex"><Check aria-hidden="true" /></Menu.CheckboxItemIndicator>
              </Menu.CheckboxItem>}
              {onReload && <Menu.Item render={renderMenuButton} nativeButton className={moreItemClass} onClick={onReload}><RotateCw aria-hidden="true" />{t("Reload file")}</Menu.Item>}
              {pane && found && <UiMenuSeparator />}
              {found && !page && !appWindow && (
                <Menu.Item nativeButton={false} render={<ExternalLink kind="ovis" referrer href={newTabSrc ?? undefined} />} className={moreItemClass}>
                  <ExternalLinkIcon aria-hidden="true" />{t("Open in a new tab")}
                </Menu.Item>
              )}
              {found && (page || markdown) && !appWindow && (
                <Menu.Item nativeButton={false} render={<ExternalLink kind="ovis" referrer href={rawSrc ?? undefined} />} className={moreItemClass}>
                  <Code aria-hidden="true" />{t("Open raw file")}
                </Menu.Item>
              )}
              {found && !page && appWindow && <CopyLinkButton href={newTabHref} menuItem className={moreItemClass} onDone={() => setMoreOpen(false)} />}
              {!found ? null : savedHere ? (
                <Menu.Item render={renderMenuButton} nativeButton disabled={info === null || saveWaits} className={moreItemClass} onClick={saveHere}>
                  <Download aria-hidden="true" />{t("Download")}
                </Menu.Item>
              ) : (
                <Menu.Item nativeButton={false} render={<a href={downloadHref ?? undefined} download={info?.name ?? true} />} className={moreItemClass}>
                  <Download aria-hidden="true" />{t("Download")}
                </Menu.Item>
              )}
              {onCloseAll && <><UiMenuSeparator /><Menu.Item render={renderMenuButton} nativeButton className={moreItemClass} onClick={onCloseAll}><X aria-hidden="true" />{t("Close all")}</Menu.Item></>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </UiMenu>
    </div>
  </>;
  const closeButton = !page && <button type="button" className={`${actionClass} file-viewer-close [@media(max-width:600px)]:[grid-area:close]`} aria-label={t("Close file")} title={t("Close file")} onClick={onClose}><X aria-hidden="true" /></button>;
  const header = <header className={page
      ? 'modal-header file-viewer-header file-viewer-header-stacked file-reader-header flex-none min-w-0 flex items-center gap-[var(--space-4)] border-b border-border-hairline bg-elevated px-[max(var(--space-3),calc((100%-980px)/2+var(--space-3)))] py-[var(--space-4)] [@media(max-width:600px)]:grid [@media(max-width:600px)]:grid-cols-[minmax(0,1fr)_auto] [@media(max-width:600px)]:[grid-template-areas:"title_actions"] [@media(max-width:600px)]:items-center [@media(max-width:600px)]:gap-x-[var(--space-1)]'
      : 'modal-header file-viewer-header file-viewer-header-stacked flex-none min-w-0 flex items-center gap-[var(--space-4)] border-b border-border-hairline px-[var(--space-5)] py-[var(--space-4)] [@media(max-width:600px)]:grid [@media(max-width:600px)]:grid-cols-[minmax(0,1fr)_auto_auto] [@media(max-width:600px)]:[grid-template-areas:"title_actions_close"] [@media(max-width:600px)]:items-center [@media(max-width:600px)]:gap-x-[var(--space-1)]'}>
      <div className="file-viewer-title flex-auto min-w-0 [@media(max-width:600px)]:[grid-area:title]" title={locationTitle}>
        <Heading className="modal-title m-0 flex-1 flex min-w-0 whitespace-nowrap text-lg font-semibold leading-[var(--lh-tight)] tracking-[var(--tracking-tight)] text-text-strong" title={locationTitle}><span className="file-viewer-stem min-w-0 overflow-hidden text-ellipsis">{stem}</span>{extension}</Heading>
        {meta}
      </div>
      <div className="file-viewer-actions flex items-center flex-none gap-[var(--space-4)] [@media(max-width:600px)]:[grid-area:actions] [@media(max-width:600px)]:gap-0">
        {textFile && previewable && !editing && <div className="file-viewer-group flex items-center gap-[var(--space-1)] [@media(max-width:600px)]:gap-0">
          {outlineButton}
          <button type="button" className={actionClass} aria-pressed={mode === "code"} aria-label={t("Show source")} title={t("Show source")} onClick={() => setChosen({ path, mode: mode === "code" ? "preview" : "code" })}><Braces aria-hidden="true" /></button>
        </div>}
        <div className="file-viewer-group flex items-center gap-[var(--space-1)] [@media(max-width:600px)]:gap-0">{fileActions}</div>
      </div>
      {closeButton}
    </header>;
  const toolbar = pane && directory === null && <div className="file-viewer-toolbar flex-none flex items-center gap-[var(--space-3)] min-h-[calc(var(--control-h)-var(--space-1))] pr-[var(--space-2)] pl-[var(--space-3)] py-0 border-b border-border-hairline bg-panel flex-wrap justify-end gap-y-[var(--space-1)] [@container_file-panel_(max-width:360px)]:gap-x-[var(--space-1)]">
    {meta}
    {error === null && textFile && previewable && !editing && <div className={segmentedClasses("file-viewer-modes flex-none self-center m-0", { surface: "elevated", shadow: "thumb", size: "toolbar" })} role="group" aria-label={t("Show the Markdown file as")}>
      <button type="button" aria-pressed={mode === "preview"} onClick={() => setChosen({ path, mode: "preview" })}>{t("Preview")}</button>
      <button type="button" aria-pressed={mode === "code"} onClick={() => setChosen({ path, mode: "code" })}>{t("Source")}</button>
    </div>}
    {error === null && pageScripts && <button type="button" className={actionClass} aria-label={t("Stop scripts")} title={t("Stop scripts")} onClick={() => runScripts(false)}><CircleStop aria-hidden="true" /></button>}
    {error === null && htmlPage && !editing && modes}
    <div className="file-viewer-actions flex items-center flex-none gap-[var(--space-1)]">{fileActions}</div>
  </div>;
  const bodyClass = cn(
    "file-viewer-body min-w-0 min-h-0 flex flex-col items-center overscroll-contain [scrollbar-color:var(--scrollbar-thumb)_var(--scrollbar-track)] bg-surface-canvas focus:not-focus-visible:outline-none focus-visible:[outline:var(--ring)] focus-visible:outline-offset-[var(--ring-inset-offset)]",
    outlined ? "flex-1 basis-0" : "flex-auto",
    virtual !== null && view === "code" ? "file-viewer-body-virtual overflow-hidden" : "overflow-auto",
    pane ? "p-0" : "p-[var(--space-3)]",
    page && "file-reader-body",
  );
  if (page) return (
    <main ref={setSurface} className="file-reader h-full flex flex-col min-w-0">
      {header}
      {saveNoteLine}
      {withOutline(<div ref={bodyRef} className={bodyClass} tabIndex={-1}>{body}{openingNote}</div>)}
    </main>
  );

  if (pane) return (
    <section className="file-viewer file-viewer-pane flex-auto w-full max-w-none min-w-0 min-h-0 max-h-none flex flex-col @container/file-panel" aria-label={info?.name ?? path} ref={setSurface}>
      {toolbar}
      {saveNoteLine}
      {withOutline(<div ref={bodyRef} className={bodyClass}>{body}{openingNote}</div>)}
    </section>
  );

  return (
    <UiDialog
      open
      onClose={onClose}
      busy={editChanged}
      paused={!keyboardActive}
      manageBack={false}
      disablePointerDismissal
      zIndex="calc(var(--z-modal) + 1)"
      initialFocus={bodyRef}
      surfaceRef={setSurface}
      render={<section />}
      aria-label={info?.name ?? path}
      tabIndex={-1}
      scrimProps={{
        onMouseDown: (event) => {
          if (event.target === event.currentTarget && !editChanged && keyboardActive) onClose();
        },
      }}
      scrimClassName="file-viewer-scrim pointer-coarse:p-0 pointer-coarse:bottom-auto pointer-coarse:h-[var(--app-height,100dvh)] pointer-coarse:items-stretch"
      className={cn(
        "file-viewer w-[min(96vw,var(--dialog-w-lg))] max-w-full min-w-0 max-h-[min(92dvh,100%)] flex flex-col pointer-coarse:w-full pointer-coarse:max-h-full pointer-coarse:h-full pointer-coarse:rounded-none pointer-coarse:pt-[env(safe-area-inset-top,0px)] pointer-coarse:pr-[env(safe-area-inset-right,0px)] pointer-coarse:pb-[env(safe-area-inset-bottom,0px)] pointer-coarse:pl-[env(safe-area-inset-left,0px)]",
        virtual !== null && view === "code" && "file-viewer-virtual h-[min(92dvh,100%)]",
      )}
    >
      {header}
      {saveNoteLine}
      {withOutline(<div ref={bodyRef} className={bodyClass} tabIndex={-1}>{body}{openingNote}</div>)}
    </UiDialog>
  );
}
