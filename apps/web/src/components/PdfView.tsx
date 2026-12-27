import { useEffect, useRef, useState, type ReactElement } from "react";
import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, TextLayer } from "pdfjs-dist/legacy/build/pdf.mjs";

import { useT } from "../lib/i18n.ts";
import { apiFetch } from "../../../../next/bridge/lib/host.ts";
import { relayResourceBlobAt } from "../../../../next/bridge/lib/relay/resources.ts";
import { ExternalLink } from "../../../../next/bridge/lib/externalLink.ts";
import { pageLinks, type PdfLink } from "../lib/pdfLinks.ts";
import { PDFJS_WASM_DIR } from "../../../../packages/protocol/pdfjs-assets.ts";

/**
 * Decoders for JBIG2, CCITT and JPEG 2000 images (scanned pages), copied into the build by vite.config.ts
 * (`pdfAssets`). The worker loads them itself, from the app's own origin.
 */
const wasmUrl = (): string => new URL(`${import.meta.env.BASE_URL}${PDFJS_WASM_DIR}/`, location.href).href;

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

/**
 * pdf.js, most of the viewer's weight, loaded with the first PDF drawn. It is imported here rather than the view
 * being a lazy component: a chunk that fails to load is then the view's own failure, said as one, and the pages
 * appear when they are drawn, not after React's Suspense reveal delay, which a timer holds.
 * The legacy build: the standard one needs Uint8Array.prototype.toHex and other built-ins Safari 16.4 lacks.
 */
function loadPdfJs(): Promise<PdfJs> {
  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

/**
 * A worker of the document's own, started from the bundled legacy worker. The worker has no window, so
 * `pdfWorker.ts` gives it the built-ins Safari 16.4 lacks before pdf.js loads. One per document: a worker
 * shared across documents is refused while the previous document is still being destroyed.
 *
 * Handed over only once it says it is ready: pdf.js trusts a port it is given to be listening already, and
 * a message sent while the module worker is still loading can be lost, leaving the document open forever.
 */
async function startWorker(pdfjs: PdfJs, signal: AbortSignal): Promise<PDFWorker> {
  const port = new Worker(new URL("../lib/pdfWorker.ts", import.meta.url), { type: "module" });
  try {
    await new Promise<void>((resolve, reject) => {
      const ready = (event: MessageEvent): void => {
        if ((event.data as { action?: unknown } | null)?.action !== "ready") return;
        port.removeEventListener("message", ready);
        resolve();
      };
      port.addEventListener("message", ready);
      port.addEventListener("error", () => reject(new Error("the PDF worker did not start")), { once: true });
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  } catch (error) {
    port.terminate();
    throw error;
  }
  return new pdfjs.PDFWorker({ port: port as never });
}

interface PageShape {
  /** height over width */
  readonly ratio: number;
}

type Load =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly pdfjs: PdfJs; readonly doc: PDFDocumentProxy; readonly pages: readonly PageShape[] }
  | { readonly state: "failed" };

/**
 * Every page of a PDF, drawn by pdf.js in one scrolling column, where the browser's own viewer fails in a
 * frame (FileViewer's `builtInPdf`). `src` is where the viewer reads the file: the server's /api/ address,
 * read through the transport, or a relay PC's resource address: its service worker's path, which the browser
 * reads, or a blob of the bytes the viewer read once, which its Download link saves too.
 */
export default function PdfView({ src, title }: { src: string; title: string }): ReactElement {
  const t = useT();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const pageNodes = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const abort = new AbortController();
    let task: ReturnType<PdfJs["getDocument"]> | null = null;
    let worker: PDFWorker | null = null;
    setLoad({ state: "loading" });
    void (async () => {
      try {
        const read = async (): Promise<Uint8Array> => {
          // a blob of a relay PC's file holds bytes already read, which the app's CSP lets no page fetch
          const held = relayResourceBlobAt(src);
          if (held) return new Uint8Array(await held.arrayBuffer());
          const response = await (src.startsWith("/api/") ? apiFetch(src, { signal: abort.signal }) : fetch(src, { signal: abort.signal }));
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return new Uint8Array(await response.arrayBuffer());
        };
        const [pdfjs, data] = await Promise.all([loadPdfJs(), read()]);
        if (abort.signal.aborted) return;
        worker = await startWorker(pdfjs, abort.signal);
        if (abort.signal.aborted) return;
        task = pdfjs.getDocument({ data, worker, wasmUrl: wasmUrl() });
        const doc = await task.promise;
        const pages: PageShape[] = [];
        for (let number = 1; number <= doc.numPages; number++) {
          const viewport = (await doc.getPage(number)).getViewport({ scale: 1 });
          pages.push({ ratio: viewport.height / viewport.width });
        }
        if (!abort.signal.aborted) setLoad({ state: "ready", pdfjs, doc, pages });
      } catch {
        if (!abort.signal.aborted) setLoad({ state: "failed" });
      }
    })();
    return () => {
      abort.abort();
      const ending = task;
      const owned = worker;
      void (ending ? ending.destroy() : Promise.resolve()).finally(() => owned?.destroy());
    };
  }, [src]);

  if (load.state === "loading") return <p className="file-viewer-note mt-[var(--space-3)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center">{t("Opening…")}</p>;
  if (load.state === "failed") return <p className="file-viewer-note mt-[var(--space-3)] mx-0 mb-0 text-text-dim text-sm pointer-coarse:text-dense-row text-center" role="alert">{t("The file could not be opened.")}</p>;
  const goTo = (page: number): void => pageNodes.current[page]?.scrollIntoView({ block: "start" });
  return <div className="file-viewer-pdf-pages flex flex-col gap-[var(--space-3)] w-full" role="document" aria-label={title}>
    {load.pages.map((shape, index) => <PdfPage key={index} pdfjs={load.pdfjs} doc={load.doc} number={index + 1} shape={shape}
      label={t("Page {page} of {pages}", { page: index + 1, pages: load.pages.length })}
      node={(node) => { pageNodes.current[index] = node; }} onGoTo={goTo} />)}
  </div>;
}

