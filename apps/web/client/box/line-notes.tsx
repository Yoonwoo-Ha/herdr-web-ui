import { MessageSquarePlus } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Changes } from "../../../../packages/wire/v1.ts";
import { addComment } from "../chat/comments.ts";
import { keep, kept, onKept } from "../kept.ts";
import { composes } from "../keys.ts";
import { pcOf } from "../pcs.ts";
import { keptRun, noteOf, runOf } from "../run.ts";
import { use, usedIn } from "../used.ts";
import { t } from "./words.ts";
import type { BoxProps } from "./frame.tsx";

/** A line as somebody picked it, and what the agent is told of it. */
interface Line { n: number; what: "added" | "removed" | "unchanged"; text: string }
/** It holds what was said of the line as it was picked: the agent may write the file again meanwhile. */
interface Picked { line: Line; path: string; quote: string }
/** A note that is being written. It is kept on the device until it goes with a message or is dropped. */
interface Draft extends Picked { text: string }

const lineOf = (row: HTMLElement): Line => ({ n: Number(row.dataset["n"]), what: row.dataset["s"] === "+" ? "added" : row.dataset["s"] === "-" ? "removed" : "unchanged", text: row.textContent.replace(/\n$/, "") });
/** The same line, and not only one at the same place: the agent may write above it meanwhile. */
const isAt = (line: Line, row: HTMLElement): boolean => { if (row.dataset["n"] !== String(line.n)) return false; const { what, text } = lineOf(row); return what === line.what && text === line.text; };
/** Git's name for no files at all, which a repository without a commit is compared with. */
const NOTHING = /^(?:4b825dc642cb6eb9a060e54bf8d69288fbee4904|6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321)$/;
/** A longer line, of a file that no person wrote, is told by how it begins. */
const MOST = 2_000;

/** What stands before the note in the message, in the words of today's Ovis. A name is a JSON string, so that it is one line whatever it holds. */
export function quoteOf({ n, what, text: all }: Line, path: string, pc: string, { root, main, from, to }: Pick<Changes, "root" | "main" | "from" | "to">): string {
  const text = all.slice(0, MOST);
  const named = (name: string): string => JSON.stringify(name).replace(/[\u2028\u2029\u0085]/g, (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`);
  // longer than any run of them in the line, which so cannot end it
  let longest = 2;
  for (const [run] of text.matchAll(/`+/g)) longest = Math.max(longest, run.length);
  const fence = "`".repeat(longest + 1), blank = /^[\s\u0085]+$/.test(all);
  return [
    `Diff note on ${named(path)}, ${what === "removed" ? "deletions" : "additions"} side, line ${n} (${what})`,
    `PC ${named(pc)}, repository ${named(root)}`,
    `Compared as captured: ${to !== undefined && to !== "staged" ? `commits ${from}..${to}` : `${to ?? "working tree"} ${NOTHING.test(from) ? "before the first commit" : main === null ? `on HEAD ${from}` : `since ${from}, where the branch left ${named(main)}`}`}`,
    ...blank ? ["The line holds only whitespace, written below as a JSON string."] : [],
    ...all.length > MOST ? [`Only the first ${MOST} of its ${all.length} characters follow.`] : [],
    fence, blank ? named(text) : text, fence,
  ].join("\n");
}

/**
 * Lets somebody pick one of the lines in it, and write to the pane's agent about it: the note goes with their next
 * message. What is being written stays here also when its file is no longer among those that changed.
 */
