import { Check, LoaderCircle, Plus } from "lucide-react";
import { type ReactNode, useState } from "react";
import { COLLIE, type Status } from "../../../../packages/wire/v1-first.ts";
import { later } from "../later.ts";
import type { Sent } from "../outbox.ts";
import { Mark, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { canBegin, dogsOf, isAway, isOn, linkTo, paneOf, questionIn } from "../pcs.ts";
import { awayAt, use } from "../used.ts";
import { language, t } from "../words.ts";
import { openIn, type Place, ROW, SMALL, troubleIn } from "./rows.tsx";

const useWindow = later(() => import("./collie-window.tsx"));
const WORDS = {
  en: { halves: "What the list shows", needs: "Needs your yes", asked: "Asks you something", work: "Work", anew: "New Collie", unread: (pc: string | null) => `Not every Collie${pc === null ? "" : ` on ${pc}`} can be read now. Nothing of theirs is lost.`, now: { working: "Working", blocked: "Waits for you", done: "Has answered", idle: "", unknown: "" } satisfies Record<Status, string> },
  ja: { halves: "一覧に表示するもの", needs: "許可が必要", asked: "質問が届きました", work: "作業", anew: "新しいコリー", unread: (pc: string | null) => `${pc === null ? "" : `${pc} の`}今は読み取れないコリーがいます。何も失われていません。`, now: { working: "作業中", blocked: "応答待ち", done: "返事あり", idle: "", unknown: "" } satisfies Record<Status, string> },
  zh: { halves: "列表显示的内容", needs: "需要许可", asked: "有问题", work: "工作", anew: "新柯利", unread: (pc: string | null) => `${pc === null ? "" : `${pc} 上的`}有柯利现在无法读取。没有丢失任何内容。`, now: { working: "工作中", blocked: "需回应", done: "已回复", idle: "", unknown: "" } satisfies Record<Status, string> },
  ko: { halves: "목록에 보일 것", needs: "허락 필요", asked: "질문 도착", work: "작업", anew: "새 콜리", unread: (pc: string | null) => `${pc === null ? "" : `${pc}의 `}지금은 읽을 수 없는 콜리가 있어요. 잃은 것은 없어요.`, now: { working: "작업 중", blocked: "답을 기다려요", done: "답했어요", idle: "", unknown: "" } },
}[language];
const ICON = <Mark agent={{ id: COLLIE, name: t.collie }} size={16} />;

/** The two halves of the list, under its search: what one works on oneself, and Collie. */
export const Halves = ({ isCollies, turn }: { isCollies: boolean; turn: (collies: boolean) => void }) => (
  <div role="group" aria-label={WORDS.halves} className="mx-2 mb-2 grid flex-none grid-cols-2 gap-0.5 rounded-lg bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">
    {[false, true].map((collies) => <button key={String(collies)} type="button" {...use("collie_half")} aria-pressed={isCollies === collies} onClick={() => turn(collies)}
      className="flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md font-medium text-dim aria-pressed:bg-tab aria-pressed:font-semibold aria-pressed:text-strong aria-pressed:shadow-[inset_0_0_0_1px_var(--hair-strong)] touch:h-10">{collies && ICON}{collies ? t.collie : WORDS.work}</button>)}
  </div>
);

/** Collie's half: those that wait for somebody, with what they ask, and then the others, the last that did something first. A phone has room for the last words of each. */
export function Collies({ pcs, collies, sent, statusOf, chosen }: { pcs: readonly PcView[]; collies: readonly PcView[]; sent: readonly Sent[]; statusOf: (place: Omit<Place, "workspace">) => Status; chosen: string | undefined }) {
  const narrow = useNarrow(), /** On which PCs one can be made, as somebody began to: the window stays where one of them is lost for a moment, and the same press makes no second one then. */ [makes, setMakes] = useState<readonly PcView[] | null>(null), window = useWindow(makes !== null), many = collies.length > 1;
  const all = collies.flatMap((pc) => dogsOf(pc).map((pane) => ({ pc, pane, status: statusOf({ pc, pane }) }))), waits = all.filter(({ status }) => status === "blocked"), others = all.filter(({ status }) => status !== "blocked").sort((a, b) => (b.pane.since ?? 0) - (a.pane.since ?? 0));
  // an older Ovis knows of one alone, and says nothing of it
  const open = collies.filter((pc) => { const its = paneOf(pc, COLLIE)?.collie; return isOn(pc) && canBegin(pcs, pc) && its && !its.unread; }), unread = collies.filter((pc) => { const its = paneOf(pc, COLLIE)?.collie; return its?.unread || its?.lost; });
  const row = ({ pc, pane, status }: typeof all[number]): ReactNode => {
    const place = { pc, pane }, away = isAway(pcs, pc), trouble = troubleIn(sent, place), question = questionIn(pc, pane.id), asks = status === "blocked" && question ? (question.about ?? question.text).split("\n")[0] : undefined;
    const word = trouble ? t.notHandedOver : openIn(sent, place) ? t.unsent : away ? t.connection.lost : pane.failed ? t.stopped : null, under = asks ?? (narrow ? pane.said ?? pane.collie?.about : undefined), needs = trouble || status === "blocked";
    // a word where somebody is to do something, else a sign
    const sign = word === null && status === "working" ? <LoaderCircle size={13} className="animate-spin text-working motion-reduce:animate-none" /> : word === null && status === "done" ? <Check size={15} className="text-done" /> : null;
    const now = word ?? (status === "blocked" && question ? question.tool ? WORDS.needs : WORDS.asked : WORDS.now[status]);
    return <li key={`${pc.address}|${pane.id}`} {...awayAt(pc.address)}><a {...use("collie_open")} href={linkTo(pc, pane.id)} aria-current={chosen === `${pc.address}|${pane.id}` ? "page" : undefined} title={pane.collie?.about || undefined}
      className={`${ROW} min-h-9 py-1 hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong touch:min-h-15 ${needs || narrow ? "text-strong" : "text-dim"} ${needs ? "font-semibold" : "font-medium"} ${away ? "opacity-60" : ""}`}>
      <Mark agent={pane.agent} size={narrow ? 32 : 22} />
      <span className="min-w-0 flex-1"><span className="flex items-center gap-2"><span className="flex min-w-0 flex-1 items-center gap-1.5"><span className="truncate">{pane.title}{many && <small className={`${SMALL} text-dim`}> {pc.name}</small>}</span>{pane.collie?.agent && <><Mark agent={{ id: pane.collie.agent, name: pane.collie.agent }} size={12} tint="opacity-70" /><span className="sr-only">{pane.collie.agent}</span></>}</span>
        {sign ? <span className="flex-none">{sign}<span className="sr-only">{now}</span></span> : now && <small className={`flex flex-none items-center gap-1.5 ${SMALL} ${needs ? "text-blocked" : "text-dim"}`}>{needs && <i aria-hidden className="size-1.5 rounded-full bg-blocked" />}{now}</small>}</span>
        {under && <small className={`block truncate font-normal ${SMALL} text-dim`}>{under}</small>}</span>
    </a></li>;
  };
  return <>
    {open.length > 0 && <div className="mb-1 flex-none px-2"><button type="button" {...use("collie_new")} onClick={() => setMakes(open)} className={`${ROW} min-h-9 text-dim hover:bg-row-hover hover:text-strong touch:min-h-12`}><Plus size={16} className="mx-0.75 flex-none max-wide:mx-1.75" />{WORDS.anew}</button></div>}
    {unread.map((pc) => <p key={pc.address} role="status" className="mx-4 mb-2 flex-none text-xs text-dim">{WORDS.unread(many ? pc.name : null)}</p>)}
    <ul className="scrolls min-h-0 flex-1 pb-2 pl-2">{waits.map(row)}{waits.length > 0 && others.length > 0 && <li aria-hidden className="h-2" />}{others.map(row)}</ul>
    {makes && window && <window.CollieWindow pcs={makes} onClose={() => setMakes(null)} />}
  </>;
}
