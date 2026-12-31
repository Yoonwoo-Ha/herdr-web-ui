import { Dialog } from "@base-ui/react/dialog";
import { ChevronLeft, ChevronRight, Copy, Download, Maximize2, X } from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useBack } from "../back.ts";
import type { Point } from "../fingers.ts";
import { TOOL } from "../parts.tsx";
import { slides } from "../slides.ts";
import { downloadTold } from "../box/downloads.ts";
import { t as files } from "../box/words.ts";
import { shows, use, useWhose } from "../used.ts";
import { download } from "../way.ts";
import { t } from "../words.ts";
import { COPIES, copyPictureTold } from "./copy-picture.ts";
import { more } from "./more-words.ts";
import { Stage, type Staged, StageTools, useStage } from "./stage.tsx";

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

/** A drawing in a reply, no wider than that; a press shows it over the whole window. `children`, its code, where the browser cannot read it. */
export function Picture({ src, label, children }: { src: string; label: string | null; children: ReactNode }) {
  const [at, setAt] = useState<Point | null>(null), [broken, setBroken] = useState(""), name = label ?? more.diagram;
  const press = ({ clientX, clientY, currentTarget }: MouseEvent): void => {
    const { left, top, width, height } = currentTarget.getBoundingClientRect();
    setAt({ x: (clientX - left) / width, y: (clientY - top) / height });
  };
  if (broken === src) return children;
  return (
    <div {...shows("diagram")} className="group relative">
      <img {...use("picture_open")} src={src} alt={name} draggable={false} className="mx-auto h-auto max-h-96! cursor-zoom-in" onClick={press} onError={() => setBroken(src)} />
      <button type="button" {...use("picture_open")} className={`${TOOL} absolute! top-0 right-0 bg-panel/80 text-dim`} aria-label={more.enlarge} title={more.enlarge} onClick={() => setAt({ x: .5, y: 0 })}><Maximize2 size={14} /></button>
      {at && <Viewer src={src} name={name} at={at} close={setAt} />}
    </div>
  );
}

const PAN = 80;

/** One of several pictures: `key` tells it from the others. */
export interface Beside { key: string | number; src: string; name: string }
/** Those that stand beside a picture, of which it is the `n`th; `beside` is the one so many places on, once it is known. */
export interface Nearby { n: number; all: number; go: (by: number) => void; beside: (by: number) => Beside | undefined }

/** One of them on its stage. `tell` hears how that stands while it is the one in sight. */
function Slide({ src, name, at, by, tell, lost, beside }: Omit<Beside, "key"> & { at: Point | undefined; by: number; tell: (staged: Staged) => void; lost: (() => void) | undefined; beside: () => void }) {
  const staged = useStage({ at });
  useLayoutEffect(() => { if (by === 0) tell(staged); }, [by, staged.view, src]);
  return <div data-slide={by} inert={by !== 0} className={`absolute inset-0 ${by === 0 ? "" : "not-in-data-moves:invisible"}`}><Stage of={staged} src={src} name={name} look="absolute inset-0" lost={lost} beside={beside} /></div>;
}

/**
 * Moved and made larger with two fingers or one, the mouse and its wheel, or the keys. It opens as a whole; with `at`, the
 * part of a drawing that was pressed, its words can be read there. `file`: where the PC has it, for whoever wants to keep it.
 */
