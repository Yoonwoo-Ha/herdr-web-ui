import { use } from "../used.ts";
import "./pdf-old.ts";
import { getDocument, GlobalWorkerOptions, type PDFDocumentLoadingTask, type PDFDocumentProxy, type PDFPageProxy, PDFWorker, TextLayer, version } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextContent } from "pdfjs-dist/types/src/display/api";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { NotLoaded } from "../awaited.tsx";
import { pageIsThere } from "../page.ts";
import { fetch } from "../way.ts";
import { Note } from "./frame.tsx";
import type { Opened } from "./read.ts";
import { t } from "./words.ts";
import "./pdf.css";

/** What pdf.js fetches by its own names (vite.config.ts): what draws scanned pages, and the letters of Korean, Chinese and Japanese fonts that a document names and does not bring. */
const carried = new URL(`${import.meta.env.BASE_URL}assets/pdfjs-${version}/`, location.href).href;
/** An iPhone draws nothing on a larger canvas, and most browsers nothing on a longer one. A picture in the document that has more points is made smaller before it is drawn. */
const MOST_PIXELS = 2 ** 24, LONGEST = 32_000;
// Anybody may have written the document. A few bytes can ask for more than a phone, or any browser, has: that is not shown
/** A larger file is not taken into memory, and a larger picture is left out of its page, which says so: a sheet of A3 that was scanned at 600 dpi just fits. */
const MOST_BYTES = 100 * 2 ** 20, MOST_POINTS = 72_000_000;
const MOST_PAGES = 2_000, /** A page that is so many times as high as it is wide. */ TALLEST = 200, /** Of one page. */ MOST_LINKS = 500, MOST_WORDS = 12_000, /** Words that come into the page. */ AT_ONCE = 400;

/** Nothing is wrong with the file: it may be there with the next try. */
class Away extends Error {}
/** A part of these screens did not come, as after an update of the PC. */
class Lost extends Error {}

/** `shapes`: the height of each page by its width, of those that are shown. `end`: its workers end, whatever they do, and its fonts leave the page. */
interface Document { doc: PDFDocumentProxy; shapes: readonly number[]; /** The page that is drawn now, or was last: two at once would take the memory of two, and no less time. */ drawn: Promise<unknown>; /** A picture was left out of that page. */ short: boolean; end: () => void }

/** A worker, and when it listens: what it is sent before that is lost. */
function begin(worker: Worker): [Worker, Promise<void>] {
  return [worker, new Promise((ready, fail) => {
    worker.addEventListener("message", ({ data }) => { if ((data as { action?: string } | null)?.action === "ready") ready(); });
    worker.addEventListener("error", () => fail(new Lost()));
  })];
}

/** The bytes of the file, of which a proxy may not tell how many there are. */
async function bytesOf(answer: Response): Promise<Uint8Array> {
  const told = answer.headers.get("content-length");
  if (Number(told) > MOST_BYTES) { void answer.body?.cancel(); throw new Error("too large"); }
  if (told !== null || !answer.body) return new Uint8Array(await answer.arrayBuffer());
  const reader = answer.body.getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MOST_BYTES) { void reader.cancel(); throw new Error("too large"); }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

