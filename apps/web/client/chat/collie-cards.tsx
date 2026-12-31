import { Bookmark, ChevronDown, SquareCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import type { Detail, Entry } from "../../../../packages/wire/v1.ts";
import { use } from "../used.ts";
import { language } from "../words.ts";
import type { ChatReader } from "./reader.ts";

type Tool = Extract<Entry, { type: "tool" }>;

const WORDS = {
  en: { did: "What it did", memory: "Its memory", anew: "Wrote its memory anew", changed: "Changed words in its memory", not: "Not kept in its memory", noted: "Kept in its memory", taken: "Taken out of its memory", see: "See it", late: "What was kept could not be read." },
  ko: { did: "한 일", memory: "기억", anew: "기억을 새로 정리함", changed: "기억을 고침", not: "기억에 적지 못함", noted: "기억에 적어 둠", taken: "기억에서 지움", see: "기억 보기", late: "무엇을 적었는지 읽지 못했어요." },
  ja: { did: "したこと", memory: "記憶", anew: "記憶を書き直しました", changed: "記憶を修正しました", not: "記憶に書けませんでした", noted: "記憶に書きました", taken: "記憶から消しました", see: "記憶を見る", late: "書いた内容を読み取れませんでした。" },
  zh: { did: "做了什么", memory: "记忆", anew: "已重新整理记忆", changed: "已修改记忆", not: "未能记入记忆", noted: "已记入记忆", taken: "已从记忆中移除", see: "查看记忆", late: "无法读取记下的内容。" },
}[language];

const linesOf = (text: unknown): string[] => typeof text === "string" ? text.split("\n").map((line) => line.replace(/^\s*(?:[-*]|#+)\s+/, "").trim()).filter(Boolean) : [];
/** What a call did to its memory: the lines that came, or those that went; `anew` where it wrote all of it, as nobody knows here which are new then; `changed` where it replaced the same words everywhere, which are no lines. `not`: Ovis did it for an agent without tools of its own, and says that it did not go: such a record has no other sign of that. */
export function notedBy({ given, answer }: Pick<Detail, "given" | "answer">): { is: "noted" | "taken" | "anew" | "changed" | "not"; lines: string[] } {
  const { path, old = given["old_string"], new: put = given["new_string"], content } = given;
  if (path !== undefined && !/^(?:Written|Changed (?:once|\d+ times)): /.test(answer ?? "")) return { is: "not", lines: [] };
  if (typeof content === "string") return { is: "anew", lines: linesOf(content) };
  if (given["all"] === true || given["replace_all"] === true) return { is: "changed", lines: [] };
  const before = linesOf(old), now = linesOf(put), came = now.filter((line) => !before.includes(line));
  return came.length > 0 ? { is: "noted", lines: came } : { is: "taken", lines: before.filter((line) => !now.includes(line)) };
}

const SIGN = "grid size-8.5 flex-none place-items-center rounded-md bg-key";
/** On a phone it has the room of two lines below its title from the beginning, as they may come late. */
function Card({ sign, title, under, word, open, onOpen }: { sign: ReactNode; title: string; /** Null for no such line; one that is still to come has its room. */ under: string | null; word: string; open: boolean; onOpen: () => void }) {
  return <button type="button" {...use("chat_unfold_work")} aria-expanded={open} onClick={onOpen} className={`my-1.5 flex w-full items-center gap-3 rounded-lg bg-raised px-3 py-2.5 text-left hover:bg-row-hover ${under === null ? "" : "max-wide:min-h-19"}`}>
    {sign}
    <span className="min-w-0 flex-1"><b className="line-clamp-2 text-sm font-semibold wrap-anywhere text-strong">{title}</b>{under !== null && <small className="line-clamp-1 text-xs wrap-anywhere text-dim max-wide:line-clamp-2">{under}</small>}</span>
    <span className="flex flex-none items-center gap-1 text-xs text-dim">{word}<ChevronDown size={14} className={open ? "rotate-180" : ""} /></span>
  </button>;
}

/** Some steps, by what the Collie said that they were for, and below that as Ovis counts them: how it went stands there alone. Where it said nothing they are told by their number, and one by what it was. */
export function Done({ what, purposes, lone, open, onOpen }: { what: readonly string[]; purposes: readonly string[]; lone: string | null; open: boolean; onOpen: () => void }) {
  const counted = what.join(" · "), purpose = [...new Set(purposes)].join(" · ");
  return <Card sign={<i className={`${SIGN} text-dim`}><SquareCheck size={16} /></i>} title={purpose || counted} under={purpose ? counted : lone} word={WORDS.did} open={open} onOpen={onOpen} />;
}

/** What it noted, by the lines themselves. */
export function Noted({ tool: { id }, reader }: { tool: Tool; reader: Pick<ChatReader, "detail"> }) {
  const [noted, setNoted] = useState<ReturnType<typeof notedBy> | "late" | null>(null), [open, setOpen] = useState(false);
  useEffect(() => {
    let left = false;
    void reader.detail(id).then(notedBy).then((all) => { if (!left) setNoted(all); }, () => { if (!left) setNoted("late"); });
    return () => { left = true; };
  }, [id, reader]);
  const { is, lines } = noted === null || noted === "late" ? { is: "memory" as const, lines: [] } : noted;
  return <>
    <Card sign={<i className={`${SIGN} text-working`}><Bookmark size={16} /></i>} title={WORDS[is]} under={noted === "late" ? WORDS.late : lines.join(" · ") || "\u00a0"} word={WORDS.see} open={open} onOpen={() => setOpen(!open)} />
    {open && <ul className="mb-2 ml-14.5 list-disc pl-4 text-sm text-text select-text">{lines.map((line) => <li key={line} className="wrap-anywhere">{line}</li>)}</ul>}
  </>;
}
