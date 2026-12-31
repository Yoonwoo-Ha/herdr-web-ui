import { ArrowUp, Ellipsis, LockKeyhole, TextCursorInput } from "lucide-react";
import { type Ref, type RefObject, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { looksLikeKey } from "../../../../packages/terminal/index.ts";
import type { Drafts } from "../drafts.ts";
import { use, type Use, usedIn } from "../used.ts";
import { t } from "./words.ts";
import { keepKeyboard, useKeyboardHeld, useKeyboardUp } from "./keyboard.ts";

const FIELD = "min-h-11 min-w-0 flex-1 rounded-2xl border border-line-strong bg-raised px-3 py-2 text-[max(16px,var(--chat-size))]/6 text-strong outline-none focus:border-accent";
const SEND = "grid size-11 flex-none place-items-center";
const FACE = "grid size-8 place-items-center rounded-full bg-primary text-on-primary";
/** The keys, where they stand behind a button of the line. */
export interface Folded { open: boolean; turn: () => void }

/** What others do with the line. */
export interface Line { field: HTMLTextAreaElement; put: (text: string) => void; /** What puts a text where the line is marked now, though somebody types on until it comes. false: another line stands there by then, and it goes nowhere. */ here: () => (text: string) => boolean }

/** A keyboard that is asked for the word it composes has given it by then. */
const WORD_MS = 300;
/** What a program draws of an answer is here by then. */
const ANSWERED_MS = 1_500;

/** Where a line is written before it goes to the terminal, with all a phone's keyboard can compose. It mends nothing there: a flag or a path would become another word. `send`: null while nobody would get it; false: it did not go, and stays. `insert`: without the Enter that ends it. */
export function InputLine({ line, drafts, draftKey, send, folded }: { line: Ref<Line>; drafts: Drafts; draftKey: string; send: ((line: string, insert: boolean) => boolean) | null; folded: Folded | null }) {
  const given = useSyncExternalStore(drafts.subscribe, drafts.given), held = useKeyboardHeld(), up = useKeyboardUp();
  const field = useRef<HTMLTextAreaElement>(null), composing = useRef(false), waits = useRef<ReturnType<typeof setTimeout>>(undefined), inserts = useRef(false), sent = useRef(0), late = useRef<(() => void)[]>([]);
  // what looks like a key to something is on no disk
  const keep = (text: string): void => drafts.write(draftKey, { text, files: [] }, !looksLikeKey(text));
  // the words in the box belong to the browser: only what came from elsewhere is put there, and not under what a keyboard composes
  useLayoutEffect(() => {
    const box = field.current!, { text } = drafts.of(draftKey);
    if (!composing.current && box.value !== text) box.value = text;
  }, [given, drafts, draftKey]);
  const put = (text: string, from = field.current!.selectionStart, to = field.current!.selectionEnd): void => {
    const box = field.current!;
    // who is further on by now stays there
    box.setRangeText(text, from, to, box.selectionStart > to ? "preserve" : "end");
    keep(box.value);
  };
  useImperativeHandle(line, () => ({ field: field.current!, put: (text) => put(text), here: () => {
    const { selectionStart: from, selectionEnd: to, value } = field.current!, before = value.slice(0, to), count = sent.current;
    const goes = (text: string): boolean => {
      const { value } = field.current!;
      // the same line is written on, or another file for it has come first: where the cursor is then
      if (sent.current === count && value.startsWith(before)) put(text, from, to);
      else if (sent.current === count || value === "") put(text);
      else return false;
      return true;
    };
    // the keyboard would write the word it composes over it
    return (text) => composing.current ? (late.current.push(() => void goes(text)), true) : goes(text);
  } }));

  const submit = (insert = inserts.current): void => {
    const box = field.current!;
    inserts.current = insert;
    clearTimeout(waits.current);
    waits.current = undefined;
    if (!send) return;
    if (composing.current) {
      // the word goes into the box first, or the keyboard would write it into the emptied one. Where it does not come, the next tap sends
      waits.current = setTimeout(() => { waits.current = undefined; composing.current = inserts.current = false; }, WORD_MS);
      box.blur();
      box.focus();
      return;
    }
    inserts.current = false;
    if (!send(box.value, insert)) return;
    sent.current++;
    box.value = "";
    keep("");
  };
  const now = useRef(submit);
  now.current = submit;
  useEffect(() => {
    const box = field.current!;
    let shift = false;
    // An iPhone's keyboard does not name the key, and with some Enter ends a syllable too: a new line is what it means
    const key = (event: globalThis.KeyboardEvent): void => { shift = event.shiftKey; };
    const line = (event: InputEvent): void => {
      if (shift || (event.inputType !== "insertLineBreak" && event.inputType !== "insertParagraph")) return;
      event.preventDefault();
      // the button is another way to it
      usedIn(box, "terminal_send_line");
      now.current(false);
    };
    box.addEventListener("keydown", key);
    box.addEventListener("beforeinput", line);
    return () => {
      clearTimeout(waits.current);
      box.removeEventListener("keydown", key);
      box.removeEventListener("beforeinput", line);
    };
  }, []);
  return (
    <form className={`flex flex-none items-end gap-1 border-t border-hair bg-panel px-safe-2 py-1.5 ${folded && !folded.open && !up ? "max-wide:pb-[max(.375rem,env(safe-area-inset-bottom,0px))]" : ""}`} onSubmit={(event) => { event.preventDefault(); submit(false); }}>
      {folded && <button type="button" {...use("terminal_fold_bar")} className={SEND} aria-label={t.terminalKeys} title={t.terminalKeys} aria-pressed={folded.open} onPointerDown={(event) => { event.preventDefault(); keepKeyboard(event.pointerId); }} onMouseDown={(event) => event.preventDefault()} onClick={folded.turn}><i className={`grid size-8 place-items-center rounded-full ${folded.open ? "bg-accent-soft text-strong" : "text-dim"}`}><Ellipsis size={18} /></i></button>}
      {/* it has the room of one line and grows over the terminal's last rows: with less room every line of it would give the program another size */}
      <div className="relative h-11 min-w-0 flex-1"><textarea ref={field} rows={1} inputMode={held ? "none" : undefined} className={`${FIELD} absolute inset-x-0 bottom-0 z-1 max-h-28 w-full resize-none [field-sizing:content]`} placeholder={t.typeLine} aria-label={t.inputLine} enterKeyHint="send" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
        onInput={({ currentTarget }) => keep(currentTarget.value)} onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => {
          composing.current = false;
          const then = late.current.splice(0);
          // Safari tells of the word's end before the word is there
          if (then.length > 0) setTimeout(() => { if (field.current) for (const one of then) one(); });
          if (!waits.current) return;
          clearTimeout(waits.current);
          // a keyboard may take its word back, and an Enter alone was not meant
          waits.current = setTimeout(() => { waits.current = undefined; if (field.current!.value) now.current(); });
        }} /></div>
      {/* only where something is written: with an empty line there is but Enter */}
      <button type="button" {...use("terminal_insert_line")} className={`${SEND} text-dim active:text-strong disabled:opacity-40 [form:has(textarea:placeholder-shown)_&]:hidden`} aria-label={t.insertLine} title={t.insertLine} disabled={!send} onMouseDown={(event) => event.preventDefault()} onClick={() => submit(true)}><TextCursorInput size={18} /></button>
      <Send off={!send} uses="terminal_send_line" />
    </form>
  );
}