/** One worker reads a document and another one draws it, both its own: a page that takes long, or never ends, holds up nothing else here. */
async function open(url: string, signal: AbortSignal): Promise<Document> {
  const [reads, listens] = begin(new Worker(new URL("./pdf-reads.ts", import.meta.url), { type: "module" }));
  // Safari before 16.4 can draw in the page alone
  const [draws, drawing] = typeof OffscreenCanvas === "undefined" ? [undefined, undefined] : begin(new Worker(new URL("./pdf-draws.ts", import.meta.url), { type: "module" }));
  let task: PDFDocumentLoadingTask | undefined;
  const end = (): void => {
    // pdf.js waits for the word of a worker that may never have done
    void Promise.race([task?.destroy().catch(() => {}), new Promise((done) => setTimeout(done, 1_000))]).then(() => { reads.terminate(); draws?.terminate(); });
    const forget = (): void => { if (task) for (const font of [...document.fonts]) if (font.family.includes(`g_${task.docId}_`)) document.fonts.delete(font); };
    forget();
    // one may be on its way
    setTimeout(forget, 1_000);
  };
  signal.addEventListener("abort", end);
  try {
    const got = fetch(url, { signal }).then((answer) => {
      if (!answer.ok) throw answer.status >= 500 ? new Away() : new Error(String(answer.status));
      return bytesOf(answer);
    }, () => { throw new Away(); });
    const [data] = await Promise.all([got.catch((error: unknown) => { throw error instanceof TypeError ? new Away() : error; }), listens, drawing]);
    if (signal.aborted) throw new Away();
    GlobalWorkerOptions.rendererPorts = draws ? [draws] : [];
    task = getDocument({ data, worker: new PDFWorker({ port: reads as never }), wasmUrl: carried, cMapUrl: carried, maxImageSize: MOST_POINTS, canvasMaxAreaInBytes: 4 * MOST_PIXELS });
    GlobalWorkerOptions.rendererPorts = [];
    // it may also end when it was there already, as for want of memory
    const doc = await Promise.race([task.promise, new Promise<never>((_, fail) => reads.addEventListener("error", () => fail(new Lost())))]), shapes: number[] = [];
    if (!(doc.numPages > 0)) throw new Error("no pages");
    for (let n = 1; n <= Math.min(doc.numPages, MOST_PAGES) && !signal.aborted; n++) {
      // a damaged page is empty, and those around it are shown
      const page = await doc.getPage(n).catch(() => null);
      shapes.push(page && shapeOf(page) || (shapes.at(-1) ?? Math.SQRT2));
    }
    const now: Document = { doc, shapes, drawn: Promise.resolve(), short: false, end };
    reads.addEventListener("message", ({ data }) => { if ((data as { leftOut?: true } | null)?.leftOut) now.short = true; });
    return now;
  } catch (error) { end(); throw error; } finally { signal.removeEventListener("abort", end); }
}

/** 0: nobody can draw it. */
function shapeOf(page: PDFPageProxy): number {
  const { width, height } = page.getViewport({ scale: 1 }), shape = height / width;
  return shape <= TALLEST ? shape : 0;
}

