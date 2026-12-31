import { Bell, ChevronRight, CircleAlert, GitBranch, History, type LucideIcon } from "lucide-react";
import { createContext, type ReactNode, useContext, useState } from "react";
import { type Entry, limitIn } from "../../../../packages/wire/v1.ts";
import { later } from "../later.ts";
import { short } from "../ring.tsx";
import { clock } from "../times.ts";
import { use } from "../used.ts";
import { t } from "./words.ts";
import { isDrawing } from "./drawing.tsx";
import { useAged } from "./foot.tsx";
import { Linked } from "./linked.tsx";
import { Markdown } from "./markdown.tsx";
import { useOpened } from "./left-open.ts";
import type { ChatReader } from "./reader.ts";
import type { Failed } from "./rows.ts";

type Note = Extract<Entry, { type: "note" }>;

/** What a chat that ends with a usage limit is asked about it. `live`: its PC can be reached. `ways`: what can be done from here, where this device may do more than watch; `at`: where a wish to go on goes; `word`: what the agent is told then, and with `say` now; `models`: opens the choice of them; `busy`: something else is going on there. */
export const Limits = createContext<{ reader: ChatReader; live: boolean; ways: { at: string; word: string; say: () => Promise<void>; models: (() => void) | null; busy: boolean } | null } | null>(null);
const useLimit = later(() => import("./limit.tsx"));

export const RULED = "flex min-h-8.5 items-center gap-2 text-xs text-dim before:h-px before:flex-1 before:bg-hair after:h-px after:flex-1 after:bg-hair";
const WORDS = "overflow-auto overscroll-x-contain text-xs/normal";
/** Lines are wrapped, but not where something is drawn with them. */
const wraps = (text: string): string => isDrawing(text) ? "whitespace-pre" : "break-words whitespace-pre-wrap";

/** A line that opens to more. Until a press, the browser's own search or a tool opens it only its words stand there, for that search to find: drawn, the summary of a conversation alone is as long as 40 answers. */
export function Folded({ line, look, words, name = words, open = false, children }: { line: ReactNode; look: string; words: string; /** Where its answer may have the same words twice. */ name?: string; open?: boolean; children: ReactNode }) {
  const [isOpen, setOpen] = useOpened(name, open), [opened, setOpened] = useState(isOpen), draw = (): void => setOpened(true);
  return <details className={`group ${look}`} open={isOpen} onClick={draw} onToggle={({ currentTarget }) => { if (currentTarget.open) draw(); if (currentTarget.open !== isOpen) setOpen(currentTarget.open); }}>{line}{opened ? children : <span>{words}</span>}</details>;
}

/** Requests that failed and were tried again: one line, for the agent went on. */
export const Tries = ({ of }: { of: readonly Failed[] }) => (
  <Folded look="my-1" words={of.map(({ text }) => text).join("\n")} line={
    <summary {...use("chat_unfold_note")} className="flex min-h-8.5 cursor-pointer list-none items-center gap-2 rounded-md px-1 text-xs text-dim hover:bg-row-hover touch:min-h-11"><CircleAlert size={14} className="flex-none" /><span className="min-w-0 flex-1">{t.triedAgain(of.length)}</span><ChevronRight size={13} className="flex-none opacity-50 group-open:rotate-90" /></summary>}>
    <ul className="mt-1 mb-2 ml-3 flex flex-col gap-2 border-l border-line pl-3">{of.map(({ id, text }) => <li key={id}><pre className={`${WORDS} ${wraps(text)}`}>{text}</pre></li>)}</ul>
  </Folded>
);

