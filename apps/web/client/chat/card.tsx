import { ArrowLeft, Check, ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { grants } from "../../../../packages/wire/plain.ts";
import { OWN_CHROME, type Question } from "../../../../packages/wire/v1-first.ts";
import { aboutOf, askedIn, detailOf, labelOf, saidOf, useRead, wordsOf } from "../card.tsx";
import { t } from "../card-words.ts";
import type { Drafts } from "../drafts.ts";
import { composes } from "../keys.ts";
import { onceWhole } from "../once-whole.ts";
import { later } from "../later.ts";
import { act, isOpen, isTrouble, type Sent, uuid } from "../outbox.ts";
import { named } from "../own-named.ts";
import { TOOL } from "../parts.tsx";
import { nameOf } from "../picked.ts";
import { clock } from "../times.ts";
import { use, usedIn } from "../used.ts";
import { Undrawn, Unfolded } from "./code.tsx";
import { Drawing } from "./drawing.tsx";
import { Markdown, textOf, Words } from "./markdown.tsx";
import { chatSettings as settings } from "./settings.ts";

/** What stands with a command: the agent's words, which may have the command in them too, and apart from them what the program itself says, as a warning. */
const besides = (about: string, command: string): string[] => {
  const all = `\n${about}\n`, at = all.lastIndexOf(`\n${command}\n`);
  return [all.slice(0, at), all.slice(at + command.length + 1)].map((part) => part.trim());
};

/** What finds no room scrolls inside of these, down to a few lines of it: first what is asked about, then what the program warns of, and the answers last. An older browser scrolls the card. */
const GIVES = "flex basis-[content] flex-col", ASKED = `${GIVES} shrink-[99999] supports-[flex-basis:content]:h-24`, ABOUT = `${GIVES} shrink-[99999] supports-[flex-basis:content]:h-13`,
  WARNED = `${GIVES} shrink-[999] supports-[flex-basis:content]:h-13`, ANSWERS = `${GIVES} supports-[flex-basis:content]:h-20`, SCROLLS = "goes-on overflow-y-auto";

const useKeyed = later(() => import("../keyed.tsx"));

const isMarked = (question: Question, text: string): boolean => question.prose === true && /[*`]/.test(text);
/** What an option is called as the card shows it, without the signs of Markdown. */
export const shownName = (question: Question, option: Question["options"][number]): string => { const { name } = nameOf(labelOf(question, option)); return isMarked(question, name) ? textOf(name) : name; };

/** The label of what was answered, or the key that was pressed in a dialog that nobody can read. */
export const answerOf = ({ question, options, text }: Extract<Sent["what"], { kind: "answer" }>): string =>
  question.sends ? t.submit : [...options.flatMap((id) => question.screen ? id : question.options.filter((option) => option.id === id).slice(0, 1).map((option) => nameOf(labelOf(question, option)).name)), ...text ? [text] : []].join(", ");

/** What was begun on a card and is on no disk, by its PC and question: it is there again for who has looked at another pane. */
const begun = new Map<string, unknown>();
/** `id`: with the PC, as two of them may ask the very same and call it alike. */
export function useBegun<T>(id: string, first: T): [T, (change: (now: T) => T) => void] {
  const [now, set] = useState(begun.get(id) as T | undefined);
  return [now ?? first, (change) => { const next = change((begun.get(id) as T | undefined) ?? first); begun.set(id, next); set(next); }];
}
/** Where the words on the card of `chat` are kept: those for its message box are others. */
export const cardOf = (chat: string): string => `${chat}|card`;

/**
 * The question of a pane and its answers. `sent` is the last answer given to it, which the outbox keeps, so the card
 * may close and open again and still says what was pressed. Give it the question's id as `key`: another question is another card.
 */
export function Card({ address, question, behind, sent, drafts, answer: say, watch, terminal }: {
  address: string; question: Question; /** Something covers it: nobody has read it before that is gone. */ behind: boolean; sent: Sent | undefined; drafts: Drafts; answer: (options: string[], text: string | null) => void; /** Nobody can answer from here. */ watch: boolean; terminal: ReactNode;
}) {
  const { text, command, plan, topic, tool, place: nth, sends, options, many, write, optional, kept, prose, screen, ends, given: before } = question, about = aboutOf(question), keyed = useKeyed(screen !== undefined), place = cardOf(`${address}|${question.pane}`);
  const given = sent?.what.kind === "answer" ? sent.what : undefined;
  /** What is on its way, also from the message box or another tab: it shows instead of what was picked here. A key is that until the screen has changed. */
  const out = sent && !isTrouble(sent) && given?.question.screen?.id === screen?.id ? given : undefined;
  const [chosen, setChosen] = useBegun<readonly string[]>(`${address}|${question.id}`, given?.options ?? before?.options ?? []);
  /** That the words were taken out here: those it was answered with before do not come again. */
  const emptied = `${address}|${question.id} emptied`;
  const [typed, setOwn] = useState(() => { const was = drafts.of(place); return screen ? undefined : was.to === question.id ? was.text : begun.has(emptied) ? "" : given ? given.text ?? "" : undefined; });
  const own = typed ?? before?.text ?? "";
  const { fresh, anew, begins, isMeant } = useRead(`${askedIn(question)}${sent && isTrouble(sent) ? sent.request : ""}${behind}${screen !== undefined && !keyed}`);
  /** Down to one line, so that what the answer depends on can be read above it. */
  const [folded, setFolded] = useState(false);
  /** What came of the way back. It is worth nothing later: without a connection it only says so. */
  const [turned, setTurned] = useState<"sending" | "lost" | "unclear" | null>(null);
  const still = fresh || watch || out !== undefined || turned === "sending";
  const words = own.trim() || null;
  /** Nothing is chosen or said, and one may go on so. Who has come back to one answer keeps that: no key takes it out again. */
  const skips = optional === true && !words && (many ? chosen.length === 0 : !before);
  const press = (id: string): void => {
    if (!isMeant() || still) return;
    if (!many) return answer([id], null);
    setChosen((now) => now.includes(id) ? now.filter((other) => other !== id) : [...now, id]);
  };
  const hand = (): void => {
    if (!isMeant() || still || !(words || chosen.length > 0 || skips)) return;
    // what was sent has its own row; other words are of another window
    if (drafts.of(place).text === own) drafts.write(place, { text: "", files: [] });
    answer(many ? chosen.filter((id) => options.some((option) => option.id === id)) : [], words);
  };
  const answer = (ids: string[], words: string | null): void => { setTurned(null); say(ids, words); };
  const turn = async (): Promise<void> => {
    if (!isMeant() || still) return;
    setTurned("sending");
    const receipt = await act(`${address}/v1/panes/${encodeURIComponent(question.pane)}/answer`, { request: uuid(), question: question.id, options: [], text: null, back: true }).catch(() => navigator.onLine ? undefined : null);
    // the other question may be a moment behind: this one is new again
    anew();
    setTurned(receipt === null ? "lost" : receipt?.result === "delivered" ? null : "unclear");
  };
  /** What stands over the question, while there is room for both. */
  const head = folded || tool === OWN_CHROME ? undefined : plan ? t.planReady : topic, dot = <i className="size-1.75 flex-none rounded-full bg-accent" />, count = nth && <small className="flex-none text-xs text-dim tabular-nums">{nth}</small>;
  const said = turned ? { sending: t.sending, lost: t.connection.lost, unclear: t.notBack }[turned] : sent && saidOf(sent);

  const ticked = out?.options ?? (many ? chosen : before?.options ?? []), /** there a yes is for more than this once */ kinds = tool === OWN_CHROME ? [] : grants(options.map(({ label }) => label));
  const [told, warned] = about && command ? besides(about, command) : [];
  const panel = "rounded-xl border border-hair bg-frame shadow-edge", aside = "px-2 text-xs break-words whitespace-pre-line text-dim", /** A file's name such as __init__.py stays as it is. */ inWords = (text: string): ReactNode => isMarked(question, text) ? <Undrawn.Provider value><Words text={text} /></Undrawn.Provider> : text;
  return (
    <section className="card mx-auto mb-2 flex max-h-[max(60%,min(85%,32rem))] w-[calc(100%-1.5rem)] max-w-(--chat-width) flex-col gap-2 overflow-y-auto overscroll-contain rounded-2xl border border-hair-strong bg-well p-2 shadow-card" aria-label={t.question} {...begins}>
      <div className={folded ? "flex-none" : ASKED}><header className={`flex items-start gap-2 pl-2 [--fades:3rem] ${folded ? "" : SCROLLS}`}>
        {question.back && !watch && <button type="button" {...use("card_back")} className="sticky top-0 -ml-1 flex min-h-8.5 flex-none items-center gap-1 self-start rounded-sm bg-well px-2 text-xs text-dim -outline-offset-2 hover:bg-hover aria-disabled:opacity-50 touch:min-h-11 touch:text-sm" aria-disabled={still} onClick={() => void turn()}><ArrowLeft size={14} />{t.back}</button>}
        <div className="my-auto min-w-0 flex-1 space-y-1">
          {head && <p className="flex items-baseline gap-2">{dot}<b className="min-w-0 flex-1 text-sm font-semibold break-words text-strong">{head}</b>{count}</p>}
          <div className="flex items-baseline gap-2">{!head && dot}
            {prose ? <div {...!text.includes("\n") && { role: "heading", "aria-level": 2 }} className={`says min-w-0 flex-1 break-words text-strong ${folded ? "max-h-[1lh] overflow-hidden" : ""}`}><Undrawn.Provider value><Markdown text={text} /></Undrawn.Provider></div>
              : <h2 className={`min-w-0 flex-1 whitespace-pre-wrap text-strong ${head ? "text-chat" : "text-sm font-semibold"} ${folded ? "truncate" : ""}`}>{screen ? t.unreadable : wordsOf(question)}</h2>}
            {!head && count}
          </div>
        </div>
        {/* unfolded, the answers come to stand under the finger: they are new again */}
        <button type="button" {...use("card_whole")} className={`${TOOL} sticky top-0 mr-1 self-start text-dim -outline-offset-2`} aria-label={t.wholeQuestion} aria-expanded={!folded} onClick={() => { setFolded(!folded); anew(); }}>{folded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button>
      </header></div>
      {!folded && <>
        {about && <div className={plan ? ASKED : ABOUT}><div className={`${SCROLLS} space-y-2`}>
          {prose ? <p className={aside}>{about}</p>
            : plan ? <div className={`says plan ${panel} px-3 py-2 -outline-offset-2`} tabIndex={0}><Unfolded.Provider value><Markdown text={about} /></Unfolded.Provider></div>
            : <pre className={`${panel} px-3 py-2 text-xs/normal break-words whitespace-pre-wrap -outline-offset-2`} tabIndex={0}><Drawing text={command ?? about} /></pre>}
          {told && <p className={aside}>{told}</p>}
        </div></div>}
        {warned && <div className={WARNED}><p className={`${aside} ${SCROLLS}`}>{warned}</p></div>}
        {tool === OWN_CHROME && topic && <p className={`${aside} flex-none`}>{named(question.browser, (keep) => t.ownChrome(keep(topic), question.anew))}</p>}
        {ends !== undefined && <p className={`${aside} flex-none`}>{t.endsAt(clock(ends))}</p>}
        {kept && <p className={`${aside} flex-none`}>{t.kept}</p>}
        {options.length === 0 && !write && (screen && keyed
          ? <keyed.Keyed {...{ screen, sent, still, terminal }} question={`${address}|${question.id}`} busy={out !== undefined} press={watch ? null : (key, words, free) => { const goes = isMeant() ? !still : free && !out; if (goes) answer(key ? [key] : [], words); return goes; }} />
          : <p className="px-2 pb-1 text-sm text-dim">{watch ? t.unreadable : t.answerInTerminal} {terminal}</p>)}
        {options.length > 0 && !sends && <div className={ANSWERS}><div className={`${panel} ${SCROLLS} divide-y divide-hair`} role={many ? "group" : undefined}>
          {options.map((option, i) => {
            const { id } = option, label = labelOf(question, option), detail = detailOf(question, option), on = ticked.includes(id), kind = kinds[i], { name, pick } = nameOf(label);
            return (
              <button key={id} type="button" {...use("card_answer")} aria-pressed={on} aria-disabled={still || option.away} disabled={watch || option.away} onClick={() => press(id)}
                className={`option flex min-h-8.5 w-full items-baseline gap-2 px-3 py-2 text-left text-sm text-strong hover:bg-hover aria-disabled:text-dim aria-pressed:bg-accent-soft aria-pressed:text-strong aria-pressed:shadow-[inset_0_0_0_1px_var(--accent)] touch:min-h-11 ${label.length > 40 ? "touch:text-base" : "touch:text-lg"}`}>
                <i className="grid h-4.5 min-w-5 flex-none place-items-center rounded-xs bg-key px-1 font-mono text-2xs font-medium text-dim not-italic">{i + 1}</i>
                {many && <i className={`grid size-4.5 flex-none place-items-center self-start rounded-xs border touch:mt-0.75 ${on ? "border-accent text-accent" : "border-line-strong bg-input"}`}>{on && <Check size={12} strokeWidth={3} />}</i>}
                <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1 font-medium">
                  <span className="min-w-0">{inWords(name)}</span>
                  {pick && <small className="rounded-full bg-accent-soft px-1.75 text-xs/5 font-normal text-accent">{t.recommended}</small>}
                  {kind && <small className="ml-auto rounded-full bg-raised px-1.75 text-xs/5 font-normal text-dim">{t.grants[kind]}</small>}
                  {detail && <small className="basis-full text-xs font-normal whitespace-pre-line text-dim touch:text-base">{inWords(detail)}</small>}
                </span>
                {out && on && !many && isOpen(sent!) && <LoaderCircle size={16} className="flex-none animate-spin self-center text-accent" />}
              </button>
            );
          })}
        </div></div>}
        {write && !watch && !sends && <label className="flex flex-none flex-col gap-1 px-2 text-xs text-dim">{options.length > 0 && t.orOwnWords}
          {/* what an answer takes away is on the card: an empty box is no word of it, nor is one with other words */}
          {before?.text && !out && own !== before.text && <span className="break-words whitespace-pre-wrap">{t.inPlaceOf(before.text)}</span>}
          <textarea {...use("card_own_words")} className="max-h-36 min-h-8.5 w-full resize-none rounded-md border border-line-strong bg-input px-3 py-1.5 text-text [field-sizing:content] touch:min-h-11 touch:py-2.5 text-chat/normal touch:text-[length:max(16px,var(--chat-size))]" rows={1} value={out ? out.text ?? "" : own} placeholder={plan ? t.mendPlan : t.ownWords} aria-label={plan ? t.mendPlan : t.ownWords} readOnly={out !== undefined} onChange={({ target: { value } }) => { setOwn(value); if (value) begun.delete(emptied); else begun.set(emptied, true); drafts.write(place, { text: value, files: [], to: question.id }); }}
            onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.altKey && (settings.enterSends || event.metaKey || event.ctrlKey) && (!composes(event.nativeEvent) || onceWhole(event.nativeEvent))) { event.preventDefault(); if (words && !event.nativeEvent.isComposing) { usedIn(event.currentTarget, "card_submit"); hand(); } } }} />
        </label>}
        {!watch && (many || words || sends || skips || (write && options.length === 0)) && <button type="button" {...use("card_submit")} className="mx-2 mb-1 min-h-8.5 flex-none self-start rounded-md bg-primary px-4 font-medium text-on-primary aria-disabled:opacity-50 touch:min-h-11" aria-disabled={still || (!sends && !words && chosen.length === 0 && !skips)} onClick={sends ? () => press(options[0]!.id) : hand}>{skips ? t.skip : t.submit}{many && ticked.length > 0 && ` (${ticked.length})`}</button>}
      </>}
      <p className={`px-2 text-xs/normal empty:hidden ${sent && isTrouble(sent) ? "text-blocked" : "text-dim"}`} role="status">{said}</p>
    </section>
  );
}
