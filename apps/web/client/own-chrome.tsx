import { AlertCircle, AppWindow, Check, ChevronDown, ChevronRight, Globe, LoaderCircle, LockKeyhole, MessageSquare, Monitor, Plus, Search, ShieldCheck, Unplug } from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { ChromeBegun, type ChromeChange, ChromeComputers, ChromeOffer, chromesIn, type OwnChrome } from "../../../packages/wire/v1.ts";
import { Mark } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { paneOf, pcOf } from "./pcs.ts";
import { AlertBox, Badge, BTN, BTN_GHOST, BTN_PRIMARY, CARD, Card, Fold, folded, Found, INPUT, Row, says, Segmented, Sought, Toggle, useSought } from "./settings-parts.tsx";
import { Sure } from "./sure.tsx";
import { use } from "./used.ts";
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
  return <li aria-current={is === 0 ? "step" : undefined} className={`flex gap-3 rounded-lg transition-colors ${is === 0 ? "border border-hair bg-box p-3.5 shadow-control" : "px-3.5 py-1.5"}`}>
    <span className={`grid size-6 flex-none place-items-center rounded-full text-xs font-semibold tabular-nums ${is < 0 ? "bg-done-soft text-done" : is === 0 ? "bg-primary text-on-primary" : "bg-key text-dim"}`}>{is < 0 ? <Check size={14} aria-label={t.ready} /> : n}</span>
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5"><b className={`text-sm font-semibold ${is > 0 ? "text-dim" : "text-strong"}`}>{title}</b>{is === 0 && <div className="flex gap-2 text-xs leading-relaxed text-dim">{children}</div>}</div>
  </li>;
}
/** What they have to find there, drawn: a window with the button in it. The words beside it say the same. */
function Drawn({ n, press, children }: { n?: number; press: string; children?: ReactNode }) {
  return <span className="pointer-events-none flex min-w-0 flex-1 basis-44 select-none flex-col overflow-hidden rounded-md border border-hair bg-frame" aria-hidden="true">
    <span className="flex h-4 flex-none items-center gap-1 border-b border-hair bg-well px-1.5">{[0, 1, 2].map((dot) => <span key={dot} className="size-1.25 rounded-full bg-line-strong" />)}</span>
    <span className="flex flex-1 flex-col justify-between gap-2 p-2.5">
      <span className="flex min-w-0 flex-col gap-1.5 text-xs font-medium text-strong">{children}</span>
      <span className="flex items-center justify-end gap-1.5">
        {n !== undefined && <span className="grid size-4 flex-none place-items-center rounded-full bg-key text-2xs font-semibold text-strong tabular-nums">{n}</span>}
        <span data-press="" className="min-w-0 rounded-full bg-primary px-2.5 py-1 text-2xs font-semibold text-on-primary">{press}</span>
      </span>
    </span>
  </span>;
}
/** Words of that window that nobody has to read. */
const Line = ({ wide }: { wide: string }) => <span className={`h-1.25 rounded-full bg-key ${wide}`} />;
const Spins = ({ size = 14 }: { size?: number }) => <LoaderCircle size={size} className="mt-px flex-none animate-spin text-accent" aria-hidden="true" />;