const Send = ({ off, uses }: { off: boolean; uses: Use }) =>
  <button type="submit" {...use(uses)} className={`${SEND} disabled:opacity-40`} aria-label={t.send} disabled={off} onMouseDown={(event) => event.preventDefault()}><i className={FACE}><ArrowUp size={16} /></i></button>;

/**
 * The answer to `question`, which the terminal does not show. It goes to the terminal alone, and nothing here keeps it. It
 * lies over the last lines: a program that asks is not made to draw anew. `send`: null without a connection, as another
 * one may have answered until there is one. `cancel` answers with Ctrl+C.
 */
export function HiddenLine({ field, question, send, cancel }: { field: RefObject<HTMLInputElement | null>; question: string; send: ((answer: string) => void) | null; cancel: () => void }) {
  useEffect(() => {
    const input = field.current!, clear = (): void => { if (document.hidden) input.value = ""; };
    document.addEventListener("visibilitychange", clear);
    return () => { document.removeEventListener("visibilitychange", clear); input.value = ""; };
  // what was typed for one question answers no other
  }, [field, question]);
  // the question stands here until the terminal has drawn what came of an answer: a second press would stop what runs since
  const [gone, setGone] = useState(false);
  useEffect(() => { if (!gone) return; const over = setTimeout(() => setGone(false), ANSWERED_MS); return () => clearTimeout(over); }, [gone]);
  const submit = (): void => {
    if (!send) return;
    setGone(true);
    const { value } = field.current!;
    field.current!.value = "";
    send(value);
  };
  return (
    <form className="absolute inset-x-0 bottom-0 z-10 border-t border-hair bg-panel px-safe-2 pt-2 pb-1.5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <p className="flex items-center gap-2 px-2 pb-1.5 text-sm"><LockKeyhole size={14} className="flex-none text-dim" /><span className="min-w-0 truncate">{question}</span><small className="ml-auto flex-none text-xs text-dim">{t.neverKept}</small></p>
      <div className="flex items-center gap-1">
        <input ref={field} type="password" className={FIELD} aria-label={t.password} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} maxLength={4096} />
        <button type="button" className="min-h-11 flex-none rounded-md px-2.5 text-sm font-medium text-dim active:text-strong disabled:opacity-40" disabled={!send || gone} onMouseDown={(event) => event.preventDefault()} onClick={() => { field.current!.value = ""; setGone(true); cancel(); }}>{t.cancel}</button>
        <Send off={!send} uses="terminal_password_field" />
      </div>
    </form>
  );
}
