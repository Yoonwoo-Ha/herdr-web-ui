import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, Copy, Download, Maximize2, Minus, Plus, Scan, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBack } from "../back.ts";
import { TOOL } from "../parts.tsx";
import { t as files } from "../box/words.ts";
import { download } from "../way.ts";
import { t } from "../words.ts";
import { COPIES, copyPicture } from "./copy-picture.ts";
import { more } from "./more-words.ts";

export const root = document.documentElement;
export const colour = (name: string): string => getComputedStyle(root).getPropertyValue(`--${name}`).trim();
const theme = (): string => `${root.dataset["theme"]} ${root.dataset["palette"]}`;
function onTheme(changed: () => void): () => void {
  const watch = new MutationObserver(changed);
  watch.observe(root, { attributeFilter: ["data-theme", "data-palette"] });
  return () => watch.disconnect();
}
/** Another word with every change of the colours. */
export const useTheme = (): string => useSyncExternalStore(onTheme, theme);

/** A drawing as the address of a picture. */
export const addressOf = (svg: Element): string => `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg).replace(/\p{Surrogate}/gu, "\ufffd"))}`;

/** The page's colours by the names an agent knows them by: `fill="var(--c1)"`. */
const COLOURS = new Map(Object.entries({ fg: "text", muted: "dim", border: "line", surface: "raised", accent: "accent", success: "done", warning: "notice", error: "blocked", c1: "s-function", c2: "s-keyword", c3: "s-string", c4: "s-number", c5: "s-type", c6: "s-variable" }));

/** The picture it is in the colours of `theme`, which it finds on the page; null where it is none. */
function drawn(code: string, _theme: unknown): { src: string; label: string | null } | null {
  // a picture sees none of the page's colours
  const text = colour("text"), all = new DOMParser().parseFromString(code.replace(/var\(\s*--([\w-]{1,64})\s*(?:,((?:[^()]|\([^()]*\)){0,200}))?\)/g, (_, name: string, other?: string) => COLOURS.has(name) ? colour(COLOURS.get(name)!) : other?.trim() || text), "text/html").body.children, svg = all[0];
  // two of them are no picture
  if (!svg || all.length > 1) return null;
  const [, , width, height] = svg.getAttribute("viewBox")?.trim().split(/[\s,]+/) ?? [];
  for (const [name, value] of Object.entries({ color: text, "font-family": "sans-serif", ...width && height && !svg.hasAttribute("width") && !svg.hasAttribute("height") && { width, height } })) if (!svg.hasAttribute(name)) svg.setAttribute(name, value);
  return { src: addressOf(svg), label: svg.querySelector("title")?.textContent || null };
}
/** An SVG that somebody drew in a reply; `children`, its code, where it is none. */
export function Figure({ code, children }: { code: string; children: ReactNode }) {
  const theme = useTheme(), figure = useMemo(() => drawn(code, theme), [code, theme]);
  return figure ? <Picture {...figure}>{children}</Picture> : <>{children}</>;
}

export interface Point { x: number; y: number }
/** Where the picture lies in the window: its corner, and how large one of its points is. */
interface View extends Point { scale: number }

/** A drawing in a reply, no wider than that; a press shows it over the whole window. `children`, its code, where the browser cannot read it. */
export function Picture({ src, label, children }: { src: string; label: string | null; children: ReactNode }) {
  const [at, setAt] = useState<Point | null>(null), [broken, setBroken] = useState(""), name = label ?? more.diagram;
  const press = ({ clientX, clientY, currentTarget }: MouseEvent): void => {
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    setAt({ x: (clientX - left) / width, y: (clientY - top) / height });
  };
  if (broken === src) return children;
  return (
    <div className="group relative">
      <img src={src} alt={name} draggable={false} className="mx-auto h-auto max-h-96! cursor-zoom-in" onClick={press} onError={() => setBroken(src)} />
      <button type="button" className={`${TOOL} absolute! top-0 right-0 bg-panel/80 text-dim`} aria-label={more.enlarge} title={more.enlarge} onClick={() => setAt({ x: .5, y: 0 })}><Maximize2 size={14} /></button>
      {at && <Viewer src={src} name={name} at={at} close={setAt} />}
    </div>
  );
}

