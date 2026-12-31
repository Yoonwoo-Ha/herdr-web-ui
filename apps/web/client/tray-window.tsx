import { type MouseEvent, type ReactNode, StrictMode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Root } from "react-dom/client";
import type { OvisApp } from "../../../packages/wire/desktop-app.ts";
import { alertTrouble } from "./alerts.ts";
import { bringByApp } from "./app-alerts.ts";
import { FRESH_MS } from "./card.tsx";
import { Drafts } from "./drafts.ts";
import { Held } from "./held.tsx";
import { later } from "./later.ts";
import { letters } from "./letters.ts";
import { News } from "./news.ts";
import { answerTo, Outbox } from "./outbox.ts";
import { newerPage } from "./page.ts";
import { Mark, StatusSign } from "./parts.tsx";
import { inNeed, isAway, linkTo, linkToAsked, ownOf, panesOf, pcOf, Pcs, questionIn, shownOf, workspacesOf } from "./pcs.ts";
import { ReadMarks, standOf } from "./read.ts";
import { groupIn } from "./screens/agent-row.tsx";
import { keyOf, type Place } from "./screens/rows.tsx";
import { followPc, settings } from "./settings.ts";
import { taking } from "./taking.ts";
import { use } from "./used.ts";
import { isOutdated, language, t } from "./words.ts";

/**
 * The small window under the sign of the desktop app in the tray: who waits for somebody, to be answered there, how the others
 * stand, and the app's own few switches. It is there from the app's start, mostly out of sight, and so it is also what has the
 * app show the alerts of this device and say how many wait. The app's large window comes and goes beside it.
 */

const WORDS = {
  en: { nobody: "No agent is waiting for you.", open: "Open Ovis", quit: "Quit", goesOn: "Agents go on without the app.", update: (version: string) => `Restart to update to ${version}`, more: (n: number) => `${n} more`, away: "Ovis on this PC does not answer." },
  ko: { nobody: "기다리는 에이전트가 없어요.", open: "Ovis 열기", quit: "종료", goesOn: "앱을 꺼도 에이전트는 계속 일해요.", update: (version: string) => `다시 시작해서 ${version}로 업데이트`, more: (n: number) => `${n}개 더`, away: "이 PC의 Ovis가 답하지 않아요." },
  ja: { nobody: "待っているエージェントはありません。", open: "Ovis を開く", quit: "終了", goesOn: "アプリを終了してもエージェントは動き続けます。", update: (version: string) => `再起動して ${version} に更新`, more: (n: number) => `ほか ${n} 件`, away: "この PC の Ovis が応答しません。" },
  zh: { nobody: "没有 Agent 在等你。", open: "打开 Ovis", quit: "退出", goesOn: "退出应用后 Agent 仍会继续工作。", update: (version: string) => `重新启动以更新到 ${version}`, more: (n: number) => `还有 ${n} 个`, away: "此电脑上的 Ovis 没有响应。" },
}[language];

/** So many of those that wait for nobody have a row of their own. */
const MOST_OTHERS = 5;
const useCard = later(() => import("./chat/card.tsx"), "first"), useAwake = later(() => import("./settings-awake.tsx"));

type Tray = NonNullable<OvisApp["tray"]>;
interface Given { all: Pcs; outbox: Outbox; drafts: Drafts; read: ReadMarks; app: OvisApp; tray: Tray }

