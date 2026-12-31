import { Dialog } from "@base-ui/react/dialog";
import { ArrowDown, ArrowUp, LoaderCircle, Search as Glass, User, X } from "lucide-react";
import { type KeyboardEvent, type Ref, useCallback, useEffect, useRef, useState } from "react";
import { Finds, type Pane } from "../../../../packages/wire/v1.ts";
import { handy, useBack } from "../back.ts";
import { composes } from "../keys.ts";
import { Mark, TOOL } from "../parts.tsx";
import { touch } from "../settings.ts";
import { use, usedIn, useWhose } from "../used.ts";
import { fetch } from "../way.ts";
import { timeOf } from "./foot.tsx";
import { below, mark } from "./found.ts";
import { more } from "./more-words.ts";

export type Revealed = "shown" | "missing" | "failed";
/** Where an entry stands: `end` and `newer` as the reader takes them (reader.ts), null for the newest page. */
export interface Place { entry: string; end: string | null; newer: string[] }
type State = "looks" | "all" | "many" | "gone" | "failed";

const LEAST = 2, MOST = 200, TYPING_MS = 250;

/** Finds words in the whole conversation, also in what is not on the page yet, and brings the chat there. Whoever has gone to one goes on from there to the next, until they close it. */
export function Search({ asked, at, conversation, agent, reveal, onClose }: { /** How often it was asked for: each time all that was found is there again. */ asked: number; /** Where the PC tells of the chat. */ at: string; /** null for a terminal that no record belongs to, nothing before the PC has told. */ conversation: string | null | undefined; agent: Pane["agent"]; /** `below`: how far below the chat's edge the row of it is to stand. */ reveal: (find: Place, over: AbortSignal, below: (row: HTMLElement) => number | undefined) => Promise<Revealed>; /** `to`: who used it goes on in the chat, or where they were before; without it they are somewhere else already. */ onClose: (to?: "chat" | "back") => void }) {
  const [words, setWords] = useState(""), [again, setAgain] = useState(0), [active, setActive] = useState(0), [open, setOpen] = useState(true);
  const [found, setFound] = useState<{ finds: Finds["finds"]; state: State } | null>(null), [going, setGoing] = useState<Revealed | "goes" | null>(null);
  /** The one that the chat has gone to. */
  const [there, setThere] = useState<{ index: number; row: HTMLElement } | null>(null);
  const field = useRef<HTMLInputElement>(null), bar = useRef<HTMLDivElement>(null), up = useRef<HTMLButtonElement>(null), chosen = useRef(false), goes = useRef<AbortController>(undefined), ends = useRef<string[]>([]);
  /** Enter was pressed for these words before anything was found. */
  const entered = useRef(false);

  const wanted = words.trim();
  useEffect(() => {
    setActive(0);
    setGoing(null);
    setFound(null);
    setThere(null);
    ends.current = [];
    if (wanted.length < LEAST || conversation == null) return;
    const over = new AbortController();
    const look = async (): Promise<void> => {
      let finds: Finds["finds"] = [];
      try {
        for (let before: string | null = ""; before !== null;) {
          setFound({ finds, state: "looks" });
          const answer = await fetch(`${at}/search?${new URLSearchParams({ words: wanted, conversation, ...before && { before } })}`, { signal: over.signal });
          if (over.signal.aborted) return;
          if (!answer.ok) return setFound({ finds, state: answer.status === 409 ? "gone" : "failed" });
          const next = Finds.parse(await answer.json());
          finds = [...finds, ...next.finds];
          ends.current = [...ends.current, ...next.ends];
          if (finds.length > MOST || (finds.length === MOST && next.before !== null)) return setFound({ finds: finds.slice(0, MOST), state: "many" });
          before = next.before;
        }
        setFound({ finds, state: "all" });
      } catch { if (!over.signal.aborted) setFound({ finds, state: "failed" }); }
    };
    const timer = setTimeout(() => void look(), TYPING_MS);
    return () => { clearTimeout(timer); over.abort(); };
  }, [at, conversation, wanted, again]);

  // with other words, in another conversation, or without this window, nobody waits for the chat to go there any more
  useEffect(() => () => goes.current?.abort(), [at, conversation, wanted, again]);

  useEffect(() => showAll(), [asked]);
  // Enter goes on from the one that was chosen. With a finger no button is to look as if it were pressed. Whoever writes elsewhere by then goes on there
  useEffect(() => {
    const { activeElement: at, body } = document;
    if (open) chosen.current = false;
    else if (chosen.current && (at === body || field.current?.closest("[role=dialog]")?.contains(at))) (touch ? bar : up).current?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => there ? mark(there.row, wanted) : undefined, [there, wanted]);

  const finds = found?.finds ?? [], state = found?.state;
  const pick = async (index: number): Promise<void> => {
    const find = finds[index];
    if (!find || (going === "goes" && index === active)) return;
    // whoever goes on faster than the chat gets there means the one after it
    goes.current?.abort();
    setActive(index);
    setGoing("goes");
    let row: HTMLElement;
    const { signal } = goes.current = new AbortController(), how = await reveal({ entry: find.entry, end: find.end, newer: find.end === null ? [] : ends.current.slice(0, ends.current.indexOf(find.end)) }, signal, (box) => below(row = box, wanted));
    if (signal.aborted) return;
    setGoing(how === "shown" ? null : how);
    // why it did not get there is said below all of them
    setOpen(how !== "shown");
    if (how !== "shown") return;
    chosen.current = true;
    setThere({ index, row: row! });
  };
  useEffect(() => {
    if (!entered.current || (finds.length === 0 && state !== "all")) return;
    entered.current = false;
    void pick(0);
  });
  /** The newest is the first, so older ones stand above it. */
  const goOn = (by: 1 | -1): void => void pick((active + by + finds.length) % finds.length);
  /** Without another one chosen it stays with the one that the chat has gone to. */
  const leave = (): void => {
    if (!there) return onClose("back");
    goes.current?.abort();
    setGoing(null);
    setActive(there.index);
    setOpen(false);
  };
  /** Whoever wants to see all of them again waits no longer for the chat to get to one. */
  const showAll = (): void => {
    goes.current?.abort();
    setGoing(null);
    setOpen(true);
  };
  const close = (): void => onClose(document.activeElement === document.body || bar.current?.contains(document.activeElement) ? "chat" : undefined);
  const onBarKey = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    // a button of it takes Enter for itself
    const { key, shiftKey, target, currentTarget } = event, by = key === "ArrowUp" ? 1 : key === "ArrowDown" ? -1 : key !== "Enter" ? 0 : shiftKey ? -1 : target === currentTarget ? 1 : 0;
    // with the others somebody reads on in the chat, which has no key while this has them
    const box = bar.current!.parentElement!.querySelector(".scroller")!, page = box.clientHeight - 48, top = key === "PageUp" ? -page : key === "PageDown" ? page : key === "Home" ? -box.scrollHeight : key === "End" ? box.scrollHeight : 0;
    if (key === "Escape") close(); else if (by) { usedIn(currentTarget as Element, "find_step"); goOn(by); } else if (top) box.scrollBy({ top, behavior: "instant" }); else return;
    event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    // the arrows and Enter of a word that is being composed choose a sign
    if (composes(event.nativeEvent)) return;
    if (event.key === "Enter") { if (finds.length > 0) { usedIn(event.currentTarget as Element, "find_pick"); void pick(active); } else entered.current = true; }
    else if (finds.length > 0 && (event.key === "ArrowDown" || event.key === "ArrowUp")) setActive((active + (event.key === "ArrowDown" ? 1 : finds.length - 1)) % finds.length);
    else return;
    event.preventDefault();
  };
  const comesUp = useCallback((find: HTMLElement | null): void => find?.scrollIntoView({ block: "nearest" }), []);

  const says = going === "goes" ? more.loadsEarlier : going === "missing" ? more.notThere : going === "failed" ? more.earlierFailed
    : conversation === null ? more.noRecord : !wanted ? more.findsWhat : wanted.length < LEAST ? more.atLeast(LEAST) : !state || state === "looks" ? more.searching
    : state === "gone" ? more.conversationGone : state === "failed" ? more.searchFailed : state === "many" ? more.newestFinds(MOST) : finds.length === 0 ? more.noFinds : more.searchedAll;
  // the bar covers nothing: what leads on from the chat still does
  useBack(close, handy() && there !== null, true);
  useBack(leave, handy() && open);
  const whose = useWhose();
  const button = (label: string, Icon: typeof X, act: () => void, ref?: Ref<HTMLButtonElement>) => <button ref={ref} type="button" {...use("find_step")} className={`${TOOL} text-dim`} aria-label={label} title={label} onClick={act}><Icon size={16} /></button>;
  return <>
    {there && <div ref={bar} role="search" tabIndex={-1} aria-label={more.findInChat} className="absolute top-2 right-2 z-10 flex max-w-[calc(100%-1rem)] items-center gap-0.5 rounded-lg border border-hair-strong bg-raised p-1 shadow-card outline-none" onMouseDown={(event) => event.preventDefault()} onKeyDown={onBarKey}>
      <button type="button" {...use("find_all")} className="flex h-8.5 min-w-0 items-center gap-2 rounded-md px-2 text-sm hover:bg-hover touch:h-11 touch:outline-none" aria-label={`${more.allFinds}: ${wanted}`} title={more.allFinds} onClick={showAll}><Glass size={14} className="flex-none text-dim" /><span className="max-w-60 truncate">{wanted}</span></button>
      <span role="status" className={`flex-none px-1 text-xs text-dim tabular-nums ${going === "goes" ? "opacity-50" : ""}`}>{(open ? there.index : active) + 1}/{finds.length}{state === "looks" ? "…" : state === "many" ? "+" : ""}</span>
      {button(more.olderFind, ArrowUp, () => goOn(1), up)}{button(more.newerFind, ArrowDown, () => goOn(-1))}{button(more.close, X, close)}
    </div>}
    <Dialog.Root open={open} onOpenChange={(open) => { if (!open) leave(); }}>
      <Dialog.Portal {...whose}>
        <Dialog.Backdrop className="fixed inset-0 z-20 bg-scrim" />
        <Dialog.Popup initialFocus={field} finalFocus={() => !chosen.current} className="fixed inset-x-0 bottom-0 z-20 mx-auto flex h-[calc(100%-3rem)] flex-col overflow-hidden rounded-t-xl border border-hair-strong bg-panel pb-safe text-sm text-text shadow-menu outline-none wide:top-[12vh] wide:bottom-auto wide:h-auto wide:max-h-[76vh] wide:w-150 wide:max-w-[calc(100%-2rem)] wide:rounded-lg wide:pb-0">
          <Dialog.Title className="sr-only">{more.findInChat}</Dialog.Title>
          <div className="flex flex-none items-center gap-2 border-b border-hair p-3">
            <input ref={field} type="search" {...use("find_chat")} value={words} maxLength={MOST} placeholder={more.findPlaceholder} aria-label={more.findInChat} role="combobox" aria-expanded={finds.length > 0} aria-controls="finds" aria-activedescendant={finds.length > 0 ? `find-${active}` : undefined} autoComplete="off" spellCheck={false}
              onFocus={({ target }) => target.select()} onChange={({ target }) => { entered.current = false; setWords(target.value); if (target.value.trim() !== wanted) setFound(null); }} onKeyDown={onKeyDown} className="h-8.5 min-w-0 flex-1 rounded-md border border-line-strong bg-input px-3 text-text outline-none focus:border-accent touch:h-11 touch:text-field" />
            <Dialog.Close className={`${TOOL} text-dim`} aria-label={more.close}><X size={18} /></Dialog.Close>
          </div>
          <ul id="finds" role="listbox" aria-label={more.findInChat} className={`min-h-0 overflow-y-auto overscroll-contain p-1 empty:hidden max-wide:flex-1`}>
            {finds.map((find, i) => <li key={find.entry} ref={i === active ? comesUp : undefined} {...use("find_pick")} id={`find-${i}`} role="option" aria-selected={i === active} onPointerMove={() => { if (open && going !== "goes") setActive(i); }} onClick={() => void pick(i)}
              className="grid min-h-11 cursor-default grid-cols-[auto_1fr] items-start gap-x-2.5 rounded-md px-3 py-2 aria-selected:bg-hover">
              <span className="grid h-5 place-items-center text-dim">{find.mine ? <User size={14} aria-label={more.you} /> : <Mark agent={agent} size={14} />}</span>
              <span className="line-clamp-2 leading-5 [overflow-wrap:anywhere]">{find.lead}<b className="font-semibold text-strong underline decoration-accent decoration-2 underline-offset-2">{find.words}</b>{find.rest}</span>
              {find.at !== null && <time className="col-start-2 text-xs text-dim">{timeOf(find.at)}</time>}
            </li>)}
          </ul>
          <p role="status" className="flex min-h-10 flex-none items-center gap-2 border-t border-hair px-4 py-2 text-xs text-dim first:border-0">
            {(going === "goes" || (wanted.length >= LEAST && conversation !== null && (!state || state === "looks"))) && <LoaderCircle size={14} className="flex-none animate-spin motion-reduce:animate-none" />}<span>{says}</span>
            {(state === "failed" || state === "gone") && going === null && <button type="button" {...use("trouble_again")} className="ml-auto min-h-8 px-2 font-medium text-accent touch:min-h-11" onClick={() => setAgain(again + 1)}>{more.tryAgain}</button>}
          </p>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
