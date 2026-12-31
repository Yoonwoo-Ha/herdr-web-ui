import { Popover } from "@base-ui/react/popover";
import { MessageSquarePlus, MessageSquareQuote, Quote, X } from "lucide-react";
import { type KeyboardEvent, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { handy, useBack } from "../back.ts";
import type { Draft, Drafts } from "../drafts.ts";
import { composes, useKey, written } from "../keys.ts";
import { use, usedIn, useWhose } from "../used.ts";
import { type Comment, addComment, draftBehind, dropComments, isCommand, keyOf, MOST } from "./comments.ts";
import { sourceOf } from "./formula.ts";
import { quoted } from "./quoted.ts";
import { more } from "./more-words.ts";

const EDGE = 8, OFFER_W = 148, FORM_W = 360, FORM_H = 220;
/** Below a selection made by touch: clear of its handles, while the phone's own menu stands above it. */
const HANDLES = 28;
/** In a chat narrower than this the form lies along its foot. */
const NARROW = 560;

const REPLY = ".row > .says";
/** What is selected as it reads there, without the time and the copies under a reply, and a formula as it was written: its signs alone say something else. */
function wordsOf(selection: Selection, selected: Range, reply: Element): string {
  // the browser alone knows where its lines end, and says nothing of what is hidden. It is not drawn meanwhile
  const plain = (): string => { const { classList } = document.documentElement; classList.add("quoting"); try { return selection.toString(); } finally { classList.remove("quoting"); } };
  if (!reply.querySelector(".katex")) return plain();
  const range = selected.cloneRange(), at = (node: Node): Element | null | undefined => { const one = (node instanceof Element ? node : node.parentElement)?.closest(".katex"); return one?.closest(".katex-display") ?? one; };
  const first = at(range.startContainer), last = at(range.endContainer), copy = document.createElement("div");
  if (first) range.setStartBefore(first);
  if (last) range.setEndAfter(last);
  copy.className = "says";
  copy.style.cssText = "position:fixed;left:-9999px";
  copy.append(range.cloneContents());
  if (!copy.querySelector(".katex")) return plain();
  for (const one of copy.querySelectorAll("figcaption, button")) one.remove();
  for (const one of copy.querySelectorAll(".katex")) {
    const block = one.closest(".katex-display"), source = document.createElement("span");
    source.textContent = sourceOf(one.querySelector("annotation")?.textContent ?? one.textContent, block !== null);
    // its lines and blanks count, whatever stands around it
    source.style.whiteSpace = "pre-wrap";
    (block ?? one).replaceWith(source);
  }
  document.body.append(copy);
  try { return copy.innerText; } finally { copy.remove(); }
}
/** Whether words stand in `range`, which begins behind the `reply`, that can be seen and selected. Those of the row under a reply come and go, and are none. */
function isSaid(range: Range, reply: Element): boolean {
  const all = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  all.currentNode = reply;
  for (let one = all.nextNode(); one && range.comparePoint(one, 0) <= 0; one = all.nextNode()) {
    if (!range.intersectsNode(one)) continue;
    const text = one.nodeValue!.slice(0, one === range.endContainer ? range.endOffset : undefined), within = one.parentElement!, { userSelect, webkitUserSelect } = getComputedStyle(within);
    if (text.trim() && (userSelect || webkitUserSelect) !== "none" && !within.closest(".foot") && within.getClientRects().length > 0) return true;
  }
  return false;
}
/** The words of one reply that are selected, and where they stand; null where something else is, or something of more than one. */
function selectedIn(chat: HTMLElement): { quote: string; range: Range } | null {
  const selection = getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0).cloneRange(), start = range.startContainer, reply = (start instanceof Element ? start : start.parentElement)?.closest(REPLY);
  if (!reply || !chat.contains(reply)) return null;
  // three clicks select on to the beginning of what follows, where nothing is selected any more
  const rest = document.createRange();
  rest.setStartAfter(reply);
  if (range.comparePoint(reply, reply.childNodes.length) === 0) {
    rest.setEnd(range.endContainer, range.endOffset);
    if (isSaid(rest, reply)) return null;
    range.setEnd(reply, reply.childNodes.length);
  }
  const text = wordsOf(selection, range, reply);
  return text.trim() ? { quote: text, range } : null;
}