type Computer = ChromeComputers["computers"][number];
/** With more of them a field finds one, and those of which nobody knows whether they are on are folded: somebody may have a hundred servers in there. */
const FEW = 10;
/** The computers that may have it, first those that are on. `press`: what stands beside each. */
function Computers({ all, press }: { all: readonly Computer[]; press: (one: Computer) => ReactNode }) {
  const [text, setText] = useState(""), words = folded(text).split(/\s+/).filter(Boolean), more = ({ here, detail }: Computer): string | null => here ? t.here : detail;
  const on = all.filter((one) => one.on), first = on.length > 0 ? on : all.slice(0, FEW), rest = all.filter((one) => !first.includes(one));
  const rowOf = (one: Computer): ReactNode => <li key={one.at} className="flex min-h-12 items-center gap-3 px-3.5 py-2 touch:min-h-14.5">
    <span className={`grid size-7 flex-none place-items-center rounded-md ${one.on ? "bg-done-soft text-done" : "bg-key text-dim"}`} aria-hidden="true"><Monitor size={14} /></span>
    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <b className="truncate text-sm font-medium text-strong">{one.name}</b>
        {one.here && <Badge tone="accent">{t.here}</Badge>}
      </span>
      {!one.here && one.detail && one.detail !== one.name && <span className="truncate text-xs text-dim">{one.detail}</span>}
    </span>
    {press(one)}
  </li>;
  const groupBar = (title: string): ReactNode => <div className="bg-well px-3.5 py-1.5 text-2xs font-semibold tracking-[.05em] text-dim">{title}</div>;
  const found = words.length > 0 && all.filter((one) => says(words, one.name, more(one)));
  return <>
    {all.length > FEW && <span className="relative flex flex-none items-center"><Search size={16} className="pointer-events-none absolute left-3 text-dim" aria-hidden="true" /><input type="search" className={`${INPUT} w-full pl-9`} value={text} placeholder={t.find} aria-label={t.find} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => setText(event.target.value)}
      onKeyDown={(event) => { if (event.key === "Escape" && text !== "" && !event.nativeEvent.isComposing) { event.stopPropagation(); setText(""); } }} /></span>}
    {found ? found.length > 0 ? <div className={`${CARD} overflow-hidden`}><ul className="divide-y divide-hair">{found.map(rowOf)}</ul></div> : <p role="status" className="px-1 text-sm text-dim">{t.nothingFound}</p>
      : all.length > FEW ? <>
        <div className={`${CARD} overflow-hidden`}>
          {on.length > 0 && rest.length > 0 && groupBar(t.isOn)}
          <ul className="divide-y divide-hair">{first.map(rowOf)}</ul>
        </div>
        {rest.length > 0 && <Fold title={t.rest(rest.length)}><div className={`${CARD} overflow-hidden`}><ul className="divide-y divide-hair">{rest.map(rowOf)}</ul></div></Fold>}
      </> : <div className={`${CARD} overflow-hidden`}>
        {on.length > 0 && rest.length > 0 && groupBar(t.isOn)}
        <ul className="divide-y divide-hair">{first.map(rowOf)}</ul>
        {rest.length > 0 && <>
          {groupBar(t.rest(rest.length))}
          <ul className="divide-y divide-hair">{rest.map(rowOf)}</ul>
        </>}
      </div>}
  </>;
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
  return <ol className="flex flex-col gap-2.5">
    <Step n={1} is={0} title={t.adds}><a {...use("chrome_how")} href="https://github.com/ovis-sh/ovis/tree/main/apps/browser-extension#try-it" target="_blank" rel="noreferrer" className="text-accent underline">{t.addsHow}</a></Step>
    <Step n={2} is={0} title={t.presses}>{t.pressesHow}</Step>
    <Step n={3} is={0} title={t.compares}><span className="flex flex-col items-start gap-2">{t.comparesHow}<output className="rounded-md border border-hair bg-well px-3.5 py-1.5 font-mono text-xl font-semibold tracking-widest text-strong shadow-sunk">{code}</output></span></Step>
  </ol>;
}

