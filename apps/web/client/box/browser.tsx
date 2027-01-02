import { AppWindow, ArrowLeft, ArrowRight, ChevronDown, ChevronUp, Globe, Hand, Keyboard, Lock, Plus, RotateCw, Settings, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { chromesIn, type PageTab } from "../../../../packages/wire/v1.ts";
import type { tell } from "../copied.ts";
import { named } from "../own-named.ts";
import { copy } from "../copy.ts";
import { stands } from "../handed.ts";
import { MAC } from "../keys.ts";
import { More } from "../more.tsx";
import { Mark, SMALL, StatusSign } from "../parts.tsx";
import { paneOf, pcOf } from "../pcs.ts";
import { write } from "../terminal/place.ts";
import { touch } from "../settings.ts";
import { use, usedAt } from "../used.ts";
import { HOME, isRelayed, SERVED } from "../way.ts";
import { PageDialog } from "./browser-asks.tsx";
import { PageFile } from "./browser-file.tsx";
import { drives } from "./browser-input.ts";
import { type Act, type Ask, BrowserLine, type Page, type Room } from "./browser-line.ts";
import { Near } from "./browser-near.ts";
import { PagePick } from "./browser-pick.tsx";
import { AgentHand, useManner } from "./browser-shows.tsx";
import { t } from "./browser-words.ts";
import { type BoxProps, Frame, Note, TOOL } from "./frame.tsx";
import { wanted } from "./open.ts";
import { reached, searchTyped, siteTyped } from "./pages.ts";

/** A page has so many pixels across at least, in which a usual site can stand: a narrower box shows it smaller. */
const LEAST_PX = 500, MOST_PX = 4_000;
/** Sharper than this nobody sees a page. Through a relay every picture would come late for it. */
const SHARPEST = 2, SHARPEST_RELAYED = 1;

/** So many pixels of the page go into one of the box. */
const into = (box: HTMLElement): number => Math.max(1, LEAST_PX / (box.clientWidth || 1));
function roomIn(box: HTMLElement, sharpest: number): Room {
  const by = into(box), side = (pixels: number): number => Math.max(1, Math.min(MOST_PX, Math.floor(pixels * by + 0.01)));
  return { width: side(box.clientWidth), height: side(box.clientHeight), sharpness: Math.max(0.1, Math.min(sharpest, devicePixelRatio / by)) };
}
/** Shows all of the picture, as large as there is room; for a finger, which moves what is higher than the box, as wide as that. One that is as large as it was asked for is shown dot by dot: over the fraction of one it would blur. */
function fit(picture: HTMLCanvasElement, box: HTMLElement): void {
  const { width, height } = picture, fits = Math.min(box.clientWidth * devicePixelRatio / width, touch ? Infinity : box.clientHeight * devicePixelRatio / height), by = Math.abs(fits - 1) * Math.max(width, height) < 2 ? 1 : fits;
  Object.assign(picture.style, { width: `${width * by / devicePixelRatio}px`, height: `${height * by / devicePixelRatio}px` });
}

const say = (what: Parameters<typeof tell>[0]): void => { void import("../copied.ts").then(({ tell }) => tell(what), () => {}); };

/** What stands over a page is as high whoever has it, and whatever there is to tell of it: for another size of its own a page may close what somebody has open there. */
const BAR = "flex h-10 flex-none items-center gap-0.5 border-b border-hair px-1.5 touch:h-13", ROW = "flex h-10.25 flex-none items-center gap-2 border-b border-hair px-3 text-xs/tight touch:h-13";
const STRIP = "flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] wide:-ml-1.5";
const BUTTON = "flex h-7 flex-none items-center rounded-md px-2.5 text-xs font-semibold disabled:opacity-50 touch:h-11 touch:px-3.5 touch:text-sm", PLAIN = "border border-hair-strong bg-key text-text hover:text-strong", FIRST = "bg-primary text-on-primary hover:opacity-90";

/** Who is at work in the page, and what that one does there. */
function Whose({ sign, says, more, isBad }: { sign: ReactNode; says: string; more: string; /** `more` tells of something that came to nothing. */ isBad: boolean }) {
  return <div className={ROW}>
    {sign}<p role="status" className="min-w-0 flex-1" title={`${says}\n${more}`}><span className="block truncate font-medium text-strong">{says}</span><span className={`block truncate ${isBad ? "text-blocked" : "text-dim"}`}>{more}</span></p>
  </div>;
}

/** What the page did that no picture shows, over the end of it until somebody has read that. */
function Did({ note: { kind, name = "", folder = "", most = 0 }, pc, browser, lost, reads }: { note: NonNullable<Page["note"]>; pc: string; browser: string | undefined; lost: boolean; reads: () => void }) {
  return kind && <>
    <span className="min-w-0 flex-1 wrap-anywhere">{named(browser, (keep) => t.did[kind]({ name: keep(name), folder: keep(folder), most, pc: keep(pc) }))}</span>
    <button type="button" disabled={lost} className={SMALL} aria-label={t.dismiss} title={t.dismiss} onClick={reads}><X size={14} aria-hidden /></button>
  </>;
}

/** What the page has to tell somebody, as it hangs from the sign beside the cross: over the page, which keeps its size, and never over the site that it is on. In a narrow box it hangs from the row of the address instead. */
const Told = ({ says, more, asks, folds, does }: { says: string; more?: string | undefined; /** The page waits for them. */ asks: boolean; folds: () => void; does: ReactNode }) => (
  <div className={`absolute top-full right-2 z-20 w-64 max-w-[calc(100%-1rem)] rounded-lg border bg-pop p-3 text-xs/snug shadow-[0_8px_24px_#0005] @min-[460px]:top-1 ${asks ? "border-blocked" : "border-hair-strong"}`} onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); folds(); } }}>
    <i aria-hidden className={`absolute -top-1.5 right-8 hidden size-2.5 rotate-45 border-t border-l bg-pop @min-[460px]:block wide:touch:right-13 ${asks ? "border-blocked" : "border-hair-strong"}`} />
    <div className="flex items-start gap-2">
      <p role="status" className="max-h-40 min-w-0 flex-1 overflow-y-auto font-medium wrap-anywhere text-strong">{says}</p>
      <button type="button" className={`${SMALL} -mt-1 -mr-1 flex-none`} aria-label={t.foldAway} title={t.foldAway} onClick={folds}><ChevronUp size={15} aria-hidden /></button>
    </div>
    <div className="mt-2 flex flex-wrap justify-end gap-2">{more && <p className="basis-full text-dim">{more}</p>}{does}</div>
  </div>
);