/** What no person and no model said: a line across the chat where it is short, else one that opens to all of it. */
export function NoteRow({ note }: { note: Note }) {
  const { of, text, title, ended, failed, at, tokens } = note, compacted = tokens ? `${t.compacted} · ${t.shortened(short(tokens.before), short(tokens.after))}` : t.compacted, told = useAged(() => at === null ? "" : clock(at)), time = at !== null && <span className="flex-none tabular-nums">{told}</span>;
  const part = useLimit(note.limit !== undefined), isLate = useLimit.useFailed(), limits = useContext(Limits);
  if (note.limit && !isLate) return part ? <part.Limit note={note} opens={note.limit.opens} /> : <div className={limitIn(limits?.reader.view()?.entries ?? [])?.id === note.id ? "my-2 min-h-32" : "min-h-8.5"} />;
  if (of === "cut") return <p className="my-2 flex min-h-8.5 w-fit max-w-full items-center gap-2 rounded-md border border-blocked bg-raised px-3 py-1 text-xs"><CircleAlert size={14} className="flex-none text-blocked" />{t.cutHere}</p>;
  if (failed) return (
    <details className="my-2 w-fit max-w-full rounded-md border border-blocked bg-raised text-xs" open>
      <summary {...use("chat_unfold_note")} className="flex min-h-8.5 cursor-pointer list-none items-center gap-2 px-3 touch:min-h-11"><CircleAlert size={14} className="flex-none text-blocked" />{t.requestFailed}</summary>
      <pre className={`${WORDS} ${wraps(text)} px-3 pb-2 pl-9`}>{text}</pre>
    </details>
  );
  if (of === "output") return <pre className={`${WORDS} ${wraps(text)} ml-auto max-h-[60vh] w-fit max-w-full rounded-lg bg-code forced-colors:border px-3 py-2 wide:max-w-[80%]`} tabIndex={0}><Linked text={text} /></pre>;
  if (of === "summary" && text) return (
    <Folded look="my-2" words={text} line={<summary {...use("chat_unfold_note")} className={`${RULED} cursor-pointer list-none touch:min-h-11`}><span>{compacted}{time && <> · {time}</>}</span><span className="flex-none text-text group-open:hidden">{t.showSummary}</span><span className="flex-none text-text not-group-open:hidden">{t.hideSummary}</span></summary>}>
      <div className="says py-1 text-dim [--chat-size:calc(.8125rem*var(--chat))]"><Markdown text={text} /></div>
    </Folded>
  );
  if (of === "recap") return <section className="my-2 rounded-xl border border-hair-strong bg-raised px-3.5 py-2.5" aria-label={t.recap}>
    <p className="flex items-center gap-2 text-xs text-dim"><History size={13} className="flex-none" /><b className="flex-1 font-medium">{t.recap}</b>{time}</p>
    <div className="says mt-1 text-text [--chat-size:calc(.875rem*var(--chat))]"><Markdown text={text} /></div>
  </section>;
  if (of === "stop" || of === "summary" || (!of && text && !text.includes("\n") && text.length <= 160))
    return <p className={RULED}><span className="min-w-0 text-center">{of === "stop" ? t.stoppedHere : of ? compacted : text}{time && <> · {time}</>}</span></p>;

  // of a newer PC, which has more kinds of entries
  if (!of && !text) return <p className={RULED}><span className="min-w-0 text-center">{t.newerEntry}{time && <> · {time}</>}</span></p>;
  const lines = text.split("\n").map((line) => line.replace(/^\s*(?:#+|[-*+>])\s+|\*\*|`/g, "").trim()).filter((line) => /[\p{L}\p{N}]/u.test(line));
  const [name, icon, about]: [string, LucideIcon, string | undefined] = of === "task" ? [title ?? t.taskEnded, GitBranch, lines[0]]
    : of === "session" ? [t.fromSession(title), Bell, lines[0]] : [lines[0] ?? text, Bell, lines[1]];
  const Icon = ended === "failed" ? CircleAlert : icon;
  return (
    <Folded look="told my-1" words={text} line={
      <summary {...use("chat_unfold_note")} className="flex min-h-8.5 cursor-pointer list-none items-start gap-2 rounded-md px-1 py-1.5 hover:bg-row-hover touch:min-h-11">
        <Icon size={14} className={`mt-0.75 flex-none ${ended === "failed" ? "text-blocked" : "text-dim"}`} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm text-text group-open:whitespace-normal">{name}</span>
          {about && <span className="block truncate text-xs text-dim group-open:hidden">{about}</span>}
        </span>
        <span className="flex flex-none items-center gap-2 text-xs/5 text-dim">{ended && <b className={`font-medium ${ended === "failed" ? "text-blocked" : ""}`}>{t.endedAs[ended]}</b>}{time}<ChevronRight size={13} className="opacity-50 group-open:rotate-90" /></span>
      </summary>}>
      <div className="mt-1 mb-2 ml-3 border-l border-line pl-3">
        {!text ? <p className="text-xs text-dim">{t.noReport}</p> : of === "task" ? <div className="says [--chat-size:calc(.8125rem*var(--chat))]"><Markdown text={text} /></div> : <pre className={`${WORDS} ${wraps(text)}`}><Linked text={text} /></pre>}
      </div>
    </Folded>
  );
}
