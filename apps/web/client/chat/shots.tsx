import { type CSSProperties, type ReactNode, type RefObject, useContext, useEffect, useRef, useState } from "react";
import type { Attached } from "../outbox.ts";
import { isHeic, photo } from "../photo.ts";
import { use } from "../used.ts";
import { address, download } from "../way.ts";
import { BoxAddress } from "./linked.tsx";
import { Live } from "./markdown.tsx";
import { more } from "./more-words.ts";
import { type Nearby, Viewer } from "./picture.tsx";
import { t } from "./words.ts";

const isHere = (url: string): boolean => /^(?:data|blob):/.test(url);
/** Whether it is on the screen or soon will be, once and for all: a way of the app's own brings all of a picture, however far from here it stands. */
function useNear(place: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(!address);
  useEffect(() => {
    if (near || !place.current) return;
    const watch = new IntersectionObserver((seen) => { if (seen.some(({ isIntersecting }) => isIntersecting)) setNear(true); }, { root: place.current.closest(".scroller"), rootMargin: "800px" });
    watch.observe(place.current);
    return () => watch.disconnect();
  }, [near, place]);
  return near;
}
/** Where the browser finds the picture at `url`; undefined until that is known, and null where it did not come. One that did not come is asked for again with the next connection. */
function useSource(url: string, live: boolean, near: boolean): string | null | undefined {
  const [made, setMade] = useState<{ url: string; src: string | null } | null>(null), failed = useRef(false), connected = useRef(live);
  const [again, setAgain] = useState(0);
  useEffect(() => { connected.current = live; if (live && failed.current) setAgain((n) => n + 1); }, [live]);
  useEffect(() => {
    if (!address || isHere(url) || !near) return;
    const over = new AbortController(), began = connected.current, show = (src: string | null): void => {
      if (over.signal.aborted) return;
      failed.current = src === null;
      setMade({ url, src });
      // the connection came while it was still being asked for without one
      if (src === null && !began && connected.current) setAgain((n) => n + 1);
    };
    address(url, over.signal).then(show, () => show(null));
    return () => { over.abort(); failed.current = false; setMade(null); };
  }, [url, again, near]);
  return address && !isHere(url) ? made?.url === url ? made.src : undefined : url;
}

interface Shown { src: string; url: string; label: string }
/** The pictures that stand together, of which one is seen large and leads to the next. */
interface Together { isOpen: boolean; open: () => void; /** What is drawn of it by now, or null. */ tell: (shown: Shown | null) => void }

const Large = ({ id = 0, of: { src, url, label }, nearby, lost, close }: { id?: number; of: Shown; nearby?: Nearby; lost?: (by: number) => void; close: () => void }) =>
  <Viewer id={id} src={src} name={label || more.picture} {...!(download ? isHere(url) : url.startsWith("blob:")) && { file: url }} {...nearby && { nearby }} {...lost && { lost }} close={close} />;

type Size = readonly [width: number, height: number];
/** How large the pictures in answers were that have been here, by their addresses. One that stands in its own address is here at once, and too long to be kept. */
const sizes = new Map<string, Size>();
/** The room of such a one, as `.says img` limits it, or as high as a file wants it (`--h`, box/html.tsx): the words under it stay where they are until it is there again. One that has only a shape is as large as the browser takes it for. */
const roomOf = ([width, height]: Size): CSSProperties | undefined => width && height ? { width: `calc(min(var(--h, ${height}px), 60vh) * ${width / height})`, height: "auto", aspectRatio: `${width} / ${height}` } : undefined;
/** What has that room until then: in a table only a picture gives way as a picture does. */
const NOTHING = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'/>";

/** One picture; a press shows it over the whole window. `children` stand there where it did not come or the browser cannot draw it, and `sign` upon it. `early` is the same one on this device, drawn until the PC's is here. `whole`: it is as large as it is, and not cut to a size of the chat's. */
export function Shot({ url, label, look, room = "", sign, early, among, whole = false, children }: { url: string; label: string; look: string; room?: string; sign?: ReactNode; early?: string | undefined; among?: Together; whole?: boolean; children?: ReactNode }) {
  const [alone, setAlone] = useState(false), large = among?.isOpen ?? alone, [broken, setBroken] = useState(""), [drawn, setDrawn] = useState<{ url: string; size: Size }>(), live = useContext(Live), place = useRef<HTMLButtonElement>(null), there = useSource(url, live, useNear(place));
  const [first] = useState(early), [isOver, setOver] = useState(false), here = isOver ? undefined : first, src = here ?? there;
  // not under somebody who looks at it large
  useEffect(() => {
    if (!here || !there || large) return;
    const image = new Image();
    image.onload = () => setOver(true);
    image.src = there;
    return () => { image.onload = null; };
  }, [here, there, large]);
  useEffect(() => {
    if (!here) return;
    held.add(here);
    return () => { held.delete(here); drop(here); };
  }, [here]);
  useEffect(() => { if (live) setBroken(""); }, [live]);
  const isThere = src && broken !== url;
  useEffect(() => { among?.tell(isThere ? { src, url, label } : null); });
  if (broken === url || src === null) return <>{children}</>;
  // the file may be another one by now, which stands further down: this one is as large as it came
  const size = drawn?.url === url ? drawn.size : sizes.get(url), style = whole && size ? roomOf(size) : undefined;
  return <>
    <button ref={place} type="button" {...use("picture_open")} aria-label={label || more.picture} aria-busy={!src} className={`${room} relative max-w-full min-w-11 cursor-zoom-in overflow-hidden rounded-md border border-hair-strong bg-raised align-top hover:border-line-strong`}
      onClick={() => { if (among) among.open(); else setAlone(true); }}>
      {(src || style) && <img loading={first ? "eager" : "lazy"} decoding={first ? "sync" : "auto"} src={src ?? NOTHING} alt="" draggable={false} className={look} style={style} onError={() => { if (here) setOver(true); else setBroken(url); }}
        onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => { if (!whole || !src) return; const size = [naturalWidth, naturalHeight] as const; if (!isHere(url)) sizes.set(url, size); setDrawn({ url, size }); }} />}{sign}
    </button>
    {alone && src && <Large of={{ src, url, label }} close={() => setAlone(false)} />}
  </>;
}