/** The address of the page, or where somebody writes another one. `goes` says whether it is one. */
function Address({ url, short, goes, wrong, changes, starts, input, back }: { url: string; /** Only its site stands there, beside what hangs over the rest of the row, until they write. */ short: boolean; goes: (typed: string) => boolean; wrong: boolean; /** Told that they write another one. */ changes: () => void; /** They are about to. */ starts: () => void; input: RefObject<HTMLInputElement | null>; /** Escape leads there. */ back: () => void }) {
  const [typed, setTyped] = useState<string | null>(null), writes = typed !== null;
  // all of it is marked: whoever comes here mostly writes another one
  useLayoutEffect(() => { if (writes) input.current!.select(); }, [writes]);
  return <form className={`mx-1 min-w-0 ${short ? "flex-1 @min-[460px]:w-28 @min-[460px]:flex-none" : "flex-1"}`} onSubmit={(event) => { event.preventDefault(); if (goes(typed ?? url)) setTyped(null); }}>
    <label className="flex h-7 touch:h-9 items-center gap-1.5 rounded-md border border-hair-strong bg-panel px-2 font-mono text-xs text-text focus-within:border-accent">
      {!writes && url.startsWith("https:") && <Lock size={11} className="flex-none text-dim" aria-hidden />}
      <input ref={input} {...use("browser_address")} className={`h-full min-w-0 flex-1 truncate bg-transparent outline-none placeholder:text-faint touch:text-field ${/* whose site it is its end says: "accounts.google.com.example" is not Google's */ short && !writes ? "text-left [direction:rtl]" : ""}`} aria-label={t.address} placeholder={t.addressSuch} inputMode="url" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
        value={typed ?? (short ? bare(url) : url.replace(/^https?:\/\//i, "").replace(/\/$/, ""))} aria-invalid={wrong || undefined}
        // where it was pressed would take the mark off again
        onMouseDown={(event) => { if (!writes) { event.preventDefault(); event.currentTarget.focus(); } }} onFocus={() => { setTyped(url); starts(); }} onBlur={() => { setTyped(null); if (wrong) changes(); }}
        onChange={({ target }) => { setTyped(target.value); changes(); }} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); event.currentTarget.blur(); back(); } }} />
    </label>
  </form>;
}

