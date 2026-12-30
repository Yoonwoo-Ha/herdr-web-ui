import { AppWindow, ArrowLeft, ArrowRight, ChevronDown, Globe, Hand, Keyboard, Lock, Plus, RotateCw, Settings, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { chromesIn } from "../../../../packages/wire/v1.ts";
import type { tell } from "../copied.ts";
import { copy } from "../copy.ts";
import { MAC } from "../keys.ts";
import { More } from "../more.tsx";
import { SMALL, StatusSign } from "../parts.tsx";
import { paneOf, pcOf } from "../pcs.ts";
import { write } from "../terminal/place.ts";
import { touch } from "../settings.ts";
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
import { stands } from "./page-beside.ts";
import { reached, siteTyped } from "./pages.ts";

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

/** The two rows over a page are as high from the first moment, and whatever stands in them: for another size of its own a page may close what somebody has open there. */
const BAR = "flex h-10 flex-none items-center gap-0.5 border-b border-hair px-1.5", ROW = "flex h-10.25 flex-none items-center gap-2 border-b border-hair px-3 text-xs/tight touch:h-13";
const BUTTON = "flex h-7 flex-none items-center rounded-md px-2.5 text-xs font-semibold disabled:opacity-50 touch:h-11 touch:px-3.5 touch:text-sm", PLAIN = "border border-hair-strong bg-key text-text hover:text-strong", FIRST = "bg-primary text-on-primary hover:opacity-90";

/** Who has the page, and what the person can do about that. */
function Whose({ sign, says, more, isBad, asks, children }: { sign?: ReactNode; says: string; more?: string | undefined; /** `more` tells of something that came to nothing. */ isBad?: boolean; /** The page waits for them. */ asks?: boolean; children: ReactNode }) {
  return <div className={`${ROW} ${asks ? "bg-blocked-soft" : ""}`}>
    {sign}<p role="status" className="min-w-0 flex-1" title={[says, more].filter(Boolean).join("\n")}><span className="block truncate font-medium text-strong">{says}</span>{more && <span className={`block truncate ${isBad ? "text-blocked" : "text-dim"}`}>{more}</span>}</p>{children}
  </div>;
}

/** What the page did that no picture shows, over the end of it until somebody has read that. */
function Did({ note: { kind, name = "", folder = "", most = 0 }, pc, lost, reads }: { note: NonNullable<Page["note"]>; pc: string; lost: boolean; reads: () => void }) {
  return kind && <>
    <span className="min-w-0 flex-1 wrap-anywhere">{t.did[kind]({ name, folder, most, pc })}</span>
    <button type="button" disabled={lost} className={SMALL} aria-label={t.dismiss} title={t.dismiss} onClick={reads}><X size={14} aria-hidden /></button>
  </>;
}

/** The address of the page, or where somebody writes another one. `goes` is null while they may not, and says whether it is one. */
function Address({ url, goes, wrong, changes, input, back }: { url: string; goes: ((typed: string) => boolean) | null; wrong: boolean; /** Told that they write another one. */ changes: () => void; input: RefObject<HTMLInputElement | null>; /** Escape leads there. */ back: () => void }) {
  const [typed, setTyped] = useState<string | null>(null), writes = typed !== null;
  // all of it is marked: whoever comes here mostly writes another one
  useLayoutEffect(() => { if (writes) input.current!.select(); }, [writes]);
  return <form className="mx-1 min-w-0 flex-1" onSubmit={(event) => { event.preventDefault(); if (goes?.(typed ?? "")) setTyped(null); }}>
    <label className="flex h-7 touch:h-9 items-center gap-1.5 rounded-md border border-hair-strong bg-panel px-2 font-mono text-xs text-text focus-within:border-accent">
      {!writes && url.startsWith("https:") && <Lock size={11} className="flex-none text-dim" aria-hidden />}
      <input ref={input} className="h-full min-w-0 flex-1 truncate bg-transparent outline-none placeholder:text-faint touch:text-field" aria-label={t.address} placeholder={t.addressSuch} inputMode="url" autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
        value={typed ?? url.replace(/^https?:\/\//i, "").replace(/\/$/, "")} readOnly={!goes} aria-invalid={wrong || undefined}
        // where it was pressed would take the mark off again
        onMouseDown={(event) => { if (goes && !writes) { event.preventDefault(); event.currentTarget.focus(); } }} onFocus={() => { if (goes) setTyped(url); }} onBlur={() => { setTyped(null); if (wrong) changes(); }}
        onChange={({ target }) => { setTyped(target.value); changes(); }} onKeyDown={(event) => { if (event.key === "Escape" && !event.nativeEvent.isComposing) { event.stopPropagation(); event.currentTarget.blur(); back(); } }} />
    </label>
  </form>;
}

/** Calls `act` once no menu and no window is open over the page: whoever has opened one has the keyboard there, and a menu closes as it loses that. What it gives calls it off. */
function onceClosed(act: () => void): (() => void) | undefined {
  const isOpen = (): boolean => document.querySelector(":is([role=menu], [role=dialog], [role=alertdialog])[data-open]") !== null;
  if (!isOpen()) { act(); return undefined; }
  const watch = new MutationObserver(() => { if (!isOpen()) { watch.disconnect(); act(); } });
  watch.observe(document.body, { subtree: true, childList: true, attributeFilter: ["data-open"] });
  return () => watch.disconnect();
}

/** The web page beside a pane, in the browser of its PC: its agent uses it, or a person, who can take it over, use it with their mouse and keys as in any browser, and give it back. With a finger they move it and make it larger as well: the page keeps its size. `empty`: what stands there then while there is no page. */
export function Browser({ pc, pane, ends, empty }: BoxProps & { empty?: ReactNode }) {
  const [line] = useState(() => new BrowserLine(`${pc.address}/v1/panes/${encodeURIComponent(pane.id)}/browser`)), { page, ended, sent, uses, drawn, lost, failed, browser, acts } = useSyncExternalStore(line.subscribe, line.now);
  const box = useRef<HTMLDivElement>(null), picture = useRef<HTMLCanvasElement>(null), field = useRef<HTMLTextAreaElement>(null), other = useRef<HTMLTextAreaElement>(null), address = useRef<HTMLInputElement>(null), take = useRef<HTMLButtonElement>(null);
  const sharpest = isRelayed(pc.address) ? SHARPEST_RELAYED : SHARPEST, mine = uses && page?.taken === true, { dialog, pick, file, note } = page ?? {}, /** What they press and write goes to the page. */ hears = mine && !dialog && !file;
  const agent = pane.agent?.name, /** Its turn is over: it has the page still, and does nothing there. */ rests = pane.status === "idle" || pane.status === "done", /** Its pane is gone, and a person has it still. */ isLeft = !paneOf(pc, pane.id);
  /** What the page is; or what it was as it was drawn last, while that is all there is to see of it: another window has come in front since, or there is no connection, and it may have gone on. */
  const is = drawn && (drawn.front !== page?.front || lost && drawn.url !== page?.url) ? drawn : page, url = sent ?? is?.url ?? "";

  const sheet = useRef<HTMLDivElement>(null), back = useRef(ends.back), mines = useRef(mine), [near] = useState(() => touch ? new Near({
    back: () => back.current?.(), uses: () => mines.current,
    turns: ({ x, y }, across, down) => {
      const { left, top, width, height } = picture.current!.getBoundingClientRect(), by = inPicture(), part = (far: number, of: number): number => Math.max(0, Math.min(1, far / of));
      line.say({ type: "wheel", x: part(x - left, width), y: part(y - top, height), across: -across * by, down: -down * by, front: line.seen()?.front });
    },
  }) : undefined);
  /** So many pixels of the page go into one of its picture, as that is shown here. */
  const inPicture = (): number => (line.now().drawn?.wide ?? picture.current!.width) / (picture.current!.getBoundingClientRect().width || 1);
  const manner = useManner(), last = acts.at(-1), works = page?.driven === true && !page.taken;
  back.current = ends.back;
  mines.current = mine;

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
    say: (word) => { const { page, uses } = line.now(); return uses && page?.taken === true && line.say(word); }, seen: line.seen,
    ask: line.ask, leave: () => address.current!.focus(), copy: () => void copies(), tooLong: () => say("long"), scale: () => touch ? inPicture() : into(box.current!), finger: touch,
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
      if (box.current!.clientWidth === 0) return;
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

  /** What had the keyboard as the person asked here to have it go to the page: it does once that hears it, unless they have gone elsewhere by then. */
  const wants = useRef<Element | null>(null), toPage = (): void => { if (touch) return; if (hears) field.current!.focus({ preventScroll: true }); else wants.current = document.activeElement; };
  const takes = (one: HTMLElement, from?: Element): boolean => {
    const has = document.activeElement;
    if (has === document.body || has === from || box.current!.contains(has)) one.focus({ preventScroll: true });
    return document.activeElement === one;
  };
  useLayoutEffect(() => {
    if (hears && wants.current) takes(field.current!, wants.current);
    // whoever has the page again later may be writing somewhere else by then
    if (hears || !mine) wants.current = null;
  }, [hears, mine]);
  // whoever opens an empty one is about to write where to go, or has said so in the box before. A page that somebody has stays, and one that nobody has where it is that very one
  const [chosen, setChosen] = useState<string | null>(null), chromes = chromesIn(pcOf(pc)), /** The one of their own that an address opens in while there is no page. */ next = page === null ? chromes?.find(({ id }) => id === chosen) : undefined;
  const place = `${pc.address}|${pane.id}`, [goes] = useState(() => wanted.get(place)), first = useRef(true);
  useEffect(() => { wanted.delete(place); }, []);
  const known = page !== undefined, taken = page?.taken === true, says = mine && page.driven && !isLeft ? page.reason : undefined;
  useLayoutEffect(() => known ? stands(place, { taken, says }) : undefined, [place, known, taken, says]);
  useEffect(() => {
    if (page === undefined || !first.current) return;
    first.current = false;
    // its pane may be gone by the time a menu is closed, and the address with it
    if (goes && !(page?.taken || page?.driven || page?.url === goes)) open(goes);
    else if (page === null && !touch && !isLeft) return onceClosed(() => { if (!document.activeElement?.matches("input, textarea, [contenteditable]")) address.current?.focus(); });
  }, [page]);

  function open(typed: string): boolean {
    const url = siteTyped(typed);
    if (!url) line.fails("address");
    // one that this PC serves is shown in these screens as it is, where the browser allows that
    else if (page === null && !next && SERVED && pc.address === "" && reached(url, location)?.framed) ends.show(`web/${encodeURIComponent(url)}`);
    else {
      toPage();
      line.ask({ type: "open", url, ...next && { chrome: next.id } });
    }
    return url !== null;
  }
  const press = (what: Act | Ask, focus = false) => (): void => { if (focus) toPage(); line.ask(typeof what === "string" ? { type: what } : what); };
  const act = (label: string, type: Act, look = PLAIN) => <button key={type} ref={type === "take" ? take : undefined} type="button" disabled={lost} className={`${BUTTON} ${look}`} onClick={press(type, type === "take")}>{label}</button>;

  const name = is?.title || url.replace(/^https?:\/\//i, "").replace(/\/.*$/s, "") || t.webPage;
  // nobody else would have it back
  const own = mine && !page.driven && !agent;
  useEffect(() => { ends.leaves?.(own ? () => line.ask({ type: "close" }) : null); return () => ends.leaves?.(null); }, [own]);
  /** Brings the phone's keyboard for what has the cursor in the page, or puts it away. */
  const keys = touch && hears && <button type="button" className={`${TOOL} flex-none max-wide:size-11`} aria-label={t.keyboard} title={t.keyboard} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (writes()) (document.activeElement as HTMLElement).blur(); else [field, other].find(({ current }) => current?.ariaHidden !== "true")!.current!.focus({ preventScroll: true }); }}><Keyboard size={18} /></button>;
  const chooses = hears && pick && <PagePick key={pick.id} pick={pick} picks={(value) => line.ask({ type: "pick", pick: pick.id, value })} back={toPage} takes={takes} />;
  const inOwn = page?.chrome ?? next, /* an agent has it, or waits for it, or there is no pane any more that another one could stand beside */ stays = isLeft || (page !== null && (!mine || page?.driven === true)), sign = "flex h-7 flex-none items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold";
  /** why the last page is over */
  const over = ended && (ended.why === "near" ? t.failed.near : t.ended[ended.why](ended.chrome));
  const opensIn = (chrome: string | null) => (): void => { setChosen(chrome); if (url) line.ask({ type: "open", url, chrome }); };
  /** In which browser the page is, and another one opens it anew. The settings of another PC are that one's own. */
  const isHere = pc.id === null, which = chromes && (isHere || chromes.length > 0) && !touch && <More label={t.whichBrowser} look={`${sign} ${inOwn ? "bg-accent-soft text-accent" : "text-text hover:bg-hover"}`} trigger={<>{inOwn ? <AppWindow size={14} aria-hidden /> : <Globe size={14} aria-hidden />}{inOwn ? t.ownChrome : t.ovisBrowser}<ChevronDown size={13} aria-hidden /></>} choices={[
    { icon: Globe, label: t.ovisBrowser, hint: pc.name, on: !inOwn, part: t.opensIn, off: stays, act: opensIn(null) },
    ...chromes.map((one) => ({ id: one.id, icon: AppWindow, label: t.ownChrome, hint: one.is === "ready" ? one.name : t.awayNow(one.name), on: inOwn?.name === one.name, off: stays || (one.is !== "ready" && one.is !== "away"), act: opensIn(one.id) })),
    ...isHere ? [{ icon: chromes.length ? Settings : Plus, label: chromes.length ? t.chromeSettings : t.connectChrome, part: "", href: `${HOME}/settings/browser` }] : [],
  ]} />;
  return <Frame icon={inOwn ? AppWindow : Globe} name={name} place={inOwn?.name} {...ends} tools={touch && inOwn && <span className={`${sign} mr-1 bg-accent-soft text-accent`} title={t.inOwnChrome(inOwn.name)}><AppWindow size={14} aria-hidden />{t.ownChrome}</span>}>
    {page === undefined && <>{!touch && <div className={BAR} />}<div className={ROW} /></>}
    {uses && (!touch || mine) && page !== undefined && !(isLeft && !page) && <div className={BAR}>
      {page && ([[ArrowLeft, t.pageBack, "back", page.back], [ArrowRight, t.pageForward, "forward", page.forward], [RotateCw, t.reload, "reload", true]] as const).map(([Icon, label, type, can]) => <button key={type} type="button" className={`${TOOL} disabled:pointer-events-none disabled:opacity-40`} aria-label={label} title={label} disabled={!mine || lost || !can} onClick={press(type, true)}>
        <Icon size={15} className={type === "reload" && page.loading ? "animate-spin" : ""} /></button>)}
      <Address url={url} goes={mine || page === null ? open : null} wrong={failed === "address"} changes={() => line.fails(null)} input={address} back={toPage} />
      {mine && page.window && <button type="button" title={t.backToPage} disabled={lost} className={`${BUTTON} ${PLAIN}`} onClick={press({ type: "close_window", window: page.front! }, true)}>{t.closeWindow}</button>}
      {which}
    </div>}
    {uses && page && (isLeft ? <Whose says={t.terminalClosed}>{keys}{act(t.closePage, "close")}</Whose>
      : mine && page.driven ? <Whose asks sign={<Hand size={15} className="flex-none text-blocked" aria-hidden />} says={page.reason ? `“${page.reason}”` : t.youHave} more={t.cannotSee(agent ?? t.anAgent)}>{keys}{act(page.reason ? t.handDone : t.giveBack, "give", FIRST)}</Whose>
      : mine ? (agent || keys) && <Whose says={t.youHave}>{keys}{agent && act(t.handTo(agent), "give")}</Whose>
      : page.driven ? <Whose sign={!rests && <StatusSign status={pane.status} background={pane.background} />} says={t[rests ? "used" : "uses"](agent ?? t.anAgent)} more={!rests && last ? t.act(last) : undefined} isBad={last?.ends === "failed"}>{act(t.takeOver, "take")}</Whose>
      : <Whose says={t.nobodyUses} more={agent && !page.other ? t.goesOn(agent) : undefined}>{act(t.closePage, "close")}{act(t.useIt, "take")}</Whose>)}
    {/* where it was pressed, nothing happens before they have it: the button that gives it to them says so */}
    <div ref={box} className={`relative flex min-h-0 flex-1 flex-col overflow-hidden ${touch ? "touch-none" : ""}`} onMouseDown={() => { if (!mine) take.current?.focus(); }}>
      <div ref={sheet} className={`relative mx-auto flex-none origin-top-left ${drawn && page ? "" : "hidden"}`}>
        <canvas ref={picture} role="img" aria-label={name} className="block" style={{ cursor: mine && page.shape || "default" }} />
        {uses && <AgentHand near={near} line={line} picture={picture} agent={pane.agent} has={!page || (!page.taken && !page.driven) ? null : page.taken ? "person" : "agent"} ends={rests} />}
        {!touch && chooses}
      </div>
      {/* it stands where the mouse is, which is not its own */}
      {[field, ...touch ? [other] : []].map((one, i) => <textarea key={i} ref={one} disabled={!hears} aria-label={t.keysGoThere(MAC ? "⌘L" : "Ctrl+L")} autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false} className="peer pointer-events-none absolute top-0 left-0 size-px resize-none overflow-hidden opacity-0 touch:text-field" />)}
      {touch && chooses}
      <i aria-hidden className="pointer-events-none absolute inset-0 border border-accent opacity-0 peer-focus:opacity-60" />
      {drawn && manner !== "off" && (works && !rests || mine && page.driven) && <i aria-hidden data-to={mine ? "person" : "agent"} className="agent-edge pointer-events-none absolute inset-0" />}
      {mine && file && <PageFile key={`file ${file.id}`} file={file} pc={pc} pane={pane} isLeft={isLeft} lost={lost} hidden={dialog !== undefined} failed={failed === "file"} takes={takes} back={toPage} gives={(files) => { toPage(); line.ask({ type: "files", file: file.id, files }); }} />}
      {uses && dialog && <PageDialog key={`dialog ${dialog.id}`} dialog={dialog} lost={lost} takes={takes} back={toPage} answers={mine ? (accept, text) => press({ type: "answer", dialog: dialog.id, accept, text }, true)() : null} />}
      {/* over the page: with a room of its own it would give that another size each time. What became of a file stands in the card, whose head tells who asks for one, unless a dialog hides that */}
      <p role="status" className="pointer-events-none absolute inset-x-0 top-0 border-b border-hair bg-chrome px-3 py-2 text-xs text-dim empty:hidden">{lost ? t.lost : page?.chrome?.away ? t.chromeAway(page.chrome.name) : failed && !(failed === "file" && mine && file && !dialog) ? failed === "browser" && browser ? t.notStarted(browser) : t.failed[failed] : page === null && empty && over}</p>
      <div role="status" className="absolute inset-x-0 bottom-0 flex items-center gap-2 border-t border-hair bg-chrome py-1 pr-1 pl-3 text-xs text-text empty:hidden">{uses && note && <Did note={note} pc={inOwn?.name ?? pc.name} lost={lost} reads={press({ type: "read", note: note.id }, hears)} />}</div>
      {!uses ? <Note>{t.onlyWatches}</Note> : page === null && empty && !isLeft ? empty : page === null ? <Note>{isLeft ? t.pageClosed : <><b className="font-semibold text-strong">{over || t.noPage}</b><br />{t.opensOn(pc.name)}{agent && <><br />{t.showsToo(agent)}</>}</>}</Note> : !drawn && <Note>{t.opening}</Note>}
    </div>
  </Frame>;
}