function PdfPage({ pdfjs, doc, number, shape, label, node, onGoTo }: {
  pdfjs: PdfJs;
  doc: PDFDocumentProxy;
  number: number;
  shape: PageShape;
  label: string;
  node: (node: HTMLDivElement | null) => void;
  onGoTo: (page: number) => void;
}): ReactElement {
  const box = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const text = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [near, setNear] = useState(false);
  const [links, setLinks] = useState<readonly PdfLink[]>([]);
  const t = useT();

  // Only pages near the screen hold a drawn canvas: a long PDF drawn whole would exhaust a phone's memory.
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const seen = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting ?? false), { rootMargin: "100% 0px" });
    const sized = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    seen.observe(element);
    sized.observe(element);
    return () => { seen.disconnect(); sized.disconnect(); };
  }, []);

  useEffect(() => {
    const target = canvas.current;
    const layer = text.current;
    if (!near || width === 0 || !target || !layer) return;
    let live = true;
    let page: PDFPageProxy | null = null;
    let render: ReturnType<PDFPageProxy["render"]> | null = null;
    let words: TextLayer | null = null;
    void (async () => {
      page = await doc.getPage(number);
      if (!live) return;
      const scale = width / page.getViewport({ scale: 1 }).width;
      const viewport = page.getViewport({ scale: scale * (globalThis.devicePixelRatio || 1) });
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      render = page.render({ canvas: target, viewport });
      // The page's words as transparent text over the canvas: what selection, copy and screen readers read.
      layer.style.setProperty("--total-scale-factor", String(scale));
      words = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layer, viewport: page.getViewport({ scale }) });
      const [, , found] = await Promise.all([render.promise, words.render(), pageLinks(doc, page)]).catch(() => [null, null, null]);
      if (live && found) setLinks(found);
    })();
    return () => {
      live = false;
      render?.cancel();
      words?.cancel();
      layer.replaceChildren();
      target.width = 0;
      target.height = 0;
      // the page's decoded images stay cached on its proxy until cleaned up; a cancelled render is let finish first
      void (render?.promise ?? Promise.resolve()).catch(() => {}).finally(() => page?.cleanup());
    };
  }, [pdfjs, doc, number, near, width]);

  return <div ref={(element) => { box.current = element; node(element); }} className="file-viewer-pdf-page relative flex-none w-full rounded-md overflow-hidden bg-[var(--pdf-page)]"
    style={{ aspectRatio: `1 / ${shape.ratio}` }} aria-label={label} role="group">
    <canvas ref={canvas} className="absolute inset-0 block w-full h-full" aria-hidden="true" />
    <div ref={text} className="textLayer" />
    {width > 0 && links.map((link, index) => {
      const style = { left: link.left * width, top: link.top * width, width: link.width * width, height: link.height * width };
      const target = link.target;
      const linkClass = "file-viewer-pdf-link absolute z-[1] p-0 border-0 bg-transparent cursor-pointer focus-visible:[outline:var(--ring)]";
      return "url" in target
        ? <ExternalLink key={index} kind="link" href={target.url} className={linkClass} style={style} aria-label={target.url} />
        : <button key={index} type="button" className={linkClass} style={style}
          aria-label={t("Go to page {page}", { page: target.page + 1 })} onClick={() => onGoTo(target.page)} />;
    })}
  </div>;
}