/** The way to a Chrome of the person's own: they say which computer has it, and what is waited for there its PC tells. `begun`: one that is on its way already. */
export function ConnectChrome({ pc, begun, onClose }: { pc: PcView; begun: OwnChrome | null; onClose: () => void }) {
  const [found, setFound] = useState<ChromeComputers | "failed" | null>(null), [looks, setLooks] = useState(0), [mine, setMine] = useState<{ id: string; name: string; browser?: string | undefined; offer?: ChromeOffer; until?: number } | null>(begun), [late, setLate] = useState(false), [busy, setBusy] = useState<string | null>(null), [failed, setFailed] = useState(false), [wanted, setWanted] = useState("chrome"), [elsewhere, setElsewhere] = useState(false);
  const host = hostOf(pc), known = (id: string): OwnChrome | undefined => chromesIn(pcOf(pc))?.find((one) => one.id === id), one = mine && known(mine.id), stopped = one?.is === "stopped" || (late && !one), at = !one || stopped ? 0 : isConnected(one) ? STEPS.length : (STEPS as readonly string[]).indexOf(one.is);
  /** Which there are to choose from: a PC that says none knows Chrome alone. */
  const browsers = found !== null && found !== "failed" && found.browsers || [], picked = browsers.find(({ id }) => id === wanted);
  /** What is said of Chrome, of the browser that is meant here. */
  const its = (says: Parameters<typeof named>[1]): string => named(mine ? one?.browser ?? mine.browser : wanted === "chrome" ? undefined : picked?.name, says);
  /** That one comes here by itself: only to the PC that this page is of, whose address the page has. */
  const comes = wanted === "chrome" && found !== null && found !== "failed" && found.extension === true && SERVED && pc.id === null;
  /** This page's own Chrome stands first then, and the computers come once somebody asks for them. */
  const here = comes && IN_CHROME;
  /** A PC that reaches no computer by itself, as one with Windows: a Chrome comes there by the extension or not at all. */
  const extensionOnly = found !== null && found !== "failed" && found.extension === true && found.browsers?.length === 0, lists = !extensionOnly && (!here || elsewhere);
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
  const alert = failed && <div className={CARD}><AlertBox message={t.notDone} /></div>;
  const only = <div className="flex flex-col gap-1 rounded-lg bg-well px-3.5 py-3 shadow-sunk">
    <p className="flex gap-2.5 text-xs leading-relaxed text-dim"><LockKeyhole size={14} className="mt-0.5 flex-none text-dim" aria-hidden="true" /><span className="min-w-0">{its(() => t.brief)}</span></p>
    <div className="-mx-4.25 -mb-1"><Fold title={t.details}><p className="px-4.25 pb-1 text-xs leading-relaxed text-dim">{its((keep) => (mine?.offer || extensionOnly ? t.onlyOwn : t.only)(keep(host)))}</p></Fold></div>
  </div>;
  // what is looked for in the settings behind this is not looked for here
  return <Sought.Provider value={[]}><Window title={!mine ? t.heading : stopped ? t.stopped : at === STEPS.length ? its((keep) => t.done(keep(one?.name ?? mine.name))) : mine.offer ? t.headingThis : t.heading} wide onClose={() => { closed.current = true; leave(); onClose(); }}
    foot={stopped ? <><button type="button" {...use("chrome_other")} className={BTN} disabled={busy !== null} onClick={() => { leave(); setLate(false); setMine(null); }}>{t.other}</button><button type="button" {...use("trouble_again")} className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void (one ? act({ do: "again", chrome: one.id }, one.id) : offers())}>{t.again}</button></> : at === STEPS.length && <button type="button" className={BTN_PRIMARY} onClick={onClose}>{t.close}</button>}>
    <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto overscroll-contain px-5 pt-1 pb-5">
      {!mine ? <>
        {browsers.length > 1 && <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-[.05em] text-dim">{t.which}</span>
          <Segmented label={t.which} value={wanted} disabled={busy !== null} options={browsers.map(({ id, name }) => ({ value: id, label: name }))} onChange={(id) => { setWanted(id); setFailed(false); }} />
        </div>}
        {here && <div className="flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-hair bg-box p-3.5 shadow-control">
            <div className="flex min-w-0 flex-1 items-start gap-3">
              <span className="grid size-8 flex-none place-items-center rounded-md bg-accent-soft text-accent" aria-hidden="true"><AppWindow size={16} /></span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5"><b className="text-sm font-semibold text-strong">{t.thisOne}</b><Badge tone="done">{t.autoReconnect}</Badge></span>
                <span className="text-xs text-dim">{t.thisNote}</span>
              </span>
            </div>
            <button type="button" {...use("chrome_connect_this")} className={BTN_PRIMARY} disabled={busy !== null} onClick={() => void offers()}>{busy === "" && <Spins />}{t.connectThis}</button>
          </div>
          {!extensionOnly && <div className="flex items-center justify-between gap-3 rounded-lg border border-hair bg-frame px-3.5 py-2.5 shadow-edge">
            <span className="flex min-w-0 items-center gap-3">
              <span className="grid size-8 flex-none place-items-center rounded-md bg-key text-dim" aria-hidden="true"><Monitor size={15} /></span>
              <span className="flex min-w-0 flex-col"><b className="text-sm font-medium text-strong">{t.elsewhere}</b><span className="text-xs text-dim">{t.overSsh}</span></span>
            </span>
            <button type="button" {...use("chrome_choose")} className={`${BTN} aria-expanded:border-accent aria-expanded:bg-accent-soft aria-expanded:text-accent`} aria-expanded={elsewhere} onClick={() => setElsewhere(!elsewhere)}>{t.choose}<ChevronDown size={14} className={`transition-transform ${elsewhere ? "rotate-180" : ""}`} aria-hidden="true" /></button>
          </div>}
        </div>}
        {extensionOnly && <>
          {!here && <p className="text-sm text-text">{t.openChrome}</p>}
          {comes && ELSEWHERE && <p className="px-1 text-xs text-dim">{t.itself(ELSEWHERE)}</p>}
        </>}
        {lists && <>
          {found && found !== "failed" && <div className="flex flex-col gap-2 rounded-lg bg-well px-3.5 py-2.5 shadow-sunk">
            <span className="text-sm font-semibold text-strong">{its(() => t.lead)}</span>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-dim">
              {t.sshSteps.map((step, i) => <span key={i} className="inline-flex items-center gap-1.5">
                {i > 0 && <ChevronRight size={12} className="text-dim" aria-hidden="true" />}
                <span className="grid size-4 flex-none place-items-center rounded-full bg-key text-2xs font-semibold text-strong tabular-nums">{i + 1}</span>
                <span>{its(() => step)}</span>
              </span>)}
            </div>
            <p className="flex items-center gap-1.5 text-xs font-medium text-strong"><Monitor size={14} className="flex-none text-accent" aria-hidden="true" />{t.atScreen}</p>
          </div>}
          {comes && ELSEWHERE && <p className="px-1 text-xs text-dim">{t.itself(ELSEWHERE)}</p>}
          {!found ? <div className="flex justify-center py-4"><Spins size={18} /></div> : found === "failed" ? <div className={CARD}><AlertBox message={t.unlooked} retryLabel={t.again} onRetry={() => { setFound(null); setLooks((n) => n + 1); }} /></div>
            : found.computers.length === 0 ? <p className="rounded-lg border border-hair bg-frame px-3.5 py-3 text-sm text-dim">{its((keep) => t.none(keep(host)))}</p> : <Computers all={found.computers} press={({ at: way, name }) => <button type="button" {...use("chrome_begin")} className={BTN} aria-label={`${t.connect}: ${name}`} disabled={busy !== null} onClick={() => void act({ do: "begin", at: way, ...wanted !== "chrome" && { browser: wanted } }, way, async (answer) => { const { chrome: id } = ChromeBegun.parse(await answer.json()); if (closed.current) leave(id); else setMine({ id, name, browser: wanted === "chrome" ? undefined : picked?.name }); })}>{busy === way && <Spins />}{t.connect}</button>} />}
          {found && found !== "failed" && <Fold key={String(found.computers.length === 0)} title={t.missing} open={found.computers.length === 0}><p className="px-4.25 text-xs leading-relaxed text-dim">{t.others(host)}</p></Fold>}
        </>}
        {alert}
        {only}
      </> : stopped ? <><div role="alert" className="flex gap-2.5 rounded-lg bg-blocked-soft px-3.5 py-3 text-sm text-strong"><AlertCircle size={16} className="mt-0.5 flex-none text-blocked" aria-hidden="true" /><span className="min-w-0 leading-relaxed">{its((keep) => t.whys(keep(host))[one ? one.why ?? "other" : "late"])}</span></div>{alert}</> : mine.offer && !one ? <><Offered offer={mine.offer} until={mine.until ?? 0} onLate={() => setLate(true)} />{only}</> : at === STEPS.length ? <div className="flex items-start gap-3 rounded-lg bg-done-soft px-3.5 py-3 text-sm text-strong">
        <span className="mt-0.5 grid size-5 flex-none place-items-center rounded-full bg-done text-on-primary" aria-hidden="true"><Check size={13} /></span>
        <p className="min-w-0 leading-relaxed">{its(() => t.next)}</p>
      </div> : <>
        <ol className="flex flex-col gap-2">
          <Step n={1} is={0 - at} title={t.reach(mine.name)}><Spins /><span>{t.reaches}</span></Step>
          <Step n={2} is={1 - at} title={t.extension}><span className="flex min-w-0 flex-1 flex-col gap-2.5">
            <span>{its((keep) => t.extensionHow(keep(mine.name)))}</span>
            <span className="flex flex-wrap gap-2">
              <Drawn n={1} press={its(() => t.store)}>Playwright Extension<Line wide="w-3/5" /></Drawn>
              <Drawn n={2} press={t.confirms}><Line wide="w-4/5" /><Line wide="w-3/5" /></Drawn>
            </span>
            {(one?.browser ?? mine.browser) !== undefined && <span>{its(t.covered)}</span>}
          </span></Step>
          <Step n={3} is={2 - at} title={t.allow}><span className="flex min-w-0 flex-1 flex-col gap-2.5">
            <span>{its((keep) => t.allowHow(keep(mine.name)))}</span>
            <span className="flex"><Drawn press="Allow"><Line wide="w-4/5" /><Line wide="w-3/5" /><Line wide="w-2/3" /></Drawn></span>
          </span></Step>
        </ol>
        {only}
      </>}
    </div>
  </Window></Sought.Provider>;
}