const STEP = 1.5, EDGE = 16, PAN = 80, TWICE_MS = 400;

/**
 * Moved and made larger with two fingers or one, the mouse and its wheel, or the keys. It opens as a whole; with `at`, the
 * part of a drawing that was pressed, its words can be read there. `file`: where the PC has it, for whoever wants to keep it.
 */
export function Viewer({ src, name, at, file, nearby, lost, close }: { src: string; name: string; at?: Point; file?: string; /** Those that stand beside it, of which this is the `n`th. */ nearby?: { n: number; all: number; go: (by: number) => void }; /** The browser cannot draw it. */ lost?: () => void; close: (at: null) => void }) {
  const stage = useRef<HTMLDivElement>(null), image = useRef<HTMLImageElement>(null), fingers = useRef(new Map<number, Point>());
  const [view, setView] = useState<View | null>(null), [told, setTold] = useState<string | null>(null), moved = useRef(false), [opened] = useState(Date.now);
  const keep = (): void => { setTold(files.downloading); void download!(file!).then((end) => setTold(end && files.downloaded[end])); };
  const copy = (): void => { void copyPicture(image.current!).then((done) => setTold(done ? more.pictureCopied : more.pictureNotCopied)); };
  const go = (by: number): void => { setTold(null); nearby!.go(by); };
  const fitted = useCallback((): View => {
    const { clientWidth: width, clientHeight: height } = stage.current!, { naturalWidth: w, naturalHeight: h } = image.current!, scale = Math.min((width - 2 * EDGE) / w, (height - 2 * EDGE) / h, 2);
    return { scale, x: (width - w * scale) / 2, y: (height - h * scale) / 2 };
  }, []);
  // a phone's own back closes it, as if it were a screen
  useBack(() => close(null));
  /** One whose words could not be read as it fits opens at its own size, where it was pressed. */
  const begin = (): void => {
    const fit = fitted(), { clientWidth: width, clientHeight: height } = stage.current!, { naturalWidth: w, naturalHeight: h } = image.current!;
    const place = (room: number, size: number, part: number): number => size <= room ? (room - size) / 2 : Math.max(room - size - EDGE, Math.min(EDGE, room / 2 - size * part));
    setView(!at || fit.scale >= .7 ? fit : { scale: 1, x: place(width, w, at.x), y: place(height, h, at.y) });
  };
  const zoom = (by: number, { x, y }: Point): void => {
    const least = fitted().scale / 2;
    setView((view) => { if (!view) return view; const scale = Math.max(least, Math.min(8, view.scale * by)), real = scale / view.scale; return { scale, x: x - (x - view.x) * real, y: y - (y - view.y) * real }; });
  };
  const middle = (): Point => ({ x: stage.current!.clientWidth / 2, y: stage.current!.clientHeight / 2 }), move = (x: number, y: number): void => setView((view) => view && { ...view, x: view.x + x, y: view.y + y });
  const onPointerMove = ({ pointerId, clientX: x, clientY: y }: PointerEvent): void => {
    const all = fingers.current, before = all.get(pointerId), other = [...all].find(([id]) => id !== pointerId)?.[1];
    if (!before) return;
    // a finger that rests trembles
    if (!moved.current && !other && Math.hypot(x - before.x, y - before.y) < 5) return;
    moved.current = true;
    all.set(pointerId, { x, y });
    if (!other) return move(x - before.x, y - before.y);
    const apart = (one: Point): number => Math.max(1, Math.hypot(one.x - other.x, one.y - other.y));
    zoom(apart({ x, y }) / apart(before), { x: (before.x + other.x) / 2, y: (before.y + other.y) / 2 });
    move((x - before.x) / 2, (y - before.y) / 2);
  };
  const up = ({ pointerId }: PointerEvent): void => { fingers.current.delete(pointerId); };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // where all of it is seen there is nowhere to move it
    const turns = nearby && (!view || view.scale <= fitted().scale * 1.01);
    switch (event.key) {
      case "+": case "=": zoom(STEP, middle()); break;
      case "-": zoom(1 / STEP, middle()); break;
      case "0": setView(fitted()); break;
      case "ArrowLeft": if (turns) go(-1); else move(PAN, 0); break;
      case "ArrowRight": if (turns) go(1); else move(-PAN, 0); break;
      case "ArrowUp": move(0, PAN); break;
      case "ArrowDown": move(0, -PAN); break;
      default: return;
    }
    event.preventDefault();
  };
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(null); }}>
      <Dialog.Portal>
        <Dialog.Popup className="still fixed inset-0 z-30 bg-bg text-text outline-none" onKeyDown={onKeyDown}>
          <Dialog.Title className="sr-only">{name}</Dialog.Title>
          <div ref={stage} className="absolute inset-0 cursor-grab touch-none overflow-hidden select-none active:cursor-grabbing" onPointerMove={onPointerMove} onPointerUp={up} onPointerCancel={up}
            onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); if (!fingers.current.size) moved.current = false; fingers.current.set(event.pointerId, { x: event.clientX, y: event.clientY }); }}
            // the second press of two that opened it is not for what stands there now
            onClick={({ clientX: x, clientY: y }) => { if (Date.now() - opened < TWICE_MS) return; const { left, right, top, bottom } = image.current!.getBoundingClientRect(); if (view && !moved.current && (x < left || x > right || y < top || y > bottom)) close(null); }}
            onDoubleClick={({ clientX: x, clientY: y }) => { if (view && view.scale > fitted().scale * 1.01) setView(fitted()); else zoom(2, { x, y }); }}
            onWheel={({ clientX: x, clientY: y, deltaY }) => zoom(Math.exp(-Math.max(-100, Math.min(100, deltaY)) / 300), { x, y })}>
            <img ref={image} src={src} alt={name} draggable={false} onLoad={begin} onError={lost} className="absolute top-0 left-0 max-w-none" style={view ? { width: image.current!.naturalWidth * view.scale, transform: `translate(${view.x}px, ${view.y}px)` } : { visibility: "hidden" }} />
          </div>
          <div className="absolute top-[calc(.75rem+var(--top))] right-[calc(.75rem+env(safe-area-inset-right,0px))] flex items-center rounded-lg border border-hair-strong bg-pop p-1 shadow-menu">
            <button type="button" className={TOOL} aria-label={more.smaller} onClick={() => zoom(1 / STEP, middle())}><Minus size={16} /></button>
            <span className="min-w-12 text-center font-mono text-xs text-dim">{Math.round((view?.scale ?? 1) * 100)}%</span>
            <button type="button" className={TOOL} aria-label={more.larger} onClick={() => zoom(STEP, middle())}><Plus size={16} /></button>
            <button type="button" className={TOOL} aria-label={more.fit} title={more.fit} onClick={() => setView(fitted())}><Scan size={16} /></button>
            {COPIES && <button type="button" className={TOOL} aria-label={more.copyPicture} title={more.copyPicture} onClick={copy}><Copy size={16} /></button>}
            {file && (download ? <button type="button" className={TOOL} aria-label={files.download} title={files.download} onClick={keep}><Download size={16} /></button> : <a className={TOOL} aria-label={files.download} title={files.download} href={file} download={/\.\w+$/.test(name) ? name.replace(/^.*?: /, "") : ""}><Download size={16} /></a>)}
            <Dialog.Close className={TOOL} aria-label={t.close}><X size={16} /></Dialog.Close>
          </div>
          <div className="pointer-events-none absolute inset-x-0 bottom-[calc(.75rem+env(safe-area-inset-bottom,0px))] flex flex-col items-center gap-2">
            <p role="status" className="max-w-[90%] rounded-lg border border-hair-strong bg-pop px-3 py-1.5 text-center text-sm shadow-menu empty:hidden">{told}</p>
            {nearby && <div className="pointer-events-auto flex items-center rounded-lg border border-hair-strong bg-pop p-1 shadow-menu">
              <button type="button" className={TOOL} aria-label={more.previousPicture} title={more.previousPicture} onClick={() => go(-1)}><ChevronLeft size={16} /></button>
              <span role="status" className="min-w-12 text-center font-mono text-xs text-dim">{nearby.n} / {nearby.all}</span>
              <button type="button" className={TOOL} aria-label={more.nextPicture} title={more.nextPicture} onClick={() => go(1)}><ChevronRight size={16} /></button>
            </div>}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
