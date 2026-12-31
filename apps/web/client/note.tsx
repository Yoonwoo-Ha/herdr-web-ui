import { Check, CircleHelp, LoaderCircle, SquareTerminal, TriangleAlert, X } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { plain } from "../../../packages/wire/plain.ts";
import { OWN_CHROME } from "../../../packages/wire/v1-first.ts";
import { aboutOf, askedIn, FRESH_MS, saidOf, useRead, wordsOf } from "./card.tsx";
import { Drawing } from "./chat/drawing.tsx";
import { Held } from "./held.tsx";
import { BROWSER } from "./box/open.ts";
import { type Item, type News, waits } from "./news.ts";
import { saidOf as saidOfEnd } from "./ends.ts";
import { answerTo, isOpen, isTrouble, type Outbox, type Sent } from "./outbox.ts";
import { named } from "./own-named.ts";
import { Mark, TOOL } from "./parts.tsx";
import type { PcView } from "./pc.ts";
import { linkTo, showsPages, workspacesOf } from "./pcs.ts";
import { say } from "./spoken.tsx";
import { awayAt, shows, use, used, wasShown } from "./used.ts";
import { HOME, isOwn } from "./way.ts";
import { t } from "./card-words.ts";

/** So long the line of something that needs no answer stays, once there is room for it. */
const HOLD_MS = 3_600;
/** What one line takes, with the room under it, in the size of the page's letters. */
const LINE_REM = 4.5;
/** A finger that goes up this far puts the note away. */
const SWIPE_PX = 18;

/** What happened in a pane that is not on the screen, on top of the one that is, a question with its answers. It lies over all that stands there by itself, as a question whose words are covered would be answered unread, and under what somebody chooses from or writes in (`z-20`). One at a time; the others are a number. */
export function Note({ pcs, news, outbox }: { pcs: readonly PcView[]; news: News; outbox: Outbox }) {
  const items = useSyncExternalStore(news.subscribe, news.items), item = items[0], all = useSyncExternalStore(outbox.subscribe, outbox.items);
  const place = useRef<HTMLDivElement>(null);
  return (
    <div ref={place} className="absolute inset-x-3 top-[calc(4rem+var(--top))] z-10 mx-auto max-w-85 wide:top-[calc(3.375rem+var(--top))] wide:max-w-99">
      {item && <Held key={item.key} instead={() => <Gone news={news} item={item} />}><One {...{ item, news, outbox, place }} sent={item.question && answerTo(all, item.address, item.question)} pc={pcs.find(({ address }) => address === item.address)} many={pcs.length > 1} others={items.length - 1} /></Held>}
    </div>
  );
}

/** One that cannot be drawn holds up no other. */
function Gone({ news, item: { key } }: { news: News; item: Item }) {
  useEffect(() => news.drop(key), [news, key]);
  return null;
}