/** Which browser an agent works in unless it is told otherwise, and what the person's own is for: side-by-side comparison cards. */
export function WhichBrowser({ pc }: { pc: PcView }) {
  const its = pcOf(pc), all = chromesIn(its), words = useContext(Sought);
  if (!its?.browses || !all) return null;
  const ready = all.filter((one) => one.is === "ready" && !one.paused).length, paused = all.filter((one) => isConnected(one) && one.paused).length;
  const pending = all.filter((one) => !isConnected(one) && one.is !== "stopped").length;
  const away = all.filter((one) => one.is === "away" && !one.paused).length;
  const found = words.length > 0 && says(words, t.guide);
  const mineStatus = ready > 0 ? { dot: "bg-done", text: "text-done", label: t.mineReady(ready, away) }
    : pending > 0 ? { dot: "bg-accent", text: "text-accent", label: t.pending }
    : paused > 0 && away === 0 ? { dot: "bg-line-strong", text: "text-dim", label: t.paused }
    : away > 0 ? { dot: "bg-notice", text: "text-notice", label: t.off }
    : { dot: "bg-line-strong", text: "text-dim", label: t.notConnected };
  const mineIcons = [Check, ShieldCheck, Check] as const, mineIconTones = ["text-done", "text-accent", "text-done"] as const;
  const cards = <div className="grid grid-cols-2 gap-2 rounded-lg border border-hair bg-well p-1.5 shadow-sunk max-[540px]:grid-cols-1">
    <Found text={[t.ovis, t.usual, t.ovisWho, t.ovisReady, ...t.ovisPoints]}>
      <div className="flex h-full flex-col gap-2 rounded-md border border-hair bg-box p-3 shadow-control">
        <div className="flex items-center gap-2">
          <span className="grid size-6.5 flex-none place-items-center rounded-md bg-accent-soft text-accent" aria-hidden="true"><Globe size={14} /></span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"><b className="text-sm font-semibold text-strong">{t.ovis}</b><Badge tone="accent">{t.usual}</Badge></span>
        </div>
        <p className="text-xs font-medium text-text">{t.ovisWho}</p>
        <ul className="flex flex-col gap-1 text-xs text-dim">
          {t.ovisPoints.map((point, i) => <li key={i} className="flex items-start gap-2"><Check size={13} className="mt-0.5 flex-none text-done" aria-hidden="true" /><span className="min-w-0">{point}</span></li>)}
        </ul>
        <div className="mt-auto flex items-center gap-1.5 border-t border-hair pt-2 text-xs font-medium text-done">
          <span className="size-1.75 flex-none rounded-full bg-done" aria-hidden="true" />
          <span>{t.ovisReady}</span>
        </div>
      </div>
    </Found>
    <Found text={[t.mine, t.asNeeded, t.mineWho, mineStatus.label, ...t.minePoints]}>
      <div className={`flex h-full flex-col gap-2 rounded-md border border-hair p-3 ${ready > 0 ? "bg-box shadow-control" : "bg-frame shadow-edge"}`}>
        <div className="flex items-center gap-2">
          <span className={`grid size-6.5 flex-none place-items-center rounded-md ${ready > 0 ? "bg-done-soft text-done" : "bg-key text-dim"}`} aria-hidden="true"><AppWindow size={14} /></span>
          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5"><b className="text-sm font-semibold text-strong">{t.mine}</b><Badge>{t.asNeeded}</Badge></span>
        </div>
        <p className="text-xs font-medium text-text">{t.mineWho}</p>
        <ul className="flex flex-col gap-1 text-xs text-dim">
          {t.minePoints.map((point, i) => { const Icon = mineIcons[i]!; return <li key={i} className="flex items-start gap-2"><Icon size={13} className={`mt-0.5 flex-none ${mineIconTones[i]}`} aria-hidden="true" /><span className="min-w-0">{point}</span></li>; })}
        </ul>
        <div className={`mt-auto flex items-center gap-1.5 border-t border-hair pt-2 text-xs font-medium ${mineStatus.text}`}>
          <span className={`size-1.75 flex-none rounded-full ${mineStatus.dot}`} aria-hidden="true" />
          <span>{mineStatus.label}</span>
        </div>
      </div>
    </Found>
  </div>;
  return <section data-group="which-browser" data-found={found ? "" : undefined} tabIndex={-1} className="flex min-w-0 flex-col gap-2 outline-none">
    <h2 className="px-4 text-xs font-semibold text-dim">{t.guide}</h2>
    {found ? <Sought.Provider value={[]}>{cards}</Sought.Provider> : cards}
  </section>;
}

