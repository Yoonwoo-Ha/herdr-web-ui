import { AppWindow, Check, LoaderCircle, LockKeyhole, Monitor, Plus, Search, Unplug } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChromeBegun, type ChromeChange, ChromeComputers, ChromeOffer, chromesIn, type OwnChrome } from "../../../packages/wire/v1.ts";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { paneOf, pcOf } from "./pcs.ts";
import { BTN, BTN_GHOST, BTN_PRIMARY, Card, Fold, folded, INPUT, Row, says, Sought } from "./settings-parts.tsx";
import { Sure } from "./sure.tsx";
import { fetch, SERVED } from "./way.ts";
import { Window } from "./window.tsx";
import { named } from "./own-named.ts";
import { t } from "./own-chrome-words.ts";

const ask = (pc: PcView, what?: ChromeChange): Promise<Response> => fetch(`${pc.address}/v1/chromes`, what && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(what) });
/** What is waited for while one is connected, in its order. */
const STEPS = ["reaching", "extension", "allow"] as const;
/** The PC with the agents, by its name: "this one" would be the phone somebody holds. */
const hostOf = (pc: PcView): string => pc.name || t.host;
const isConnected = ({ is }: OwnChrome): boolean => is === "ready" || is === "away";

/** One of the three steps: `is` below 0 is over, 0 is what to do now, and above it comes later. */
function Step({ n, is, title, children }: { n: number; is: number; title: string; children: ReactNode }) {
  return <li className="flex gap-3" aria-current={is === 0 ? "step" : undefined}>
    <span className={`grid size-6 flex-none place-items-center rounded-full text-xs font-semibold tabular-nums ${is < 0 ? "bg-done-soft text-done" : is === 0 ? "bg-primary text-on-primary" : "bg-key text-dim"}`}>{is < 0 ? <Check size={14} aria-label={t.ready} /> : n}</span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5"><b className={`font-semibold ${is > 0 ? "text-dim" : "text-strong"}`}>{title}</b>{is === 0 && <p className="flex gap-2 text-xs text-dim">{children}</p>}</div>
  </li>;
}
const Spins = ({ size = 14 }: { size?: number }) => <LoaderCircle size={size} className="mt-px flex-none animate-spin text-accent" aria-hidden />;