export function LineNotes({ pc, pane, ends, changes, path, was, children }: BoxProps & { changes: Changes | null; path: string | undefined; /** Its name before. */ was: string | null | undefined; children: ReactNode }) {
  const run = runOf(pc) ?? keptRun(pc.address), key = noteOf(pc.address, pane.id, run), first = noteOf(pc.address, pane.id), box = useRef<HTMLDivElement>(null), field = useRef<HTMLTextAreaElement>(null), marked = useRef<Element>(null);
  const [picked, setPicked] = useState<Picked | null>(null), [said, setSaid] = useState("");
  /** Undefined until the device has told what it kept: nothing is written over that unseen. */
  const [draft, setDraft] = useState<Draft | null>(), turn = useRef(0), begun = useRef<Draft>(undefined);
  /** What somebody wrote or dropped here: what was asked of the device before does not take its place. */
  const put = (now: Draft | null): void => { turn.current += 1; setDraft(now); };
  /** What the device has now. That it has none closes no field in which nobody has written yet. */
  const look = (): void => {
    const asked = turn.current += 1;
    void kept<Draft>(key).then(async (own) => {
      const before = key === first ? undefined : await kept<Draft>(first);
      // written before its PC had said what it runs, or by an Ovis that did not note that; a tab that has not heard it yet may have gone on with what is here
      if (!before || own && !(own.quote === before.quote && before.text.startsWith(own.text))) return own;
      // unless somebody has written here since it was read
      if (await keep(key, before, (now) => (now as Draft | undefined)?.text === own?.text)) void keep(first, undefined, (now) => (now as Draft | undefined)?.text === before.text);
      return before;
    }).catch(() => undefined).then((before) => {
      if (turn.current !== asked) return;
      setDraft((now) => before ?? (now && now === begun.current ? now : null));
      if (before) setSaid("");
    });
  };
  useEffect(() => {
    look();
    // written, added or dropped in another tab, it is so in this one
    return onKept((changed) => { if (changed === key) look(); });
  }, [key]);
  const { editing } = ends, writes = !!draft;
  useEffect(() => { if (!writes) return; editing?.(true); return () => editing?.(false); }, [writes, editing]);

  const pickedAt = (line: Line): Picked | null => changes && path !== undefined ? { line, path, quote: quoteOf(line, line.what === "removed" && was || path, pcOf(pc)?.name ?? "", changes) } : null;
  // of another file, or of one that was compared with something else, no line is picked
  const shown = (one: Picked | null | undefined): Picked | null => one && pickedAt(one.line)?.quote === one.quote ? one : null;
  const now = shown(picked), at = shown(draft) ?? (draft ? null : now), mark = at?.quote;
  // the lines are drawn without knowing of this, and anew whenever the agent has written
  useEffect(() => {
    if (!at) return;
    const show = (): void => {
      const row = [...box.current!.querySelectorAll<HTMLElement>(`[data-n="${at.line.n}"]`)].find((row) => isAt(at.line, row)) ?? null;
      if (row !== marked.current) {
        marked.current?.removeAttribute("data-picked");
        row?.setAttribute("data-picked", "");
      }
      // it is no longer among those that are drawn: nobody would see any more what they write about
      if (!row && !writes && box.current!.querySelector("[data-n]")) setPicked(null);
      marked.current = row;
    };
    show();
    const drawn = new MutationObserver(show);
    drawn.observe(box.current!, { subtree: true, childList: true, characterData: true, attributeFilter: ["data-n", "data-s"] });
    return () => { drawn.disconnect(); marked.current?.removeAttribute("data-picked"); marked.current = null; };
  }, [mark, writes]);

  const pick = (row: HTMLElement): void => { if (!draft) { setPicked(pickedAt(lineOf(row))); setSaid(""); } };
  const begin = (): void => {
    if (!now || draft !== null) return;
    // in this very press, or a phone does not open its keyboard
    flushSync(() => { setDraft(begun.current = { ...now, text: "" }); setSaid(""); });
    field.current?.focus();
  };
  /** Only what stands here: another tab may have gone on with it, and then that stands here. */
  const clear = ({ quote, text }: Draft): void => { put(null); void keep(key, undefined, (now) => (now as Draft | undefined)?.quote === quote && (now as Draft).text === text).then(look); };
  /** Whoever has a keyboard goes on from the line they wrote about. */
  const back = (): void => { if (draft) setPicked(draft); if (!matchMedia("(pointer: coarse)").matches) requestAnimationFrame(() => box.current?.querySelector<HTMLElement>(".lines")?.focus({ preventScroll: true })); };
  const add = (): void => {
    if (!draft?.text.trim()) return;
    if (!addComment(`${pc.address}|${pane.id}`, { quote: draft.quote, comment: draft.text.trim(), source: "diff" })) return setSaid(t.noteNotKept);
    clear(draft);
    back();
    setSaid(t.noteAdded(pane.title));
  };
  const step = (event: KeyboardEvent): void => {
    if (draft || event.altKey || event.ctrlKey || event.metaKey || (event.target as Element).closest("button,a")) return;
    if (event.key === "Enter" && now && !event.repeat) { event.preventDefault(); usedIn(box.current!, "changes_note"); return begin(); }
    const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (!by) return;
    event.preventDefault();
    const rows = [...box.current!.querySelectorAll<HTMLElement>("[data-n]")], from = now ? rows.findIndex((row) => isAt(now.line, row)) : -1, next = from < 0 ? rows.find((row) => row.getBoundingClientRect().bottom > row.closest(".lines")!.getBoundingClientRect().top + 8) : rows[Math.min(Math.max(from + by, 0), rows.length - 1)];
    if (next) { pick(next); next.scrollIntoView({ block: "nearest" }); }
  };

  const bar = !draft && (path !== undefined || said !== "");
  return <>
    <div ref={box} className="flex min-h-0 flex-1 flex-col" onKeyDown={step}
      onClick={({ target }) => { const row = (target as Element).closest<HTMLElement>("[data-n]"); if (row && getSelection()?.type !== "Range") pick(row); }}>{children}</div>
    {/* it comes with the line that is picked, and not as the search loses the keyboard: that would move the line from under the finger */}
    <div className={`flex flex-none items-center gap-3 text-sm ${now ? "" : "sheet:[:has(input[type=search])+&]:hidden"} ${bar ? "border-t border-hair bg-chrome px-safe-3 pt-1 pb-[calc(.25rem+var(--foot,env(safe-area-inset-bottom,0px)))]" : ""}`}>
      {/* always there, or a screen reader says nothing of what comes into it */}
      <p role="status" className={`min-w-0 flex-1 text-dim ${said ? "" : "truncate"}`}>{!bar ? "" : said || (now ? <>{t.lineAt[now.line.what](now.line.n)} <code className="ml-1 font-mono text-xs text-text">{now.line.text.trim().slice(0, 200)}</code></> : <>{t.pickLine}<span className="touch:hidden"> {t.pickByKeys}</span></>)}</p>
      {bar && <button type="button" {...use("changes_note")} className="flex h-8.5 flex-none items-center gap-1.5 rounded-md border border-line px-3 text-text hover:bg-hover disabled:opacity-50 touch:h-11" disabled={!now || draft === undefined} onClick={begin}><MessageSquarePlus size={14} />{t.addNote}</button>}
    </div>
    {draft && <form className="flex max-h-full flex-none flex-col gap-2 overflow-y-auto border-t border-hair bg-chrome px-safe-3 pt-2 pb-[calc(.5rem+var(--foot,env(safe-area-inset-bottom,0px)))]" onSubmit={(event) => { event.preventDefault(); add(); }}>
      <p className="flex-none text-xs text-dim [overflow-wrap:anywhere]">{pane.title} · {draft.path} · {t.lineAt[draft.line.what](draft.line.n)}</p>
      {draft.line.text.trim() && <p className="line-clamp-2 flex-none rounded-sm bg-panel px-2 py-1 font-mono text-xs text-text [overflow-wrap:anywhere]">{draft.line.text.trim().slice(0, 400)}</p>}
      <textarea ref={field} rows={2} className="max-h-40 w-full flex-none resize-none rounded-md border border-line-strong bg-input px-3 py-2 text-sm text-text outline-none focus:border-accent touch:text-field" aria-label={t.note} placeholder={t.aboutThisLine} value={draft.text}
        onChange={({ target }) => { const written = { ...draft, text: target.value }; put(written); void keep(key, written); }}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !composes(event.nativeEvent)) { event.preventDefault(); usedIn(event.currentTarget, "changes_add_note"); add(); } }} />
      <div className="flex flex-none items-center justify-end gap-2">
        <p role="alert" className="min-w-0 flex-1 text-sm text-blocked">{said}</p>
        <button type="button" className="h-8.5 rounded-md px-3 text-sm text-dim hover:bg-hover touch:h-11" onClick={() => { clear(draft); setSaid(""); back(); }}>{t.cancel}</button>
        <button type="submit" {...use("changes_add_note")} className="h-8.5 rounded-md bg-primary px-3 text-sm font-semibold text-on-primary disabled:opacity-50 touch:h-11" disabled={!draft.text.trim()}>{t.addToMessage}</button>
      </div>
    </form>}
  </>;
}