interface Placed { quote: string; left: number; top: number }

/** Words not saved yet, by what they are about: for this tab, also when the page is loaded anew. The old client's. */
const halves = new Map<string, string>();
const draftOf = (chat: string, quote: string) => {
  const key = `ovis:reply-comment-draft:${keyOf(chat)}\n${quote}`;
  return {
    read: (): string => { try { return halves.get(key) ?? sessionStorage.getItem(key) ?? ""; } catch { return ""; } },
    write: (text: string): void => { halves.set(key, text); try { if (text) sessionStorage.setItem(key, text); else sessionStorage.removeItem(key); } catch { /* until it is closed */ } },
  };
};

/** What can be done with a passage somebody selected in a reply: quote it in the message, or say something on it. */
export function Passage({ chat, scroller, drafts }: { chat: string; scroller: RefObject<HTMLElement | null>; drafts: Drafts }) {
  const layer = useRef<HTMLDivElement>(null);
  const [offer, setOffer] = useState<Placed | null>(null), [form, setForm] = useState<Placed | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null), touch = useRef(matchMedia("(pointer: coarse)").matches), dragging = useRef(false), pressing = useRef(false);

  const place = useCallback((): void => {
    const text = scroller.current, host = layer.current, found = text && !dragging.current && selectedIn(text);
    // a touch may take the selection away on its way down to the offer
    if (!found || !host) { if (!pressing.current) setOffer(null); return; }
    const { quote, range } = found, all = [...range.getClientRects()].filter(({ width, height }) => width > 0 || height > 0), first = all[0], last = all.at(-1);
    if (!first || !last) return setOffer(null);
    const box = host.getBoundingClientRect(), mouse = touch.current ? null : pointer.current, gap = touch.current ? HANDLES : EDGE, height = touch.current ? 44 : 34;
    const bottom = box.bottom - EDGE - over(host);
    let top = mouse ? mouse.y + EDGE : last.bottom + gap;
    if (top + height > bottom) top = first.top - height - gap;
    setOffer({ quote, left: within((mouse?.x ?? last.right) - box.left - OFFER_W / 2, box.width - OFFER_W - EDGE), top: within(top - box.top, bottom - box.top - height) });
  }, [scroller]);

  const lift = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const down = (event: PointerEvent): void => {
      if (!scroller.current?.contains(event.target as Node)) return;
      touch.current = event.pointerType !== "mouse";
      dragging.current = !touch.current && event.button === 0;
      pointer.current = null;
    };
    const up = ({ clientX, clientY }: PointerEvent): void => {
      // a finger that left the offer pressed nothing
      if (pressing.current) lift.current = setTimeout(() => { pressing.current = false; place(); }, 500);
      if (!dragging.current) return;
      dragging.current = false;
      pointer.current = { x: clientX, y: clientY };
      // what a click leaves selected is settled only after it
      requestAnimationFrame(place);
    };
    const scrolled = ({ target }: Event): void => { if (target === scroller.current) place(); };
    const heard = [["pointerdown", down], ["pointerup", up], ["selectionchange", place], ["scroll", scrolled]] as const;
    for (const [name, listener] of heard) document.addEventListener(name, listener as EventListener, true);
    // selected before this part was here
    place();
    return () => { for (const [name, listener] of heard) document.removeEventListener(name, listener as EventListener, true); };
  }, [scroller, place]);

  const cited = (): Draft => draftBehind(drafts.of(chat), `${quoted(offer!.quote)}\n\n`);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.of(chat).text);
  // after a `!` what an agent wrote would be run
  const why = !offer ? null : isCommand(draft) ? more.noQuote : cited().text.length > MOST ? more.tooLong : null, fits = why === null;
  const pressed = (): void => { clearTimeout(lift.current); pressing.current = false; };
  const composer = (): HTMLTextAreaElement | null => layer.current!.closest(".chat")!.parentElement!.querySelector(".composer textarea");
  const intoMessage = (): void => {
    pressed();
    if (!fits || !offer) return;
    const next = cited();
    setOffer(null);
    getSelection()?.removeAllRanges();
    const field = composer();
    // while the finger is still counted, or an iPhone shows no keyboard
    field?.focus();
    drafts.put(chat, next);
    requestAnimationFrame(() => { field?.setSelectionRange(field.value.length, field.value.length); if (field) field.scrollTop = field.scrollHeight; });
  };
  /** With a keyboard one goes on where the form was opened, or at the message the comment goes with. */
  const closed = (saved: boolean): void => {
    setForm(null);
    if (saved) getSelection()?.removeAllRanges(); else place();
    if (!touch.current) requestAnimationFrame(() => (layer.current?.querySelector<HTMLElement>("[data-comment]") ?? composer())?.focus({ preventScroll: true }));
  };
  useKey("quote", offer && !form && fits ? intoMessage : undefined);

  const button = "flex min-h-8.5 items-center gap-1.5 px-3 text-sm text-strong hover:bg-hover aria-disabled:text-dim touch:min-h-11 touch:min-w-11", key = written("quote");
  return (
    // over a note, but for why nothing can be quoted: that would lie on the words of its question
    <div className={`pointer-events-none absolute inset-0 ${fits ? "z-20" : "z-10"}`} ref={layer}>
      {offer && !form && <>
        {!fits && <p className="absolute inset-x-2 top-2 rounded-xl border border-hair-strong bg-pop px-3 py-2 text-center text-sm text-strong shadow-menu" role="status">{why}</p>}
        <div role="group" aria-label={more.selection} className="pointer-events-auto absolute flex overflow-hidden rounded-full border border-hair-strong bg-pop shadow-menu select-none [-webkit-touch-callout:none]" style={{ left: offer.left, top: offer.top }}
          onMouseDown={(event) => event.preventDefault()} onPointerDown={() => { pressing.current = true; }} onPointerCancel={() => { pressing.current = false; }}>
          <button type="button" {...use("chat_quote")} className={button} aria-disabled={!fits} title={key ? `${more.quoteIt} (${key})` : more.quoteIt} onClick={intoMessage}><Quote size={15} />{more.quote}</button>
          <button type="button" {...use("chat_comment")} className={`${button} justify-center border-l border-hair text-dim`} data-comment aria-label={more.comment} title={more.comment} onClick={() => { pressed(); setForm(offer); setOffer(null); }}><MessageSquarePlus size={15} /></button>
        </div>
      </>}
      {form && <Form chat={chat} placed={form} layer={layer.current!} close={closed} />}
    </div>
  );
}