export async function begin(root: Root, app: OvisApp, tray: Tray): Promise<void> {
  const [outbox, drafts, read] = await Promise.all([Outbox.open(), Drafts.open(), ReadMarks.open()]), all = new Pcs(new Map());
  const warn = (error: unknown): void => { console.warn(error); };
  const takes = taking(() => import("./taken.ts"), async () => await newerPage() !== undefined);
  let live = "", said: number | undefined;
  const hear = (): void => {
    const pcs = all.views(), own = ownOf(pcs), now = pcs.filter(({ connection }) => connection === "live").map(({ address }) => address).join("|");
    followPc(own);
    takes(own.connection === "live" ? pcOf(own)?.settings : undefined);
    if (now !== live) { live = now; outbox.wake(); if (now) void renew(); }
    const waiting = own.connection === "signed_out" ? 0 : inNeed(pcs);
    if (waiting !== said) app.tell(said = waiting);
  };
  /** Its PC was updated, or somebody reads another language now. */
  const renew = async (): Promise<void> => { if (document.hidden && (isOutdated() || await newerPage() !== undefined)) location.reload(); };
  document.addEventListener("visibilitychange", () => { if (document.hidden) void renew(); else { all.wake(); outbox.wake(); } });
  window.addEventListener("online", () => { all.wake(true); outbox.wake(); });
  all.subscribe(hear);
  hear();
  // the large window says what a screen reader is to hear
  const news = new News(all, outbox, () => {}, settings.sound ? import("./sound.ts").catch(() => null) : null, [], undefined);
  bringByApp(news, all, app);
  alertTrouble().catch(warn);
  useCard.get().catch(warn);
  letters().catch(warn);
  // it is there from the app's start: only once somebody has it before them is it used
  const seen = (): void => { if (document.hidden) return; document.removeEventListener("visibilitychange", seen); later(() => import("./count.tsx")).want(); };
  document.addEventListener("visibilitychange", seen);
  seen();
  root.render(<StrictMode><Held as="page"><Window {...{ all, outbox, drafts, read, app, tray }} /></Held></StrictMode>);
}

function Window({ all, outbox, drafts, read, app, tray }: Given) {
  const pcs = useSyncExternalStore(all.subscribe, all.views), marks = useSyncExternalStore(read.subscribe, read.panes), own = ownOf(pcs), many = pcs.length > 1;
  const groupOf = groupIn(({ pc, pane }) => standOf(marks, `${pc.address}|${pane.id}`, pane));
  const places: Place[] = shownOf(pcs).filter((pc) => !isAway(pcs, pc)).flatMap((pc) => workspacesOf(pc).flatMap((workspace) => panesOf(pc, workspace).filter(({ agent }) => agent).map((pane) => ({ pc, workspace, pane }))));
  const waiting = places.filter((place) => groupOf(place) === "blocked"), others = (["done", "working"] as const).flatMap((group) => places.filter((place) => groupOf(place) === group));
  /** The one whose question is unfolded: the first, until somebody chooses another. */
  const [chosen, choose] = useState<string>(), open = waiting.find((place) => keyOf(place) === chosen) ?? waiting.find(({ pc, pane }) => questionIn(pc, pane.id)) ?? waiting[0];
  const [version, setVersion] = useState<string | null>(null), awake = useAwake(), box = useRef<HTMLDivElement>(null), foot = useRef<HTMLDivElement>(null);
  useEffect(() => tray.onUpdate(setVersion), [tray]);
  useEffect(() => {
    const close = ({ key, isComposing }: KeyboardEvent): void => { if (key === "Escape" && !isComposing) tray.hide(); };
    addEventListener("keydown", close);
    return () => removeEventListener("keydown", close);
  }, [tray]);
  // out of sight nothing is drawn, and its height is asked for all the same: the window is to come up as high as it has to be
  const height = useRef(0), measure = (): void => { const now = Math.ceil(box.current!.getBoundingClientRect().height + foot.current!.getBoundingClientRect().height); if (now !== height.current) tray.fits(height.current = now); };
  useLayoutEffect(measure);
  useEffect(() => {
    const grown = new ResizeObserver(measure);
    for (const part of [box.current!, foot.current!]) grown.observe(part);
    return () => grown.disconnect();
  }, []);
  /** What is behind a link is for the large window, or for a browser. */
  const lead = (event: MouseEvent): void => {
    const link = (event.target as Element).closest<HTMLAnchorElement>("a[href]");
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    if (link.origin === location.origin) app.show(link.pathname + link.search + link.hash); else window.open(link.href, "_blank", "noopener");
  };
  const row = "flex min-h-8.5 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-strong hover:bg-hover";
  // what the app itself does stays in sight, however much there is above it
  return <div className="flex h-full flex-col bg-pop text-text" onClickCapture={lead}><div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]"><div ref={box} className="flex flex-col pt-2">
    {waiting.length > 0 ? <section className="flex flex-col gap-1" aria-label={t.groups.blocked}>
      <h1 className="flex gap-1.5 px-4 pt-1 pb-1 text-xs font-semibold text-blocked">{t.groups.blocked}<span className="tabular-nums">{waiting.length}</span></h1>
      {waiting.map((place) => <Waits key={keyOf(place)} place={place} many={many} open={place === open} choose={() => choose(keyOf(place))} outbox={outbox} drafts={drafts} />)}
    </section> : <p className="px-4 pt-2 pb-2 text-sm text-dim" role="status">{own.connection === "lost" && !own.brief ? WORDS.away : own.connection === "connecting" ? t.connection.connecting : WORDS.nobody}</p>}
    {others.length > 0 && <ul className="mt-1 px-1.5">
      {others.slice(0, MOST_OTHERS).map((place) => <li key={keyOf(place)}><a {...use("tray_agent")} href={linkTo(place.pc, place.pane.id)} className={row}>
        <span className="grid w-4 flex-none place-items-center"><StatusSign {...place.pane} status={groupOf(place)} /></span>
        <span className="min-w-0 flex-1 truncate">{place.pane.title}</span><small className="flex-none text-xs text-dim">{t.groups[groupOf(place)]}</small></a></li>)}
      {others.length > MOST_OTHERS && <li><a {...use("tray_more")} href="/" className={`${row} pl-9 text-dim`}>{WORDS.more(others.length - MOST_OTHERS)}</a></li>}
    </ul>}
  </div></div><div ref={foot} className="flex-none pt-1.5 pb-2">
    <div className="mx-3 border-t border-hair empty:hidden">{awake && <awake.AwakeSwitch own={own} watchOnly={own.watch} />}</div>
    <footer className="mx-1.5 mt-1.5 border-t border-hair pt-1.5">
      {version !== null && <button type="button" {...use("tray_update")} className={`${row} font-semibold`} onClick={() => tray.update()}>{WORDS.update(version)}</button>}
      <button type="button" {...use("tray_open")} className={row} onClick={() => app.show()}>{WORDS.open}</button>
      <button type="button" {...use("tray_quit")} className={row} onClick={() => tray.quit()}>{WORDS.quit}<small className="ml-auto min-w-0 truncate text-xs text-dim">{WORDS.goesOn}</small></button>
    </footer>
  </div></div>;
}

