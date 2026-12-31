import { ArrowUp, ChevronRight, CornerDownRight, Ellipsis, LoaderCircle, TextQuote, X } from "lucide-react";
import { type FormEvent, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { AsideAnswer, type AsideQuestion } from "../../../../packages/wire/v1.ts";
import type { Drafts } from "../drafts.ts";
import { More } from "../more.tsx";
import { useNarrow } from "../parts.tsx";
import { use } from "../used.ts";
import { t } from "../words.ts";
import { fetch } from "../way.ts";
import { copy } from "../copy.ts";
import { draftBehind, isCommand, MOST } from "./comments.ts";
import { quoted } from "./quoted.ts";
import { Markdown } from "./markdown.tsx";
import { more } from "./more-words.ts";

interface Exchange { question: string; said?: AsideAnswer | { failed: "offline" } }
/** What somebody asks beside a conversation with `/btw`, and goes on asking there. Nothing of it reaches the conversation. */
interface Side { id: number; at: string; conversation: string; exchanges: readonly Exchange[]; /** The next question, as far as it is written. */ next: string; folded: boolean; /** Its words are back in the box: nothing is left to come back to. */ back?: true; stop?: AbortController }

const CARDS = 5, EXCHANGES = 20, LONGEST = 4_000;
/** Longer than the PC takes in all, by what a slow connection needs: then nothing is heard of it any more. */
const PATIENCE_MS = 180_000;
const NONE: readonly Side[] = [];
/** By chat; they live as long as the page. */
const all = new Map<string, readonly Side[]>(), changed = new Set<() => void>();
const subscribe = (told: () => void): (() => void) => { changed.add(told); return () => { changed.delete(told); }; };
let last = 0;

function write(chat: string, change: (sides: readonly Side[]) => readonly Side[]): void {
  all.set(chat, change(all.get(chat) ?? NONE));
  for (const told of changed) told();
}
const set = (chat: string, id: number, change: (side: Side) => Partial<Side>): void => write(chat, (sides) => sides.map((side) => side.id === id ? { ...side, ...change(side) } : side));

/** Asks `question` on a card of its own, in place of the one that is open, or says why not. `at`: where the PC takes it. */
export function ask(chat: string, at: string, conversation: string | null, { text, question }: { /** As it was written. */ text: string; question: string }, files: number, drafts: Drafts): string | null {
  if (files > 0 || !question || question.length > LONGEST) return files > 0 ? more.noSideFiles : question ? more.longSide : more.noSide;
  if (conversation === null) return more.asideFailed.no_conversation;
  const side: Side = { id: ++last, at, conversation, exchanges: [{ question }], next: "", folded: false };
  write(chat, (sides) => {
    const kept = sides.filter(({ back }) => !back);
    // the oldest make room, but none that is still asked or written on
    const spare = kept.filter(({ exchanges, next }) => exchanges.at(-1)!.said && !next).slice(0, Math.max(0, kept.length + 1 - CARDS));
    return [...kept.filter((one) => !spare.includes(one)).map((one) => ({ ...one, folded: true })), side];
  });
  const again = drafts.late(chat);
  void go(chat, { ...side, exchanges: [] }, question).then((answered) => {
    // the words are there again to be sent once more; where something else is written by now they stay on the card
    if (answered !== false || drafts.of(chat).text || drafts.of(chat).files.length > 0) return;
    again({ text, files: [] });
    set(chat, side.id, () => ({ back: true }));
  });
  return null;
}
function close(chat: string, id: number): void {
  write(chat, (sides) => sides.filter((side) => { if (side.id === id) side.stop?.abort(); return side.id !== id; }));
}
/** Whether there was an answer; null where nobody waits for it any more. */
async function go(chat: string, { id, at, conversation, exchanges }: Side, question: string): Promise<boolean | null> {
  const stop = new AbortController(), over = setTimeout(() => stop.abort(), PATIENCE_MS);
  set(chat, id, () => ({ exchanges: [...exchanges, { question }], next: "", stop }));
  const before = exchanges.flatMap(({ question, said }) => said && "answer" in said ? [{ question, answer: said.answer }] : []);
  // blanks come first, so that nothing on the way takes a slow answer for none
  const said = await fetch(at, { method: "POST", body: JSON.stringify({ conversation, question, before } satisfies AsideQuestion), signal: stop.signal })
    .then(async (answer) => AsideAnswer.parse(await answer.json())).catch(() => ({ failed: "offline" as const }));
  clearTimeout(over);
  if (!all.get(chat)!.some((side) => side.id === id)) return null;
  const answered = "answer" in said;
  set(chat, id, ({ next }) => ({ exchanges: [...exchanges, { question, said }], ...!answered && exchanges.length > 0 && !next && { next: question } }));
  return answered;
}

/** The side questions of a chat above its message box: one open, the others folded into a line each. */
export function Sides({ chat, drafts }: { chat: string; drafts: Drafts }) {
  const sides = useSyncExternalStore(subscribe, () => all.get(chat) ?? NONE), open = sides.find(({ folded }) => !folded), folded = sides.filter(({ folded }) => folded);
  if (sides.length === 0) return null;
  return (
    <div className="grid gap-2 pb-2">
      {folded.length > 0 && <div className="flex flex-wrap gap-2">{folded.map(({ id, exchanges: [first] }) => (
        <button key={id} type="button" {...use("chat_side_open")} className="flex relative min-h-6 max-w-[min(100%,20rem)] items-center gap-1 rounded-full bg-accent-soft px-2 text-xs text-accent touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-2.5" title={first!.question} aria-label={more.openSide(first!.question)}
          onClick={() => write(chat, (sides) => sides.map((side) => ({ ...side, folded: side.id !== id })))}><CornerDownRight size={12} className="flex-none" /><span className="truncate">{first!.question}</span><ChevronRight size={12} className="flex-none" /></button>
      ))}</div>}
      {open && <Card key={open.id} chat={chat} side={open} drafts={drafts} />}
    </div>
  );
}

const ACT = "min-h-8.5 rounded-sm px-2 text-xs text-dim hover:bg-hover hover:text-text touch:min-h-11";

function Card({ chat, side, drafts }: { chat: string; side: Side; drafts: Drafts }) {
  const { id, exchanges, next } = side, now = exchanges.at(-1)!, answers = exchanges.filter(({ said }) => said && "answer" in said) as { question: string; said: { answer: string; retold?: true } }[];
  const [whole, setWhole] = useState(0), [long, setLong] = useState(false), [copied, setCopied] = useState(0), [refused, setRefused] = useState<string | null>(null);
  const card = useRef<HTMLElement>(null), answer = useRef<HTMLDivElement>(null), narrow = useNarrow(), n = exchanges.length, text = now.said && "answer" in now.said ? now.said.answer : null;
  useLayoutEffect(() => {
    const shown = answer.current;
    if (!shown || whole === n) return;
    const measure = (): void => setLong(shown.scrollHeight > shown.clientHeight + 1), watch = new ResizeObserver(measure);
    measure();
    watch.observe(shown);
    return () => watch.disconnect();
  }, [text, whole, n]);
  const add = (): void => {
    const draft = drafts.of(chat), said = answers.map(({ question, said }) => quoted(`/btw ${question}\n${said.answer}`)).join("\n"), next = draftBehind(draft, said);
    // never cut, nor put behind a command, which would run it: then the box stays as it was
    const why = isCommand(draft.text) ? more.noQuote : next.text.length > MOST ? more.sideTooLong : null;
    setRefused(why);
    if (why) return;
    drafts.put(chat, next);
    card.current?.closest(".composer")?.querySelector("textarea")?.focus({ preventScroll: true });
  };
  const follow = (event: FormEvent): void => {
    event.preventDefault();
    if (!next.trim() || !now.said) return;
    // one that failed makes room for its next try
    void go(chat, "failed" in now.said ? { ...side, exchanges: exchanges.slice(0, -1) } : side, next.trim());
  };
  return (
    <section ref={card} aria-label={more.side} className="side flex max-h-[50dvh] flex-col gap-2 overflow-y-auto overscroll-contain rounded-xl border border-hair-strong bg-raised px-3 py-2 text-sm text-text shadow-card">
      <div className="flex min-h-8.5 items-center gap-2 text-xs text-dim">
        <span className="flex flex-none items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-accent"><CornerDownRight size={12} />{more.side}</span>
        {answers.at(-1)?.said.retold && <span className="truncate" title={more.retoldWhy}>· {more.retold}</span>}
        <span className="ml-auto flex flex-none items-center">
          {!now.said ? <button type="button" className={ACT} onClick={() => close(chat, id)}>{more.cancel}</button> : <>
            {text !== null && <button type="button" {...use("chat_side_copy")} className={ACT} onClick={() => void copy(text).then((done) => { if (done) setCopied(n); })}>{copied === n ? t.copied : t.copy}</button>}
            {answers.length > 0 && !narrow && <button type="button" {...use("chat_side_add")} className={ACT} onClick={add}>{more.addToMessage}</button>}
            {answers.length > 0 && <button type="button" {...use("chat_side_fold")} className={ACT} onClick={() => set(chat, id, () => ({ folded: true }))}>{more.fold}</button>}
            {answers.length > 0 && narrow && <More label={more.moreActs} choices={[{ icon: TextQuote, label: more.addToMessage, uses: "chat_side_add", act: add }]} trigger={<Ellipsis size={16} />} />}
            <button type="button" className="grid size-8.5 place-items-center rounded-sm hover:bg-hover hover:text-text touch:size-11" aria-label={more.close} title={more.close} onClick={() => close(chat, id)}><X size={14} /></button>
          </>}
        </span>
      </div>
      {exchanges.slice(0, -1).map(({ question, said }, i) => (
        <div key={i} className="grid gap-1 border-l border-line-strong pl-2 text-dim">
          <Asked>{question}</Asked>
          {said && ("answer" in said ? <div className="says [--chat-size:calc(.8125rem*var(--chat))]"><Markdown text={said.answer} /></div> : <p className="text-xs">{more.asideFailed[said.failed]}</p>)}
        </div>
      ))}
      <Asked>{now.question}</Asked>
      {!now.said && <p className="flex items-center gap-1.5 text-xs text-dim" role="status"><LoaderCircle size={12} className="flex-none animate-spin motion-reduce:animate-none" />{more.asking}</p>}
      {now.said && "failed" in now.said && <p className="text-xs text-dim" role="alert">{more.asideFailed[now.said.failed]}</p>}
      {text !== null && <>
        <div ref={answer} className={`says flex-none [--chat-size:calc(.875rem*var(--chat))] ${whole === n ? "" : "max-h-22 overflow-hidden"}`}><Markdown text={text} /></div>
        {long && whole !== n && <button type="button" {...use("chat_side_unfold")} className="self-start rounded-sm pr-2 text-xs text-dim hover:bg-hover hover:text-text touch:min-h-11" onClick={() => setWhole(n)}>{t.showMore}</button>}
      </>}
      {refused && <p className="text-xs text-notice" role="alert">{refused}</p>}
      {answers.length > 0 && (n < EXCHANGES || (now.said && "failed" in now.said)) && <form className="flex items-center rounded-md border border-line-strong bg-input pl-3 focus-within:border-accent" onSubmit={follow}>
        <input className="min-w-0 flex-1 bg-transparent text-base text-text outline-none touch:text-field" value={next} onChange={({ target }) => set(chat, id, () => ({ next: target.value }))} placeholder={more.followUp} aria-label={more.followUp} maxLength={LONGEST} enterKeyHint="send" />
        <button type="submit" {...use("chat_side_ask")} className="grid size-8.5 flex-none place-items-center text-dim hover:text-strong disabled:opacity-40 touch:size-11" aria-label={more.sendFollowUp} title={more.sendFollowUp} disabled={!now.said || !next.trim()}><ArrowUp size={14} /></button>
      </form>}
    </section>
  );
}

const Asked = ({ children }: { children: string }) => <p className="font-semibold break-words whitespace-pre-wrap text-strong">{children}</p>;