const within = (at: number, most: number): number => Math.max(EDGE, Math.min(at, most));
/** So much of the foot of the chat lies under the message box. */
const over = (host: HTMLElement): number => { const box = host.closest(".chat")!.parentElement!.querySelector(".composer")?.getBoundingClientRect(); return box ? Math.max(0, host.getBoundingClientRect().bottom - box.top) : 0; };

function Form({ chat, placed: { quote, left, top }, layer, close }: { chat: string; placed: Placed; layer: HTMLElement; close: (saved: boolean) => void }) {
  const draft = draftOf(chat, quote), [text, setText] = useState(draft.read), [failed, setFailed] = useState(false), field = useRef<HTMLTextAreaElement>(null);
  const { clientWidth: width, clientHeight: height } = layer, foot = width < NARROW;
  useLayoutEffect(() => field.current!.focus({ preventScroll: true }), []);
  // what is written there waits, as with Escape
  useBack(() => close(false), handy());
  // the chat stands still under it (scroll.ts), and is told when it goes
  useEffect(() => () => { document.dispatchEvent(new Event("selectionchange")); }, []);
  const save = (): void => {
    if (!text.trim()) return;
    if (!addComment(chat, { quote, comment: text })) return setFailed(true);
    draft.write("");
    close(true);
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (composes(event.nativeEvent)) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { usedIn(event.currentTarget, "chat_save_comment"); save(); } else if (event.key === "Escape") close(false); else return;
    event.preventDefault();
    event.stopPropagation();
  };
  const button = "min-h-8.5 rounded-md px-4 text-sm font-medium touch:min-h-11";
  return (
    <form data-holds aria-label={more.commentOn} onSubmit={(event) => { event.preventDefault(); save(); }} onKeyDown={onKeyDown}
      className="pointer-events-auto absolute grid gap-2 overflow-y-auto overscroll-contain rounded-xl border border-hair-strong bg-pop p-3 shadow-menu" style={foot ? { left: EDGE, right: EDGE, bottom: EDGE + over(layer), maxHeight: `calc(100% - ${2 * EDGE + over(layer)}px)` } : { left: within(left, width - FORM_W - EDGE), top: within(top, height - FORM_H), width: FORM_W, maxHeight: `calc(100% - ${2 * EDGE}px)` }}>
      <Cited>{quote}</Cited>
      <textarea ref={field} rows={2} className="max-h-[30vh] min-h-17 resize-none rounded-md border border-line-strong bg-input px-3 py-2 text-base text-text outline-offset-0 [field-sizing:content] touch:text-field" value={text} placeholder={more.addComment} aria-label={more.comment} onChange={({ target }) => { setText(target.value); draft.write(target.value); }} />
      {failed && <p className="text-xs text-blocked" role="alert">{more.notKept}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" className={`${button} border border-line-strong text-text hover:bg-hover`} onClick={() => close(false)}>{more.cancel}</button>
        <button type="submit" {...use("chat_save_comment")} className={`${button} bg-primary text-on-primary disabled:opacity-50`} disabled={!text.trim()}>{more.save}</button>
      </div>
    </form>
  );
}

const Cited = ({ children }: { children: string }) => <blockquote className="line-clamp-3 border-l-2 border-line-strong pl-2 text-sm break-words whitespace-pre-wrap text-dim touch:text-field">{children}</blockquote>;

/** The comments that go out with the next message. `wait`: the one being written goes without them. */
export function Comments({ chat, comments, wait }: { chat: string; comments: readonly Comment[]; wait: boolean }) {
  const [open, setOpen] = useState(false), whose = useWhose();
  useBack(() => setOpen(false), open && handy());
  const chip = useRef<HTMLDivElement>(null), n = comments.length, small = "grid flex-none place-items-center text-dim hover:text-strong size-8.5 touch:size-11";
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <div ref={chip} className={`flex w-fit max-w-full items-center rounded-full border text-sm ${wait ? "border-line bg-raised text-dim" : "border-transparent bg-accent-soft text-strong"}`}>
        <Popover.Trigger className="flex min-h-8.5 min-w-0 items-center gap-1.5 pl-3 touch:min-h-11" title={wait ? more.goLater : more.goFirst}><MessageSquareQuote size={14} className="flex-none text-accent" /><span className="truncate">{wait ? more.commentsWait(n) : comments.some(({ source }) => source) ? more.comments(n) : more.commentsOnReply(n)}</span></Popover.Trigger>
        <button type="button" {...use("chat_remove_comment")} className={small} aria-label={more.removeComments} title={more.removeComments} onClick={() => dropComments(chat, comments)}><X size={14} /></button>
      </div>
      <Popover.Portal {...whose}>
        <Popover.Positioner anchor={chip} side="top" align="start" sideOffset={4} collisionPadding={8} className="z-10">
          <Popover.Popup aria-label={more.comments(n)} className="max-h-[min(50dvh,var(--available-height))] w-90 max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-lg border border-hair-strong bg-pop shadow-menu outline-none">
            <ol className="divide-y divide-hair">{comments.map((one) => (
              <li key={one.id} className="flex items-start gap-2 p-3">
                <div className="grid min-w-0 flex-1 gap-1"><Cited>{one.quote}</Cited><p className="text-sm break-words whitespace-pre-wrap text-text touch:text-field">{one.comment}</p></div>
                <button type="button" {...use("chat_remove_comment")} className={small} aria-label={`${more.removeComment}: ${one.comment}`} title={more.removeComment} onClick={() => dropComments(chat, [one])}><X size={14} /></button>
              </li>
            ))}</ol>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