const bare = (url: string): string => url.replace(/^https?:\/\//i, "").replace(/\/.*$/s, "");
/** The pages beside the pane as a browser has its tabs. `fresh`: somebody is about to open one more, which stands behind them all until it has an address. */
function PageTabs({ tabs, place, agent: its, fresh, lost, shows, closes, opens }: { tabs: readonly PageTab[]; /** Where the one in front is, if that is their own Chrome. */ place: string | undefined; /** That of the pane. */ agent: Parameters<typeof Mark>[0]["agent"]; fresh: boolean; lost: boolean; shows: (tab: string) => void; /** One of them, or with null the one that is still to be opened. */ closes?: ((tab: string | null) => void) | undefined; opens?: (() => void) | undefined }) {
  const row = useRef<HTMLElement>(null), on = fresh ? "new" : tabs.find((tab) => tab.on)?.id;
  useLayoutEffect(() => { row.current!.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "nearest" }); }, [on, tabs.length]);
  const one = (id: string, name: string, title: string, sign: ReactNode, show: (() => void) | undefined, close: (() => void) | undefined) => <div key={id} className={`flex h-6.5 min-w-20 max-w-48 flex-1 items-center rounded-md text-xs touch:h-10 touch:min-w-32 ${id === on ? "bg-tab text-strong shadow-[inset_0_0_0_1px_var(--hair-strong)]" : "text-dim hover:bg-hover"}`}
    onAuxClick={({ button }) => { if (button === 1 && !lost) close?.(); }}>
    <button type="button" {...use("browser_tab")} disabled={lost} className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-2.5 text-left font-medium" aria-current={id === on || undefined} title={title} onClick={show}>{sign}<span className="truncate">{name}</span></button>
    {close && <button type="button" {...use("browser_close_tab")} disabled={lost} className="grid h-full w-6 flex-none place-items-center hover:text-strong touch:w-9" aria-label={t.closeTab(name)} title={t.closeTab(name)} onClick={close}><X size={13} aria-hidden /></button>}
  </div>;
  return <nav ref={row} aria-label={t.tabs} className={STRIP}>
    {tabs.map(({ id, url, title, agent, asks }) => {
      const name = title || bare(url) || t.webPage, who = asks ? t.asksYou : agent ? t.agentHas : "";
      return one(id, name, [name, url, who, id === on && place].filter(Boolean).join("\n"), asks ? <Hand size={12} className="flex-none text-blocked" aria-label={who} /> : agent && <span role="img" aria-label={who} className="flex-none"><Mark agent={its} size={13} /></span>, () => shows(id), agent || !closes ? undefined : () => closes(id));
    })}
    {fresh && one("new", t.newTab, t.newTab, null, undefined, closes && (() => closes(null)))}
    {opens && <button type="button" {...use("browser_new_tab")} disabled={lost || fresh} className={`${TOOL} flex-none disabled:opacity-40`} aria-label={t.openTab} title={t.openTab} onClick={opens}><Plus size={15} aria-hidden /></button>}
  </nav>;
}

/** Calls `act` once no menu and no window is open over the page: whoever has opened one has the keyboard there, and a menu closes as it loses that. What it gives calls it off. */
function onceClosed(act: () => void): (() => void) | undefined {
  const isOpen = (): boolean => document.querySelector(":is([role=menu], [role=dialog], [role=alertdialog])[data-open]") !== null;
  if (!isOpen()) { act(); return undefined; }
  const watch = new MutationObserver(() => { if (!isOpen()) { watch.disconnect(); act(); } });
  watch.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-open"] });
  return () => watch.disconnect();
}

