import { Archive, History, MessageSquare, Pencil, SquarePen } from "lucide-react";
import { useState } from "react";
import { COLLIE } from "../../../../packages/wire/v1-first.ts";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { later } from "../later.ts";
import { type Choice, More } from "../more.tsx";
import { act, uuid } from "../outbox.ts";
import { TOOL, useNarrow } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { since } from "../times.ts";
import { use } from "../used.ts";
import { language } from "../words.ts";

const WORDS = {
  en: { change: "Name, purpose and agent", away: "Put away…", anew: "New conversation", earlier: "Earlier conversations", none: "None yet", untitled: "Conversation", working: "Collie is still working. Wait for it, or stop it first.", question: "Collie waits for your answer first.", failed: "That did not work. Try again.", unsure: "No answer from the PC. The conversation may have changed all the same: look before you try again." },
  ko: { change: "이름, 맡길 일, 에이전트", away: "치우기…", anew: "새 대화", earlier: "이전 대화", none: "아직 없어요", untitled: "대화", working: "콜리가 아직 일하고 있어요. 끝나길 기다리거나 먼저 멈추세요.", question: "콜리의 질문에 먼저 답해 주세요.", failed: "안 됐어요. 다시 해 보세요.", unsure: "PC의 답이 없어요. 대화가 이미 바뀌었을 수 있으니, 확인한 뒤 다시 해 보세요." },
  ja: { change: "名前、任せること、エージェント", away: "片付ける…", anew: "新しい会話", earlier: "以前の会話", none: "まだありません", untitled: "会話", working: "コリーはまだ作業中です。終わるのを待つか、先に停止してください。", question: "先にコリーの質問に答えてください。", failed: "できませんでした。もう一度お試しください。", unsure: "PC から応答がありません。会話はすでに切り替わっている可能性があります。確認してからもう一度お試しください。" },
  zh: { change: "名字、交给它的事和 Agent", away: "收起…", anew: "新对话", earlier: "以前的对话", none: "还没有", untitled: "对话", working: "柯利仍在工作。请等待其完成，或先停止。", question: "请先回答柯利的问题。", failed: "未成功，请重试。", unsure: "电脑没有回应。对话可能已经切换，请先确认再重试。" },
}[language];

/** In the header of Collie's chat: begins a new conversation, and goes back to one before it. */
export function Talks({ address, pane: { id, earlier = [] } }: { address: string; pane: Pane }) {
  const narrow = useNarrow(), [isGoing, setGoing] = useState(false), [said, say] = useState("");
  const go = async (to: string | null): Promise<void> => {
    say("");
    setGoing(true);
    const receipt = await act(`${address}/v1/panes/${encodeURIComponent(id)}/conversation`, { request: uuid(), to }).catch(() => null);
    setGoing(false);
    if (receipt?.result !== "delivered") say(receipt?.result !== "refused" ? WORDS.unsure : receipt.why === "working" || receipt.why === "question" ? WORDS[receipt.why] : WORDS.failed);
  };
  return <>
    <p role="status" className="absolute top-full right-2 z-10 mt-1.5 max-w-85 rounded-md border border-hair-strong bg-pop px-3 py-2 text-xs text-text shadow-menu empty:hidden" onClick={() => say("")}>{said}</p>
    <More label={WORDS.earlier} head={<span className="font-sans">{WORDS.earlier}</span>} trigger={<History size={narrow ? 18 : 16} />}
      choices={earlier.length === 0 ? [{ id: "none", icon: MessageSquare, label: WORDS.none, uses: null, off: true, act() {} }] : earlier.map(({ conversation, title, at }) => ({ id: conversation, icon: MessageSquare, label: title ?? WORDS.untitled, uses: "collie_old_talk", hint: since(at, Date.now()), off: isGoing, act: () => void go(conversation) }))} />
    <button type="button" {...use("collie_new_talk")} disabled={isGoing} aria-label={WORDS.anew} title={narrow ? undefined : WORDS.anew} onClick={() => void go(null)}
      className={narrow ? TOOL : "flex h-7 flex-none items-center gap-1.5 rounded-md border border-hair-strong px-2.5 text-xs font-medium text-text hover:bg-hover"}><SquarePen size={narrow ? 18 : 14} />{!narrow && WORDS.anew}</button>
  </>;
}

const useWindow = later(() => import("./collie-window.tsx"));
/** What somebody does with this Collie itself, from the menu of its chat. */
export type Does = "change" | "away";
/** The first one stays, and of a list that cannot be read nothing is changed, nor by an older Ovis, which knows of one alone. */
export const choicesFor = ({ id, collie }: Pane, act: (does: Does) => void): Choice[] => !collie || collie.unread ? [] : [
  { icon: Pencil, label: WORDS.change, uses: "collie_change", part: "", act: () => act("change") },
  ...id === COLLIE ? [] : [{ icon: Archive, label: WORDS.away, uses: "collie_put_away" as const, act: () => act("away") }],
];
export function Doing({ does, pc, pane, onClose }: { does: Does; pc: PcView; pane: Pane; onClose: () => void }) {
  const window = useWindow();
  return window && (does === "change" ? <window.CollieWindow pcs={[pc]} pane={pane} onClose={onClose} /> : <window.Away pc={pc} pane={pane} onClose={onClose} />);
}