type Computer = ChromeComputers["computers"][number];
/** With more of them a field finds one, and those of which nobody knows whether they are on are folded: somebody may have a hundred servers in there. */
const FEW = 10;
/** The computers that may have it, first those that are on. `press`: what stands beside each. */
function Computers({ all, press }: { all: readonly Computer[]; press: (one: Computer) => ReactNode }) {
  const [text, setText] = useState(""), words = folded(text).split(/\s+/).filter(Boolean), more = ({ here, detail }: Computer): string | null => here ? t.here : detail;
  const on = all.filter((one) => one.on), first = on.length > 0 ? on : all.slice(0, FEW), rest = all.filter((one) => !first.includes(one));
  const card = (some: readonly Computer[], title?: string): ReactNode => <Card title={title}><ul className="divide-y divide-hair">{some.map((one) => <li key={one.at} className="flex min-h-12.5 items-center gap-3 px-4 py-2 touch:min-h-14.5">
    <Monitor size={16} className="flex-none text-dim" aria-hidden />
    <span className="flex min-w-0 flex-1 flex-col gap-0.5"><b className="truncate text-sm font-medium text-strong">{one.name}</b>{more(one) && more(one) !== one.name && <span className="truncate text-xs text-dim">{more(one)}</span>}</span>
    {press(one)}
  </li>)}</ul></Card>;
  const found = words.length > 0 && all.filter((one) => says(words, one.name, more(one)));
  // what is looked for in the settings behind this is not looked for here
  return <Sought.Provider value={[]}>
    {all.length > FEW && <span className="relative flex flex-none items-center"><Search size={16} className="pointer-events-none absolute left-3 text-dim" aria-hidden /><input type="search" className={`${INPUT} w-full pl-9`} value={text} placeholder={t.find} aria-label={t.find} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Escape" && text !== "" && !event.nativeEvent.isComposing) { event.stopPropagation(); setText(""); } }} /></span>}
    {found ? found.length > 0 ? card(found) : <p role="status" className="text-sm text-text">{t.nothingFound}</p> : <>
      {card(first, on.length > 0 && rest.length > 0 ? t.isOn : undefined)}
      {rest.length > 0 && (all.length > FEW ? <Fold title={t.rest(rest.length)}>{card(rest)}</Fold> : card(rest, t.rest(rest.length)))}
    </>}
  </Sought.Provider>;
}

/** This page is in a Chrome, or a browser that is made of it and takes its extensions: those of a phone take none. */
const IN_CHROME = /Chrome\/\d/.test(navigator.userAgent) && !/Android|Mobile/.test(navigator.userAgent);
/** Where another computer has this page, too: none, where the PC has it for itself alone. */
const ELSEWHERE = /^(?:localhost|127\..*|\[::1\])$/.test(location.hostname) ? null : location.origin;
/** What stands in the address of this page while it is offered. A place in the history that they come back to, or a page that is loaded again, may have it still, and nothing is offered there any more. */
const OFFERED = /^#my-chrome=/;
let offered = "";
const stands = (hash: string): void => history.replaceState(history.state, "", location.pathname + location.search + hash), clears = (): void => { if (OFFERED.test(location.hash) && location.hash !== offered) stands(""); };
clears();
addEventListener("popstate", clears);
/** The Chrome that this page is in connects itself, by Ovis's own extension. That reads what is offered in the address of the page, as somebody presses its button there. */
function Offered({ offer: { hash, code }, until, onLate }: { offer: ChromeOffer; until: number; onLate: () => void }) {
  const late = useRef(onLate);
  late.current = onLate;
  useEffect(() => {
    const ends = setTimeout(() => late.current(), until - Date.now());
    stands(offered = hash);
    return () => { clearTimeout(ends); offered = ""; clears(); };
  }, [hash, until]);
  return <ol className="flex flex-col gap-4">
    <Step n={1} is={0} title={t.adds}><a href="https://github.com/ovis-sh/ovis/tree/main/apps/browser-extension#try-it" target="_blank" rel="noreferrer" className="text-accent underline">{t.addsHow}</a></Step>
    <Step n={2} is={0} title={t.presses}>{t.pressesHow}</Step>
    <Step n={3} is={0} title={t.compares}><span className="flex flex-col gap-2">{t.comparesHow}<output className="font-mono text-xl font-semibold tracking-wider text-strong">{code}</output></span></Step>
  </ol>;
}

/** The way to a Chrome of the person's own: they say which computer has it, and what is waited for there its PC tells. `begun`: one that is on its way already. */
export function ConnectChrome({ pc, begun, onClose }: { pc: PcView; begun: OwnChrome | null; onClose: () => void }) {
  const [found, setFound] = useState<ChromeComputers | "failed" | null>(null), [looks, setLooks] = useState(0), [mine, setMine] = useState<{ id: string; name: string; browser?: string | undefined; offer?: ChromeOffer; until?: number } | null>(begun), [late, setLate] = useState(false), [busy, setBusy] = useState<string | null>(null), [failed, setFailed] = useState(false), [wanted, setWanted] = useState("chrome");
  const host = hostOf(pc), known = (id: string): OwnChrome | undefined => chromesIn(pcOf(pc))?.find((one) => one.id === id), one = mine && known(mine.id), stopped = one?.is === "stopped" || (late && !one), at = !one || stopped ? 0 : isConnected(one) ? STEPS.length : (STEPS as readonly string[]).indexOf(one.is);
  /** Which there are to choose from: a PC that says none knows Chrome alone. */
  const browsers = found !== null && found !== "failed" && found.browsers || [], picked = browsers.find(({ id }) => id === wanted);
  /** What is said of Chrome, of the browser that is meant here. */
  const its = (says: Parameters<typeof named>[1]): string => named(mine ? one?.browser ?? mine.browser : wanted === "chrome" ? undefined : picked?.name, says);
  /** That one comes here by itself: only to the PC that this page is of, whose address the page has. */
  const extensionOnly = found && found !== "failed" && found.extension && found.browsers?.length === 0;
  const comes = wanted === "chrome" && found !== null && found !== "failed" && found.extension === true && SERVED && pc.id === null;
  const act = async (what: ChromeChange, of: string, then?: (answer: Response) => Promise<void>): Promise<void> => {
    setBusy(of); setFailed(false);
    try { const answer = await ask(pc, what); if (!answer.ok) throw new Error(String(answer.status)); await then?.(answer); } catch { setFailed(true); } finally { setBusy(null); }
  };
  useEffect(() => {
    if (mine) return;
    let live = true;
    void ask(pc).then(async (answer) => ChromeComputers.parse(await answer.json())).catch(() => "failed" as const).then((all) => { if (live) setFound(all); });
    return () => { live = false; };
  }, [mine, pc.address, looks]);
  const closed = useRef(false), now = useRef(known);
  now.current = known;
  /** What is not connected yet ends with its window, also where the PC's list does not have it so far. By that list as it is now: this may have waited for the PC. What was offered is withdrawn: a Chrome may have come by it that the list does not have. */
  const leave = (id = mine?.id, isOffer = mine?.offer !== undefined): void => {
    const its = id === undefined ? undefined : now.current(id);
    if (id !== undefined && !(its && isConnected(its))) void ask(pc, { do: isOffer ? "withdraw" : "leave", chrome: id }).catch(() => {});
  };
  const offers = (): Promise<void> => {
    // the PC counts from when it was asked, or a little later
    const asked = Date.now();
    return act({ do: "offer" }, "", async (answer) => { const offer = ChromeOffer.parse(await answer.json()); if (closed.current) leave(offer.chrome, true); else { setLate(false); setMine({ id: offer.chrome, name: "", offer, until: asked + offer.ms }); } });
  };
  const alert = failed && <p role="alert" className="text-xs text-blocked">{t.notDone}</p>, only = <p className="flex gap-2.5 border-t border-hair pt-4 text-xs text-dim"><LockKeyhole size={14} className="mt-px flex-none" aria-hidden /><span className="min-w-0">{its((keep) => (mine?.offer || extensionOnly ? t.onlyOwn : t.only)(keep(host)))}</span></p>;
  return <Window title={!mine ? t.heading : stopped ? t.stopped : at === STEPS.length ? its((keep) => t.done(keep(one?.name ?? mine.name))) : mine.offer ? t.headingThis : t.heading} wide onClose={() => { closed.current = true; leave(); onClose(); }}
    foot={stopped ? <><button type="button" className={BTN} disabled={busy !== null} onClick={() => { leave(); setLate(false); setMine(null); }}>{t.other}</button><button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void (one ? act({ do: "again", chrome: one.id }, one.id) : offers())}>{t.again}</button></> : at === STEPS.length && <button type="button" className={BTN_PRIMARY} onClick={onClose}>{t.close}</button>}>
    <div className="flex min-h-0 flex-col gap-4 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
      {!mine ? <>
        {browsers.length > 1 && <div role="group" aria-label={t.which} className="flex flex-wrap items-center gap-2"><span className="mr-1 text-sm font-semibold text-strong">{t.which}</span>
          {browsers.map(({ id, name }) => <button key={id} type="button" className={`${BTN} aria-pressed:border-accent aria-pressed:bg-accent-soft aria-pressed:text-accent`} aria-pressed={id === wanted} disabled={busy !== null} onClick={() => { setWanted(id); setFailed(false); }}>{name}</button>)}</div>}
        <p className="text-text">{its(() => t.lead)}</p>
        {comes && (IN_CHROME ? <Card><Row icon={AppWindow} label={t.thisOne} note={t.thisNote}><button type="button" className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void offers()}>{busy === "" && <Spins />}{t.connectThis}</button></Row></Card> : ELSEWHERE && <p className="text-sm text-text">{t.itself(ELSEWHERE)}</p>)}
        {comes && !extensionOnly && <h3 className="pt-2 text-sm font-semibold text-strong">{t.elsewhere}</h3>}
        {comes && IN_CHROME && ELSEWHERE && <p className="text-xs text-dim">{t.itself(ELSEWHERE)}</p>}
        {extensionOnly ? (!comes || !IN_CHROME) && <p className="text-sm text-text">{t.openChrome}</p> : <p className="text-xs text-dim">{its(() => t.does)}</p>}
        {!found ? <Spins size={18} /> : found === "failed" ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-xs text-blocked"><span>{t.unlooked}</span><button type="button" className={BTN} onClick={() => { setFound(null); setLooks((n) => n + 1); }}>{t.again}</button></div>
          : extensionOnly ? null : found.computers.length === 0 ? <p className="text-sm text-text">{its((keep) => t.none(keep(host)))}</p> : <Computers all={found.computers} press={({ at: way, name }) => <button type="button" className={BTN} aria-label={`${t.connect}: ${name}`} disabled={busy !== null} onClick={() => void act({ do: "begin", at: way, ...wanted !== "chrome" && { browser: wanted } }, way, async (answer) => { const { chrome: id } = ChromeBegun.parse(await answer.json()); if (closed.current) leave(id); else setMine({ id, name, browser: wanted === "chrome" ? undefined : picked?.name }); })}>{busy === way && <Spins />}{t.connect}</button>} />}
        {alert}
        {!extensionOnly && <p className="text-xs text-dim">{t.others(host)}</p>}
        {only}
      </> : stopped ? <><p role="alert" className="text-text">{its((keep) => t.whys(keep(host))[one ? one.why ?? "other" : "late"])}</p>{alert}</> : mine.offer && !one ? <><Offered offer={mine.offer} until={mine.until ?? 0} onLate={() => setLate(true)} />{only}</> : at === STEPS.length ? <p className="text-text">{its(() => t.next)}</p> : <>
        <ol className="flex flex-col gap-4">
          <Step n={1} is={0 - at} title={t.reach(mine.name)}><Spins />{t.reaches}</Step>
          <Step n={2} is={1 - at} title={t.extension}>{its((keep) => t.extensionHow(keep(mine.name)))}</Step>
          <Step n={3} is={2 - at} title={t.allow}>{its((keep) => t.allowHow(keep(mine.name)))}</Step>
        </ol>
        {only}
      </>}
    </div>
  </Window>;
}

