/** The work that Collie handed to other agents, over its message box for as long as it goes on, each with how it stands; and what one of them asks, to be answered there. */
import { ChevronRight, LoaderCircle } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { Pane } from "../../../../packages/wire/v1.ts";
import type { Drafts } from "../drafts.ts";
import { answerTo, type Outbox } from "../outbox.ts";
import { Mark, StatusSign } from "../parts.tsx";
import type { PcView } from "../pc.ts";
import { linkTo, paneOf, questionIn } from "../pcs.ts";
import { use } from "../used.ts";
import { language } from "../words.ts";
import { Card } from "./card.tsx";
import { t } from "./words.ts";

const WORDS = {
  en: { handed: "Handed-on work", opens: "Starting", works: "Working", asks: "Waits for your answer", asksThis: (name: string) => `${name} asks` },
  ko: { handed: "맡긴 일", opens: "시작하는 중", works: "작업 중", asks: "답을 기다려요", asksThis: (name: string) => `${name}에서 물어요` },
  ja: { handed: "任せた作業", opens: "開始中", works: "作業中", asks: "回答待ち", asksThis: (name: string) => `${name} からの質問` },
  zh: { handed: "已交出的工作", opens: "正在启动", works: "工作中", asks: "等待你的回答", asksThis: (name: string) => `${name} 的提问` },
}[language];

/** `asks`: Collie asks something itself, which comes first. */
export function Hands({ pc, hands, asks, behind, outbox, drafts }: { pc: PcView; hands: NonNullable<Pane["hands"]>; asks: boolean; behind: boolean; outbox: Outbox; drafts: Drafts }) {
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items), all = hands.map((one) => ({ ...one, at: one.pane === null ? undefined : paneOf(pc, one.pane) }));
  const asking = asks ? undefined : all.find(({ at }) => at && questionIn(pc, at.id)), question = asking && questionIn(pc, asking.at!.id);
  return <>
    <section aria-label={WORDS.handed} className="opened mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-2"><ul className="max-h-40 overflow-y-auto rounded-md border border-hair bg-panel text-sm">{all.map(({ id, name, agent, at }) => {
      const isAsking = at?.status === "blocked", line = <>
        <Mark agent={{ id: agent, name: agent }} size={16} />
        <span className="min-w-0 flex-1 truncate text-strong">{name}</span>
        <span className={`flex flex-none items-center gap-1.5 text-xs ${isAsking ? "font-medium text-blocked" : "text-dim"}`}>{at ? <StatusSign status={isAsking ? "blocked" : "working"} /> : <LoaderCircle size={12} className="animate-spin" aria-hidden />}{at ? isAsking ? WORDS.asks : WORDS.works : WORDS.opens}</span>
      </>, look = "flex min-h-9 items-center gap-2 px-3 touch:min-h-11";
      return <li key={id} className="not-first:border-t not-first:border-hair">{at ? <a {...use("chat_open_handed")} className={`${look} hover:bg-row-hover`} href={linkTo(pc, at.id)}>{line}<ChevronRight size={13} className="flex-none text-dim" aria-hidden /></a> : <p className={look}>{line}</p>}</li>;
    })}</ul></section>
    {asking && question && <>
      <p className="mx-auto w-full max-w-[calc(var(--chat-width)+1.5rem)] flex-none px-safe-3 pb-1 text-xs text-dim">{WORDS.asksThis(asking.name)}</p>
      <Card key={question.id} address={pc.address} question={question} behind={behind} sent={answerTo(sent, pc.address, question)} drafts={drafts} watch={pc.watch === true}
        terminal={<a className="text-accent" href={linkTo(pc, question.pane, "terminal")}>{t.seeTerminal}</a>} answer={(options, text) => void outbox.send(pc.address, question.pane, { kind: "answer", question, options, text })} />
    </>}
  </>;
}
