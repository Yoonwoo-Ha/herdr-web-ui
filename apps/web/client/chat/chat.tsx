import { ArrowDown, ArrowUp, LoaderCircle, MessageSquareReply, TextSearch } from "lucide-react";
import { type ComponentProps, memo, type MouseEvent, type PointerEvent, type Ref, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { isCollie, type Entry, type Pane } from "../../../../packages/wire/v1.ts";
import { nameOf as lastOf } from "../box/files.ts";
import { useBackMeanwhile } from "../back.ts";
import type { Drafts } from "../drafts.ts";
import { isOpen, isTrouble, type Sent } from "../outbox.ts";
import { Mark, shortOf, useNarrow } from "../parts.tsx";
import { keyIn, useKey, written } from "../keys.ts";
import { later } from "../later.ts";
import type { PcView } from "../pc.ts";
import { isOn } from "../pcs.ts";
import type { FaceProps } from "../screens/pane.tsx";
import { settings as app, settingsVersion, subscribeSettings } from "../settings.ts";
import { shows, use } from "../used.ts";
import { chatSettings as settings } from "./settings.ts";
import { t } from "./words.ts";
import { Unfolded } from "./code.tsx";
import { Drawing } from "./drawing.tsx";
import { Carded, CollieHome, Elapsed, NamesAt, RowView, type Acts, type Live, Working } from "./entries.tsx";
import { NoteRow } from "./notes.tsx";
import type { ChatReader } from "./reader.ts";
import type { Place, Revealed } from "./search.tsx";
import { aboveOf, awaited, begunAt, found, GONE_MS, isAbove, isAside, isBack, isDoneThere, isEnd, isJoined, isMissing, isOverThere, isPersons, isUnwritten, lastTold, MANY, neverCame, printedBy, type Row, rowsOf, saidIn, shown, spent, steady, wroteIn } from "./rows.ts";
import { usePassage } from "./comments.ts";
import { putsKeyboardAway } from "./reads.ts";
import { useFolds } from "./folds.ts";
import { Answer, Grows, hashOf, putDown } from "./left-open.ts";
import { HANGS, isLeft, isNear, stopRoll, useReading } from "./scroll.ts";
import { useSteps } from "./steps.ts";
import { FEW } from "./ticks.ts";
import { useShown } from "./task.tsx";
import { isIn, type Line, type TurnRow } from "./turns.ts";
import "../written.css";

const useSearch = later(() => import("./search.tsx")), useMap = later(() => import("./map.tsx"));

/** So near its beginning, the chat reads on by itself; further from it for whoever goes up, so that it is there before them. */
const EARLY = 400, SOONER = 2_000;
/** So many entries it reads by itself for the beginning of the newest turn, and until there is enough to scroll: for one question an agent may do some hundred things, and all of them are one line. */
const FAR = 1_600;
/** An agent whose answer has stood for longer than this and that is at work was woken since. */
const WOKEN_MS = 10_000;
/** Claude writes what it reads down within two seconds after it has taken that out of its queue. And so long after an agent came to rest its record has all that it said. */
const OUT_MS = 3_000;
const NONE: readonly Entry[] = [];
/** So few of the rows that come at once fill a screen, and so many from the end none is on it any more. */
const SCREEN = 12, OFF = 40;
/** Hardly a step of a turn takes less room than this, so a screen has no more of them. */
const STEP = 32;
/** The line below the rows that says how the agent stands; and as high as that is, with what parts it from the rows. */
const SAYS = "flex min-h-6 items-center gap-2 text-sm text-dim touch:min-h-11", ROOM = "min-h-8 touch:min-h-13";
/** A line of work and what is said around it belong together, and stand closer than what else is there. */
const isWork = (row: AnyRow | undefined): boolean => row?.kind === "work" || row?.kind === "turn";
/** What leads away from what is read, above the lower edge. */
const ROUND = "pointer-events-auto flex h-11 min-w-11 items-center justify-center gap-2 border border-hair-strong bg-pop px-3 text-sm shadow-card";
/** Stands where something is left out. */
const GAP = { kind: "gap", id: "gap" } as const;
type AnyRow = Row | TurnRow | typeof GAP;
/** Whether a person said it, or ran it. */
const isMine = (row: AnyRow | undefined): boolean => row?.kind === "sent" ? row.sent.what.kind === "message" : row?.kind === "queued" || row?.kind === "unread" || (row?.kind === "entry" && isPersons(row.entry));
/** Whether a person wrote it: not what a command of theirs printed, nor what is said of what waits. */
const isWritten = (row: AnyRow): boolean => isMine(row) && row.kind !== "unread" && !(row.kind === "entry" && row.entry.type === "note");
/** What waits in the agent's own queue, and what is said of it. */
const isUnread = (row: AnyRow): boolean => row.kind === "queued" || row.kind === "unread" || (row.kind === "sent" && row.unread === true);
/** What nobody of this chat said: after it the agent's name stands anew. */
const isOutside = (row: AnyRow | undefined): boolean => row?.kind === "entry" && row.begins === true;
/** Whether a person sent it and the agent has it: below what is on its way, or still waits, there is nothing to read. */
const isSent = (row: AnyRow): boolean => isWritten(row) && !isUnread(row) && (row.kind !== "sent" || row.sent.state === "delivered");
/** The line across the chat where it was made shorter, which nobody said. */
const isAcross = (row: AnyRow): boolean => row.kind === "entry" && row.entry.type === "note" && row.entry.of === "summary";
/** Whether the agent has it and will say something to it: not to a command, which is carried out, nor to what never got there. */
const isAsked = (row: AnyRow | undefined): boolean => isOutside(row) || (row?.kind === "sent" ? isMine(row) && row.sent.state === "delivered" && !isUnwritten(row.sent) : row !== undefined && (isUnread(row) || (row.kind === "entry" && row.entry.type === "user")));
/** By chat, the newest that was seen of it, and what went wrong there, which may go further up: what came while somebody was elsewhere is new too. */
const seen = new Map<string, { newest: string | undefined; wrong: readonly string[] }>();
/** By chat, when its agent was seen at work last, by the clock of this device. */
const worked = new Map<string, number>();
/** It waits for a person, and what the agent is at goes on above it. */
const isHeld = (row: AnyRow): boolean => row.kind === "sent" && row.sent.waits !== undefined;
const isWrong = (row: AnyRow): boolean => row.kind === "sent" && isTrouble(row.sent);
/** For so long what is new may be on its way before anybody is told. Where what is still to come is as new as `SOON_MS` the chat has caught up, though a busy agent always has more. */
const LATE_MS = 5_000, SOON_MS = 2_000;
const touch = matchMedia("(pointer: coarse)");
/** Whether somebody has marked words in it, which would go with a turn that is folded. */
const isMarking = (chat: HTMLElement | null): boolean => { const marked = getSelection(); return chat !== null && marked !== null && !marked.isCollapsed && marked.containsNode(chat, true); };
/** What has a press of its own. */
const PRESSED = "a, button, summary, input, textarea, [tabindex], [role=button]";

export interface Shown { toEnd: () => void }
/**
 * A row. One that `comes` is drawn from its first frame on, for a browser may see only in the next one that it is near; once it
 * `rests` the browser looks after it, as after all others. `high`: how many pixels high it takes the row for until it has drawn it once.
 */
function Box({ comes, rests, high, className, ...rest }: ComponentProps<"div"> & { comes: boolean; rests: boolean; high: () => number }) {
  const drawn = useRef(comes), [guess] = useState(high);
  // while it still comes, what stands above it would be moved by what a browser guesses
  if (rests && !comes) drawn.current = false;
  return <div className={`row ${drawn.current ? "drawn " : ""}${className}`} style={{ containIntrinsicBlockSize: `auto ${guess}px` }} {...rest} />;
}
/** About how many pixels high a row is, in a chat that is so many wide: whole pixels, or an off-screen row below moves what is read by a part of one in WebKit. Hangul, kana and Chinese are twice as wide as a letter. */
function heightOf(row: AnyRow, width: number): number {
  const size = (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) * (touch.matches || innerWidth <= 768 ? 1 : 15 / 16) * app.chatScale, line = 1.65 * size;
  if (row.kind !== "entry" || (row.entry.type !== "text" && row.entry.type !== "user")) return Math.round(1.6 * line);
  const signs = width / (size / 2);
  const lines = row.entry.text.split("\n").reduce((sum, part) => sum + (part.trim() ? Math.ceil((part.length + (part.match(/[\u1100-\uffff]/g)?.length ?? 0)) / signs) : 0.4), 0);
  // what a person said is closed after twelve lines (`Said`), with a line above it
  return Math.round((row.entry.type === "user" ? Math.min(lines, 12) + 1 : lines) * line);
}
/** All that a chat has to know of its PC. That one tells of every pane it has, and a chat is not drawn anew for the news of another one: this stays the same until something of it is another. */
type OfPc = Pick<PcView, "connection" | "brief" | "cut" | "name" | "update" | "line">;
export const useOfPc = ({ connection, brief, cut, name, update, line }: PcView): OfPc => useMemo(() => ({ connection, brief, cut, name, update, line }), [connection, brief, cut, name, update, line]);

/** Says that the PC has something which is not here, once that has lasted, and for how long: else an agent would seem to stand still. It counts only while somebody can see it. Where there is nothing like that, that it `awaits` a reply. */
function Late({ reader, awaits }: { reader: ChatReader; awaits: boolean }) {
  const owed = useSyncExternalStore(reader.subscribe, reader.owed), [from] = useState(Date.now), since = owed === null ? null : Math.max(owed, from), [late, setLate] = useState(false);
  useLayoutEffect(() => {
    if (since === null || Date.now() - since < SOON_MS) setLate(false);
    if (since === null) return;
    const timer = setTimeout(() => setLate(true), since + LATE_MS - Date.now());
    return () => clearTimeout(timer);
  }, [since]);
  const isLate = late && since !== null;
  return (isLate || awaits) && <p data-late={isLate || undefined} className="absolute inset-x-0 bottom-(--over,0px) flex h-(--room) items-center gap-1 px-safe-4 text-xs text-dim"><span role="status" className="truncate">{isLate ? t.isLate : t.awaitsReply}</span>{isLate && <Elapsed since={since} />}</p>;
}

/** Whether that moment has come, of which no news comes. */
function useCome(at: number | undefined): boolean {
  const [, passes] = useState<number>(), isPast = at !== undefined && Date.now() > at;
  useEffect(() => {
    if (at === undefined || isPast) return;
    const timer = setTimeout(() => passes(at), Math.max(0, at - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [at, isPast]);
  return isPast;
}

/** The conversation of a pane. `carded` is the question that stands below on its card, whose answer the card shows. */
export const ChatBox = memo(function ChatBox({ ref, reader, pc, pane, sent, carded, act, drafts, draftKey, front, inSight, offer, ends }: Pick<FaceProps, "front" | "offer" | "ends"> & { ref?: Ref<Shown>; reader: ChatReader; pc: OfPc; pane: Pane; /** Nothing on this page covers it. */ inSight: boolean; sent: readonly Sent[]; carded: string | undefined; act: Acts; /** null where nobody can write. */ drafts: Drafts | null; draftKey: string }) {
  useSyncExternalStore(subscribeSettings, settingsVersion);
  // what the PC said of the pane still holds for a moment after a cut
  const connected = pc.connection === "live", known = isOn(pc);
  // while the PC is gone the line below says so, and what it could not answer meanwhile is asked again once it is back
  const failed = useSyncExternalStore(reader.subscribe, reader.troubled) && connected, reads = useSyncExternalStore(reader.subscribe, reader.told), heard = useSyncExternalStore(reader.subscribe, reader.heard);
  useLayoutEffect(() => { if (connected) reader.back(); }, [reader, connected, pc.line]);
  const [reading, setReading] = useState<"older" | "between" | null>(null);
  const scroller = useRef<HTMLDivElement>(null), content = useRef<HTMLDivElement>(null);
  // what the browser did to the place is only to be told from a finger before other rows come in
  const settled = useRef((): unknown => null), subscribe = useCallback((changed: () => void) => reader.subscribe(() => { settled.current(); changed(); }), [reader]);
  const view = useSyncExternalStore(subscribe, reader.view), has = useMemo(() => view && found(sent, view), [sent, view]);
  const conversation = view?.conversation, key = view && `${draftKey}|${conversation}`, sees = useRef(() => {}), { atEnd, onScroll, toEnd, settle, halt, onPress, toRow, isAbove: isPast, seeks, returns, under, held } = useReading(scroller, content, key, view?.round, sees), passage = usePassage();
  const wasAtEnd = useRef<{ key: string | null; atEnd: boolean }>({ key: null, atEnd: true });
  useEffect(() => {
    const moved = key !== null && wasAtEnd.current.key === key && wasAtEnd.current.atEnd !== atEnd;
    wasAtEnd.current = { key, atEnd };
    if (moved) reader.keep();
  }, [reader, key, atEnd]);
  // not where it could not be read, nor while something of it is still on its way or being written. Where nobody knows whether more comes, it is all there is
  useEffect(() => {
    if (!ends || !view) return;
    ends(() => atEnd && !returns() && reader.heard() && !reader.failed() && reader.owed() === null && (!view.writing || !!view.unsure));
    return () => ends(null);
  }, [ends, reader, view, atEnd, returns, failed, heard, reads]);
  useLayoutEffect(() => { settled.current = settle; }, [settle]);
  const toNewest = useCallback((): void => {
    const wasLeft = key !== null && isLeft(key) !== undefined;
    reader.leave();
    if (scroller.current) stopRoll(scroller.current);
    toEnd();
    if (wasLeft) reader.keep();
  }, [reader, key, toEnd]);
  useImperativeHandle(ref, () => ({ toEnd: toNewest }), [toNewest]);

  // what goes on in the background is no turn any more
  const status = pane.agent && (pane.status === "blocked" || (pane.status === "working" && !pane.background)) ? pane.status : null, resting = !status;
  useLayoutEffect(() => { reader.idle(known && (pane.status === "idle" || pane.status === "done") ? pane.since : undefined); }, [reader, known, pane.status, pane.since]);
  // words of which nothing is known any more: a moment later they are in the record, or were never said
  const lingers = connected && resting && !!view?.unsure && !!view.writing;
  useEffect(() => {
    if (!lingers) return;
    const timer = setTimeout(() => void reader.read().then(reader.rest), OUT_MS);
    return () => clearTimeout(timer);
  }, [reader, lingers]);
  const { thinking } = settings, writing = view?.writing, record = view?.entries ?? NONE, entries = useMemo(() => writing ? [...record, writing] : record, [record, writing]);
  // between two messages that wait for it an agent rests for a moment too
  const [rested, setRested] = useState(false);
  useEffect(() => {
    if (!resting || !known) return;
    const timer = setTimeout(() => setRested(true), GONE_MS);
    return () => { clearTimeout(timer); setRested(false); };
  }, [resting, known]);
  // what was seen in the record once, or is over without it, is never shown as sent again: not when the agent goes on, nor when it stands further up than what is here
  useEffect(() => {
    if (!view) return;
    const done = spent(sent, view, rested);
    // where the terminal's text stands in for the record for a moment, it says nothing of what was written in that
    const isKnown = (item: Sent): boolean => (view.from === "record" && !failed) || isOverThere(item, view);
    for (const item of sent) {
      const entry = has!.get(item.request);
      if (typeof entry === "string" && !isOpen(item)) act.recorded(item, entry); else if (done.has(item.request) && isKnown(item)) act.forget(item); else if (isDoneThere(item, view, done)) act.showed(item);
    }
  }, [sent, view, has, act, rested, failed]);
  // by its record they waited: which of them do so no more, and were not read
  const waited = useRef(new Set<string>()), back = useMemo(() => {
    for (const [request, place] of has ?? []) if (typeof place === "number") waited.current.add(request);
    return new Set(view && sent.filter((item) => waited.current.has(item.request) && isBack(item, view, has!)).map(({ request }) => request));
  }, [sent, view, has]);
  // cut short on the device, it does not tell what came before
  const begun = view?.before === null && view.after !== null, end = entries.findLast((entry) => !isAside(entry));
  // its last answer stands, and what it works on now began after it
  const over = resting || (end !== undefined && end.at !== null && pane.since !== undefined && pane.since > end.at && isEnd(lastTold(entries)));
  // what is written now is no answer yet that somebody copies
  const own = useMemo(() => {
    const isDone = over && !writing, last = lastTold(record), begins = over || !last || (last.type === "text" && last.ends);
    // the first message of a conversation, and the first after a turn that ended, is what it is at; none waits once it rests for good, but where it keeps them itself
    const waits = !known || view?.from !== "record" || (rested && !view.waits) ? null : begins && !(resting && view.waits) ? 1 : 0;
    const printed = view ? [...printedBy(sent, view, has!)] : [], above = view && new Map([...aboveOf(sent, view, has!), ...printed.flatMap(([request, entry]) => entry === null ? [] : [[request, entry] as const])]);
    const silent = new Set(resting ? printed.flatMap(([request, entry]) => entry === null ? [request] : []) : []);
    return steady(rowsOf(entries, shown(sent, view, resting).filter(({ what }) => what.kind !== "answer" || what.question.id !== carded), { resting: isDone && view?.from === "record", thinking, begun, waits, above: above ?? undefined, clears: view?.clears, queue: view?.queue, has, back, now: known && heard && !failed ? view?.now === true : null }), reader.names).map((row) => row.kind === "sent" && silent.has(row.id) ? { ...row, silent: true } : row);
  }, [entries, record, sent, view, has, back, resting, rested, over, writing, begun, carded, thinking, known, heard, failed]);
  // one that the record goes on without is told, once that was read again. One at a time. Where nobody knows whether the agent rests, only if it came to a later one
  const lost = view && rested && known ? sent.find((item, at) => isMissing(item, view, sent, has!) && (pane.status !== "unknown" || sent.some(({ entry }, i) => i > at && entry !== undefined))) : undefined, all = useRef(sent);
  all.current = sent;
  useEffect(() => {
    if (!lost) return;
    let over = false, timer: ReturnType<typeof setTimeout>;
    const look = (ms: number): void => { timer = setTimeout(() => void reader.read().then(() => {
      const now = reader.view();
      if (over) return;
      // while the agent does something else at rest, as Pi when it makes its conversation shorter, a message waits
      if (reader.failed() || now?.waits) look(GONE_MS); else if (now && neverCame(lost, now, all.current, found(all.current, now))) act.recorded(saidIn(lost, now));
    }), ms); };
    look(lost.settled! + GONE_MS - Date.now());
    return () => { over = true; clearTimeout(timer); };
  }, [reader, lost, act]);
  // so is what somebody took back at the terminal, sooner and all at once, unless it was said with something else. Of an agent that its PC does not know for a moment nothing is told
  const taken = known && heard && !failed && pane.agent && pane.status !== "unknown" ? [...back].join() : "";
  useEffect(() => {
    if (!taken) return;
    let over = false, timer: ReturnType<typeof setTimeout>;
    const look = (): void => { timer = setTimeout(() => void reader.read().then(() => {
      const now = reader.view(), has = now && found(all.current, now);
      if (over) return;
      if (reader.failed() || !now) return look();
      for (const item of all.current) if (taken.includes(item.request) && isBack(item, now, has!)) if (isJoined(item, now, all.current, has!)) act.forget(item); else act.recorded(saidIn(item, now));
    }), OUT_MS); };
    look();
    return () => { over = true; clearTimeout(timer); };
  }, [reader, taken, act]);
  // one of which there is more than what came first hangs on its lower end for good: older ones that come in above, each turn of them a line, would move its last words down time and again
  const hung = useRef<string | null>(null);
  if (view?.from === "record" && !begun && record.length > 0) hung.current = key;
  const turn = useMemo(() => begunAt(entries, begun, pane.since), [entries, begun, pane.since]);
  // where somebody went to what they had found: its last turn goes on in what is left out
  const apart = view?.apart, further = useMemo(() => apart && steady(rowsOf(apart.entries, [], { resting: false, thinking, begun: apart.before === null }), reader.names), [apart, thinking]), rows = useMemo(() => further ? [...further, GAP, ...own] : own, [further, own]);
  const nameOf = ({ id }: Pick<Row, "id">): string => reader.names.get(id) ?? id, isAtWork = !over || !!writing || (pane.status === "unknown" && !isEnd(lastTold(entries)));
  const answerIn = (row: Pick<Row, "id">): string => {
    if (key === null) return "";
    const answer = hashOf(`${key}|${row.id}`), was = nameOf(row);
    if (was !== row.id) putDown(hashOf(`${key}|${was}`), answer);
    return answer;
  };
  // what led to the last words of a turn that is over is one line
  const isSeen = useShown() && inSight, { toggle, open, touch: keepOpen, ...folds } = useFolds({ key, own, further, isAtWork, rests: known && !isAtWork, isIdle: known && resting && pane.status !== "unknown" && !writing, follows: atEnd && !held.current && !isMarking(content.current), isSeen, told: reads, asked: reader.asked, nameOf, settle });
  // whoever comes back to it is told what is new, and what comes in after that they see come
  useEffect(() => { if (isSeen && connected && reader.asked() > 0) void reader.read(); }, [reader, isSeen]);
  const lines = useMemo((): (Line | { row: typeof GAP; within?: never; out?: never })[] => folds.further ? [...folds.further, { row: GAP }, ...folds.own] : folds.own, [folds.further, folds.own]), stand = useMemo(() => lines.map(({ row }) => row), [lines]), shownNow = useRef(stand);
  shownNow.current = stand;
  const { first: from, drawTo } = useSteps(stand, returns(), scroller, halt), isWhole = from === 0;
  // in the same frame: the browser may tell of the new sizes only after it has drawn them
  useLayoutEffect(() => { settle(); }, [view, from, lines, settle]);
  // whoever reads further up sees nothing of what comes: drawn, it would move their words by a part of a pixel in WebKit
  const isThere = useRef(false), looksOn = isThere.current && atEnd;
  useLayoutEffect(() => { isThere.current = view !== null && isWhole; });
  // they may have older ones on the screen too, and what is marked in a row is lost in WebKit once it is not drawn
  const rests = atEnd && getSelection()?.isCollapsed !== false;
  const newest = rows.findLast((row) => row.kind !== "foot" && row.kind !== "queued" && row.kind !== "unread" && !isWrong(row) && !isHeld(row)), wrong = rows.filter(isWrong).map(({ id }) => id);
  // at the end all of it is seen: as it comes, and by whoever comes down to there, but not while the place that was left is looked for
  const see = (): void => { if (key !== null && rows.length > 0) seen.set(key, { newest: newest?.id, wrong }); };
  if (key !== null && ((atEnd && !held.current && !returns()) || !seen.has(key))) see();
  sees.current = see;

  const read = useCallback((what: "older" | "between", how: Promise<void>): void => { setReading(what); void how.finally(() => setReading(null)); }, []);
  const readOlder = useCallback((): void => read("older", reader.older()), [reader, read]);
  // each turn is a line, so all of a long chat has room near the screen: by itself it reads only so many entries on from where somebody last went, or pressed for more
  const many = useRef(0), went = useRef({ key, at: 0 }), next = useRef<(() => void) | null>(null);
  many.current = entries.length + (view?.apart?.entries.length ?? 0);
  if (went.current.key !== key) went.current = { key, at: 0 };
  const goOn = (read = next.current): void => { next.current = null; went.current.at = many.current; read?.(); };
  /** From the side one comes from. */
  const readBetween = useCallback((): void => {
    read("between", under.current ? reader.fill() : reader.onward());
  }, [reader, read, under]);
  // told by the browser: to measure it at each scroll moves what is read in WebKit
  const before = apart ? apart.before : view?.before, gap = useRef<HTMLButtonElement>(null), unbegun = entries.length > 0 && entries.length < FAR && !turn, more = useRef<HTMLButtonElement>(null);
  const isShort = entries.length < MANY, isLost = view !== null && sent.some((item) => !has!.has(item.request) && isAbove(item, view));
  const lacks = view?.before != null && (unbegun || isLost), [pauses, setPauses] = useState(0), hurried = useRef<string | null>(null);
  useEffect(() => {
    if (!connected || failed || reading) return;
    const isSought = heard && seeks(view?.before != null && isShort), rest = reader.rests();
    // a place that somebody left is looked for only for a moment, and does not wait, but once
    const waits = rest > 0 && !(isSought && hurried.current !== key);
    hurried.current = rest > 0 && (isSought || hurried.current === key) ? key : null;
    if (waits) { const over = setTimeout(() => setPauses((times) => times + 1), rest); return () => clearTimeout(over); }
    // what the newest turn said is copied whole, and its time counts from its beginning. What was sent further up is there, or still waits.
    // So is the place where somebody left it. What is new comes first
    if ((lacks && heard) || isSought) return read(apart ? "between" : "older", reader.fill());
    // what is here comes onto the screen first
    if (!isWhole) return;
    next.current = null;
    let isAsked = false;
    // in sight it is more: where there is not enough to scroll, and to whoever went up to where it begins, however much lies before that
    const watches = ([[atEnd ? EARLY : SOONER, MANY], [0, atEnd ? FAR : Infinity]] as const).map(([margin, most]) => {
      const watch = new IntersectionObserver((seen) => {
        const near = seen.find(({ isIntersecting }) => isIntersecting), read = near?.target === gap.current ? readBetween : readOlder;
        if (!near || isAsked) return;
        isAsked = many.current - went.current.at < most;
        if (isAsked) read(); else next.current = read;
      }, { root: scroller.current, rootMargin: `${margin}px 0px` });
      for (const mark of [more.current, gap.current]) if (mark) watch.observe(mark);
      return watch;
    });
    return () => { for (const watch of watches) watch.disconnect(); };
  }, [before, view?.before, apart?.end, connected, failed, heard, key, reading, pauses, lacks, isShort, isWhole, atEnd, seeks, reader, read, readOlder, readBetween]);
  /** What somebody found in it: only the part around it is read. */
  const [searching, setSearching] = useState(0), [marked, setMarked] = useState<string | null>(null), search = useSearch(searching > 0), left = useRef<Element | null>(null);
  useEffect(() => putsKeyboardAway(scroller.current!), []);
  const find = useCallback((): void => { left.current = document.activeElement; setSearching((asked) => asked + 1); }, []);
  useBackMeanwhile(() => setSearching(0), searching > 0 && !search);
  useKey("find", front ? find : undefined);
  // a page less two lines, to read on from
  const turnPage = (by: -1 | 1) => (): void => { const box = scroller.current; box?.scrollBy({ top: by * Math.max(box.clientHeight - 48, box.clientHeight / 2), behavior: "instant" }); };
  useKey("up", front ? turnPage(-1) : undefined);
  useKey("down", front ? turnPage(1) : undefined);
  const bring = (row: string): void => { if (!toRow(row)) { drawTo(row); toRow(row); } };
  /** To the last that a person sent, wherever they read. A later one may be in what is left out: that is read first, as where none is here, and they stay where they are meanwhile. Where it cannot be read it is the last one here. */
  const lastMine = (): { above?: string; more: Promise<void> } | null => {
    settle();
    const at = stand.findLastIndex(isSent), isLast = at > stand.findLastIndex(({ kind }) => kind === "gap");
    if (isLast || view?.before == null || !connected || failed) {
      if (at >= 0) bring(stand[at]!.id);
      return null;
    }
    const more = reader.fill();
    goOn(() => read(apart ? "between" : "older", more));
    return { more };
  };
  /** To the last that a person wrote above this row, or above what is read now. Where none is here, to where that begins; then it gives back that row, and what reads on from there. */
  const nearMine = (above?: string): { above?: string; more: Promise<void> } | null => {
    // a row that only just came onto the screen may have another height by now
    settle();
    const drawn = content.current!.children, end = above === undefined ? -1 : stand.findIndex((row) => row.kind !== "gap" && isIn(row, above));
    const at = stand.findLastIndex((row, i) => (row.kind === "gap" || isWritten(row)) && (end >= 0 ? i < end : i < from || isPast(drawn[i - from]!)));
    const isHere = at >= 0 && stand[at]!.kind !== "gap", row = stand[isHere ? at : at + 1];
    if (row) bring(row.id);
    if (!row || isHere || (at < 0 && before == null) || !connected || failed) return null;
    const more = at < 0 ? reader.older() : reader.fill();
    goOn(() => read(at < 0 ? "older" : "between", more));
    return { above: above ?? row.id, more };
  }, mine = useRef({ near: nearMine, last: lastMine, to: bring }), seeksMine = useRef<AbortController>(undefined), [fetches, setFetches] = useState(false);
  useLayoutEffect(() => { mine.current = { near: nearMine, last: lastMine, to: bring }; });
  useEffect(() => () => seeksMine.current?.abort(), [key]);
  /** To the last that a person wrote above what is read now, and from there to the one before; or to the `last` of all. What is not here yet is read until there is one or nothing more, or they do anything else. */
  const toMine = useCallback(async (which: "near" | "last" = "near"): Promise<void> => {
    seeksMine.current?.abort();
    const over = seeksMine.current = new AbortController(), { signal } = over;
    // the key itself, held down, is nothing else
    for (const what of ["wheel", "pointerdown", "keydown"]) addEventListener(what, (event) => { if (!(event instanceof KeyboardEvent && event.repeat && keyIn(event) === "mine")) over.abort(); }, { signal, capture: true, passive: true });
    signal.addEventListener("abort", () => setFetches(false));
    for (let step = mine.current[which](); step && !signal.aborted; step = signal.aborted ? null : mine.current[which](step.above)) {
      if (which === "last") setFetches(true);
      await step.more;
      await new Promise(requestAnimationFrame);
    }
    over.abort();
  }, []);
  useKey("mine", front ? () => void toMine() : undefined);
  const narrow = useNarrow(), asks = useMemo(() => narrow ? [] : stand.filter((row): row is Row => isSent(row)), [narrow, stand]), map = useMap(asks.length >= FEW), goThere = useCallback((row: string): void => mine.current.to(row), []);
  useEffect(() => {
    if (!offer || !pane.agent) return;
    offer([{ id: "find", icon: TextSearch, label: t.findInChat, uses: "conversation_search", keys: front ? written("find") : undefined, act: find }, { icon: ArrowUp, label: t.toMine, uses: "chat_to_mine", keys: front ? written("mine") : undefined, act: () => void toMine() }]);
    return () => offer([]);
  }, [offer, front, pane.agent, find, toMine]);
  /** Brings an entry that is here to the reader, out of the turn it is folded in where it has no row of its own. */
  const goTo = useCallback((entry: string, below?: (row: HTMLElement) => number | undefined): boolean => {
    if (!shownNow.current.some((row) => row.kind !== "turn" && row.kind !== "gap" && isIn(row, entry))) flushSync(() => open(entry));
    if (!toRow(entry, below)) { drawTo(entry); if (!toRow(entry, below)) return false; }
    setMarked(`${conversation}|${entry}`);
    reader.keep(true);
    return true;
  }, [conversation, open, toRow, drawTo, reader]);
  // the browser's own search has found something in what is folded
  useEffect(() => {
    const over = new AbortController();
    content.current?.addEventListener("beforematch", ({ target }) => { const entry = (target as HTMLElement).dataset["said"]; if (entry !== undefined) goTo(entry); }, { signal: over.signal });
    return () => over.abort();
  }, [goTo]);
  const reveal = async ({ entry, end, newer }: Place, over: AbortSignal, below: (row: HTMLElement) => number | undefined): Promise<Revealed> => {
    // found a second time, it is lit again
    setMarked(null);
    const isHere = (): boolean => { const now = reader.view(); return now?.conversation === conversation && [now?.apart?.entries, now?.entries].some((all) => all?.some(({ id }) => id === entry)); };
    // on the newest page it was said just now, or a little further up than what is here
    for (const step of end === null ? [() => reader.read(), reader.fill] : [() => reader.go(end, newer, over)]) {
      if (isHere()) break;
      await step();
      if (over.aborted) return "missing";
      if (reader.failed()) return "failed";
    }
    await new Promise(requestAnimationFrame);
    if (over.aborted || !isHere() || !goTo(entry, below)) return "missing";
    return "shown";
  };
  /** The part of the chat whose time and copies are in sight: the one under the mouse, or the one that was tapped. */
  const [near, setNear] = useState<string | null>(null), selecting = useRef(false);
  const partAt = ({ target, currentTarget }: MouseEvent): string | null => target instanceof Element && currentTarget.contains(target) ? target.closest<HTMLElement>(".row")?.dataset["part"] ?? null : null;
  // where they take room, as with a finger, none comes for a mouse: it would move what is under it
  const point = (event: PointerEvent): void => { if (!touch.matches) setNear(partAt(event)); };
  const tap = (event: MouseEvent): void => {
    const part = partAt(event), pressed = (event.target as Element).closest(PRESSED);
    // a tap that puts a selection away is no more than that
    if (!touch.matches || !part || selecting.current || getSelection()?.isCollapsed === false || (pressed && event.currentTarget.contains(pressed))) return;
    setNear(part === near ? null : part);
  };
  const press = (target: Element): void => {
    // a turn that is open has a line that closes it, and one that is closed stays so beside what it asked
    const row = target.closest("[aria-expanded=false], details:not([open]) > summary")?.closest<HTMLElement>(".row:not([data-within], [data-out])")?.dataset["id"];
    if (row !== undefined) keepOpen(row);
    onPress(target);
  };
  // whether the agent's name is still to come, over what it says first
  let part = "", turnAt = 0, unnamed = false;
  // an agent that its own background work wakes again and again is told as working for hours: this counts from what it works on now, as its end will say.
  // Right after it was woken nothing tells yet when that was
  const said = lastTold(entries), isWoken = useCome(status === "working" && said?.type === "text" && said.ends && said.at !== null ? said.at + WOKEN_MS : undefined);
  if (key !== null && status) worked.set(key, Date.now());
  const reply = known && resting && view && key !== null ? awaited(sent, view, has!, worked.get(key)) : null, isSlow = useCome(reply?.from), isLong = useCome(reply?.until);
  // without a word an agent at work would seem to be done. Before the first connection only that one has its line, or another chat would jump
  const { connection } = pc, cut = known || (connection === "connecting" && status !== "working") ? null
    : pc.update === "runs" ? t.updatesOvis : connection === "lost" || connection === "off" ? t.noPc : connection === "update" || connection === "refused" ? `${pc.name} · ${t.connection[connection]}` : t.connection[connection];
  // where the row of its work stands last, that says it, and nothing moves
  // since when it makes its conversation shorter nothing tells, and what somebody said last may be long ago
  const newestAt = stand.findLastIndex((row) => !isHeld(row)), newestRow = stand[newestAt];
  const live: Live = !status ? null : known ? { status, ...status === "working" && view?.compacts ? { since: undefined, says: t.compactsNow } : { since: over ? pane.since : isWoken ? undefined : turn?.at ?? pane.since } } : cut && newestRow?.kind === "work" ? { status: "cut", since: undefined, says: cut } : null;
  // where the line below the rows said last that it works, its room stays when it goes: nobody's words drop while they read them
  const isTold = live?.status === "working" && newestRow !== undefined && newestRow.kind !== "work", line = isTold ? `${key}|${newestRow.kind}` : null, [told, setTold] = useState<string | null>(null);
  if (live && told !== line) setTold(line);
  // the line with the copies that came for it takes of that room
  const isKept = !live && told !== null && told.startsWith(`${key}|`), inFoot = isKept && !cut && newestRow?.kind === "foot" && told !== `${key}|foot`;
  // the line that says so: the work it does now, or what led to its question
  const liveAt = live?.status === "blocked" ? stand.findLastIndex((row) => row.kind === "work" || (isMine(row) && !isUnread(row) && !isHeld(row))) : newestAt;
  // it waits for the first word of who may say it. A question of its own comes first
  const empty = view && rows.length === 0, begins = empty && status !== "blocked" && drafts ? pane.agent : null, ofCollie = isCollie(pane.id);
  const who = pane.agent && <p data-who className="mb-2 flex h-4.5 items-center gap-2 pl-1 text-xs font-medium tracking-tight text-dim"><Mark agent={pane.agent} size={13} tint="text-text" />{shortOf(pane.agent)}</p>;
  const note = "py-2 text-center text-sm text-dim", last = key === null ? undefined : seen.get(key), news = (newest !== undefined && newest.id !== last?.newest && nameOf(newest) !== last?.newest) || wrong.some((id) => !last?.wrong.includes(id));
  const down = useRef<HTMLDivElement>(null), [fits, setFits] = useState(true);
  // one that never said anything here has nowhere to go
  const hasMine = view !== null && (view.before !== null || stand.some(isSent));
  // in a low window a question card can leave less than the buttons' height: keep them out of the pane's head
  useLayoutEffect(() => {
    const box = scroller.current, buttons = down.current;
    if (atEnd || !box || !buttons) return;
    const check = (): void => setFits(buttons.getBoundingClientRect().top >= box.getBoundingClientRect().top + 4);
    check();
    const watch = new ResizeObserver(check);
    watch.observe(box);
    return () => watch.disconnect();
  }, [atEnd]);
  return (
    <div {...shows("chat")} className="chat relative min-h-0 flex-1 overflow-hidden">
      <div className={`scroller flex h-full ${HANGS ? "flex-col-reverse" : "relative flex-col"} overflow-y-auto overscroll-contain scroll-pb-8 -outline-offset-2 touch:outline-none`} ref={scroller} onScroll={({ currentTarget }) => { const wasLeft = key !== null && isLeft(key) !== undefined, scrolled = onScroll(); if (scrolled) goOn(); if (wasLeft && key !== null && isLeft(key) === undefined) reader.keep(); else if (scrolled && !atEnd) reader.keep(true); if (!returns() && isNear(currentTarget)) see(); }} tabIndex={0} role="log" aria-live="off" aria-label={t.chat}>
        <div className={`mx-auto w-full ${begins ? "my-auto" : key !== null && hung.current === key ? "mt-auto" : "mb-auto"} relative max-w-[calc(var(--chat-width)+2rem)] px-safe-4 pt-4 pb-[calc(var(--room)+var(--over,0px))] select-text`}>
          {/* until the first row is there: without either of them there would be less to scroll for a moment, and whoever reads at the beginning would be moved */}
          {(before != null || !isWhole) && <button ref={more} type="button" {...use("chat_older")} className="mx-auto mb-2 block min-h-11 px-4 text-sm text-accent" disabled={reading === "older" || !isWhole} onClick={() => goOn(readOlder)}>{reading === "older" || !isWhole ? t.loading : t.older}</button>}
          {/* the end of it is looked at, and this says why it looks so */}
          {view?.from === "screen" && pane.agent && <p className={`${note} sticky top-0 z-10 -mx-4 bg-panel px-4 text-balance [&>a]:inline-block [&>a]:px-2 [&>a]:font-medium touch:[&>a]:-my-3 touch:[&>a]:py-3`}>{t.fromScreen(shortOf(pane.agent), view.why)} {act.terminal}</p>}
          {!view && !failed && <p className={note}>{known ? t.loading : cut ?? t.connection[connection]}</p>}
          {failed && <p className={`${note} text-blocked`} role="alert">{t.chatFailed} <button type="button" {...use("trouble_again")} className="min-h-11 px-2 font-medium text-accent" onClick={() => void reader.read()}>{t.tryAgain}</button></p>}
          {empty && !begins && <p className={note}>{t.empty}</p>}
          {begins && <div className="py-6 text-center text-balance"><p className="text-[calc(1.375rem*var(--ui))]/tight font-semibold tracking-tight text-strong">{ofCollie ? t.asksCollie : t.begins(shortOf(begins), lastOf(pane.folder))}</p><p className="mt-2 text-sm wrap-anywhere text-dim">{ofCollie ? t.collieMay : `${pc.name} · ${pane.folder}`}</p></div>}
          <CollieHome.Provider value={ofCollie ? pane.folder : null}><NamesAt.Provider value={drafts && `${reader.address}/v1/panes/${encodeURIComponent(pane.id)}/commands`}><div ref={content} onClickCapture={({ target }) => press(target as Element)} onPointerOver={point} onPointerLeave={() => { if (!touch.matches) setNear(null); }} onPointerDown={() => { selecting.current = getSelection()?.isCollapsed === false; }} onClick={tap}>
            {lines.map(({ row, within, out }, i) => {
              // whether the oldest one here begins its part is not known while there are older ones
              if (row.kind === "gap") return i >= from && <div key="gap" data-gap className="my-4 flex items-center gap-3 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line"><button ref={gap} type="button" {...use("chat_between")} className="min-h-11 text-sm text-accent" disabled={reading === "between"} onClick={() => goOn(readBetween)}>{reading === "between" ? t.loading : t.between}</button></div>;
              const mine = isMine(row), before = stand[i - 1], first = i === 0 ? view?.before == null : isMine(before) !== mine;
              if (mine || first || i === 0 || before!.kind === "gap" || before!.kind === "foot" || (isOutside(before) && !isOutside(row))) part = nameOf(row);
              if (row.kind === "turn") turnAt = i;
              const names = !mine && (first || isOutside(before) || unnamed) && !isOutside(row), behind = stand.length - 1 - i;
              unnamed = names && isAcross(row);
              if (i < from) return null;
              return <Box key={`${conversation}|${nameOf(row)}`} comes={row.kind !== "foot" && (within === undefined ? looksOn && behind < SCREEN : isThere.current && i - turnAt <= screen.height / STEP)} rests={rests && behind >= OFF} high={() => heightOf(row, content.current?.clientWidth || innerWidth)} data-id={row.id} data-within={within} data-out={out} data-part={part} data-over={near === part || undefined} aria-busy={row.id === writing?.id || undefined} data-found={`${conversation}|${row.id}` === marked || undefined} className={`${behind === 0 && row.kind === "sent" ? "last " : ""}${row.kind === "foot" ? `ends ${inFoot && row === newestRow ? `flow-root ${ROOM}` : ""}` : within ? "ml-2.5 border-l border-line pt-2 pl-3" : i === 0 ? "" : mine && first ? "mt-8" : row.kind === "unread" ? "" : isUnread(row) ? "mt-1.5" : !first && (isWork(row) || isWork(before)) ? "mt-2" : "mt-3"}`}>
                {names && !unnamed && who}
                {view?.from === "screen" && row.kind === "entry" && row.entry.type === "text" ? <pre tabIndex={0} className="overflow-x-auto overscroll-x-contain text-xs/normal"><Drawing text={row.entry.text} /></pre>
                  : <Answer.Provider value={row.kind === "queued" ? "" : answerIn(row)}><Unfolded.Provider value={row.id === writing?.id}><Grows.Provider value={row.id === writing?.id}><Carded.Provider value={carded !== undefined && i === liveAt}><RowView row={row} live={i === liveAt ? live : null} agent={pane.agent ? shortOf(pane.agent) : undefined} reader={reader} act={act} steps={within !== undefined ? "turn" : row.kind === "work" && settings.collapse === "off" ? "all" : undefined} onFold={toggle} /></Carded.Provider></Grows.Provider></Unfolded.Provider></Answer.Provider>}
              </Box>;
            })}
            {/* where a row of work has it, which may stand here next. An agent can be done a moment before its answer is there: that finds its name and its room, until nobody waits for one any more */}
            {isTold ? <div className={isMine(newestRow) ? "mt-3" : "mt-2"}>{(isMine(newestRow) || isOutside(newestRow) || unnamed) && who}<p className={`${SAYS} pr-1 pl-[calc(13px+.75rem)]`}><Working since={live.since} says={live.says} /></p></div>
              : ((isKept && !inFoot) || (cut && view && !live)) && <div className={isMine(newestRow) ? "mt-3" : "mt-2"}>{isKept && isAsked(newestRow) && <div className={rested ? "invisible" : ""}>{who}</div>}<p className={`${SAYS} px-1`} role="status">{cut}</p></div>}
            {view?.from === "record" && view.runs?.recap && !live && !isTold && <div className="mt-3"><NoteRow note={{ type: "note", id: "recap", at: null, of: "recap", text: view.runs.recap }} /></div>}
          </div></NamesAt.Provider></CollieHome.Provider>
          {/* in the room below the rows: nothing moves for it. Without the PC, or where the chat could not be read, that is said already */}
          {isSeen && connected && !failed && view && <Late reader={reader} awaits={isSlow && !isLong} />}
        </div>
      </div>
      {map && asks.length >= FEW && <map.ChatMap messages={asks} words={wroteIn} first={from} atEnd={atEnd} scroller={scroller} content={content} go={goThere} />}
      {!atEnd && <div ref={down} className={`pointer-events-none absolute inset-x-0 bottom-[calc(.75rem+var(--over,0px))] flex justify-center gap-2 ${fits ? "" : "invisible"}`}>
        {hasMine && <button type="button" {...use("chat_to_mine")} className={`${ROUND} rounded-full`} aria-label={t.toMyLast} title={t.toMyLast} aria-busy={fetches} onClick={() => void toMine("last")}>{fetches ? <LoaderCircle size={18} className="animate-spin" /> : <MessageSquareReply size={18} />}</button>}
        <button type="button" {...use("chat_to_end")} className={`${ROUND} ${news ? "rounded-md font-medium text-strong" : "rounded-full"}`} aria-label={news ? t.newBelow : t.toEnd} onClick={toNewest}>{news && t.newBelow}<ArrowDown size={18} /></button>
      </div>}
      {searching > 0 && search && <search.Search asked={searching} at={reader.at} conversation={conversation} agent={pane.agent} reveal={reveal} onClose={(to) => {
        setSearching(0);
        // whoever only looked goes on where they were
        if (to) (to === "chat" || !left.current?.isConnected || left.current === document.body ? scroller.current : left.current as HTMLElement)?.focus({ preventScroll: true });
      }} />}
      {passage && drafts && <passage.Passage chat={draftKey} scroller={scroller} drafts={drafts} />}
    </div>
  );
});