/** The pages of the PDF at `url`, one below the other; `read` is another one each time the PC was asked for it. `otherwise` stands below the word that it, or not all of it, cannot be shown. */
export function Pdf({ url, read, name, otherwise }: { url: string; read: Opened; name: string; otherwise: ReactNode }) {
  const [opened, setOpened] = useState<Document | null>(null), [failed, setFailed] = useState<"away" | "lost" | "bad" | null>(null), [tries, setTries] = useState(0), pages = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState<ReadonlySet<number>>(new Set()), [width, setWidth] = useState(0), asked = useRef(false), latest = useRef(read);
  latest.current = read;
  // one that was written anew takes the place of the old one when it is here, and whoever reads stays where they are
  useEffect(() => {
    const over = new AbortController(), { signal } = over, before = latest.current;
    open(url, signal).then((now) => { if (signal.aborted) now.end(); else { asked.current = false; setOpened(now); setFailed(null); } }, async (error: unknown) => {
      if (signal.aborted) return;
      // after an update only the new page has the part, and whoever pressed is led to it
      if (error instanceof Lost && asked.current && await pageIsThere()) { if (!signal.aborted) location.reload(); return; }
      if (signal.aborted) return;
      asked.current = false;
      // the PC was asked for the file meanwhile, so it is there again
      if (error instanceof Away && latest.current !== before) return setTries(tries + 1);
      setFailed(error instanceof Away ? "away" : error instanceof Lost ? "lost" : "bad");
    });
    return () => over.abort();
  }, [url, tries]);
  useEffect(() => opened?.end, [opened]);
  useEffect(() => { if (failed === "away") setTries(tries + 1); }, [read]);
  // only what is near what is in sight is drawn: the pictures of a long document would take all the memory of a phone
  useEffect(() => {
    const all = pages.current;
    if (!all) return;
    const seen = new IntersectionObserver((changed) => setNear((near) => {
      const now = new Set(near);
      for (const { target, isIntersecting } of changed) { const n = Number((target as HTMLElement).dataset["n"]); if (isIntersecting) now.add(n); else now.delete(n); }
      return now;
    }), { root: all, rootMargin: "100% 0px" }), sized = new ResizeObserver(() => setWidth(all.firstElementChild!.clientWidth));
    for (const page of all.querySelectorAll(":scope > [data-n]")) seen.observe(page);
    sized.observe(all.firstElementChild!);
    return () => { seen.disconnect(); sized.disconnect(); };
  }, [opened]);
  if (!opened) return failed === "lost" ? <div className="m-auto"><NotLoaded again={() => { asked.current = true; setTries(tries + 1); }} /></div> : <Note>{!failed ? t.opening : failed === "away" ? t.noFile.connection : <>{t.notShown}<br />{otherwise}</>}</Note>;
  const { doc, shapes } = opened;
  const lead = (n: number): void => { const page = pages.current!.children[n] as HTMLElement; page.focus({ preventScroll: true }); page.scrollIntoView(); };
  return <div ref={pages} role="document" aria-label={name} tabIndex={0} className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain bg-code p-2 pb-safe outline-none">
    {/* the height of a page is known before anything measures it: no `aspect-ratio`, which Safari 14 lacks */}
    {shapes.map((shape, n) => <div key={n} data-n={n} role="group" aria-label={t.pageOf(n + 1, doc.numPages)} tabIndex={-1} className="relative w-full flex-none select-none overflow-hidden bg-[#fff] outline-none" style={{ paddingTop: `${100 * shape}%` }}>
      {near.has(n) && width > 0 && <Sheet of={opened} n={n + 1} width={width} onPage={lead} otherwise={otherwise} />}
    </div>)}
    {doc.numPages > shapes.length && <Note>{t.firstPages(shapes.length)}<br />{otherwise}</Note>}
  </div>;
}

/** What is on a page: its picture, the words over it, and its links. */
function Sheet({ of, n, width, onPage, otherwise }: { of: Document; n: number; width: number; onPage: (n: number) => void; otherwise: ReactNode }) {
  const [lack, setLack] = useState<string | null>(null), paper = useRef<HTMLCanvasElement>(null), words = useRef<HTMLDivElement>(null), [links, setLinks] = useState<readonly Link[]>([]);
  useEffect(() => {
    const canvas = paper.current!, layer = words.current!, over = new AbortController(), { signal } = over, { doc } = of;
    void doc.getPage(n).then((page) => {
      const shape = shapeOf(page), scale = width / page.getViewport({ scale: 1 }).width;
      if (signal.aborted) return;
      if (!shape) throw new Error("nobody can draw it");
      const draw = async (again = true): Promise<void> => {
        if (signal.aborted) return;
        of.short = false;
        const dense = Math.min(devicePixelRatio, Math.sqrt(MOST_PIXELS / shape) / width, LONGEST / shape / width), viewport = page.getViewport({ scale: scale * dense });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const picture = page.render({ canvas, viewport });
        signal.addEventListener("abort", () => picture.cancel());
        const failed = await picture.promise.then(() => false, () => true);
        // without the worker that draws, pdf.js draws here
        if (failed && again && !signal.aborted) return draw(false);
        if (!signal.aborted) setLack(failed ? t.pageNotShown : of.short ? t.pictureLeftOut : null);
        // what a picture is made of, such as the scan of a page, can be a hundred times as large
        page.cleanup();
      };
      const mine = of.drawn = of.drawn.then(() => draw()).catch(() => {});
      // and one that stands on several pages is kept for the next of them, until nobody has turned to one for a moment
      void mine.then(() => new Promise((done) => setTimeout(done, 5_000))).then(() => { if (of.drawn === mine) of.drawn = doc.cleanup().catch(() => {}); });
      // each by itself: a page whose words cannot be read is still seen
      const loose = document.createElement("div"), text = new TextLayer({ textContentSource: wordsOf(page), container: loose, viewport: page.getViewport({ scale }) });
      loose.className = "pdf-words";
      loose.style.setProperty("--total-scale-factor", String(scale * page.userUnit));
      signal.addEventListener("abort", () => text.cancel());
      // pdf.js measures each word after the one before it is laid, for which Safari would lay out the page each time. They come into it in parts, as all of a full page at once would hold it up
      void text.render().catch(() => {}).then(async () => {
        const all = [...loose.children];
        for (let at = 0; at < all.length && !signal.aborted; at += AT_ONCE) {
          const part = loose.cloneNode() as HTMLElement;
          part.append(...all.slice(at, at + AT_ONCE));
          layer.append(part);
          await new Promise((done) => setTimeout(done));
        }
      });
      linksOf(of, page, signal).then((found) => { if (!signal.aborted) setLinks(found); }, () => {});
    }).catch(() => { if (!signal.aborted) setLack(t.pageNotShown); });
    return () => {
      over.abort();
      layer.replaceChildren();
      canvas.width = canvas.height = 0;
    };
  }, [of, n, width]);
  const look = "absolute rounded-sm outline-accent focus-visible:outline-2";
  return <>
    <canvas ref={paper} width={0} height={0} aria-hidden className="absolute inset-0 size-full" />
    <div ref={words} />
    {lack && <div className="absolute inset-x-0 top-0 bg-raised p-3 text-center text-sm text-text">{lack}<br />{otherwise}</div>}
    {links.map(({ to, ...style }, i) => typeof to === "string" ? <a key={i} {...use("file_pdf_link")} href={to} target="_blank" rel="noreferrer" aria-label={to} title={to} className={look} style={style} /> : <button key={i} type="button" {...use("file_pdf_link")} aria-label={t.goToPage(to + 1)} className={look} style={style} onClick={() => onPage(to)} />)}
  </>;
}

