import { X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { type Again, Begun, type Stopped as Told } from "../../../packages/wire/v1.ts";
import { within } from "./outbox.ts";
import { Mark, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkToNew, paneOf, pcOf, shownOf, stoppedIn, workspacesOf } from "./pcs.ts";
import { inWords, refused } from "./refused.ts";
import { awayAt, shows, use } from "./used.ts";
import { fetch, isOwn } from "./way.ts";
import { clock } from "./times.ts";
import { language, t } from "./words.ts";

/** The agents a restart ended, offered as today's client does: each starts anew in its own terminal, and only when somebody asks. An earlier conversation is gone on with from the form of new work. */

const WORDS = {
  en: {
    stopped: (n: number) => n === 1 ? "1 agent session was stopped by the restart." : `${n} agent sessions were stopped by the restart.`, all: "Restore all", choose: "Choose…", later: "Not now", restore: "Restore", restoring: "Restoring…", list: "Stopped agent sessions", earlier: "Earlier sessions…",
    in: (agent: string, folder: string) => `${agent} in ${folder}`, about: (when: string) => `last seen ${when} · Starts new`, here: (agent: string, when: string) => `${agent} ran here until the restart (last seen ${when}). Restore starts it new.`,
    left: (n: number, why: string) => `Not restored: ${n}. ${why}`, unsure: "Its start did not answer. Look at the terminal before trying again.",
  },
  ja: {
    stopped: (n: number) => `再起動により、エージェントのセッション ${n} 件が停止しました。`, all: "すべて復元", choose: "選んで復元…", later: "後で", restore: "復元", restoring: "復元中…", list: "停止したエージェントのセッション", earlier: "以前のセッション…",
    in: (agent: string, folder: string) => `${folder} の ${agent}`, about: (when: string) => `最終確認 ${when} · 新しく開始`, here: (agent: string, when: string) => `${agent} は再起動までここで動いていました（最終確認 ${when}）。復元すると新しく開始します。`,
    left: (n: number, why: string) => `復元できませんでした: ${n} 件。${why}`, unsure: "開始の応答がありませんでした。もう一度試す前にターミナルを確認してください。",
  },
  zh: {
    stopped: (n: number) => `重启停止了 ${n} 个 Agent 会话。`, all: "全部恢复", choose: "选择恢复…", later: "稍后", restore: "恢复", restoring: "正在恢复…", list: "已停止的 Agent 会话", earlier: "之前的会话…",
    in: (agent: string, folder: string) => `${folder} 中的 ${agent}`, about: (when: string) => `最后看到 ${when} · 将重新开始`, here: (agent: string, when: string) => `${agent} 在重启前一直在这里运行（最后看到 ${when}）。恢复后会重新开始。`,
    left: (n: number, why: string) => `未能恢复：${n} 个。${why}`, unsure: "启动没有响应。重试前请先查看终端。",
  },
  ko: {
    stopped: (n: number) => `재시작으로 에이전트 세션 ${n}개가 멈췄어요.`, all: "모두 복원", choose: "골라서 복원…", later: "나중에", restore: "복원", restoring: "복원하는 중…", list: "멈춘 에이전트 세션", earlier: "이전 세션…",
    in: (agent: string, folder: string) => `${folder}의 ${agent}`, about: (when: string) => `마지막 확인 ${when} · 새로 시작`, here: (agent: string, when: string) => `${agent}: 재시작 전까지 여기서 실행 중이었어요(마지막 확인 ${when}). 복원하면 새로 시작해요.`,
    left: (n: number, why: string) => `복원하지 못함: ${n}개. ${why}`, unsure: "시작 응답이 오지 않았어요. 다시 하기 전에 터미널을 확인하세요.",
  },
}[language];

type Offer = Told["panes"][number] & { pc: PcView; restart: string };
const offersOf = (pc: PcView): Offer[] => stoppedIn(pc).map((one) => ({ ...one, pc, restart: pcOf(pc)!.stopped!.restart }));
const keyOf = ({ pc, restart, pane }: Offer): string => `${pc.address}|${restart}|${pane}`;
type Result = Begun["panes"][number];

/** A start waits for the shell of its terminal, and then for its agent. */
const PATIENCE_MS = 90_000;

/** Asks a PC, once: the list tells what became of an ask nobody answered. */
async function ask({ address }: PcView, asked: Again): Promise<Result[]> {
  const all = (result: "refused" | "unsure", why?: string): Result[] => asked.panes.map((pane) => ({ pane, result, why }));
  try {
    const answer = await fetch(`${address}/v1/stopped`, { method: "POST", body: JSON.stringify(asked), signal: within(PATIENCE_MS) });
    if (answer.status === 503) return all("refused", t.connection.lost);
    const said: unknown = await answer.json();
    if (answer.ok) return await Promise.all(Begun.parse(said).panes.map(async (one) => ({ ...one, why: one.why && await inWords(one.why) })));
    const { code, message } = await refused(said);
    return answer.status > 500 && code !== "machine_refused" ? all("unsure") : all("refused", message);
  } catch { return all("unsure"); }
}

/** Those of one PC, one after the other: all of them in one ask would take longer than whatever stands in between waits. */
async function start(pc: PcView, offers: readonly Offer[]): Promise<Result[]> {
  const done: Result[] = [];
  for (const { restart, pane } of offers) done.push(...await ask(pc, { restart, do: "start", panes: [pane], ...done.some(({ result }) => result === "started") && { counted: true as const } }));
  return done;
}

/** What is offered, what is asked of it, and what is left to say of that. What is being started stays in sight until it is known what became of it. */
function useOffers(now: Offer[]): { offers: readonly Offer[]; busy: boolean; said: string | null; forget: () => void; act: (what: Again["do"], offers: readonly Offer[]) => Promise<void> } {
  const [held, hold] = useState<readonly Offer[] | null>(null), [said, setSaid] = useState<string | null>(null), [over, setOver] = useState<readonly string[]>([]);
  const offers = held ?? now.filter((one) => !over.includes(keyOf(one)));
  return { offers, busy: held !== null, said, forget: () => setSaid(null), act: async (what, asked) => {
    hold(offers);
    setSaid(null);
    const all = (await Promise.all([...new Set(asked.map(({ pc }) => pc))].map(async (pc) => {
      const own = asked.filter((one) => one.pc === pc), done = await (what === "start" ? start(pc, own) : ask(pc, { restart: own[0]!.restart, do: what, panes: own.map(({ pane }) => pane) }));
      return own.map((one) => ({ one, ...done.find(({ pane }) => pane === one.pane) ?? { result: "unsure" as const, why: undefined } }));
    }))).flat();
    const not = all.filter(({ result }) => result === "refused" || result === "unsure"), first = not[0];
    if (first) setSaid(what === "leave" ? first.why ?? t.connection.lost : WORDS.left(not.length, first.result === "unsure" ? WORDS.unsure : first.why ?? ""));
    // the list tells a moment later
    setOver(all.filter(({ result }) => result === "started" || result === "left").map(({ one }) => keyOf(one)));
    hold(null);
  } };
}

const BUTTON = "min-h-7 flex-none rounded-md px-2.5 text-xs font-semibold disabled:opacity-50 touch:min-h-11 touch:px-3 touch:text-sm";
const FIRST = `${BUTTON} border border-line-strong bg-box text-strong hover:bg-hover`, QUIET = `${BUTTON} text-text hover:bg-hover`;
const Line = ({ children, inList, ...rest }: { children: ReactNode; inList?: boolean | undefined; "data-shown"?: string; "data-own"?: string; "data-away"?: string }) => <div role="status" className={`flex flex-none flex-wrap items-center gap-x-2 gap-y-1 border-b border-hair bg-notice-soft ${inList ? "px-3" : "px-safe-3"} py-1.5 text-sm text-strong`} {...rest}>{children}</div>;
const nameOf = (folder: string): string => folder.split(/[\\/]/).filter(Boolean).at(-1) ?? folder;

/** Where one goes on with a conversation of the folder the agent was in, which is that of its workspace or none has one. */
function Earlier({ pc, pane }: Offer) {
  const workspace = workspacesOf(pc).find(({ panes }) => panes.includes(pane)), folder = paneOf(pc, pane)?.folder;
  return workspace && (workspace.folder ?? folder) === folder && <a {...use("stopped_earlier")} className={`${QUIET} grid place-items-center`} href={`${linkToNew(pc, workspace.id)}/earlier`}>{WORDS.earlier}</a>;
}

/** Of all PCs in one line, on top of what is open. */
export function StoppedAll({ pcs, inList }: { pcs: readonly PcView[]; inList?: boolean | undefined }) {
  const { offers, busy, said, forget, act } = useOffers(shownOf(pcs).flatMap(offersOf)), [choosing, setChoosing] = useState(false), /** Of this PC alone it goes without saying which. */ named = offers.some(({ pc }) => !isOwn(pc.address));
  if (offers.length === 0) return said && <Line inList={inList}><span className="min-w-0 flex-1">{said}</span><button type="button" className={TOOL} aria-label={t.dismiss} onClick={forget}><X size={16} /></button></Line>;
  return <Line inList={inList} {...offers.some(({ pc }) => isOwn(pc.address)) ? { "data-own": "", ...shows("stopped_sessions") } : { "data-away": "" }}>
    <span className="min-w-48 flex-1">{WORDS.stopped(offers.length)}</span>
    <span className="flex flex-wrap gap-1">
      <button type="button" {...use("stopped_all")} className={FIRST} disabled={busy} onClick={() => void act("start", offers)}>{busy ? WORDS.restoring : WORDS.all}</button>
      <button type="button" {...use("stopped_choose")} className={QUIET} disabled={busy} aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>{WORDS.choose}</button>
      <button type="button" {...use("stopped_later")} className={QUIET} disabled={busy} onClick={() => void act("leave", offers)}>{WORDS.later}</button>
    </span>
    {said && <p className="basis-full text-blocked" role="alert">{said}</p>}
    {choosing && <ul className="max-h-[40vh] basis-full overflow-y-auto overscroll-contain" aria-label={WORDS.list}>{offers.map((one) => <li key={`${one.pc.address}|${one.pane}`} {...awayAt(one.pc.address)} className="flex flex-wrap items-center gap-x-2 py-0.5">
      <Mark agent={one.agent} /><span className="flex min-w-40 flex-1 flex-wrap items-baseline gap-x-2"><span>{named && `${one.pc.name} · `}{WORDS.in(one.agent.name, nameOf(paneOf(one.pc, one.pane)!.folder))}</span><small className="text-xs text-dim">{WORDS.about(clock(one.at))}</small></span>
      <Earlier {...one} /><button type="button" {...use("stopped_one")} className={FIRST} disabled={busy} onClick={() => void act("start", [one])}>{WORDS.restore}</button>
    </li>)}</ul>}
  </Line>;
}

/** Over the terminal it ran in. */
export function StoppedHere({ pc, pane }: { pc: PcView; pane: string }) {
  const { offers: [one], busy, said, forget, act } = useOffers(offersOf(pc).filter((offer) => offer.pane === pane));
  if (!one) return said && <Line><span className="min-w-0 flex-1">{said}</span><button type="button" className={TOOL} aria-label={t.dismiss} onClick={forget}><X size={16} /></button></Line>;
  return <Line>
    <span className="min-w-48 flex-1">{WORDS.here(one.agent.name, clock(one.at))}{said && <b className="block font-normal text-blocked" role="alert">{said}</b>}</span>
    <Earlier {...one} /><button type="button" {...use("stopped_one")} className={FIRST} disabled={busy} onClick={() => void act("start", [one])}>{busy ? WORDS.restoring : WORDS.restore}</button>
  </Line>;
}