export function Viewer({ id = "", src, name, at, file, nearby, lost, close }: { /** Tells it from those beside it, also once none is left of them. */ id?: string | number; src: string; name: string; at?: Point; file?: string; /** Those that stand beside it, of which this is the `n`th. */ nearby?: Nearby; /** The browser cannot draw it, or the one so many places on. */ lost?: (by: number) => void; close: (at: null) => void }) {
  const [staged, setStaged] = useState<Staged | null>(null);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null), turn = useRef(nearby), whose = useWhose();
  turn.current = nearby;
  const row = useRef<ReturnType<typeof slides>>(null), [moves, setMoves] = useState(false);
  // two fingers to the side lead to the next one, as long as this one is not to be moved by them
  useEffect(() => {
    if (!popup) return;
    const at = (): number => (turn.current?.n ?? 1) - 1;
    row.current = slides(popup, { uses: "picture_step", all: () => turn.current?.all ?? 1, at, go: (to) => turn.current?.go(to - at()), may: () => true, part: (to) => popup.querySelector(`[data-slide="${to - at()}"]`), moves: setMoves });
    return () => { row.current!.stop(); row.current = null; };
  }, [popup]);
  useLayoutEffect(() => row.current?.follow(), [nearby?.n, nearby?.all, moves]);
  // the first one has nothing before it on the way, though its button leads to the last one
  const own = { key: id, src, name }, shown = [-1, 0, 1].flatMap((by): (Beside & { by: number })[] => { const one = by === 0 ? own : nearby && nearby.n + by >= 1 && nearby.n + by <= nearby.all ? nearby.beside(by) : undefined; return one ? [{ ...one, by }] : []; });
  // a phone's own back closes it, as if it were a screen
  useBack(() => close(null));
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey || !staged) return;
    const { larger, smaller, fit, move, isWhole } = staged;
    // where all of it is seen there is nowhere to move it
    const turns = nearby && isWhole();
    switch (event.key) {
      case "+": case "=": larger(); break;
      case "-": smaller(); break;
      case "0": fit(); break;
      case "ArrowLeft": if (turns) nearby.go(-1); else move(PAN, 0); break;
      case "ArrowRight": if (turns) nearby.go(1); else move(-PAN, 0); break;
      case "ArrowUp": move(0, PAN); break;
      case "ArrowDown": move(0, -PAN); break;
      default: return;
    }
    event.preventDefault();
  };
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close(null); }}>
      <Dialog.Portal {...whose}>
        <Dialog.Popup ref={setPopup} data-moves={moves ? "" : undefined} className="still fixed inset-0 z-30 overflow-hidden bg-bg text-text outline-none" onKeyDown={onKeyDown}>
          <Dialog.Title className="sr-only">{name}</Dialog.Title>
          {shown.map(({ key, by, ...one }) => <Slide key={key} {...one} by={by} at={at} tell={setStaged} lost={lost && (() => lost(by))} beside={() => close(null)} />)}
          {staged && <StageTools of={staged} look="absolute top-[calc(.75rem+var(--top))] right-[calc(.75rem+env(safe-area-inset-right,0px))]">
            {COPIES && <button type="button" {...use("picture_copy")} className={TOOL} aria-label={more.copyPicture} title={more.copyPicture} onClick={() => void copyPictureTold(staged.image.current!)}><Copy size={16} /></button>}
            {file && (download ? <button type="button" {...use("picture_download")} className={TOOL} aria-label={files.download} title={files.download} onClick={() => void downloadTold(file)}><Download size={16} /></button> : <a {...use("picture_download")} className={TOOL} aria-label={files.download} title={files.download} href={file} download={/\.\w+$/.test(name) ? name.replace(/^.*?: /, "") : ""}><Download size={16} /></a>)}
            <Dialog.Close className={TOOL} aria-label={t.close}><X size={16} /></Dialog.Close>
          </StageTools>}
          {nearby && <div className="pointer-events-none absolute inset-x-0 bottom-[calc(.75rem+env(safe-area-inset-bottom,0px))] flex justify-center">
            <div className="pointer-events-auto flex items-center rounded-lg border border-hair-strong bg-pop p-1 shadow-menu">
              <button type="button" {...use("picture_step")} className={TOOL} aria-label={more.previousPicture} title={more.previousPicture} onClick={() => nearby.go(-1)}><ChevronLeft size={16} /></button>
              <span role="status" className="min-w-12 text-center font-mono text-xs text-dim">{nearby.n} / {nearby.all}</span>
              <button type="button" {...use("picture_step")} className={TOOL} aria-label={more.nextPicture} title={more.nextPicture} onClick={() => nearby.go(1)}><ChevronRight size={16} /></button>
            </div>
          </div>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