/** The words of a page, in pieces as they are read, so that a page full of them holds up nobody. */
function wordsOf(page: PDFPageProxy): ReadableStream<TextContent> {
  const pieces = (page.streamTextContent() as ReadableStream<TextContent>).getReader();
  let left = MOST_WORDS;
  return new ReadableStream({
    async pull(to) {
      const { done, value } = await pieces.read();
      if (value) to.enqueue({ ...value, items: value.items.slice(0, left) });
      left -= value?.items.length ?? 0;
      if (done || left <= 0) { to.close(); void pieces.cancel().catch(() => {}); }
    },
    cancel: (why) => pieces.cancel(why),
  });
}

/** Where a page leads to: an address, or another page, the first one 0. Its place is told in parts of the page. */
interface Link { to: string | number; left: string; top: string; width: string; height: string }
async function linksOf({ doc, shapes }: Document, page: PDFPageProxy, signal: AbortSignal): Promise<Link[]> {
  const view = page.getViewport({ scale: 1 }), links: Link[] = [], part = (length: number, of: number): string => `${100 * length / of}%`;
  const all = (await page.getAnnotations() as { subtype?: string; rect?: number[]; url?: string; dest?: unknown }[]).filter(({ subtype, rect }) => subtype === "Link" && rect);
  for (const { rect, url, dest } of all.slice(0, MOST_LINKS)) {
    if (signal.aborted) break;
    const [at] = (typeof dest === "string" ? await doc.getDestination(dest) : dest as unknown[] | null | undefined) ?? [];
    const to = url && /^(?:https?|mailto):/i.test(url) ? url : typeof at === "number" ? at : at ? await doc.getPageIndex(at as never).catch(() => null) : null;
    if (to === null || typeof to === "number" && !(to in shapes)) continue;
    const [x1, y1] = view.convertToViewportPoint(rect![0]!, rect![1]!) as [number, number], [x2, y2] = view.convertToViewportPoint(rect![2]!, rect![3]!) as [number, number];
    links.push({ to, left: part(Math.min(x1, x2), view.width), top: part(Math.min(y1, y2), view.height), width: part(Math.abs(x2 - x1), view.width), height: part(Math.abs(y2 - y1), view.height) });
  }
  return links;
}