function One({ item, sent, news, outbox, place, pc, many, others }: {
  item: Item; sent: Sent | undefined; news: News; outbox: Outbox; place: RefObject<HTMLDivElement | null>; pc: PcView | undefined; many: boolean; others: number;
}) {
  const { key, address, question } = item, pane = item.ends ? undefined : item.pane;
  const said = sent && saidOf(sent), trouble = sent && isTrouble(sent) ? sent : undefined, asks = waits(item);
  /** The way into the page that waits for them, on a device that shows it. */
  const page = !question && pane?.handed && pc && showsPages(pc) ? linkTo(pc, pane.id, BROWSER) : undefined;
  const box = useRef<HTMLElement>(null), words = useRef<HTMLDivElement>(null);
  const { form, whole } = useFit(place, box, words, question ? askedIn(question) : pane?.handed?.reason ?? null, said);
  const { fresh, begins, isMeant } = useRead(JSON.stringify([question && askedIn(question), form, whole, trouble?.request]));
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!held) return;
    const end = (): void => setHeld(false);
    for (const type of ["pointerup", "pointercancel", "blur"] as const) window.addEventListener(type, end);
    return () => { for (const type of ["pointerup", "pointercancel", "blur"] as const) window.removeEventListener(type, end); };
  }, [held]);
  useEffect(() => {
    if (asks || form === null || fresh || held) return;
    const timer = setTimeout(() => news.drop(key), HOLD_MS - FRESH_MS);
    return () => clearTimeout(timer);
  }, [news, key, asks, form === null, fresh, held]);
  useEffect(() => { if (said) say(said); }, [said]);
  // also where it goes before somebody looks what stands here
  useEffect(() => { if (isOwn(address) && form !== null) wasShown("in_app_alert"); }, [address, form === null]);
  const from = useRef(0), swiped = useRef(false);

  if (form === null) return null;
  const answers = question && whole && !pc?.watch && sent?.state !== "gone" ? plain(question) : null;
  const out = sent && !trouble && sent.what.kind === "answer" ? sent.what.options[0] : undefined;
  const give = (id: string): void => { if (pane && question && out === undefined) void outbox.send(address, pane.id, { kind: "answer", question, options: [id], text: null }); };
  // of a terminal that ended nothing is left to open
  const href = page ?? (pane && `${HOME}${address}/pane/${encodeURIComponent(pane.id)}`);
  const where = pc && [pane && workspacesOf(pc).find(({ panes }) => panes.includes(pane.id))?.name, many && item.pane && pc.name].filter(Boolean).join(" · ");
  const [Sign, tone, what] = item.ends ? [SquareTerminal, "text-dim", saidOfEnd(item)] as const : asks ? [CircleHelp, "text-blocked", t.needsYou] as const : pane!.failed ? [TriangleAlert, "text-blocked", t.stopped] as const : [Check, "text-done", t.groups.done] as const;
  const Head = href === undefined ? "div" : "a";
  const button = "flex min-h-8.5 flex-1 items-center justify-center gap-1.5 rounded-md px-3 text-sm font-semibold aria-disabled:opacity-50 touch:min-h-11";
  const answer = (id: string, label: string, look: string): ReactNode =>
    <button type="button" {...use("note_answer")} className={`${button} ${look}`} aria-disabled={fresh || out !== undefined} aria-pressed={out === id} onClick={() => give(id)}>{out === id && isOpen(sent!) && <LoaderCircle size={14} className="animate-spin" />}{label}</button>;
  return (
    // a press takes the focus from nobody: who types goes on, and a word that is being composed stays whole
    <section ref={box} aria-label={t.news} className={`note touch-none bg-bg text-text rounded-2xl ${form === "all" ? "p-3" : "px-3 py-1"}`} onMouseDown={(event) => event.preventDefault()}
      {...awayAt(address)} {...shows("in_app_alert")} {...begins} onPointerDownCapture={(event) => { from.current = event.clientY; swiped.current = false; setHeld(true); begins.onPointerDownCapture(event); }}
      onPointerMove={(event) => { if (event.buttons > 0 && event.clientY - from.current < -SWIPE_PX) swiped.current = true; }}
      onPointerUp={() => { if (swiped.current && isMeant()) news.drop(key); }}
      // a key's click has no `detail`, and no swipe before it
      onClickCapture={(event) => { if (!isMeant() || (swiped.current && event.detail > 0)) { event.preventDefault(); event.stopPropagation(); } else if (isOwn(address) && (event.target as Element).closest("a")) used("in_app_alert"); }}>
      <header className="flex items-center gap-2.5">
        <Head {...href !== undefined && { href, draggable: false, "aria-disabled": fresh || undefined }} className="flex min-h-11 min-w-0 flex-1 items-center gap-2.5 pl-1">
          <Mark agent={item.pane?.agent ?? null} size={22} />
          <span className="min-w-0 flex-1"><b className="block truncate text-sm font-semibold text-strong">{item.pane ? item.pane.title : pc?.name || "Ovis"}</b>
            <small className="flex items-center gap-1 text-xs text-dim"><Sign size={12} className={`flex-none ${tone}`} /><span className={`${item.pane ? "flex-none" : "truncate"} ${tone}`}>{what}</span><span className="truncate">{where}</span></small></span>
        </Head>
        {others > 0 && <span className="flex-none rounded-full bg-raised px-2 text-xs/5 text-dim">{t.others(others)}</span>}
        <button type="button" className={`${TOOL} text-dim`} aria-label={t.dismiss} onClick={() => news.drop(key)}><X size={16} /></button>
      </header>
      {asks && form === "all" && <>
        <div className={`mt-1 max-h-44 overflow-hidden ${whole ? "" : "[mask-image:linear-gradient(#000_70%,transparent)]"}`}><div ref={words} className="flex flex-col gap-2 px-1 pb-1">
          <p className="text-sm whitespace-pre-wrap">{!question ? `“${pane!.handed!.reason}”` : (question.prose ? question.text.replace(/`([^`]*)`|\*\*/g, "$1") : wordsOf(question)) || (pc?.watch || question.screen ? t.unreadable : t.answerInTerminal)}</p>
          {!question && !page && !pc?.watch && <p className="text-xs text-dim">{t.atComputer}</p>}
          {question?.about && <pre className="rounded-md bg-raised px-2.5 py-2 text-xs/normal break-words whitespace-pre-wrap text-strong"><Drawing text={aboutOf(question)!} /></pre>}
          {question?.tool === OWN_CHROME && question.topic && <p className="text-xs text-dim">{named(question.browser, (keep) => t.ownChrome(keep(question.topic!), question.anew))}</p>}
        </div></div>
        <div className="mt-2 flex gap-2">
          {answers && answer(answers.yes, t.yes, "bg-primary text-on-primary")}
          {answers && answer(answers.no, t.no, "bg-raised text-strong")}
          <a href={href} draggable={false} className={`${button} ${answers ? "text-dim" : "bg-raised text-strong"}`}>{t.view}</a>
        </div>
        {said && <p className={`mt-2 px-1 text-xs/normal ${trouble ? "text-blocked" : "text-dim"}`}>{said}</p>}
      </>}
    </section>
  );
}

/**
 * How much of a note there is room for above the message box, or above the question or the keyboard that took its
 * place: all of it, its one line, or nothing. `whole`: every word of what is asked can be seen, also by somebody who has not drawn the page larger than the screen.
 */
function useFit(place: RefObject<HTMLElement | null>, box: RefObject<HTMLElement | null>, words: RefObject<HTMLElement | null>, content: string | null, said: string | null | undefined): { form: "all" | "line" | null; whole: boolean } {
  const [room, setRoom] = useState(Infinity), [width, setWidth] = useState(0), [size, setSize] = useState({ of: "", said, height: 0, whole: false });
  const of = `${width} ${content}`, known = size.of === of;
  useLayoutEffect(() => {
    // a note that comes with its place is there before React names that
    const top = place.current ?? box.current!.parentElement!, screen = top.parentElement!, view = window.visualViewport, floors = [...screen.querySelectorAll(".card, .composer")];
    const measure = (): void => {
      setWidth(top.clientWidth);
      setRoom(Math.min(screen.getBoundingClientRect().bottom, ...floors.map((floor) => floor.getBoundingClientRect().top)) - top.getBoundingClientRect().top);
      if (!box.current || !words.current) return;
      const next = { of, said, height: box.current.offsetHeight, whole: words.current.offsetHeight <= words.current.parentElement!.clientHeight && (view?.scale ?? 1) < 1.01 };
      setSize((now) => now.of === next.of && now.said === next.said && now.height === next.height && now.whole === next.whole ? now : next);
    };
    measure();
    // before the next picture: what grew is never seen under the note
    const again = (): void => flushSync(measure), observer = new ResizeObserver(again);
    view?.addEventListener("resize", again);
    for (const element of [screen, ...floors, box.current, words.current]) if (element) observer.observe(element);
    return () => { observer.disconnect(); view?.removeEventListener("resize", again); };
  });
  if (room < LINE_REM * Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) return { form: null, whole: false };
  return content !== null && (!known || size.said !== said || size.height + 8 <= room) ? { form: "all", whole: known && size.whole } : { form: "line", whole: false };
}