/** Which Chrome of the person's own is connected, who may use it, and its end. */
export function OwnChromes({ pc, watchOnly }: { pc: PcView; watchOnly: boolean }) {
  const all = chromesIn(pcOf(pc)), [connects, setConnects] = useState<{ begun: OwnChrome | null } | null>(null), [ends, setEnds] = useState<OwnChrome | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  if (!all) return null;
  const act = async (what: ChromeChange): Promise<void> => {
    setBusy(true); setFailed(false);
    try { if ((await ask(pc, what)).ok) setEnds(null); else setFailed(true); } catch { setFailed(true); } finally { setBusy(false); }
  };
  /** Asks before the end of that one, or no more. What came to nothing before that is not said of it. */
  const asksEnd = (one: OwnChrome | null): void => { setFailed(false); setEnds(one); };
  return <Card group="own-chrome" title={t.title}>
    {all.length === 0 && <Row icon={AppWindow} label={t.title} note={t.what}>{!watchOnly && <button type="button" className={BTN} disabled={pc.connection !== "live"} onClick={() => setConnects({ begun: null })}>{t.connect}</button>}</Row>}
    {all.map((one) => <Row key={one.id} icon={AppWindow} label={named(one.browser, (keep) => t.on(keep(one.name), one.profile && keep(one.profile)))}
      note={<><span className={`mr-1.5 inline-block size-1.75 rounded-full align-middle ${one.is === "ready" ? "bg-done" : "border border-dim"}`} aria-hidden />{named(one.browser, (keep) => one.is === "ready" ? t.ready : one.is !== "away" ? t.waits[one.is] : one.comes ? t.awayOwn : one.why ? t.whys(keep(hostOf(pc)))[one.why] : t.away)}</>}
      state={isConnected(one) && <div className="flex flex-col gap-1.5 rounded-md border border-hair px-3 py-2">
        <span className="text-xs text-dim">{one.panes.length ? t.may : t.nobody}</span>
        {one.panes.map((id) => { const pane = paneOf(pc, id); return pane && <span key={id} className="flex items-center gap-2 text-sm text-strong"><Mark agent={pane.agent} size={16} /><span className="min-w-0 flex-1 truncate">{pane.title}</span>{!watchOnly && <button type="button" className={`${BTN_GHOST} -my-1 text-xs`} disabled={busy} aria-label={t.forbidOf(pane.title)} onClick={() => void act({ do: "forbid", chrome: one.id, pane: id })}>{t.forbid}</button>}</span>; })}
      </div>}>
      {!watchOnly && one.is === "away" && !one.comes && <button type="button" className={BTN} disabled={busy} onClick={() => void act({ do: "again", chrome: one.id })}>{t.again}</button>}
      {!watchOnly && (isConnected(one) ? <button type="button" className={BTN} onClick={() => asksEnd(one)}><Unplug size={14} aria-hidden />{t.end}</button> : <button type="button" className={BTN} onClick={() => setConnects({ begun: one })}>{t.goOn}</button>)}
    </Row>)}
    {all.length > 0 && !watchOnly && <Row icon={Plus} label={t.more}><button type="button" className={BTN} disabled={pc.connection !== "live"} onClick={() => setConnects({ begun: null })}>{t.connect}</button></Row>}
    {failed && !ends && <p role="alert" className="px-4 py-2.5 text-xs text-blocked">{t.notDone}</p>}
    {connects && <ConnectChrome pc={pc} begun={connects.begun} onClose={() => setConnects(null)} />}
    {/* nothing closes there while nobody reaches it */}
    {ends && <Sure title={named(ends.browser, (keep) => t.endTitle(keep(ends.name)))} text={named(ends.browser, () => (ends.comes ? t.endOwn : t.endText)(ends.is === "away" ? 0 : ends.panes.filter((id) => { const page = paneOf(pc, id)?.page; return page?.chrome === ends.name && page.browser === ends.browser; }).length))} said={failed ? t.notDone : null} yes={t.end} busy={busy} act={() => void act({ do: "leave", chrome: ends.id })} onClose={() => asksEnd(null)} />}
  </Card>;
}