/** The web page beside a pane, in the browser of its PC: its agent uses it, and so does a person, with their mouse and keys as in any browser. Nobody presses anything for their turn: the page is theirs as they do something there, and its agent goes on once they have left it alone. With a finger they move it and make it larger as well: the page keeps its size. `empty`: what stands there then while there is no page. */
export function Browser({ pc, pane, ends, empty }: BoxProps & { empty?: ReactNode }) {
  const [line] = useState(() => new BrowserLine(`${pc.address}/v1/panes/${encodeURIComponent(pane.id)}/browser`, () => usedAt(pc.address, "browser_takeover"))), { page, tabs, ended, sent, uses, drawn, lost, failed, browser, acts } = useSyncExternalStore(line.subscribe, line.now);
  const box = useRef<HTMLDivElement>(null), picture = useRef<HTMLCanvasElement>(null), field = useRef<HTMLTextAreaElement>(null), other = useRef<HTMLTextAreaElement>(null), address = useRef<HTMLInputElement>(null);
  const agent = pane.agent?.name, /** Its turn is over: it has the page still, and does nothing there. */ rests = pane.status === "idle" || pane.status === "done", /** Its pane is gone, and a person has it still. */ isLeft = !paneOf(pc, pane.id);
  const sharpest = isRelayed(pc.address) ? SHARPEST_RELAYED : SHARPEST, /** They are about to open one more page beside those that are there. */ [isFresh, setFresh] = useState(false), /** Where that one is to go, and which stood in front as they said so: it is there once another one does. */ [going, setGoing] = useState<{ url: string; on: string | undefined } | null>(null), [folded, setFolded] = useState(false), /** They are about to write another address, though its agent is at work there. */ [seeks, setSeeks] = useState(false), fresh = isFresh && !!page && tabs !== undefined;
  const /** They do there what they like, whoever has it: it is theirs with that. */ may = uses && !fresh && !!page, mine = may && page.taken, /** Its agent is at work there. */ works = page?.driven === true && !page.taken && !rests, { dialog, pick, file, note } = page ?? {}, /** What they press and write goes to the page. */ hears = may && !dialog && !file;
  /** What the page is; or what it was as it was drawn last, while that is all there is to see of it: another window has come in front since, or there is no connection, and it may have gone on. */
  const is = drawn && (drawn.front !== page?.front || lost && drawn.url !== page?.url) ? drawn : page, url = fresh ? going?.url ?? "" : sent ?? is?.url ?? "";

  const sheet = useRef<HTMLDivElement>(null), back = useRef(ends.back), /** Nobody else is at work there. Of a PC with an older Ovis the page is not theirs before they have pressed something in it. */ alone = may && !works && (page.taken || page.shared === true), alones = useRef(alone), [near] = useState(() => touch ? new Near({
    back: () => back.current?.(), uses: () => alones.current,
    turns: ({ x, y }, across, down) => {
      const { left, top, width, height } = picture.current!.getBoundingClientRect(), by = inPicture(), part = (far: number, of: number): number => Math.max(0, Math.min(1, far / of));
      line.does({ type: "wheel", x: part(x - left, width), y: part(y - top, height), across: -across * by, down: -down * by, front: line.seen()?.front });
    },
  }) : undefined);
  /** So many pixels of the page go into one of its picture, as that is shown here. */
  const inPicture = (): number => (line.now().drawn?.wide ?? picture.current!.width) / (picture.current!.getBoundingClientRect().width || 1);
  const manner = useManner(), last = acts.at(-1);
  back.current = ends.back;
  alones.current = alone;

  /** Puts what is marked there into the clipboard, whose place the browser holds until it has come; with nothing marked it keeps what it has. */
  async function copies(): Promise<void> {
    const coming = line.copied(), late = coming.then((text) => text || Promise.reject(new Error("nothing marked")));
    try { return await write(late); } catch { /* it has none, as without https, or does not allow it: once more when the text is here */ }
    const text = await coming;
    if (text === "") return;
    if (text === null || !await copy(text)) say(text === null ? "unread" : "not");
  }
  // what is still held down comes up before the connection ends
  useLayoutEffect(() => near?.stands(box.current!, sheet.current!), [near]);
  useLayoutEffect(() => near?.whole(), [near, drawn?.document]);
  /** Whichever of the two has the keys now. */
  const writes = (): boolean => [field, other].some(({ current }) => current !== null && current === document.activeElement);
  // an iPhone lays its keyboard over the page, which ends above it then
  useLayoutEffect(() => {
    const view = window.visualViewport, over = new AbortController();
    if (!near || !view) return;
    let covered = 0;
    view.addEventListener("resize", () => {
      const { current } = box, now = writes() ? Math.max(0, Math.round(current!.getBoundingClientRect().bottom + covered - view.offsetTop - view.height)) : 0;
      current!.style.marginBottom = now ? `${now}px` : "";
      covered = now;
      near.resized();
    }, { signal: over.signal });
    return () => over.abort();
  }, [near]);
  useLayoutEffect(() => drives(picture.current!, [field, other].flatMap(({ current }) => current ?? []), {
    // a mouse that only goes over the page is nothing to an agent at work there
    say: (word) => line.now().uses && (alones.current || word.type !== "pointer" || word.do !== "move" || word.buttons > 0) && line.does(word), seen: line.seen,
    ask: line.ask, leave: () => { if (address.current) address.current.focus(); else setSeeks(true); }, copy: () => void copies(), tooLong: () => say("long"), scale: () => touch ? inPicture() : into(box.current!), finger: touch,
  }), [line]);
  useLayoutEffect(() => line.start(touch ? null : roomIn(box.current!, sharpest), (image) => {
    const { width, height } = image, canvas = picture.current!;
    // a new size empties it
    const isOther = canvas.width !== width || canvas.height !== height;
    if (isOther) Object.assign(canvas, { width, height });
    canvas.getContext("2d", { alpha: false })!.drawImage(image, 0, 0);
    fit(canvas, box.current!);
    if (isOther) near?.resized();
  }), [line]);
  useLayoutEffect(() => {
    const over = new AbortController(), resized = (): void => {
      const isThere = box.current!.clientWidth > 0;
      line.sees(isThere);
      if (!isThere) return;
      if (!touch) line.size(roomIn(box.current!, sharpest));
      fit(picture.current!, box.current!);
      near?.resized();
    }, sizes = new ResizeObserver(resized);
    sizes.observe(box.current!);
    // the window may go to a screen that is sharper
    const follow = (): void => { matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => { resized(); follow(); }, { once: true, signal: over.signal }); };
    follow();
    return () => { over.abort(); sizes.disconnect(); };
  }, [line, sharpest]);

  // their keyboard stays in the page as its agent goes on there, and they write on. But once that has done something, it is anywhere: what they type next would be too
  const known = useRef<number | undefined>(undefined), acted = works && last && last.n !== known.current && !/^(?:read|screenshot)$/.test(last.kind ?? "") ? last.n : undefined;
  if (mine) known.current = last?.n;
  useLayoutEffect(() => { if (acted !== undefined && writes()) (document.activeElement as HTMLElement).blur(); }, [acted]);
  /** What had the keyboard as the person asked here to have it go to the page: it does once that hears it, unless they have gone elsewhere by then. */
  const wants = useRef<Element | null>(null), toPage = (): void => { if (touch) return; if (hears) field.current!.focus({ preventScroll: true }); else wants.current = document.activeElement; };
  const takes = (one: HTMLElement, from?: Element): boolean => {
    const has = document.activeElement;
    if (has === document.body || has === from || box.current!.contains(has)) one.focus({ preventScroll: true });
    return document.activeElement === one;
  };
  useLayoutEffect(() => {
    if (hears && wants.current) takes(field.current!, wants.current);
    // whoever is there again later may be writing somewhere else by then
    if (hears || !may) wants.current = null;
  }, [hears, may]);
  // whoever opens an empty one is about to write where to go, or has said so in the box before. A page that somebody has stays, and one that nobody has where it is that very one
  const [chosen, setChosen] = useState<string | null>(null), chromes = chromesIn(pcOf(pc)), /** The one of their own that an address opens in while there is no page. */ next = page === null || fresh ? chromes?.find(({ id }) => id === chosen) : undefined;
  const place = `${pc.address}|${pane.id}`, [goes] = useState(() => wanted.get(place)), first = useRef(true);
  useEffect(() => { wanted.delete(place); }, []);
  const isKnown = page !== undefined, taken = page?.taken === true, says = mine && page.driven && !isLeft ? page.reason : undefined;
  useLayoutEffect(() => isKnown ? stands(place, { taken, says }) : undefined, [place, isKnown, taken, says]);
  useEffect(() => {
    if (page === undefined || !first.current) return;
    first.current = false;
    // its pane may be gone by the time a menu is closed, and the address with it
    // one that somebody has left there stays as it was, beside it
    if (goes && !(page?.taken || page?.driven || page?.url === goes)) open(goes, page !== null);
    else if (page === null && !touch && !isLeft) return onceClosed(() => { if (!document.activeElement?.matches("input, textarea, [contenteditable]")) address.current?.focus(); });
  }, [page]);

  const front = tabs?.find(({ on }) => on)?.id;
  // where it could not be opened, as the PC has too many, the next try is for one more as well
  useEffect(() => { if (going && front !== going.on) setFresh(false); }, [going, front]);
  useEffect(() => { if (fresh) address.current?.focus(); else setGoing(null); }, [fresh]);
  useLayoutEffect(() => { if (seeks) address.current?.focus(); }, [seeks]);

  function open(typed: string, beside = false): boolean {
    const url = siteTyped(typed) ?? searchTyped(typed, inOwn !== undefined);
    if (!url) line.fails("address");
    // one that this PC serves is shown in these screens as it is, where the browser allows that
    else if (page === null && !next && SERVED && pc.address === "" && reached(url, location)?.framed) ends.show(`web/${encodeURIComponent(url)}`);
    else {
      toPage();
      line.ask({ type: "open", url, ...next && { chrome: next.id }, ...fresh && { chrome: next?.id ?? null }, ...(fresh || beside) && { tab: "new" } });
      if (fresh) setGoing({ url, on: front });
    }
    return url !== null;
  }
  const press = (what: Act | Ask, focus = false) => (): void => { if (focus) toPage(); line.ask(typeof what === "string" ? { type: what } : what); };
  const act = (label: string, type: "give" | "close", look = PLAIN, /** In place of the words, where a narrow box has no room for them. */ sign?: ReactNode) => <button key={type} type="button" {...use(type === "give" ? "browser_give" : "browser_close_page")} disabled={lost} aria-label={label} title={sign ? label : undefined} className={`${BUTTON} ${look}`} onClick={press(type)}>{sign ? <><span className="@min-[460px]:hidden">{sign}</span><span className="@max-[459px]:hidden">{label}</span></> : label}</button>;

  const name = fresh ? t.newTab : is?.title || bare(url) || t.webPage;
  // nobody else would have it back
  const own = uses && page?.taken === true && !page.driven && !agent;
  useEffect(() => { ends.leaves?.(own ? () => { const { tabs } = line.now(); if (tabs) for (const { id, agent } of tabs) { if (!agent) line.ask({ type: "close_tab", tab: id }); } else line.ask({ type: "close" }); } : null); return () => ends.leaves?.(null); }, [own]);
  /** Brings the phone's keyboard for what has the cursor in the page, or puts it away. */
  const keys = touch && hears && !works && <button type="button" {...use("browser_keyboard")} className={`${TOOL} flex-none max-wide:size-11`} aria-label={t.keyboard} title={t.keyboard} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (writes()) (document.activeElement as HTMLElement).blur(); else [field, other].find(({ current }) => current?.ariaHidden !== "true")!.current!.focus({ preventScroll: true }); }}><Keyboard size={18} /></button>;
  const chooses = hears && pick && <PagePick key={pick.id} pick={pick} picks={(value) => line.ask({ type: "pick", pick: pick.id, value })} back={toPage} takes={takes} />;
  const inOwn = fresh ? next : page?.chrome ?? next, /* an agent has it, or waits for it, or there is no pane any more that another one could stand beside */ stays = isLeft || (!fresh && page?.driven === true), sign = "flex h-7 flex-none items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold";
  /** One computer may have several of theirs. */
  const isIt = (one: { name: string; browser?: string | undefined }): boolean => inOwn?.name === one.name && inOwn.browser === one.browser;
  /** why the last page is over */
  const over = ended && named(ended.browser, (keep) => ended.why === "near" ? t.failed.near : t.ended[ended.why](keep(ended.chrome)));
  const opensIn = (chrome: string | null) => (): void => { setChosen(chrome); if (url) line.ask({ type: "open", url, chrome }); };
  /** In which browser the page is, and another one opens it anew. The settings of another PC are that one's own. */
  const isHere = pc.id === null, which = chromes && (isHere || chromes.length > 0) && !touch && <More label={t.whichBrowser} look={`${sign} ${inOwn ? "bg-accent-soft text-accent" : "text-text hover:bg-hover"}`} trigger={<>{inOwn ? <AppWindow size={14} aria-hidden /> : <Globe size={14} aria-hidden />}{inOwn ? named(inOwn.browser, () => t.ownChrome) : t.ovisBrowser}<ChevronDown size={13} aria-hidden /></>} choices={[
    { icon: Globe, label: t.ovisBrowser, uses: "browser_which", hint: pc.name, on: !inOwn, part: t.opensIn, off: stays, act: opensIn(null) },
    ...chromes.map((one) => ({ id: one.id, icon: AppWindow, uses: "browser_which" as const, label: named(one.browser, () => t.ownChrome), hint: one.is === "ready" ? one.name : t.awayNow(one.name), on: isIt(one), off: stays || (one.is !== "ready" && one.is !== "away"), act: opensIn(one.id) })),
    ...isHere ? [{ id: "settings", icon: chromes.length ? Settings : Plus, label: chromes.length ? t.chromeSettings : t.connectChrome, uses: "browser_settings" as const, part: "", href: `${HOME}/settings/browser` }] : [],
  ]} />;
  /** One more opens in the browser that this one is in, unless they choose another. */
  const opensNew = (): void => { setChosen(chromes?.find((one) => one.name === page?.chrome?.name && one.browser === page.chrome.browser)?.id ?? null); line.fails(null); setFresh(true); };
  const strip = uses && page !== undefined && (!touch || fresh || (tabs && ((page && !works) || tabs.length > 1))) && <PageTabs place={inOwn && named(inOwn.browser, (keep) => t.inOwnChrome(keep(inOwn.name)))} agent={pane.agent} tabs={page ? tabs ?? [{ id: "", url: page.url ?? "", title: page.title ?? "", on: true }] : []} fresh={fresh || !page} lost={lost} opens={page && tabs && !isLeft ? opensNew : undefined} shows={(tab) => { setFresh(false); toPage(); if (tabs) line.ask({ type: "show", tab }); }} closes={page && tabs ? (tab) => { if (tab === null) setFresh(false); else line.ask({ type: "close_tab", tab }); } : undefined} />;
  /** What they are to read there: that the page waits for them, or for nobody any more. It hangs from the sign of the agent until they go on in the page: that says then that it is there still. */
  const its = agent ?? t.anAgent, asks = mine && page.driven && page.reason !== undefined, told = !page || fresh || !(isLeft || asks) ? null : isLeft ? { says: t.terminalClosed, does: act(t.closePage, "close", `${PLAIN} touch:h-9!`) } : { says: `“${page.reason}”`, more: t[page.shared ? "sayDone" : "cannotSee"](its), does: act(t.handTo(its), "give", `${FIRST} touch:h-9!`) };
  const tells = told && !folded, about = told ? `${asks ? "asks" : "left"} ${page?.front} ${told.says}` : null;
  useEffect(() => setFolded(false), [about]);
  /** Who is in the page now, and what that is to the other one. Nothing has to be pressed for anybody's turn. */
  const whose = mine ? t.youUse : works ? t.uses(its) : agent && page && !page.other ? t.goesOn(agent) : "";
  const then = mine && page.driven ? page.shared ? t[page.waits ? "waits" : "goesOnThen"](its) : t.cannotSee(its) : works ? last ? t.act(last) : t.joins : "";
  /** What has its agent go on at once: one that waits for its turn, or any of a PC with an older Ovis, where the page is theirs until they press that. */
  const gives = !mine || told ? "" : page.shared ? page.waits ? t.handTo(its) : "" : page.driven ? t.giveBack : agent ? t.handTo(agent) : "";
  const theirs = <>
    {keys}
    {gives && (touch || !page?.shared) && <button type="button" {...use("browser_give")} disabled={lost} className={`${TOOL} flex-none disabled:opacity-40 ${page?.driven ? "bg-accent-soft" : ""}`} aria-label={gives} title={[gives, then].filter(Boolean).join("\n")} onClick={press("give")}><Mark agent={pane.agent} size={16} /></button>}
    {told && <button type="button" {...use("browser_asks")} className={`${TOOL} relative flex-none ${asks ? "bg-blocked-soft shadow-[inset_0_0_0_1px_var(--blocked)]" : "bg-key"}`} aria-expanded={!folded} aria-label={asks ? t.asksYou : t.terminalClosed} title={told.says} onClick={() => setFolded(!folded)}><Mark agent={pane.agent} size={16} />{asks && <i aria-hidden className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-blocked" />}</button>}
  </>;
  /** Seen only while an agent is at work as well; whoever does not see that is told at all times. */
  const shares = page && !fresh && !told && <>
    <span role="status" className={!touch && page.driven && !rests ? "flex min-w-0 flex-none items-center gap-1.5 pr-1 text-xs text-dim" : "sr-only"} title={[whose, then, works && last && t.joins].filter(Boolean).join("\n")}>
      {works && <StatusSign status={pane.status} background={pane.background} />}<span className={gives && !touch && page.shared ? "sr-only" : "@max-[459px]:sr-only"}>{whose}</span><span className="sr-only">{then}</span></span>
    {gives && !touch && page.shared && act(gives, "give", PLAIN, <Mark agent={pane.agent} size={14} />)}
    {!page.driven && !tabs && act(t.closePage, "close")}
  </>;
  return <Frame icon={inOwn ? AppWindow : Globe} name={name} is="browser_panel" place={inOwn?.name} tabs={strip} {...ends} tools={<>{touch && inOwn && <span className={`${sign} mr-1 bg-accent-soft text-accent`} title={named(inOwn.browser, (keep) => t.inOwnChrome(keep(inOwn.name)))}><AppWindow size={14} aria-hidden /><span className={strip ? "sr-only" : ""}>{named(inOwn.browser, () => t.ownChrome)}</span></span>}{theirs}</>}>
    {page === undefined && !touch && <div className={BAR} />}
    {uses && !(touch && works && !fresh && !seeks) && page !== undefined && !(isLeft && !page) && <div className={`${BAR} @container relative z-10`} onBlur={() => setSeeks(false)}>
      {page && !fresh && ([[ArrowLeft, t.pageBack, "back", page.back], [ArrowRight, t.pageForward, "forward", page.forward], [RotateCw, t.reload, "reload", true]] as const).map(([Icon, label, type, can]) => <button key={type} type="button" {...use(`browser_${type}`)} className={`${TOOL} disabled:pointer-events-none disabled:opacity-40`} aria-label={label} title={label} disabled={lost || !can} onClick={press(type, true)}>
        <Icon size={15} className={type === "reload" && page.loading ? "animate-spin" : ""} /></button>)}
      <Address key={fresh ? "new" : "page"} url={url} short={!!tells} goes={open} wrong={failed === "address"} changes={() => line.fails(null)} starts={() => setFolded(true)} input={address} back={() => { setFresh(false); toPage(); }} />
      {mine && !tabs && page.window && <button type="button" {...use("browser_close_window")} title={t.backToPage} disabled={lost} className={`${BUTTON} ${PLAIN}`} onClick={press({ type: "close_window", window: page.front! }, true)}>{t.closeWindow}</button>}
      {shares}{which && <span className={`flex flex-none ${tells ? "@min-[460px]:invisible" : ""}`}>{which}</span>}
      {tells && <Told {...told} asks={asks} folds={() => setFolded(true)} />}
    </div>}
    {/* on a phone it stands in place of the address */}
    {touch && uses && works && !fresh && !seeks && <Whose sign={<StatusSign status={pane.status} background={pane.background} />} says={whose} more={then} isBad={last?.ends === "failed"} />}
    <div ref={box} className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${touch ? "touch-none" : ""}`}
      // whoever goes on in the page has read what hangs over it. The press is the page's all the same
      onPointerDownCapture={() => setFolded(true)} onKeyDownCapture={() => setFolded(true)}>
      <div ref={sheet} className={`relative mx-auto flex-none origin-top-left ${drawn && page && !fresh ? "" : "hidden"}`}>
        <canvas ref={picture} role="img" aria-label={name} className="block" style={{ cursor: alone && page.shape || "default" }} />
        {uses && <AgentHand near={near} line={line} picture={picture} agent={pane.agent} has={!page || (!page.taken && !page.driven) ? null : page.taken ? "person" : "agent"} asks={asks} ends={rests} />}
        {!touch && chooses}
      </div>
      {/* it stands where the mouse is, which is not its own */}
      {[field, ...touch ? [other] : []].map((one, i) => <textarea key={i} ref={one} disabled={!hears} aria-label={t.keysGoThere(MAC ? "⌘L" : "Ctrl+L")} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} className="peer pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden opacity-0 touch:text-field" />)}
      {touch && chooses}
      <i aria-hidden className="pointer-events-none absolute inset-0 border border-accent opacity-0 peer-focus:opacity-60" />
      {drawn && manner !== "off" && (works || asks) && <i aria-hidden data-to={asks ? "person" : "agent"} className="agent-edge pointer-events-none absolute inset-0" />}
      {may && file && <PageFile key={`file ${file.id}`} file={file} pc={pc} pane={pane} isLeft={isLeft} lost={lost} hidden={dialog !== undefined} failed={failed === "file"} takes={takes} back={toPage} gives={(files) => { toPage(); line.ask({ type: "files", file: file.id, files }); }} />}
      {uses && !fresh && dialog && <PageDialog key={`dialog ${dialog.id}`} dialog={dialog} lost={lost} takes={mine ? takes : () => false} back={toPage} answers={(accept, text) => press({ type: "answer", dialog: dialog.id, accept, text }, true)()} />}
      {/* over the page: with a room of its own it would give that another size each time. What became of a file stands in the card, whose head tells who asks for one, unless a dialog hides that */}
      <p role="status" className="pointer-events-none absolute inset-x-0 top-0 border-b border-hair bg-chrome px-3 py-2 text-xs text-dim empty:hidden">{lost ? t.lost : page?.chrome?.away ? t.chromeAway(page.chrome.name) : failed && !(failed === "file" && may && file && !dialog) ? failed === "browser" && browser ? t.notStarted(browser) : named(failed === "chrome" || failed === "near" ? inOwn?.browser : undefined, () => t.failed[failed]) : page === null && empty && over}</p>
      <div role="status" className="absolute inset-x-0 bottom-0 flex items-center gap-2 border-t border-hair bg-chrome py-1 pr-1 pl-3 text-xs text-text empty:hidden">{uses && !fresh && note && <Did note={note} pc={inOwn?.name ?? pc.name} browser={inOwn?.browser} lost={lost} reads={press({ type: "read", note: note.id }, hears)} />}</div>
      {!uses ? <Note>{t.onlyWatches}</Note> : page === null && empty && !isLeft ? empty : page === null || fresh ? <Note>{isLeft ? t.pageClosed : <><b className="font-semibold text-strong">{fresh ? t.newTab : over || t.noPage}</b><br />{t.opensOn(inOwn?.name ?? pc.name)}{agent && !fresh && <><br />{t.showsToo(agent)}</>}</>}</Note> : !drawn && <Note>{t.opening}</Note>}
    </div>
  </Frame>;
}