/** Inline 3-step indicator for a browser that is mid-connection. */
function StepPills({ is, browser }: { is: OwnChrome["is"]; browser?: string | undefined }) {
  const idx = (STEPS as readonly string[]).indexOf(is);
  if (idx < 0) return null;
  return <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
    <span className="inline-flex items-center gap-1.5">
      <span className="inline-flex items-center gap-1" aria-hidden="true">
        {STEPS.map((step, i) => <span key={step} className={`h-1.5 rounded-full ${i < idx ? "w-3 bg-done" : i === idx ? "w-4 bg-accent" : "w-2 bg-line-strong"}`} />)}
      </span>
      <span className="font-medium text-text tabular-nums">{t.stepOf(idx + 1, STEPS.length)}</span>
    </span>
    <span>{named(browser, () => t.waits[is as keyof typeof t.waits])}</span>
  </span>;
}

/** Which Chrome of the person's own is connected, who may use it, and its end. */
export function OwnChromes({ pc, watchOnly }: { pc: PcView; watchOnly: boolean }) {
  const all = chromesIn(pcOf(pc)), [connects, setConnects] = useState<{ begun: OwnChrome | null } | null>(null), [ends, setEnds] = useState<OwnChrome | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), sought = useSought();
  if (!all) return null;
  const act = async (what: ChromeChange): Promise<void> => {
    setBusy(true); setFailed(false);
    try { if ((await ask(pc, what)).ok) setEnds(null); else setFailed(true); } catch { setFailed(true); } finally { setBusy(false); }
  };
  /** Asks before the end of that one, or no more. What came to nothing before that is not said of it. */
  const asksEnd = (one: OwnChrome | null): void => { setFailed(false); setEnds(one); };
  const addButton = !watchOnly && all.length > 0 && <button type="button" {...use("chrome_connect")} className={`${BTN_GHOST} text-xs`} disabled={pc.connection !== "live"} onClick={() => setConnects({ begun: null })}><Plus size={14} aria-hidden="true" />{t.connect}</button>;
  return <Card group="own-chrome" title={t.title} count={all.length > 0 ? all.length : undefined} tools={addButton}>
    {all.length === 0 && <Row label={t.start} note={t.what}>{!watchOnly && <button type="button" {...use("chrome_connect")} className={BTN_PRIMARY} disabled={pc.connection !== "live"} onClick={() => setConnects({ begun: null })}>{t.connect}</button>}</Row>}
    {all.map((one) => {
      const pendingStep = !isConnected(one) && one.is !== "stopped";
      return <Row key={one.id} keywords={pendingStep ? named(one.browser, () => t.waits[one.is as keyof typeof t.waits]) : undefined}
        label={<span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{named(one.browser, (keep) => t.on(keep(one.name)))}</span>
          {one.profile && <Badge>{t.profile(one.profile)}</Badge>}
          {isConnected(one) && one.paused && <Badge>{t.paused}</Badge>}
          {one.is !== "stopped" && !(one.is === "ready" && one.paused) && <Badge tone={one.is === "ready" ? "done" : one.is === "away" ? "warn" : "accent"}>{one.is === "ready" ? t.ready : one.is === "away" ? t.off : t.pending}</Badge>}
        </span>}
        note={one.is === "ready" ? one.paused ? t.pausedHow : one.panes.length === 0 && <span className="inline-flex items-center gap-1.5"><MessageSquare size={12} className="flex-none text-dim" aria-hidden="true" /><span>{named(one.browser, () => one.always ? t.asksNobody : t.use)}</span></span>
          : pendingStep ? <StepPills is={one.is} browser={one.browser} />
          : named(one.browser, (keep) => one.is !== "away" ? t.waits[one.is as keyof typeof t.waits] : one.comes ? t.awayOwn : one.why ? t.whys(keep(hostOf(pc)))[one.why] : t.away)}
        state={isConnected(one) && (one.panes.length > 0 || one.always !== undefined) && <div className="flex flex-col gap-1.5 rounded-md bg-well px-3 py-2 shadow-sunk">
          {/* an older PC asks each time */}
          {one.always !== undefined && <span className="flex items-center gap-2 text-sm text-strong"><span className="min-w-0 flex-1">{t.asksFirst}</span><Toggle label={named(one.browser, (keep) => `${t.asksFirst}: ${t.on(keep(one.name))}`)} checked={!one.always} disabled={busy || watchOnly} onChange={(on) => void act({ do: on ? "asks" : "always", chrome: one.id })} /></span>}
          {one.panes.length > 0 && <span className="text-2xs font-semibold tracking-[.05em] text-dim">{t.may}</span>}
          {one.panes.map((id) => { const pane = paneOf(pc, id); return pane && <span key={id} className="flex items-center gap-2 text-sm text-strong"><Mark agent={pane.agent} size={16} /><span className="min-w-0 flex-1 truncate">{pane.title}</span>{/* it would come in again at once */ !one.always && !watchOnly && <button type="button" {...use("chrome_forbid")} className={`${BTN_GHOST} -my-1 px-2 text-xs text-dim hover:text-strong`} disabled={busy} aria-label={t.forbidOf(pane.title)} onClick={() => void act({ do: "forbid", chrome: one.id, pane: id })}>{t.forbid}</button>}</span>; })}
        </div>}>
        {!watchOnly && one.is === "away" && !one.comes && <button type="button" {...use("trouble_again")} className={BTN} disabled={busy} onClick={() => void act({ do: "again", chrome: one.id })}>{t.again}</button>}
        {!watchOnly && (isConnected(one) ? <>
          <button type="button" {...use("chrome_end")} className={`${BTN_GHOST} text-dim hover:text-strong`} disabled={busy} onClick={() => asksEnd(one)}><Unplug size={14} aria-hidden="true" />{t.end}</button>
          {/* an older PC cannot pause one */}
          {one.paused !== undefined && <Toggle label={named(one.browser, (keep) => t.agents(keep(one.name)))} checked={!one.paused} disabled={busy} onChange={(on) => void act({ do: on ? "resume" : "pause", chrome: one.id })} />}
        </> : <button type="button" {...use("chrome_go_on")} className={BTN_PRIMARY} onClick={() => setConnects({ begun: one })}>{t.goOn}</button>)}
      </Row>;
    })}
    {/* a card shows no tools while something is looked for */}
    {sought && all.length > 0 && !watchOnly && <Row label={t.start}><button type="button" {...use("chrome_connect")} className={BTN} disabled={pc.connection !== "live"} onClick={() => setConnects({ begun: null })}>{t.connect}</button></Row>}
    {failed && !ends && <AlertBox message={t.notDone} />}
    {connects && <ConnectChrome pc={pc} begun={connects.begun} onClose={() => setConnects(null)} />}
    {/* nothing closes there while nobody reaches it */}
    {ends && <Sure title={named(ends.browser, (keep) => t.endTitle(keep(ends.name)))} text={named(ends.browser, () => (ends.comes ? t.endOwn : t.endText)(ends.is === "away" ? 0 : ends.panes.filter((id) => { const page = paneOf(pc, id)?.page; return page?.chrome === ends.name && page.browser === ends.browser; }).length))} said={failed ? t.notDone : null} yes={t.end} busy={busy} act={() => void act({ do: "leave", chrome: ends.id })} onClose={() => asksEnd(null)} />}
  </Card>;
}