/** One that waits, with its question where that is `open`. */
function Waits({ place, many, open, choose, outbox, drafts }: Pick<Given, "outbox" | "drafts"> & { place: Place; many: boolean; open: boolean; choose: () => void }): ReactNode {
  const { pc, workspace, pane } = place, question = questionIn(pc, pane.id), card = useCard(), sent = useSyncExternalStore(outbox.subscribe, outbox.items);
  // another one may have come to stand under the pointer just now
  const since = useRef(0);
  useEffect(() => { since.current = performance.now(); }, [open]);
  const head = <><Mark agent={pane.agent} size={16} tint="text-text" /><b className="min-w-0 truncate text-sm font-semibold text-strong">{pane.title}</b><small className="min-w-0 flex-1 truncate text-xs text-dim">{[workspace.name, many && pc.name].filter(Boolean).join(" · ")}</small></>;
  const look = "flex min-h-8.5 w-[calc(100%-.75rem)] items-center gap-2 rounded-md px-2.5 text-left hover:bg-hover mx-1.5";
  if (!open) return <button type="button" {...use("tray_card")} className={look} aria-expanded={false} onClick={() => { if (performance.now() - since.current > FRESH_MS) choose(); }}>{head}<StatusSign {...pane} status={pane.failed ? pane.status : "blocked"} /></button>;
  return <article>
    <a {...use("tray_agent")} href={linkToAsked(pc, pane.id)} className={look}>{head}</a>
    {question && card ? <card.Card key={question.id} address={pc.address} question={question} behind={false} sent={answerTo(sent, pc.address, question)} drafts={drafts} watch={pc.watch}
      terminal={<a {...use("tray_terminal")} className="text-accent" href={linkTo(pc, pane.id, "terminal")}>{t.terminal}</a>} answer={(options, text) => void outbox.send(pc.address, pane.id, { kind: "answer", question, options, text })} />
      : !question && <a {...use("tray_agent")} href={linkToAsked(pc, pane.id)} className="mx-3 mb-2 block rounded-md border border-hair-strong bg-well px-3 py-2 text-sm wrap-anywhere text-strong">{pane.failed ? t.stopped : pane.handed ? `“${pane.handed.reason}”` : t.needsYou}</a>}
  </article>;
}