const NAME = "min-w-0 truncate rounded-sm bg-raised px-2 py-px text-xs text-dim";
/** The pictures of a message, or those a tool answered with. Those somebody sent, by their `names`, are of one size where they are several, so their room is there before anybody knows how wide they are, and have their `numbers`. `paths`: where they lie on the PC. */
export function Shots({ urls, names, paths, numbers = [], opens }: { urls: readonly string[]; names?: readonly string[]; paths?: readonly string[]; /** Those that the words have for them. */ numbers?: readonly (number | undefined)[]; /** Takes what shows the one with that number. */ opens?: RefObject<(n: number) => void> }) {
  const several = urls.length > 1, address = useContext(BoxAddress), room = several ? "size-36" : "";
  const [drawn, setDrawn] = useState<ReadonlyMap<number, Shown>>(new Map()), [bad, setBad] = useState<readonly string[]>([]), [open, setOpen] = useState<number | null>(null), shown = open === null ? undefined : drawn.get(open);
  useEffect(() => { if (opens) opens.current = (n) => setOpen(numbers.indexOf(n)); });
  // those that did not come are passed over
  const there = [...drawn.keys()].filter((i) => i < urls.length && !bad.includes(drawn.get(i)!.src)).sort((a, b) => a - b), at = there.indexOf(open ?? -1);
  const tell = (i: number, now: Shown | null): void => setDrawn((all) => {
    const before = all.get(i);
    if (before?.src === now?.src && before?.url === now?.url && before?.label === now?.label) return all;
    const next = new Map(all);
    if (now) next.set(i, now); else next.delete(i);
    return next;
  });
  /** The browser cannot draw the one that is seen large: the next one that it can takes its place. */
  const lost = (by: number): void => { const one = by === 0 ? shown : drawn.get(there[at + by]!); if (one) setBad((all) => [...all, one.src]); if (by === 0) setOpen(there.find((i) => i > open!) ?? there.findLast((i) => i < open!) ?? null); };
  return <>{urls.map((url, i) => {
    const n = numbers[i], label = !names ? more.pictureOf(i + 1, urls.length) : n !== undefined ? `${t.image(n)}: ${names[i]!}` : names[i]!, file = paths && address(paths[i]!, true);
    return <Shot key={i} url={url} label={label} room={room} among={{ isOpen: open === i, open: () => setOpen(i), tell: (now) => tell(i, now) }} early={paths && [...lately].findLast(([, { path }]) => path === paths[i])?.[0]} look={several ? `size-full object-cover ${names ? "" : "object-top"}` : "h-35.5 w-auto min-w-11 max-w-full object-cover object-top"}
      sign={n !== undefined && <b className="absolute bottom-1 left-1 rounded-sm bg-raised px-1.5 text-xs font-medium text-strong">{t.image(n)}</b>}>
      <span className={`flex max-w-full items-end self-end ${room}`}>{file ? <a {...use("picture_open")} className={`${NAME} hover:text-strong hover:underline touch:py-3`} href={file} title={paths![i]}>{label}</a> : <span className={NAME}>{label}</span>}</span>
    </Shot>;
  })}{shown && <Large id={open!} of={shown} lost={lost} {...there.length > 1 && { nearby: { n: at + 1, all: there.length, go: (by: number) => setOpen(there[(at + by + there.length) % there.length]!), beside: (by: number) => { const i = there[at + by], one = i === undefined ? undefined : drawn.get(i); return one && { key: i!, src: one.src, name: one.label }; } } }} close={() => setOpen(null)} />}</>;
}

/** The pictures that went from here a moment ago, by their addresses on this device, and which of those a row of the record draws. */
const lately = new Map<string, Attached>(), held = new Set<string>(), LATELY_MS = 30_000;
const drop = (url: string): void => { URL.revokeObjectURL(url); lately.delete(url); };
/** The pictures of a message that is on its way. */
export function Leaving({ files, opens }: { files: readonly Attached[]; opens: RefObject<(n: number) => void> }) {
  const [urls, setUrls] = useState<readonly string[]>([]);
  useEffect(() => {
    const made = files.map((one) => { const url = URL.createObjectURL(one.file); lately.set(url, one); return url; });
    setUrls(made);
    return () => { setTimeout(() => { for (const url of made) if (!held.has(url)) drop(url); }, LATELY_MS); };
  }, [files]);
  return <Shots urls={urls} names={files.map(({ name }) => name)} numbers={files.map(({ n }) => n)} opens={opens} />;
}
/** One that waits in the box to be sent. */
export function Thumb({ file }: { file: Blob }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return <img src={url} alt="" className="-ml-1 size-8 flex-none rounded-sm object-cover" />;
}
/** Which photos in the box go as they are, since this browser cannot draw them. */
export function Unchanged({ files }: { files: readonly File[] }) {
  const [names, setNames] = useState<readonly string[]>([]);
  useEffect(() => {
    let over = false;
    setNames([]);
    for (const file of files) if (isHeic(file)) void photo(file).then((drawn) => { if (drawn === file && !over) setNames((all) => [...all, file.name]); });
    return () => { over = true; };
  }, [files]);
  return names.length === 0 ? null : <p className="px-4 pt-2 text-xs text-dim" role="status">{more.unchanged(names.join(", "))}</p>;
}
