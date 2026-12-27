import { COLLIE, type Status } from "../../protocol/v1-first.ts";
import type { Sent } from "../outbox.ts";
import { Mark } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { isAway, linkTo, paneOf } from "../pcs.ts";
import { language, t } from "../words.ts";
import { openIn, type Place, ROW, SMALL, troubleIn } from "./rows.tsx";

const WORDS = {
  en: { halves: "What the list shows", work: "Work", talk: "Talk to Collie", with: (pc: string) => `Talk to Collie on ${pc}`, now: { working: "Working", blocked: "Waits for you", done: "Has answered", idle: "", unknown: "" } satisfies Record<Status, string> },
  ja: { halves: "一覧に表示するもの", work: "作業", talk: "コリーと話す", with: (pc: string) => `${pc} のコリーと話す`, now: { working: "作業中", blocked: "応答待ち", done: "返事あり", idle: "", unknown: "" } satisfies Record<Status, string> },
  zh: { halves: "列表显示的内容", work: "工作", talk: "与柯利对话", with: (pc: string) => `与 ${pc} 上的柯利对话`, now: { working: "工作中", blocked: "需回应", done: "已回复", idle: "", unknown: "" } satisfies Record<Status, string> },
  ko: { halves: "목록에 보일 것", work: "작업", talk: "콜리와 대화", with: (pc: string) => `${pc}의 콜리와 대화`, now: { working: "일하는 중", blocked: "답을 기다려요", done: "답했어요", idle: "", unknown: "" } },
}[language];
const ICON = <Mark agent={{ id: COLLIE, name: t.collie }} size={16} />;

/** The two halves of the list, under its search: what one works on oneself, and Collie. */
export const Halves = ({ isCollies, turn }: { isCollies: boolean; turn: (collies: boolean) => void }) => (
  <div role="group" aria-label={WORDS.halves} className="mx-2 mb-2 grid flex-none grid-cols-2 gap-0.5 rounded-lg bg-key p-0.5 shadow-[inset_0_0_0_1px_var(--hair)]">
    {[false, true].map((collies) => <button key={String(collies)} type="button" aria-pressed={isCollies === collies} onClick={() => turn(collies)}
      className="flex h-7 min-w-0 items-center justify-center gap-1.5 rounded-md font-medium text-dim aria-pressed:bg-tab aria-pressed:font-semibold aria-pressed:text-strong aria-pressed:shadow-[inset_0_0_0_1px_var(--hair-strong)] touch:h-10">{collies && ICON}{collies ? t.collie : WORDS.work}</button>)}
  </div>
);

/** Collie's half: one row for each PC that has one. */
export const Collies = ({ pcs, collies, sent, statusOf, chosen }: { pcs: readonly PcView[]; collies: readonly PcView[]; sent: readonly Sent[]; statusOf: (place: Omit<Place, "workspace">) => Status; chosen: string | undefined }) => (
  <ul className="scrolls min-h-0 flex-1 pb-2 pl-2">{collies.map((pc) => {
    const place = { pc, pane: paneOf(pc, COLLIE)! }, away = isAway(pcs, pc), trouble = troubleIn(sent, place), status = statusOf(place);
    const now = trouble ? t.notHandedOver : openIn(sent, place) ? t.unsent : away ? t.connection.lost : place.pane.failed ? t.stopped : WORDS.now[status];
    return <li key={pc.address}><a href={linkTo(pc, COLLIE)} aria-current={chosen === `${pc.address}|${COLLIE}` ? "page" : undefined}
      className={`${ROW} min-h-9 text-text hover:bg-row-hover aria-[current]:bg-row aria-[current]:font-semibold aria-[current]:text-strong touch:min-h-12 ${away ? "opacity-60" : ""}`}>
      {ICON}<span className="min-w-0 flex-1 truncate">{collies.length > 1 ? WORDS.with(pc.name) : WORDS.talk}</span>
      {now && <small className={`flex-none ${SMALL} ${trouble || status === "blocked" ? "text-blocked" : "text-dim"}`}>{now}</small>}
    </a></li>;
  })}</ul>
);
