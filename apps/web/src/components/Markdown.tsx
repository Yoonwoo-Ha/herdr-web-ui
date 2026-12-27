import { Visualization } from "./Visualization.tsx";
import { badgeClasses } from "./ui/Badge.tsx";
import { cn } from "./ui/cn.ts";
import { createContext, Fragment, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { BookOpen, Check, CircleDot, Copy, GitBranch, GitCommitHorizontal, GitMerge, GitPullRequest, Globe, ImageOff, Info, Lightbulb, Maximize2, MessageSquareWarning, OctagonAlert, TriangleAlert, WrapText } from "lucide-react";

import { foldCode, healStreamingMarkdown, mathNestsTooDeep, parseInline, parseMarkdown, type InlineNode, LIST_NUMBER_LIMIT, type ListBlock, type MarkdownBlock, tableCellBreaks } from "../../../../packages/protocol/markdown.ts";
import { SizedCache } from "../lib/sizedCache.ts";
import { parseCachedMarkdown } from "../lib/markdownCache.ts";
import { splitStreamingMarkdownBlocks } from "../lib/markdownStreamBlocks.ts";
import { CHAT_CODE_MORE_CLS } from "./chatClasses.ts";
import { tableToCsv, tableToMarkdown } from "../lib/tableCopy.ts";
import { isMeasure } from "../lib/tableMeasure.ts";
import { classifyExternalLink, isBareUrlLink, linkHasVisibleText, type ExternalLinkKind } from "../lib/linkMeta.ts";
import { extractMarkdownAlert, type MarkdownAlertKind } from "../lib/markdownAlerts.ts";
import { codeIsFilePath, OpenFileContext, splitFilePaths } from "../lib/filePaths.ts";
import { CodeFileName, FilePathLink, linkFilePaths, MARKDOWN_FILE_CLS } from "./FilePathLink.tsx";
import { WorktreeName } from "./WorktreeName.tsx";
import { CollieNamesContext, type CollieNames } from "../lib/collieWords.ts";
import { fileUriPath } from "../../../../packages/protocol/fileUri.ts";
import { shouldOpenWebPage, WebPanelContext } from "../lib/webPanel.ts";
import { MachineContext } from "../lib/machineContext.tsx";
import { CHAT_HIGHLIGHT_LIMIT, languageForFence } from "../lib/highlight.ts";
import { HighlightedCode } from "./HighlightedCode.tsx";
import { DIAGRAM_CODE_CLS, DiagramCode } from "./DiagramCode.tsx";
import { isDiagram, showsWhole } from "../lib/diagramGrid.ts";
import { showFoldedBlock, useFindableTail } from "../lib/textFold.ts";
import { useT } from "../lib/i18n.ts";
import { useResourceUrlState } from "../lib/useResourceUrl.ts";
import { type MarkdownImagePreview } from "../lib/markdownImages.ts";
import { imageSlotStyle, standaloneImage } from "../lib/imageBox.ts";
import { formatBytes } from "../lib/formatBytes.ts";
import { MermaidLightbox } from "./MermaidLightbox.tsx";
import { drawnMermaid } from "../lib/mermaidCache.ts";
import { mermaidThemeVariables, narrowFlowchart, type MermaidThemeVariables } from "../lib/mermaidTheme.ts";
import { useMediaQuery } from "../lib/useMediaQuery.ts";
import { useDarkTheme, useThemeKey } from "../lib/documentTheme.ts";
import { svgFigurePalette, svgFigureUrl } from "../lib/svgFigure.ts";
import { copyText } from "../../../../next/bridge/lib/clipboard.ts";
import { lazyChunk } from "../lib/lazyChunk.ts";
import type { SkillMatcher } from "../lib/skillMentions.ts";
import type { ImageMention, ImageTokens } from "../lib/chatImages.ts";
import { previewChunks } from "../lib/textPreview.ts";
import type { GalleryImage } from "../lib/imageViewer.ts";
import { useSettingsRef } from "../lib/settings.ts";
import { ExternalLink, isWebLink, openExternal } from "../../../../next/bridge/lib/externalLink.ts";

const SkillMatcherContext = createContext<SkillMatcher | null>(null);
/** The worktrees a name leads to, in a Collie's own reply (`Markdown own`); null in all other text. */
const OwnNamesContext = createContext<CollieNames | null>(null);

/**
 * The images a user message's words (`text`) name, held as tokens through the parse (lib/chatImages.ts):
 * each is drawn as its chip, which opens it.
 */
export interface InlineImages extends ImageTokens { text: string; open: (mention: ImageMention) => void }
export const InlineImagesContext = createContext<InlineImages | null>(null);

const IMAGE_CHIP_CLS = cn(
  "markdown-image-chip",
  badgeClasses("[&.markdown-image-chip]:font-mono [&.markdown-image-chip]:text-text-strong align-baseline", { tone: "accent", radius: "pill" }),
);

/** An image a message names, labelled in its place as Claude Code labels a pasted one. */
export function ImageChip({ mention, onOpen }: { mention: ImageMention; onOpen?: ((mention: ImageMention) => void) | undefined }) {
  const t = useT();
  const label = t("[Image #{n}]", { n: mention.n });
  if (onOpen === undefined) return <span className={IMAGE_CHIP_CLS}>{label}</span>;
  // focused first, so the viewer gives the focus back here on close, as a thumbnail does (ChatWork.tsx)
  return <button type="button" className={`${IMAGE_CHIP_CLS} m-0 [font-weight:inherit] cursor-zoom-in hover-fine:hover:border-border-hairline-active [@media(pointer:coarse)]:touch-manipulation`} title={t("Open image")} onClick={(event) => { event.currentTarget.focus({ preventScroll: true }); onOpen(mention); }}>{label}</button>;
}

type Katex = typeof import("katex").default;
/** KaTeX is a fifth of the app's script: the first expression loads it (lib/katex.ts), and every later one has it at once. */
let katexModule: Katex | null = null;

export const loadKatex: () => Promise<Katex> = lazyChunk(() => import("../lib/katex.ts").then((module) => (katexModule = module.default)));

function useKatex(): Katex | null {
  const [katex, setKatex] = useState(katexModule);
  useEffect(() => {
    if (katex) return;
    let live = true;
    loadKatex().then((loaded) => { if (live) setKatex(loaded); }, () => {});
    return () => { live = false; };
  }, [katex]);
  return katex;
}

const katexCache = new SizedCache<string>(2_000_000, 512);

function renderCachedKatex(katex: Katex, tex: string, displayMode: boolean): string {
  const key = `${displayMode ? "D" : "I"}:${tex}`;
  const hit = katexCache.get(key);
  if (hit !== undefined) return hit;
  const html = katex.renderToString(tex, { displayMode, strict: "ignore" });
  katexCache.set(key, html, key.length + html.length);
  return html;
}

function MathExpression({ value, displayMode = false, dollar = false, oneLine = false, fallback }: { value: string; displayMode?: boolean; dollar?: boolean | undefined; oneLine?: boolean | undefined; fallback?: ReactNode }) {
  const katex = useKatex();
  const source = fallback ?? (dollar && displayMode
    ? <span className="markdown-math-source block whitespace-pre-wrap mb-[var(--space-3)]">{oneLine ? `$$${value}$$` : `$$\n${value}\n$$`}</span>
    : <span>{dollar ? `$${value}$` : displayMode ? `\\[${value}\\]` : `\\(${value}\\)`}</span>);
  if (!katex || mathNestsTooDeep(value)) return source;
  try {
    // KaTeX escapes text and rejects untrusted commands by default, and an unknown command
    // throws - the catch below then draws the source form. `trust` stays at its default, which
    // is what keeps \href and \includegraphics refused. `strict` only governs input LaTeX would
    // not accept: "ignore" draws Korean, Japanese or Chinese text inside an expression, which
    // `strict: true` throws on.
    const html = renderCachedKatex(katex, value, displayMode);
    return <span className={displayMode ? "markdown-math-display block max-w-full overflow-x-auto mb-[var(--space-3)]" : "markdown-math"} dangerouslySetInnerHTML={{ __html: html }} />;
  } catch {
    return source;
  }
}

type MermaidRender = typeof import("../lib/mermaid.ts").renderMermaid;

const loadMermaid: () => Promise<MermaidRender> = lazyChunk(() => import("../lib/mermaid.ts").then((module) => module.renderMermaid));

/** A phone held upright, where a flowchart drawn across is drawn top-down (narrowFlowchart). */
const NARROW_DIAGRAM = "(max-width: 600px)";

/** The app's palette as Mermaid's theme (lib/mermaidTheme.ts), the same object until a value in it changes. */
function useMermaidTheme(): { variables: MermaidThemeVariables; key: string } {
  const dark = useDarkTheme();
  const themeKey = useThemeKey();
  const next = useMemo(() => {
    const style = getComputedStyle(document.documentElement);
    const variables = mermaidThemeVariables((property) => style.getPropertyValue(property), dark);
    return { variables, key: JSON.stringify(variables) };
  }, [themeKey, dark]);
  const stable = useRef(next);
  if (stable.current.key !== next.key) stable.current = next;
  return stable.current;
}

/** Where in a chart it was tapped, as parts of its width and height: an SVG is centered in a box of another shape. */
function tappedSpot(event: MouseEvent<HTMLElement>): { x: number; y: number } | true {
  const svg = event.currentTarget.querySelector("svg");
  const [, , width = 0, height = 0] = svg?.getAttribute("viewBox")?.trim().split(/[\s,]+/).map(Number) ?? [];
  const box = svg?.getBoundingClientRect();
  if (box === undefined || !(box.width > 0 && box.height > 0 && width > 0 && height > 0)) return true;
  const scale = Math.min(box.width / width, box.height / height);
  const part = (from: number, size: number, drawn: number): number => Math.min(1, Math.max(0, (from - (size - drawn) / 2) / drawn));
  return { x: part(event.clientX - box.left, box.width, width * scale), y: part(event.clientY - box.top, box.height, height * scale) };
}

/** Whether the block is the end of a reply still being written: a chart half written does not draw, and is no failure yet. */
const ArrivingContext = createContext(false);

function MermaidDiagram({ value: written }: { value: string }) {
  const t = useT();
  const { variables, key: theme } = useMermaidTheme();
  const narrow = useMediaQuery(NARROW_DIAGRAM);
  const value = narrow ? narrowFlowchart(written) : written;
  // a diagram drawn before is drawn at once, so the chat list mounting it again keeps its height
  const [shown, setShown] = useState<{ value: string; theme: string; svg: string | null; failed?: true }>(() => ({ value, theme, svg: drawnMermaid(value, theme) }));
  const [zoomed, setZoomed] = useState<{ x: number; y: number } | true | null>(null);
  useEffect(() => {
    // runs again when what is shown changes too: a render for another source that lands late is replaced
    if (shown.value === value && shown.theme === theme && (shown.svg !== null || shown.failed)) return;
    const drawn = drawnMermaid(value, theme);
    if (drawn !== null) {
      setShown({ value, theme, svg: drawn });
      return;
    }
    let live = true;
    const timer = window.setTimeout(() => {
      loadMermaid().then((render) => render(value, variables, theme)).then(
        (markup) => { if (live) setShown({ value, theme, svg: markup }); },
        () => { if (live) setShown({ value, theme, svg: null, failed: true }); },
      );
    }, 300);
    return () => { live = false; window.clearTimeout(timer); };
  }, [value, theme, variables, shown]);
  const { svg } = shown;
  // a diagram shown as its code says whether a render is still to come or failed for this source
  const failed = shown.failed === true && shown.value === value && shown.theme === theme;
  if (svg === null) return <CodeBlock language="mermaid" value={written} state={failed ? "failed" : "loading"} />;
  return (
    <div className="markdown-mermaid-frame relative mb-[var(--space-3)]">
      <div className="markdown-mermaid flex justify-center overflow-clip cursor-zoom-in [&_svg]:max-w-full [&_svg]:max-h-[var(--chat-image-max-h,24rem)] [&_svg]:h-auto [&_img]:max-w-full [&_img]:max-h-[var(--chat-image-max-h,24rem)] [&_img]:h-auto" onClick={(event) => setZoomed(tappedSpot(event))} dangerouslySetInnerHTML={{ __html: svg }} />
      <button type="button" className="icon-button markdown-mermaid-zoom absolute top-[var(--space-1)] right-[var(--space-1)]" onClick={() => setZoomed(true)} aria-label={t("Enlarge diagram")} title={t("Enlarge diagram")}>
        <Maximize2 aria-hidden="true" />
      </button>
      {zoomed !== null && <MermaidLightbox svg={svg} at={zoomed === true ? undefined : zoomed} onClose={() => setZoomed(null)} />}
    </div>
  );
}

/**
 * A ```svg fence drawn as the figure it is (lib/svgFigure.ts), as an image so its markup never
 * joins the page. Until it is a whole figure (a reply still streaming) or when it does not draw,
 * it shows as the code block it is.
 */
function sameSvgPalette(a: Record<string, string | undefined>, b: Record<string, string | undefined>): boolean {
  const keysA = Object.keys(a);
  if (keysA.length !== Object.keys(b).length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const key = keysA[i]!;
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function SvgFigure({ value }: { value: string }) {
  const t = useT();
  const theme = useThemeKey();
  const [zoomed, setZoomed] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const nextPalette = useMemo(() => svgFigurePalette((property) => getComputedStyle(document.documentElement).getPropertyValue(property)), [theme]);
  const stablePalette = useRef(nextPalette);
  if (!sameSvgPalette(stablePalette.current, nextPalette)) stablePalette.current = nextPalette;
  const palette = stablePalette.current;
  const src = useMemo(() => svgFigureUrl(value, palette), [value, palette]);
  if (src === null || failed === src) return <CodeBlock language="svg" value={value} />;
  return (
    <div className="markdown-mermaid-frame relative mb-[var(--space-3)]">
      <div className="markdown-mermaid flex justify-center overflow-clip cursor-zoom-in [&_svg]:max-w-full [&_svg]:max-h-[var(--chat-image-max-h,24rem)] [&_svg]:h-auto [&_img]:max-w-full [&_img]:max-h-[var(--chat-image-max-h,24rem)] [&_img]:h-auto" onClick={() => setZoomed(true)}>
        <img src={src} alt={t("Diagram")} draggable={false} onError={() => setFailed(src)} />
      </div>
      <button type="button" className="icon-button markdown-mermaid-zoom absolute top-[var(--space-1)] right-[var(--space-1)]" onClick={() => setZoomed(true)} aria-label={t("Enlarge diagram")} title={t("Enlarge diagram")}>
        <Maximize2 aria-hidden="true" />
      </button>
      {zoomed && <MermaidLightbox src={src} onClose={() => setZoomed(false)} />}
    </div>
  );
}

export type ImageSize = { width: number; height: number };
/**
 * Stats an image before it can load; null context keeps image references as links. `size` gives
 * the size an image of this source decoded at before, and `remember` keeps it, so a reopened image
 * holds that box, not 16:9, while it is stat'ed and loaded again. Nothing else is reused: its
 * bytes wait for the new stat.
 */
export type MarkdownImageResolver = ((src: string) => Promise<MarkdownImagePreview | null>) & {
  size?: (src: string) => ImageSize | undefined; remember?: (src: string, size: ImageSize) => void;
};
export const MarkdownImageContext = createContext<MarkdownImageResolver | null>(null);
export const MarkdownImageOpenContext = createContext<((image: GalleryImage) => void) | null>(null);
export const MarkdownImageRetryContext = createContext(0);

export function ReservedImage({ src: address, alt, width, className, slot, slotStyle, fallback, onError, retry = 0, renderImage, size, onDecoded }: {
  src: string | null; alt: string; width?: number | undefined; className?: string; slot: boolean; slotStyle?: CSSProperties | undefined; fallback?: ReactNode; onError?: () => void; retry?: number;
  renderImage?: ((image: ReactNode) => ReactNode) | undefined; size?: ImageSize | undefined; onDecoded?: ((size: ImageSize) => void) | undefined;
}) {
  const t = useT();
  const resource = useResourceUrlState(address, retry);
  const src = resource.url;
  useEffect(() => { if (resource.error !== null) onError?.(); }, [resource.error, onError]);
  const [settled, setSettled] = useState<{ src: string; failed: boolean; attempt?: number } | null>(null);
  const phase = resource.error !== null ? "failed" : src !== null && settled?.src === src && (!settled.failed || settled.attempt === retry) ? (settled.failed ? "failed" : "decoded") : "loading";
  // a cached image is complete before `onLoad` can fire
  const element = useRef<HTMLImageElement | null>(null);
  const decoded = useRef(onDecoded);
  decoded.current = onDecoded;
  const report = (image: HTMLImageElement | null) => {
    if (image !== null && image.naturalWidth > 0 && image.naturalHeight > 0) decoded.current?.({ width: image.naturalWidth, height: image.naturalHeight });
  };
  const complete = useCallback((image: HTMLImageElement | null) => {
    element.current = image;
    if (image === null || src === null || !image.complete || image.naturalWidth <= 0) return;
    report(image);
    setSettled({ src, failed: false });
  }, [src]);
  if (phase === "failed" && !slot) return <>{fallback}</>;
  const image = src === null ? null : <img ref={complete} className={className} src={src} alt={alt} width={width} loading="lazy"
    onLoad={() => { report(element.current); setSettled({ src, failed: false }); }}
    onError={() => { setSettled({ src, failed: true, attempt: retry }); onError?.(); }} />;
  const sized = size === undefined ? slotStyle : {
    "--image-width": `${width !== undefined && Number.isFinite(width) && width > 0 ? Math.round(width) : size.width}px`,
    "--image-ratio": `${size.width} / ${size.height}`,
    "--image-aspect": String(size.width / size.height),
  } as CSSProperties;
  const content = !slot ? image : phase === "failed"
    ? <span className="image-slot is-failed" style={slotStyle}>
      <span className="image-slot-note"><ImageOff aria-hidden="true" /><span>{t("Image unavailable")}</span>{alt !== "" && <span>{alt}</span>}</span>
    </span>
    : phase === "loading"
      ? <span className={`image-slot is-loading${size === undefined ? "" : " is-sized"}`} style={sized} role="status" aria-label={t("Loading image")}>{image}</span>
      : <span className="image-slot">{image}</span>;
  return content !== null && renderImage ? renderImage(content) : content;
}

function MarkdownImage({ src, alt, width, fallback, resolve, interactive, standalone }: { src: string; alt: string; width?: number | undefined; fallback: ReactNode; resolve: MarkdownImageResolver; interactive: boolean; standalone: boolean }) {
  const t = useT();
  const openImage = useContext(MarkdownImageOpenContext);
  const retry = useContext(MarkdownImageRetryContext);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [loaded, setLoaded] = useState<{ src: string; resolve: MarkdownImageResolver; preview: MarkdownImagePreview | null; retry: number } | null>(null);
  const request = useRef<{ src: string; resolve: MarkdownImageResolver; failed: boolean; pending: boolean } | null>(null);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  useEffect(() => () => { request.current = null; }, [src, resolve]);
  useEffect(() => {
    if (request.current?.src === src && request.current.resolve === resolve && (request.current.pending || !request.current.failed)) return;
    const current = { src, resolve, failed: false, pending: true };
    request.current = current;
    setPending(true);
    const finish = (preview: MarkdownImagePreview | null, failed = preview?.kind === "unavailable") => {
      if (request.current !== current) return;
      current.pending = false;
      current.failed = failed;
      setPending(false);
      setFailedUrl(null);
      setLoaded({ src, resolve, preview, retry: retry + attempt });
    };
    resolve(src).then(
      (preview) => finish(preview),
      () => finish(null, true),
    );
  }, [src, resolve, retry, attempt]);
  const preview = loaded?.src === src && loaded.resolve === resolve ? loaded.preview : undefined;
  if (preview === null) return <>{fallback}</>;
  if (preview?.kind === "unavailable") return <span className="markdown-image-unavailable" role="group" aria-label={alt || src}>
    {fallback}
    {interactive && <button type="button" className="btn markdown-image-retry ms-[var(--space-2)]" disabled={pending} onClick={() => {
      if (request.current?.pending || !request.current?.failed) return;
      setPending(true);
      setAttempt((value) => value + 1);
    }}>{t("Try again")}</button>}
  </span>;
  if (preview?.kind === "too-large") {
    const message = t("This image is {size}; download it to view.", { size: formatBytes(preview.size) });
    return interactive ? <a href={preview.downloadUrl} download>{message}</a> : <span>{message}</span>;
  }
  if (preview === undefined && !standalone) return <span>{alt}</span>;
  if (!standalone && preview?.url === failedUrl) return <>{fallback}</>;
  // A failed byte load retries only after the new stat has passed the same size/type checks.
  return <ReservedImage src={preview?.url ?? null} alt={alt} width={width} className="markdown-image" slot={standalone} size={standalone ? resolve.size?.(src) : undefined} onDecoded={standalone ? (size) => resolve.remember?.(src, size) : undefined} slotStyle={standalone ? imageSlotStyle(width) : undefined} fallback={fallback} retry={loaded?.retry ?? 0} renderImage={preview === undefined || !interactive || openImage === null ? undefined : (image) =>
    <button type="button" className={`markdown-image-open${standalone ? " is-standalone block w-full" : ""} max-w-full p-0 border-0 bg-transparent text-start leading-none align-middle cursor-zoom-in`} aria-label={alt || preview.name} title={t("Open image")} onClick={(event) => {
      event.currentTarget.focus({ preventScroll: true });
      openImage({ src: preview.url, name: alt || preview.name, file: preview.name });
    }}>{image}</button>
  } onError={() => {
    if (request.current?.src === src && request.current.resolve === resolve && !request.current.pending) request.current.failed = true;
    setFailedUrl(preview?.url ?? null);
  }} />;
}

/** Isolated so ordinary `<Inline>` text/links do not subscribe to `SettingsContext` via `useT()`. */
function MarkdownFileButton({ path, open, children }: { path: string; open: (path: string) => void; children: ReactNode }) {
  const t = useT();
  return <button type="button" className={MARKDOWN_FILE_CLS} title={t("Open {path}", { path })} onClick={() => open(path)}>{children}</button>;
}

/**
 * `interactive` is false inside a link or file label: nothing clickable nests in another.
 */
function Inline({ nodes, interactive = true, standalone = false }: { nodes: InlineNode[]; interactive?: boolean; standalone?: boolean }) {
  const context = useContext(OpenFileContext);
  const open = interactive ? context : null;
  const imageResolver = useContext(MarkdownImageContext);
  const skillMatcher = useContext(SkillMatcherContext);
  const images = useContext(InlineImagesContext);
  const ownNames = useContext(OwnNamesContext);
  const names = interactive ? ownNames : null;
  const openWebPage = useContext(WebPanelContext);
  const machineId = useContext(MachineContext);
  const settingsRef = useSettingsRef();
  const webClick = (href: string) => (event: MouseEvent<HTMLAnchorElement>): void => {
    if (shouldOpenWebPage(event, href, openWebPage, machineId)) event.preventDefault();
    else if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && isWebLink(href) && settingsRef.current.reuseExternalLinkTab) {
      event.preventDefault();
      openExternal(href, "link", true);
    }
  };
  // bold words that are a worktree's name and nothing else
  const setApart = ([only, ...more]: InlineNode[]): ReactNode => {
    const id = only?.type === "text" && more.length === 0 ? names?.words.whole(only.value) : undefined;
    return names === null || only?.type !== "text" || id === undefined ? null : <WorktreeName names={names} id={id} name={only.value} />;
  };
  return <>{nodes.map((node, index) => {
    const key = `${node.type}-${index}`;
    switch (node.type) {
      case "text": {
        const plain = (piece: string, p: number) => {
          if (open === null) return piece;
          return <Fragment key={p}>{splitFilePaths(piece).map((part, n) => typeof part === "string" ? part : <FilePathLink key={n} path={part.path} code={false} open={open} />)}</Fragment>;
        };
        const words = (value: string) => (interactive && skillMatcher !== null ? skillMatcher(value) : [value]).map((piece, p) => {
          if (typeof piece !== "string") return <span key={p} className="markdown-skill"><BookOpen aria-hidden="true" />{piece.raw}</span>;
          if (names === null) return plain(piece, p);
          return <Fragment key={p}>{names.words.split(piece).map((part, n) => typeof part === "string" ? plain(part, n) : <WorktreeName key={n} names={names} id={part.id} name={part.name} />)}</Fragment>;
        });
        return <span key={key}>{images === null ? words(node.value) : images.split(node.value).map((piece, i) => typeof piece === "string"
          ? <Fragment key={i}>{words(piece)}</Fragment>
          : <ImageChip key={i} mention={piece} onOpen={interactive ? images.open : undefined} />)}</span>;
      }
      case "code": {
        const worktree = names?.words.whole(node.value);
        if (names !== null && worktree !== undefined) return <WorktreeName key={key} names={names} id={worktree} name={node.value} code />;
        const file = fileUriPath(node.value);
        if (open !== null && file !== null) return <FilePathLink key={key} path={file} code open={open} />;
        if (interactive && /^https?:\/\/\S+$/i.test(node.value)) return <ExternalLink kind="link" key={key} className="markdown-code-link no-underline [&_code]:text-accent [&_code]:underline [&_code]:decoration-dotted [&_code]:decoration-text-dim [&_code]:underline-offset-[0.2em] focus-visible:[&_code]:decoration-solid focus-visible:[&_code]:decoration-current hover:[&_code]:decoration-solid hover:[&_code]:decoration-current" href={node.value} onClick={webClick(node.value)}><code>{node.value}</code></ExternalLink>;
        if (open === null || !codeIsFilePath(node.value)) return <code key={key}>{node.value}</code>;
        return node.value.includes("/") ? <FilePathLink key={key} path={node.value} code open={open} /> : <CodeFileName key={key} name={node.value} open={open} />;
      }
      case "math": return <MathExpression key={key} value={node.value} dollar={node.dollar} />;
      case "image": {
        return <span key={key}>{imageResolver === null
          ? <Inline key={key} nodes={node.fallback} interactive={interactive} />
          : <MarkdownImage src={node.src} alt={node.alt} width={node.width} resolve={imageResolver} interactive={interactive} standalone={standalone} fallback={<Inline nodes={node.fallback} interactive={interactive} />} />}</span>;
      }
      case "strong": return <strong key={key}>{setApart(node.children) ?? <Inline nodes={node.children} interactive={interactive} />}</strong>;
      case "em": return <em key={key}><Inline nodes={node.children} interactive={interactive} /></em>;
      case "del": return <del key={key}><Inline nodes={node.children} interactive={interactive} /></del>;
      case "link": {
        const meta = linkHasVisibleText(node.children) ? classifyExternalLink(node.href) : null;
        const compact = meta !== null && meta.shortLabel !== null && isBareUrlLink(node.children, node.href);
        const className = meta === null
          ? undefined
          : compact
            ? cn(
                `markdown-ext-link is-${meta.kind} is-chip`,
                badgeClasses("[&.is-chip]:gap-0 [&.is-chip]:font-mono [&.is-chip]:text-text-strong no-underline align-baseline transition-colors duration-[var(--dur-fast)] ease-out hover-fine:hover:bg-hover", { tone: "neutral", radius: "sm" }),
              )
            : `markdown-ext-link is-${meta.kind}`;
        const title = node.title ?? (compact ? node.href : undefined);
        return <ExternalLink kind="link" key={key} className={className} href={node.href} title={title} onClick={webClick(node.href)}>
          {meta === null ? <Inline nodes={node.children} interactive={false} standalone={standalone} />
            : compact ? <><ExternalLinkIcon kind={meta.kind} /><span className="markdown-ext-label" data-raw-path={node.href}>{meta.shortLabel}</span></>
            : <ExternalLinkBody kind={meta.kind} nodes={node.children} standalone={standalone} />}
        </ExternalLink>;
      }
      case "file": {
        const label = <Inline nodes={node.children} interactive={false} />;
        return open !== null
          ? <MarkdownFileButton key={key} path={node.path} open={open}>{label}</MarkdownFileButton>
          : <span key={key}>{label} (<code>{node.path}</code>)</span>;
      }
    }
  })}</>;
}

function List({ block }: { block: ListBlock }) {
  const Tag = block.ordered ? "ol" : "ul";
  // the widest number's digits: its marker sets the list's indent (ChatView.css). The browser counts
  // from 1 when `start` is past a 32-bit integer, so such a start sets no wider indent
  const first = block.start !== undefined && block.start <= LIST_NUMBER_LIMIT ? block.start : 1;
  // an item may keep the number it was written with (packages/protocol/markdown.ts ListItem.number); a loop,
  // not a spread into Math.max, which throws past some tens of thousands of arguments
  let widest = first + block.items.length - 1;
  if (block.ordered) for (const item of block.items) if (item.number !== undefined && item.number > widest) widest = item.number;
  const digits = block.ordered ? String(widest).length : 1;
  // a task's box hangs in the indent too, so a list holding one is indented for it (ChatView.css)
  const tasks = block.items.some((item) => item.checked !== undefined);
  const t = useT();
  const id = useId();
  return (
    <Tag className={tasks ? "markdown-list markdown-task-list" : "markdown-list"} start={block.ordered ? block.start : undefined} style={digits > 1 ? { "--markdown-list-digits": digits } as CSSProperties : undefined}>
      {block.items.map((item, index) => (
        <li key={index} value={block.ordered ? item.number : undefined} className={item.checked === undefined ? undefined : "markdown-task list-none"}>
          {/* a task's box shows its state; the agent's text owns it, so it cannot be ticked here. Drawn,
              not an <input>: a disabled checkbox is greyed by the browser and ignores the accent. It is
              named by the item's text, or, with none (`- [ ]`), as an empty task */}
          {item.checked !== undefined && <span className={`markdown-task-box inline-flex items-center justify-center box-border w-[1em] h-[1em] mr-[var(--space-2)] ml-[calc(-1em-var(--space-2))] align-[-0.125em] border-[length:var(--hairline)] border-solid rounded-[calc(var(--radius-sm)/2)] [&_svg]:w-[0.8em] [&_svg]:h-[0.8em] [&_svg]:[stroke-width:3.5] ${item.checked ? "border-accent bg-accent text-bg" : "border-text-dim"}`} role="checkbox" aria-checked={item.checked} aria-disabled="true"
            aria-labelledby={item.content.length === 0 ? undefined : `${id}-${index}`} aria-label={item.content.length === 0 ? t("Empty task") : undefined}>{item.checked && <Check aria-hidden="true" />}</span>}
          {item.checked === undefined ? <Inline nodes={item.content} /> : <span id={`${id}-${index}`}><Inline nodes={item.content} /></span>}
          {item.blocks !== undefined && <Blocks blocks={item.blocks} />}
        </li>
      ))}
    </Tag>
  );
}

const PLAIN_FENCE = /^(?:|text|txt|plain|plaintext|log|console|output|shell-session)$/i;

function parseFenceInfo(info: string): { lang: string; title: string | null } {
  const trimmed = info.trim();
  if (!trimmed) return { lang: "", title: null };
  const first = /^\S+/.exec(trimmed)![0];
  const leadingAttr = /^(?:title|filename)=/i.test(first);
  const lang = leadingAttr ? "" : first;
  const rest = leadingAttr ? trimmed : trimmed.slice(first.length).trim();
  if (!rest) return { lang, title: null };
  const titled = /(?:^|\s)(?:title|filename)=(?:"([^"]*)"|'([^']*)'|(\S+))/i.exec(rest);
  if (titled !== null) {
    const value = (titled[1] ?? titled[2] ?? titled[3] ?? "").trim();
    return { lang, title: value || null };
  }
  if (!/[={}]/.test(rest)) return { lang, title: rest };
  return { lang, title: null };
}

function CodeBlock({ language, value, state }: { language: string; value: string; state?: "loading" | "failed" }) {
  const t = useT();
  const open = useContext(OpenFileContext);
  const { lang: parsedLang, title: fenceTitle } = parseFenceInfo(language);
  const grammar = languageForFence(parsedLang);
  const plain = PLAIN_FENCE.test(parsedLang);
  const arriving = useContext(ArrivingContext);
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const diagramFence = plain || grammar === null;
  const fold = useMemo(() => diagramFence && showsWhole(value) ? null : foldCode(value), [value, diagramFence]);
  const folded = fold !== null && !expanded;
  const tail = useFindableTail<HTMLSpanElement>(folded, setExpanded);
  // a user message's image named here is its chip, and the block plain text around it (InlineImages)
  const images = useContext(InlineImagesContext);
  const typed = (code: string): string => images === null ? code : images.restore(code);
  const shown = folded ? fold.head : value;
  const named = images?.split(shown) ?? [];
  const copy = async (): Promise<void> => {
    const ok = await copyText(typed(value));
    setCopied(ok);
    setCopyFailed(!ok);
    if (ok) window.setTimeout(() => setCopied(false), 1500);
  };
  const folding = useRef(false);
  const toggle = (): void => {
    folding.current = expanded;
    setExpanded(!expanded);
  };
  useLayoutEffect(() => {
    if (!folding.current) return;
    folding.current = false;
    showFoldedBlock(block.current);
  }, [expanded]);
  const [wrapped, setWrapped] = useState(false);
  const fenceLang = parsedLang || "text";
  const lineCount = value.length === 0 ? 0 : value.replace(/\n$/, "").split("\n").length;
  // a picture an agent drew in a plain block keeps the terminal's grid it was drawn on (lib/diagramGrid.ts)
  const diagram = diagramFence && isDiagram(shown);
  return (
    <div className={`markdown-code${wrapped ? " is-wrapped [&_.hl-code]:whitespace-pre-wrap [&_.hl-code]:wrap-anywhere [&_.hl-code_code]:whitespace-pre-wrap [&_.hl-code_code]:wrap-anywhere" : ""} w-full mb-[var(--space-3)] overflow-hidden border-[length:var(--hairline)] border-solid border-border-hairline-active rounded-xl bg-[color-mix(in_srgb,var(--bg-panel)_60%,var(--bg))] bg-clip-padding shadow-[var(--surface-highlight)] [.chat-bubble_&]:bg-panel text-text [&_.hl-note]:select-none [&_.hl-code]:px-[var(--space-4)] [&_.hl-code]:py-[var(--space-3)] [&_.hl-code]:text-sm ${diagram ? DIAGRAM_CODE_CLS : "[&_.hl-code]:leading-[var(--lh-code)] [.chat-compact-text_&_.hl-code]:leading-[var(--lh-base)]"} [.chat-compact-text_&_.hl-code]:text-xs`} ref={block} data-state={state}>
      <div className="markdown-code-header min-h-[calc(var(--control-h)-var(--space-1))] py-[var(--space-1)] pr-[var(--space-2)] pl-[var(--space-3)] flex items-center justify-between gap-[var(--space-2)] border-b-[length:var(--hairline)] border-b-border-hairline bg-[color-mix(in_srgb,var(--bg-elevated)_60%,var(--bg-panel))] text-text-dim font-mono text-meta select-none motion-reduce:transition-none">
        <span className="markdown-code-meta inline-flex items-center gap-[var(--space-2)] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
          <span>{fenceTitle ?? fenceLang}</span>
          {fenceTitle !== null && parsedLang !== "" && parsedLang !== "text" && <span className="markdown-code-lang text-text-dim opacity-75">{parsedLang}</span>}
          {lineCount >= 6 && <span className="markdown-code-lines text-text-dim opacity-75">· {t("{n} lines", { n: lineCount })}</span>}
        </span>
        <div className="markdown-code-actions inline-flex items-center gap-[var(--space-1)]">
          <button type="button" className={`icon-button markdown-code-wrap${wrapped ? " is-active bg-accent-tint text-accent" : " text-text-dim"} w-[var(--pointer-target)] h-[var(--pointer-target)] min-w-[var(--pointer-target)] rounded-sm [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)]`} aria-pressed={wrapped} onClick={() => setWrapped(!wrapped)} aria-label={t(wrapped ? "Disable line wrap" : "Wrap lines")} title={t(wrapped ? "Disable line wrap" : "Wrap lines")}>
            <WrapText aria-hidden="true" />
          </button>
          <button type="button" className={`icon-button markdown-code-copy${copied ? " is-copied text-status-done" : " text-text-dim"} w-auto h-[var(--pointer-target)] min-w-[var(--pointer-target)] px-[var(--space-2)] gap-[var(--space-1)] rounded-sm font-ui text-meta font-medium [&_svg]:w-[var(--fs-sm)] [&_svg]:h-[var(--fs-sm)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:w-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation`} onClick={() => void copy()} aria-label={t(copied ? "Code copied" : "Copy code")} title={t(copied ? "Code copied" : "Copy code")}>
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            <span className="markdown-code-copy-label inline [@media(pointer:coarse)]:hidden" aria-hidden="true">{t(copied ? "Copied" : "Copy")}</span>
          </button>
        </div>
      </div>
      {copyFailed && <p className="markdown-code-error m-0 pt-[var(--space-2)] px-[var(--space-3)] text-danger-text text-xs select-none" role="alert">{t("Couldn't copy. Select the text and copy it manually.")}</p>}
      {state === "failed" && !arriving && <p className="markdown-code-failed select-none m-0 pt-[var(--space-2)] px-[var(--space-4)] text-text-dim text-xs">{t("This diagram could not be drawn, so its source is shown.")}</p>}
      {images !== null && named.some((piece) => typeof piece !== "string")
        ? <pre className="hl-code"><code>{named.map((piece, index) => typeof piece === "string" ? <Fragment key={index}>{linkFilePaths(piece, plain ? open : null)}</Fragment> : <ImageChip key={index} mention={piece} onOpen={images.open} />)}</code></pre>
        : diagram ? <DiagramCode code={shown} open={plain ? open : null} /> : <HighlightedCode code={shown} language={grammar} limit={CHAT_HIGHLIGHT_LIMIT} open={plain ? open : null} />}
      {folded && tail.findable && <span ref={tail.ref} className="markdown-code-tail block">{typed(value.slice(fold.head.length))}</span>}
      {fold !== null && (
        <button type="button" className={CHAT_CODE_MORE_CLS} aria-expanded={expanded} onClick={toggle}>
          {expanded ? t("Show less") : t("Show all {n} lines", { n: fold.lines })}
        </button>
      )}
    </div>
  );
}

/**
 * Whether a table cell's `<br>` breaks its line (tableCellBreaks): on for text Ovis parses itself (`Markdown`: Chat and
 * the agent's words elsewhere), where an escaped `\<br>` and `&lt;br&gt;` still read as written. Off for a file's
 * Preview (ParsedMarkdown, CommonMark), whose cells already hold those decoded to a plain `<br>`.
 */
const TableCellBreaksContext = createContext(false);

function TableBlock({ block }: { block: Extract<MarkdownBlock, { type: "table" }> }) {
  const t = useT();
  const [copied, setCopied] = useState<"md" | "csv" | null>(null);
  // a cell's <br> breaks its line here, as shown and as copied
  const breaks = useContext(TableCellBreaksContext);
  const header = useMemo(() => breaks ? block.header.map(tableCellBreaks) : block.header, [breaks, block.header]);
  const rows = useMemo(() => breaks ? block.rows.map((row) => row.map(tableCellBreaks)) : block.rows, [breaks, block.rows]);
  const copy = async (format: "md" | "csv"): Promise<void> => {
    const text = format === "md" ? tableToMarkdown(header, rows, breaks) : tableToCsv(header, rows, breaks);
    const ok = await copyText(text);
    if (!ok) return;
    setCopied(format);
    window.setTimeout(() => setCopied((current) => current === format ? null : current), 1500);
  };
  const copyBtnBase = "icon-button markdown-table-copy w-auto h-[var(--pointer-target)] min-w-[var(--pointer-target)] px-[var(--space-2)] gap-[var(--space-1)] border-0 bg-transparent rounded-sm font-ui text-meta font-medium [&_svg]:w-[var(--icon-size-xs)] [&_svg]:h-[var(--icon-size-xs)] [@media(pointer:coarse)]:min-h-[var(--touch-target)] [@media(pointer:coarse)]:min-w-[var(--touch-target)] [@media(pointer:coarse)]:touch-manipulation";
  return (
    <div className="markdown-table-card group/table w-full mb-[var(--space-3)]">
      <div className="markdown-table-wrap w-full mb-0 [.markdown-list_&]:my-[var(--space-1)] overflow-x-auto overflow-y-hidden rounded-lg border [border-width:var(--hairline)] border-border-hairline bg-surface-frame-panel bg-clip-padding [&_thead_th]:bg-surface-well [&_tbody_tr:last-child_td]:border-b-0">
        <table><thead><tr>{header.map((cell, cellIndex) => <th key={cellIndex}><Inline nodes={cell} /></th>)}</tr></thead>
          <tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>{row.map((cell, cellIndex) => <td key={cellIndex} className={isMeasure(cell) ? "is-measure" : undefined}><Inline nodes={cell} /></td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="markdown-table-bar flex items-center justify-end gap-[var(--space-1)] mt-[var(--space-1)] opacity-0 transition-opacity duration-[var(--dur-fast)] ease-out select-none group-focus-within/table:opacity-100 group-hover/table:opacity-100 [@media(pointer:coarse)]:opacity-100">
        <button type="button" className={`${copyBtnBase}${copied === "md" ? " is-copied text-status-done" : " text-text-dim"}`} onClick={() => void copy("md")} aria-label={t("Copy table as Markdown")} title={t("Copy table as Markdown")}>
          {copied === "md" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied === "md" ? t("Copied") : "MD"}</span>
        </button>
        <button type="button" className={`${copyBtnBase}${copied === "csv" ? " is-copied text-status-done" : " text-text-dim"}`} onClick={() => void copy("csv")} aria-label={t("Copy table as CSV")} title={t("Copy table as CSV")}>
          {copied === "csv" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          <span>{copied === "csv" ? t("Copied") : "CSV"}</span>
        </button>
      </div>
    </div>
  );
}

function GitHubMark() {
  return <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M8 0C3.58 0 0 3.58 0 8a8.01 8.01 0 0 0 5.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>;
}

function leadingLinkPrefixLength(text: string): number {
  const protocol = /^https?:\/\//i.exec(text)?.[0];
  if (protocol !== undefined) return protocol.length;
  return Array.from(text.slice(0, 2))[0]?.length ?? 0;
}

function ExternalLinkBody({ kind, nodes, standalone }: { kind: ExternalLinkKind; nodes: InlineNode[]; standalone: boolean }) {
  const first = nodes[0];
  if (first !== undefined && first.type === "text" && first.value.length > 0 && !first.value.startsWith("\n")) {
    const cut = leadingLinkPrefixLength(first.value);
    const lead = first.value.slice(0, cut);
    const tail = first.value.slice(cut);
    const rest: InlineNode[] = tail.length > 0 ? [{ type: "text", value: tail }, ...nodes.slice(1)] : nodes.slice(1);
    return <>
      <span className="markdown-link-lead whitespace-nowrap"><ExternalLinkIcon kind={kind} />{lead}</span>
      {rest.length > 0 && <Inline nodes={rest} interactive={false} standalone={standalone} />}
    </>;
  }
  return <><ExternalLinkIcon kind={kind} /><Inline nodes={nodes} interactive={false} standalone={standalone} /></>;
}

const LINK_ICON_TONES: Partial<Record<ExternalLinkKind, string>> = {
  "github-pr": "text-status-done",
  "gitlab-mr": "text-status-done",
  "github-issue": "text-accent",
  "gitlab-issue": "text-accent",
  "github-commit": "text-[var(--syntax-meta)]",
  github: "text-text",
};

function ExternalLinkIcon({ kind }: { kind: ExternalLinkKind }) {
  const glyph = kind === "github-pr" ? <GitPullRequest aria-hidden="true" />
    : kind === "github-issue" || kind === "gitlab-issue" ? <CircleDot aria-hidden="true" />
    : kind === "github-commit" ? <GitCommitHorizontal aria-hidden="true" />
    : kind === "github" ? <GitHubMark />
    : kind === "gitlab-mr" ? <GitMerge aria-hidden="true" />
    : kind === "gitlab" || kind === "git" ? <GitBranch aria-hidden="true" />
    : <Globe aria-hidden="true" />;
  return <span className={`markdown-link-icon is-${kind} inline-block w-[0.9em] h-[0.9em] me-[0.28em] align-[-0.14em] [.is-chip_&]:w-[var(--icon-size-xs)] [.is-chip_&]:h-[var(--icon-size-xs)] [.is-chip_&]:align-[0] [&_svg]:block [&_svg]:w-full [&_svg]:h-full ${LINK_ICON_TONES[kind] ?? "text-text-dim"}`} aria-hidden="true">{glyph}</span>;
}

const ALERT_ICONS: Record<MarkdownAlertKind, typeof Info> = {
  note: Info,
  tip: Lightbulb,
  important: MessageSquareWarning,
  warning: TriangleAlert,
  caution: OctagonAlert,
};

const ALERT_BOX_TONES: Record<MarkdownAlertKind, string> = {
  note: "border-l-accent bg-[color-mix(in_srgb,var(--accent)_6%,transparent)]",
  tip: "border-l-status-done bg-[color-mix(in_srgb,var(--status-done)_6%,transparent)]",
  important: "border-l-[var(--syntax-meta)] bg-[color-mix(in_srgb,var(--syntax-meta)_6%,transparent)]",
  warning: "border-l-status-working bg-[color-mix(in_srgb,var(--status-working)_7%,transparent)]",
  caution: "border-l-status-blocked bg-[color-mix(in_srgb,var(--status-blocked)_7%,transparent)]",
};

const ALERT_TITLE_TONES: Record<MarkdownAlertKind, string> = {
  note: "text-accent",
  tip: "text-status-done",
  important: "text-[var(--syntax-meta)]",
  warning: "text-status-working",
  caution: "text-status-blocked",
};

function BlockquoteBlock({ blocks }: { blocks: MarkdownBlock[] }) {
  const t = useT();
  const alert = useMemo(() => extractMarkdownAlert(blocks), [blocks]);
  if (alert === null) return <blockquote><Blocks blocks={blocks} /></blockquote>;
  const Icon = ALERT_ICONS[alert.kind];
  const label = alert.kind === "note" ? t("Note|markdown alert")
    : alert.kind === "tip" ? t("Tip")
    : alert.kind === "important" ? t("Important")
    : alert.kind === "warning" ? t("Warning")
    : t("Caution");
  return (
    <div role="note" className={`markdown-alert is-${alert.kind} mb-[var(--space-3)] px-[var(--space-3)] py-[var(--space-2)] border-l-[length:var(--rail-w)] rounded-r-md [&>:last-child]:mb-0 ${ALERT_BOX_TONES[alert.kind]}`} data-markdown-alert={alert.kind}>
      <p className={`markdown-alert-title flex items-center gap-[var(--space-1-5)] m-0 mb-[var(--space-1)] text-meta font-semibold [&_svg]:flex-none [&_svg]:w-[var(--icon-size-sm)] [&_svg]:h-[var(--icon-size-sm)] ${ALERT_TITLE_TONES[alert.kind]}`}><Icon aria-hidden="true" /><span>{label}</span></p>
      {alert.blocks.length > 0 && <Blocks blocks={alert.blocks} />}
    </div>
  );
}

function Blocks({ blocks }: { blocks: MarkdownBlock[] }) {
  const visualizations = new Map<string, number>();
  const images = useContext(InlineImagesContext);
  // a block naming a user message's image shows it as its chip in a code block, whatever its language
  const namesImage = (value: string): boolean => images !== null && images.split(value).some((piece) => typeof piece !== "string");
  return <>{blocks.map((block, index): ReactNode => {
    const key = `${block.type}-${index}`;
    switch (block.type) {
      case "visualization": {
        const occurrence = visualizations.get(block.path) ?? 0;
        visualizations.set(block.path, occurrence + 1);
        return <Visualization key={`visualization-${block.path}-${occurrence}`} {...block} />;
      }
      case "heading":
        return <h3 key={key} className={`markdown-h${block.level}${block.align ? " markdown-center" : ""}`} aria-level={Math.min(block.level + 2, 6)}><Inline nodes={block.content} /></h3>;
      case "paragraph":
        return <p key={key} className={block.align ? "markdown-center" : undefined}>{block.lines.map((line, lineIndex) => <span key={lineIndex}><Inline nodes={line} standalone={standaloneImage(line)} />{lineIndex < block.lines.length - 1 && <br />}</span>)}</p>;
      case "list": return <List key={key} block={block} />;
      case "blockquote": return <BlockquoteBlock key={key} blocks={block.blocks} />;
      case "code": {
        const fenceLang = parseFenceInfo(block.language).lang;
        return namesImage(block.value) ? <CodeBlock key={key} language={block.language} value={block.value} />
          : fenceLang === "mermaid"
          ? <MermaidDiagram key={key} value={block.value} />
          : fenceLang.toLowerCase() === "svg"
            ? <SvgFigure key={key} value={block.value} />
            // a ```math fence (GitHub's form) is display math; one KaTeX cannot draw stays the code block it is
            : fenceLang === "math"
              ? <MathExpression key={key} value={block.value} displayMode fallback={<CodeBlock language={block.language} value={block.value} />} />
              : <CodeBlock key={key} language={block.language} value={block.value} />;
      }
      case "math": return namesImage(block.value) ? <CodeBlock key={key} language="math" value={block.value} />
        : <MathExpression key={key} value={block.value} displayMode dollar={block.dollar} oneLine={block.oneLine} />;
      case "hr": return <hr key={key} />;
      case "table": return <TableBlock key={key} block={block} />;
    }
  })}</>;
}

/**
 * Memoized block slice for streaming replies: settled prefix blocks use `parseCachedMarkdown` so
 * they never re-parse or remount while the trailing active block streams with `healStreamingMarkdown`.
 * Using one component type keyed by block index keeps each block's DOM node intact when it promotes
 * from active to settled, preserving text selection and avoiding a duplicate fade-in.
 */
const SettledMarkdownBlock = memo(function SettledMarkdownBlock({
  source,
  html,
  visualizations,
  active = false,
}: {
  source: string;
  html: boolean;
  visualizations: boolean;
  active?: boolean;
}) {
  const blocks = useMemo(
    () => (active
      ? parseMarkdown(healStreamingMarkdown(source), 0, html, visualizations)
      : parseCachedMarkdown(source, html, visualizations)),
    [source, html, visualizations, active],
  );
  return <ArrivingContext.Provider value={active}><Blocks blocks={blocks} /></ArrivingContext.Provider>;
});

/**
 * `streaming`: the text is a reply still arriving, its last line drawn as it will read once whole
 * (healStreamingMarkdown), and each block fades in as it is first drawn (MarkdownStream.css).
 * `seen`: the reader has already seen the text this mounts with (a chat opened mid-reply, a row the
 * list draws again), so those blocks stay still and only what streams in after them fades.
 * `own`: the words are this Chat's agent's own, so a Collie's names for its worktrees lead to them (lib/collieWords.ts).
 */
export const Markdown = memo(function Markdown({ children, className, html = false, skills = null, visualizations = false, streaming = false, seen = false, own = false }: {
  children: string; className?: string; html?: boolean; skills?: SkillMatcher | null;
  visualizations?: boolean; streaming?: boolean; seen?: boolean; own?: boolean;
}) {
  const names = useContext(CollieNamesContext);
  const images = useContext(InlineImagesContext);
  const held = images !== null && images.text === children ? images : null;
  const seenText = useRef(seen ? children : null);
  if (seenText.current !== null && seenText.current !== children) seenText.current = null;

  // Once a mounted instance renders via block-splitting while streaming, keep that tree shape
  // when streaming finishes so settled text nodes never unmount and drop an active selection.
  const keepSplitTree = useRef(false);
  // Render each snapshot or socket update in its own commit. A timer revealing more words later
  // grows the row outside the transcript's layout pass and can paint new text below the fold.
  const splitBlocks = useMemo(
    () => ((streaming || keepSplitTree.current) && held === null ? splitStreamingMarkdownBlocks(children) : null),
    [streaming, held, children],
  );
  const useIncremental = (streaming || keepSplitTree.current) && held === null && splitBlocks !== null && splitBlocks.length >= 1;
  if (streaming && useIncremental) keepSplitTree.current = true;
  const blocks = useMemo(() => {
    if (useIncremental) return null;
    return held === null
      ? (streaming
        ? parseMarkdown(healStreamingMarkdown(children), 0, html, visualizations)
        : parseCachedMarkdown(children, html, visualizations))
      : imagesOutOfCode(streaming ? parseMarkdown(held.source, 0, html, visualizations) : parseCachedMarkdown(held.source, html, visualizations), held);
  }, [useIncremental, children, held, html, visualizations, streaming]);
  // always a provider, which passes on the names around it when it has none of its own: the pane's skill names
  // load after its text, and a tree that changed shape then would mount every message again, a decoded image
  // dropping back to its loading slot
  const around = useContext(SkillMatcherContext);
  const animateStreaming = streaming && seenText.current === null;
  const streamFade = "data-[streaming=true]:[&>*]:transition-opacity data-[streaming=true]:[&>*]:duration-[var(--dur-base)] data-[streaming=true]:[&>*]:ease-out data-[streaming=true]:[&>*]:starting:opacity-0 data-[streaming=true]:motion-reduce:[&>*]:transition-none";
  const wrapperClass = className === undefined ? `markdown ${streamFade}` : `markdown ${className} ${streamFade}`;
  return (
    <SkillMatcherContext.Provider value={skills ?? around}>
      <OwnNamesContext.Provider value={own ? names : null}>
      <TableCellBreaksContext.Provider value={true}>
      <div className={wrapperClass} data-cell-breaks="" data-streaming={animateStreaming ? "true" : undefined}>
        {useIncremental ? (
          splitBlocks.map((blockSource, index) => (
            <SettledMarkdownBlock
              key={index}
              source={blockSource}
              html={html}
              visualizations={visualizations}
              active={streaming && index === splitBlocks.length - 1}
            />
          ))
        ) : (
          // not split, so which block is still arriving is not known: none is a failure until the reply ends
          <ArrivingContext.Provider value={streaming}><Blocks blocks={blocks!} /></ArrivingContext.Provider>
        )}
      </div>
      </TableCellBreaksContext.Provider>
      </OwnNamesContext.Provider>
    </SkillMatcherContext.Provider>
  );
});

/**
 * An image held as a token (InlineImages) that landed in inline code, math or a link's words leaves it for a text node of its own,
 * which draws its chip, as the sent words' plain copy does (SentWaiting.tsx); a code block or display math keeps it for CodeBlock.
 */
function imagesOutOfCode(blocks: MarkdownBlock[], held: ImageTokens): MarkdownBlock[] {
  const inline = (nodes: InlineNode[]): InlineNode[] => nodes.flatMap((node): InlineNode[] => {
    switch (node.type) {
      case "code": case "math": return held.split(node.value).map((piece): InlineNode => typeof piece !== "string" ? { type: "text", value: held.token(piece) }
        : piece.trim() === "" && piece !== node.value ? { type: "text", value: piece } : { ...node, value: piece });
      case "link": case "file": return runs(inline(node.children)).map((run): InlineNode => "token" in run ? { type: "text", value: run.token }
        : run.nodes.every((child) => child.type === "text" && child.value.trim() === "") ? { type: "text", value: run.nodes.map((child) => child.type === "text" ? child.value : "").join("") }
        : { ...node, children: run.nodes });
      case "strong": case "em": case "del": return [{ ...node, children: inline(node.children) }];
      case "image": return [{ ...node, fallback: inline(node.fallback) }];
      case "text":
      default: return [node];
    }
  });
  // a link's words cut around the images they name, so each chip opens its image and not the link
  type Run = { token: string } | { nodes: InlineNode[] };
  const runs = (nodes: InlineNode[]): Run[] => {
    const out: Run[] = [];
    const add = (node: InlineNode) => {
      const last = out.at(-1);
      if (last !== undefined && "nodes" in last) last.nodes.push(node); else out.push({ nodes: [node] });
    };
    for (const node of nodes) {
      if (node.type === "text") {
        for (const piece of held.split(node.value)) {
          if (typeof piece !== "string") out.push({ token: held.token(piece) }); else if (piece !== "") add({ type: "text", value: piece });
        }
      } else if (node.type === "strong" || node.type === "em" || node.type === "del") {
        for (const run of runs(node.children)) {
          if ("token" in run) out.push(run); else add({ ...node, children: run.nodes });
        }
      } else add(node);
    }
    return out;
  };
  return blocks.map((block): MarkdownBlock => {
    switch (block.type) {
      case "heading": return { ...block, content: inline(block.content) };
      case "paragraph": return { ...block, lines: block.lines.map(inline) };
      case "list": return { ...block, items: block.items.map((item) => ({ ...item, content: inline(item.content), ...(item.blocks && { blocks: imagesOutOfCode(item.blocks, held) }) })) };
      case "blockquote": return { ...block, blocks: imagesOutOfCode(block.blocks, held) };
      case "table": return { ...block, header: block.header.map(inline), rows: block.rows.map((row) => row.map(inline)) };
      case "code": case "hr": case "math": case "visualization":
      default: return block;
    }
  });
}

function withoutLinks(nodes: InlineNode[]): InlineNode[] {
  return nodes.flatMap((node): InlineNode[] => {
    switch (node.type) {
      case "link": case "file": return withoutLinks(node.children);
      case "image": return node.alt === "" ? [] : [{ type: "text", value: node.alt }];
      case "strong": case "em": case "del": return [{ ...node, children: withoutLinks(node.children) }];
      case "code": case "math": case "text":
      default: return [node];
    }
  });
}

export const InlineMarkdown = memo(function InlineMarkdown({ children }: { children: string }) {
  const nodes = useMemo(() => withoutLinks(parseInline(children, false)), [children]);
  return <Inline nodes={nodes} interactive={false} />;
});

export const ParsedMarkdown = memo(function ParsedMarkdown({ blocks, className }: { blocks: MarkdownBlock[]; className?: string }) {
  return <div className={className === undefined ? "markdown" : `markdown ${className}`}><Blocks blocks={blocks} /></div>;
});

const BlockChunk = memo(function BlockChunk({ blocks }: { blocks: MarkdownBlock[] }) {
  return <Blocks blocks={blocks} />;
});

/**
 * `ParsedMarkdown` drawn a chunk of blocks per task (previewChunks), for a whole file's Preview: up
 * to PREVIEW_ELEMENT_LIMIT elements drawn and laid out in one task held a slow page past a second.
 */
export const ProgressiveMarkdown = memo(function ProgressiveMarkdown({ blocks, className }: { blocks: MarkdownBlock[]; className?: string }) {
  const chunks = useMemo(() => previewChunks(blocks), [blocks]);
  const [drawn, setDrawn] = useState<{ blocks: MarkdownBlock[]; count: number }>({ blocks, count: 1 });
  const count = drawn.blocks === blocks ? drawn.count : 1;
  useEffect(() => {
    if (count >= chunks.length) return;
    const timer = setTimeout(() => setDrawn({ blocks, count: count + 1 }), 0);
    return () => clearTimeout(timer);
  }, [blocks, chunks.length, count]);
  return <div className={className === undefined ? "markdown" : `markdown ${className}`} data-drawn={count >= chunks.length ? "complete" : "partial"}>
    {chunks.slice(0, count).map((chunk, index) => <BlockChunk key={index} blocks={chunk} />)}
  </div>;
});
