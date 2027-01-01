import { ArrowDown, Maximize2, Minimize2, MoveHorizontal, Quote, Search, WrapText } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal, flushSync } from "react-dom";
import { addressIn } from "../address.ts";
import { fetchEngine, looksLikeKey, NO_MODIFIER_LATCH, setSentHistoryRecording } from "../../../../packages/terminal/index.ts";
import { onlyForPage } from "../../../../packages/wire/plain.ts";
import { Chat, entriesIn } from "../../../../packages/wire/v1.ts";
import { Helps, troubleAt } from "../away.tsx";
import { addressOf } from "../box/files.ts";
import { isLocalPage } from "../box/pages.ts";
import { sessionAt } from "../box/session.ts";
import { draftBehind, isCommand, MOST } from "../chat/comments.ts";
import { GONE_MS } from "../chat/rows.ts";
import { useShown } from "../chat/task.tsx";
import { copyTold } from "../copy.ts";
import { askedBy, cameAlone, lead, overlays } from "../go.ts";
import { useHanded } from "../handed.ts";
import { useKey, written } from "../keys.ts";
import { type Attached, openedIn } from "../outbox.ts";
import { useNow } from "../parts.tsx";
import { isOn, linkTo, pcOf, questionIn } from "../pcs.ts";
import { isHeic } from "../photo.ts";
import { handOver, leave, typesAhead } from "../typed-ahead.ts";
import { oldName } from "../remember.ts";
import { inWords } from "../refused.ts";
import { runOf } from "../run.ts";
import type { FaceProps } from "../screens/pane.tsx";
import { settings as appSettings, subscribeSettings, touch } from "../settings.ts";
import { carry, fitting } from "../upload.ts";
import { afresh, whole } from "../whole.ts";
import { pressed, shows, type Use, use, usedAt, usedIn } from "../used.ts";
import { brought, useViewEnds } from "../view.ts";
import { APP, fetch } from "../way.ts";
import { t } from "./words.ts";
import { KeyBar, NoKeys } from "./bar.tsx";
import { fontsReady, type Opened, type Shown, TerminalBox } from "./box.ts";
import { asText, type Line, SAY_MS } from "./connection.ts";
import { FindBar } from "./find.tsx";
import { keyboardIsUp, toggleKeyboard, useKeyboardHeld } from "./keyboard.ts";
import { HiddenLine, InputLine, type Line as TypedLine } from "./lines.tsx";
import { Marks, PlainText } from "./marks.tsx";
import { quoted } from "./quote.ts";
import { colorsNow, keepLine, terminalSettings as settings } from "./settings.ts";
import { takesFrom } from "./takes.ts";
import "./terminal.css";

export { fontsReady, forget } from "./box.ts";

/** A bar of keys is of use to a finger, and to a narrow window. */
const keysShown = matchMedia("(pointer: coarse), (max-width: 768px)");
const onKeysShown = (changed: () => void): (() => void) => { keysShown.addEventListener("change", changed); return () => keysShown.removeEventListener("change", changed); };
/** What was sent is kept only where a key brings it back. */
const keepSent = (): void => setSentHistoryRecording(keysShown.matches && settings.bar.some((item) => item.type === "panel" && item.panel === "history"));
onKeysShown(keepSent);
keepSent();
/** A PC says something at least every three seconds. */
const SILENT_MS = 4_000;
/** Most of what comes for a terminal: beside the fonts, and not only once they are there. */
export const engine = fetchEngine().catch(() => {});

/** The face of a pane that is its terminal. */
export function TerminalFace({ pcs, pc, pane, outbox, drafts, front, behind: covered, offer, ends, terminalStatus, noticeAt }: FaceProps) {
  const room = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null);
  // the old client keeps what was sent by the PC's id
  const { address } = pc, { id } = pane, keeps = pcOf(pc)?.runtime === "herdr-core", machine = oldName(address), draftKey = `${address}|${id}|line`;
  // a view that a command from here opened: whoever goes away again has seen it
  const sent = useSyncExternalStore(outbox.subscribe, outbox.items).filter((item) => item.address === address && item.pane === id), opened = openedIn(sent);
  // what a new agent was started with and nobody has seen it take: it may have ended before. Not every PC tells at once that an agent runs there
  const handed = useHanded(pc, pane), /** Put away here. */ [past, setPast] = useState<number>();
  // counted from the start, which had the words: the PC's word that it has them may come much later
  const now = useNow(), unheard = pane.agent === null ? sent.find(({ what, state, entry, shown, made }) => what.kind === "message" && what.begun && state === "delivered" && entry === undefined && !shown && now - made > GONE_MS) : undefined;
  const isShown = useShown();
  useViewEnds(`${address}/v1/panes/${encodeURIComponent(id)}`, opened?.request, front && pc.connection === "live" && isShown, (request, written) => {
    // who was brought here for it goes back to what they were at; who came by themselves stays, and who has begun something here
    const field = document.activeElement, writes = written || (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && field.value.trim() !== "";
    if (brought.by === request && !writes && overlays() === 0) lead(linkTo(pc, id, ""), true); else outbox.forget(request);
  });
  useEffect(() => front && opened ? () => outbox.forget(opened.request) : undefined, [front, opened?.request, outbox]);
  const agent = useRef(pane.agent?.id ?? null), question = useRef<Opened["question"]>(() => undefined), whole = useRef(pane.whole ?? false), waits = useRef(false), copies = useRef(true), watch = useRef(pc.watch);
  agent.current = pane.agent?.id ?? null;
  // a PC whose runtime does not answer tells its list as it was, and one that has been silent for a while may have been gone for as long. What waits in a page asks nothing here
  const asks = questionIn(pc, id)?.id ?? (pane.status === "blocked" && !onlyForPage(pane) ? undefined : null);
  question.current = () => !pane.agent ? null : pc.connection === "live" && !pcOf(pc)?.problem && Date.now() - (pc.seen ?? 0) < SILENT_MS ? asks : undefined;
  whole.current = pane.whole ?? false;
  waits.current = pane.status === "blocked";
  copies.current = !pcOf(pc)?.only_marks;
  watch.current = pc.watch;
  const [box, setBox] = useState<TerminalBox | null>(null), [finding, find] = useState(0), [round, anew] = useState(0);
  // herdr 1 finds it for all who look, and does nothing for who may only look
  const [shown, line] = useBox(box), { broken, ready } = shown, { types } = line, finds = keeps || types;
  const atNewest = ready && !shown.above && ((line.state === "live" && line.caught) || line.state === "exited" || line.state === "ended");
  useEffect(() => {
    if (!ends || !atNewest) return;
    ends(() => true);
    return () => ends(null);
  }, [ends, atNewest]);
  const input = line.unsure !== null ? t.checkInput : line.held !== null ? t.inputHeld : line.confirming ? t.confirmInput : "";
  const status = broken ? t.notDrawn : input || (line.state === "opening" || line.state === "live" || line.state === "lost" ? "" : t[line.state]);
  const { why, at } = troubleAt(pcs, pc), problem = useReason(line.problem);
  /** What is said once it lasts. A terminal that stood here already is not being opened. */
  const wait = status || (line.state === "live" && ready && line.caught) ? "" : problem || (ready ? t.comesBack : t.opensTerminal);
  useLayoutEffect(() => {
    if (!front || !terminalStatus) return;
    const later = wait ? setTimeout(() => terminalStatus(wait), SAY_MS) : undefined;
    terminalStatus(status);
    return () => { clearTimeout(later); terminalStatus(""); };
  }, [front, terminalStatus, status, wait]);
  const search = useCallback((): void => find((asked) => asked + 1), []);
  useKey("find", box && front && finds ? search : undefined);
  useKey("up", box && front ? () => box.turnPage(-1) : undefined);
  useKey("down", box && front ? () => box.turnPage(1) : undefined);
  const keys = useSyncExternalStore(onKeysShown, () => keysShown.matches), bar = box && finding > 0 && <FindBar box={box} over={keys} asked={finding} close={() => find(0)} />;
  useEffect(() => {
    let open: TerminalBox | null = null, left = false;
    const keep = drafts.late(draftKey), title = pane.title;
    void fontsReady().then(() => {
      if (left) return;
      open = new TerminalBox(room.current!, host.current!, {
        url: `${address}/v1/panes/${encodeURIComponent(id)}/terminal`, finds: `${address}/v1/panes/${encodeURIComponent(id)}/find`, lines: `${address}/v1/panes/${encodeURIComponent(id)}/lines`, keeps, pc: machine, pane: id, place: `${address}|${id}`, run: runOf(pc), agent: () => agent.current, question: () => question.current(), whole: () => whole.current, asks: () => waits.current, copies: () => copies.current,
        said: async (over) => {
          const answer = await fetch(`${address}/v1/panes/${encodeURIComponent(id)}/chat?once`, { signal: over });
          return entriesIn(Chat.parse(await answer.json()).entries).flatMap((one) => one.type === "text" ? [one.text] : []);
        },
        link: (target) => {
          const named = "url" in target ? addressIn(target.url) : target.file, local = isLocalPage(named);
          const session = "url" in target ? sessionAt(named, local ? address : "") : null;
          if ("url" in target && !session) {
            const tab = appSettings.webLinks === "tab";
            if (local) usedAt(address, tab ? "link_local_tab" : "link_local_panel");
            if (!local || tab) return void window.open(named, "_blank", "noopener,noreferrer");
          }
          // a device that may only watch is given no files
          if (watch.current && !local && !session) return;
          // as a click on a link that stands in it: on a PC the box opens beside
          const link = document.createElement("a");
          link.href = session ?? addressOf(pc, id, named);
          host.current!.append(link);
          link.click();
          link.remove();
        },
      });
      setBox(open);
    });
    return () => {
      left = true;
      // what was typed without a connection is to be found again
      void open?.close((text) => { drafts.unsure(draftKey, text, title); }).then((text) => { if (text) keep({ text, files: [] }, (all) => !looksLikeKey(all)); });
      setBox(null);
    };
  }, [address, id, keeps, round]);
  // without a connection what draws it did not come either, which may be known only once there is one again: with one it is opened once more
  const live = pc.connection === "live", cut = useRef(false);
  useEffect(() => { if (!live) cut.current = true; else if (broken && cut.current) { cut.current = false; anew((before) => before + 1); } }, [broken, live]);
  const quote = pane.agent && types ? (text: string): void => {
    const to = `${address}|${id}`, draft = drafts.of(to), words = quoted(pane.title, text), all = draftBehind(draft, words);
    if (!words) return box!.unmark();
    // after a `!` what stands in a terminal would be run
    const why = isCommand(draft.text) ? t.noQuote : all.text.length > MOST ? t.tooLong : null;
    box!.note(why ?? t.isQuoted);
    if (why) return;
    box!.unmark();
    drafts.put(to, all);
  } : null;
  const notices = <>{opened?.what.kind === "message" && <Said><span className="min-w-0 flex-1 truncate">{t.viewOf(opened.what.text.trim().split(/\s/)[0]!)}</span>
    <a className={`${SMALL} ${STRONG} grid place-items-center`} href={linkTo(pc, id, "")} data-replace>{t.backToChat}</a>
    <button type="button" className={`${SMALL} text-dim`} onMouseDown={(event) => event.preventDefault()} onClick={() => outbox.forget(opened.request)}>{t.dismiss}</button></Said>}
    {unheard?.what.kind === "message" && <Said><span className="min-w-0 flex-1 truncate">{t.startedWith(unheard.what.text)}</span>
      <button type="button" {...use("terminal_copy")} className={`${SMALL} ${STRONG}`} onMouseDown={(event) => event.preventDefault()} onClick={() => void copyTold((unheard.what as { text: string }).text, "text")}>{t.copyWords}</button>
      <button type="button" className={`${SMALL} text-dim`} onMouseDown={(event) => event.preventDefault()} onClick={() => outbox.forget(unheard.request)}>{t.dismiss}</button></Said>}
    {handed && handed.at !== past && <Said><span className="min-w-0 flex-1 [overflow-wrap:anywhere] in-data-notice:line-clamp-2 in-data-notice:text-xs">“{handed.reason}”{handed.waits ? ` ${t.afterThat}` : !handed.href && !pc.watch && ` ${t.atComputer}`}</span>
      {handed.href && !handed.waits && <a {...use("chat_show_page")} className={`${SMALL} ${STRONG} grid place-items-center`} href={handed.href}>{t.showIt}</a>}
      <button type="button" className={`${SMALL} text-dim`} onMouseDown={(event) => event.preventDefault()} onClick={() => setPast(handed.at)}>{t.dismiss}</button></Said>}</>;
  return (
    <section {...shows("terminal")} className="terminal relative flex min-h-0 flex-1 flex-col px-safe-0" style={{ background: colorsNow().background }}>
      <div ref={room} data-finding={(finding > 0 && !keys) || undefined} className="pane-canvas group/canvas relative min-h-0 flex-1 overflow-hidden"><div className="pane-frame h-full"><div ref={host} className="pane-terminal h-full" /></div>
        {box && <Over box={box} at={noticeAt && covered ? null : noticeAt} quote={quote} again={() => anew(round + 1)} trouble={{ why: (at.connection !== "connecting" && why) || problem, at }}>{notices}</Over>}{!keys && bar}{box && offer && <Offers box={box} offer={offer} find={finds ? search : null} front={front} />}</div>
      <div className={`relative flex-none ${keys && bar ? "min-h-13" : ""}`}><Under box={box} at={`${address}/v1/panes/${encodeURIComponent(id)}`} pc={machine} drafts={drafts} draftKey={draftKey} room={room} keys={keys} front={front} finding={finding > 0} quote={quote} tellsPastes={keeps || pane.agent !== null} />{keys && bar}</div>
    </section>
  );
}

/** Before there is a terminal: its fonts are on their way. */
const NOTHING: Shown = { ready: false, grid: null, foreign: false, theirs: false, asked: false, wraps: false, question: null, above: false, marks: null, marked: "", latch: NO_MODIFIER_LATCH, found: null, copy: null, note: null, broken: false };
const NO_LINE: Line = { state: "opening", since: 0, problem: null, held: null, secret: false, unsure: null, types: true, caught: false, confirming: false };
const never = () => () => {};
const useBox = (box: TerminalBox | null): [Shown, Line] => [useSyncExternalStore(box?.subscribe ?? never, box?.shown ?? (() => NOTHING)), useSyncExternalStore(box?.line.subscribe ?? never, box?.line.line ?? (() => NO_LINE))];

/** What a PC says in English, in the words of who reads once those are here. */
function useReason(why: string | null): string {
  const [words, say] = useState("");
  useEffect(() => {
    let isOver = false;
    say("");
    if (why) void inWords(why).then((words) => { if (!isOver) say(words); });
    return () => { isOver = true; };
  }, [why]);
  return words;
}

/** What the pane's menu has for its terminal: on a phone the size and the wrapping too, as there is no room over the screen for a button of each. */
function Offers({ box, offer, find, front }: { box: TerminalBox; offer: NonNullable<FaceProps["offer"]>; find: (() => void) | null; front: boolean }) {
  const [{ foreign, theirs, asked, wraps }, { types }] = useBox(box);
  useEffect(() => {
    offer([
      ...find ? [{ id: "find", icon: Search, label: t.findInTerminal, uses: "terminal_find" as const, keys: front ? written("find") : undefined, act: find }] : [],
      ...touch && types && !theirs && (foreign || asked) ? [{ id: "size", uses: "terminal_fit" as const, ...asked ? { icon: Minimize2, label: t.ownSize, act: () => box.ownSize() } : { icon: Maximize2, label: t.fitHere, hint: t.forAll, act: () => box.fitHere() } }] : [],
      ...touch && foreign ? [{ id: "wraps", uses: "terminal_wrap" as const, icon: wraps ? MoveHorizontal : WrapText, label: wraps ? t.ownWidth : t.wraps, act: () => box.wrap(!wraps) }] : [],
    ]);
    return () => offer([]);
  }, [box, offer, find, front, foreign, theirs, asked, wraps, types]);
  return null;
}

const SMALL = "min-h-8 flex-none rounded-md px-2.5 text-sm font-medium touch:min-h-11 touch:px-3";
/** What is likely wanted. The head has the colour of `bg-hover` in some themes. */
const STRONG = "bg-hover text-strong in-data-notice:bg-tab in-data-notice:shadow-[inset_0_0_0_1px_var(--hair-strong)]";
const ROUND = "absolute right-2 bottom-2 grid size-8.5 place-items-center rounded-full border border-hair-strong bg-raised text-strong shadow-card touch:size-11";

/** What lies over the screen: what is wrong, and the way back to the newest line. `at`: what is wrong stands there instead, or nowhere with null. */
function Over({ box, at, quote, again, trouble, children }: { box: TerminalBox; at: HTMLElement | null | undefined; quote: ((text: string) => void) | null; again: () => void; trouble: ReturnType<typeof troubleAt>; children: ReactNode }) {
  const [shown, line] = useBox(box);
  const { above, foreign, theirs, asked, copy, note, marked } = shown;
  return <>
    <Notices {...{ box, line, shown, again, trouble, at }} notes={children}>{copy !== null && <Said><span className="min-w-0 flex-1 truncate">{copy.all ?? t.wantsCopy}</span><button type="button" {...use("terminal_copy")} className={`${SMALL} bg-hover`} onClick={() => void box.copy(copy.text)}>{copy.all ? t.copyAll : t.copy}</button><button type="button" className={`${SMALL} text-dim`} onClick={() => box.uncopied()}>{t.dismiss}</button></Said>}
      {marked && quote && <button type="button" {...use("terminal_quote")} className="pointer-events-auto flex min-h-8.5 items-center gap-2 self-center rounded-lg border border-hair-strong bg-raised px-3 text-sm font-medium text-strong shadow-card" onMouseDown={(event) => event.preventDefault()} onClick={() => quote(marked)}><Quote size={16} />{t.quote}</button>}</Notices>
    {note !== null && <p className="pointer-events-none absolute inset-x-0 bottom-3 z-10 mx-auto w-max max-w-[90%] rounded-2xl border border-hair-strong bg-raised px-3 py-1.5 text-center text-sm shadow-card [overflow-wrap:anywhere]" role="status">{note}</p>}
    {above && <button type="button" {...use("terminal_to_end")} className={ROUND} aria-label={t.toEnd} title={t.toEnd} onPointerDown={(event) => event.preventDefault()} onMouseDown={(event) => event.preventDefault()}
      // a glide that a finger stops takes the click with it in Chromium. One from a keyboard has none of the pointer's.
      // The button goes at once: the click of a finger would come to what stands under it
      onPointerUp={({ pointerType }) => { if (pointerType !== "touch") box.toEnd(); }} onTouchEnd={(event) => { event.preventDefault(); pressed(event.currentTarget); box.toEnd(); }} onClick={({ detail }) => { if (detail === 0) box.toEnd(); }}><ArrowDown size={18} /></button>}
    {!touch && line.types && !theirs && !above && (foreign || asked) && <button type="button" {...use("terminal_fit")} className={ROUND} aria-label={asked ? t.ownSize : t.fitHere} title={asked ? t.ownSize : t.fitHere} onMouseDown={(event) => event.preventDefault()} onClick={() => { if (asked) box.ownSize(); else box.fitHere(); }}>
      {asked ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</button>}
  </>;
}

const Said = ({ children }: { children: ReactNode }) =>
  <div className="pointer-events-auto flex flex-wrap items-center gap-x-1 gap-y-1 rounded-lg border border-hair-strong bg-raised py-1.5 pr-1.5 pl-3 text-sm shadow-card in-data-notice:min-w-0 in-data-notice:flex-1 in-data-notice:flex-nowrap in-data-notice:border-0 in-data-notice:bg-transparent in-data-notice:p-0 in-data-notice:pl-1 in-data-notice:text-strong in-data-notice:shadow-none" role="status">{children}</div>;

const DIM_MS = 4_000;

/** What stands between a person and the terminal, over its first lines, one under another: nothing here moves it. `notes` and what is wrong with the line stand `at` another place where there is one. */
function Notices({ at, notes, children, ...given }: Parameters<typeof said>[0] & { at: HTMLElement | null | undefined; notes: ReactNode; children: ReactNode }) {
  const [, tick] = useState(0), { line: { state, since, problem, held, unsure, confirming }, shown: { ready, grid } } = given;
  /** Something was said of what was typed as long as there was a line. */
  const stood = useRef(false);
  if (state === "live" && ready) stood.current = held !== null || unsure !== null || confirming;
  // with a problem each try has a connection for a moment
  const away = state === "opening" || state === "lost", waits = away || (state === "live" && (!ready || problem !== null));
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(timer);
  }, [waits]);
  return <>
    {waits && grid && Date.now() - since > DIM_MS && <div className="pointer-events-none absolute inset-0 bg-bg opacity-50" />}
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 mx-auto flex max-w-140 flex-col gap-1.5 group-data-finding/canvas:top-14">{at === undefined && <>{said(given, stood.current)}{notes}</>}{children}</div>
    {at && createPortal(<>{said(given, stood.current, true)}{notes}</>, at)}
  </>;
}

/** `short`: for a head, in the height of its buttons: what is wrong, what was typed under that, and what to do. */
function said({ box, line: { state, since, problem, held, secret, unsure, caught, confirming }, shown: { ready, broken, question }, again, trouble: { why, at } }: { box: TerminalBox; line: Line; shown: Shown; again: () => void; trouble: ReturnType<typeof troubleAt> }, stood: boolean, short = false): ReactNode {
  const words = (text: string): ReactNode => <code className="min-w-0 flex-1 basis-40 truncate rounded-sm bg-code-word px-1.5 py-0.5 text-xs">{text}</code>;
  const button = (label: string, act: () => void, strong = false): ReactNode => <button type="button" {...use(label === t.openAgain ? "trouble_again" : "terminal_unsent")} className={`${SMALL} ${strong ? STRONG : "text-dim"}`} onMouseDown={(event) => event.preventDefault()} onClick={act}>{label}</button>;
  const brief = (text: string, typed: string | null, acts?: ReactNode): ReactNode => <Said><span className="min-w-0 flex-1 text-xs/4"><span className={typed === null ? "line-clamp-2" : "block truncate"}>{text}</span>{typed !== null && <code className="block truncate text-dim">{typed}</code>}</span>{acts}</Said>;
  if (broken) return short ? brief(t.notDrawn, null, button(t.openAgain, again, true)) : <Said><span className="min-w-0 flex-1">{t.notDrawn}</span>{button(t.openAgain, again, true)}</Said>;
  if (state === "opening" || state === "lost" || (state === "live" && (!ready || problem !== null))) {
    const gone = Date.now() - since, typed = held ?? unsure;
    // what stood there of the keys as the line was lost stays until then, or what has become of them since
    if (gone < SAY_MS) {
      const [word, what] = unsure !== null ? [t.checkInput, unsure] : held !== null ? [t.inputHeld, held] : [t.confirmInput, null];
      return !stood ? null : short ? brief(word, what) : <Said><span>{word}</span>{what !== null && words(what)}</Said>;
    }
    const text = `${why || (ready ? t.comesBack : t.opensTerminal)} · ${t.seconds(Math.floor(gone / 1000))}`;
    if (short) return brief(text, typed, !isOn(at) && <Helps pc={at} look={`${SMALL} text-accent`} />);
    return <Said><span className="min-w-0 flex-1 wrap-anywhere">{text}</span>{!isOn(at) && <Helps pc={at} look={`${SMALL} text-accent`} />}{typed !== null && words(typed)}</Said>;
  }
  const settles = held !== null && state === "live" && caught && <>{secret === (question !== null) && button(t.typeNow, () => box.line.settle(true), true)}{button(t.drop, () => box.line.settle(false))}</>;
  if (short && state === "live") return unsure !== null ? brief(t.checkInput, unsure, button(t.dismiss, () => box.line.sure())) : held !== null ? brief(t.inputHeld, held, settles) : confirming && brief(t.confirmInput, null);
  const left = <>
    {confirming && held === null && unsure === null && <span>{t.confirmInput}</span>}
    {unsure !== null && <><span className="basis-full">{t.unsureTyped}</span>{words(unsure)}{button(t.dismiss, () => box.line.sure())}</>}
    {held !== null && <><span className="basis-full">{t.heldTyped}</span>{words(held)}{settles}</>}
  </>;
  if (state === "live") return !confirming && held === null && unsure === null ? null : <Said>{left}</Said>;
  const over = { exited: t.exited, gone: t.gone, taken: t.taken, ended: t.ended }[state], reopen = (state === "taken" || state === "ended") && button(state === "taken" ? t.openHere : t.openAgain, () => box.line.reopen(), true);
  return short ? brief(over, held ?? unsure, reopen) : <Said><span className="min-w-0 flex-1">{over}</span>{reopen}{left}</Said>;
}

const CONTROL = /\p{Cc}/u;

/** Whether the browser keeps the clipboard from this page and will not ask about it again: only its settings change that. Firefox and Safari do not tell, and an app has no such settings. */
const isShut = async (): Promise<boolean> => {
  // an older browser has no permissions, and some that have them do not know this one, which one of them says before it answers
  try { return !APP && (await navigator.permissions.query({ name: "clipboard-read" as PermissionName })).state === "denied"; } catch { return false; }
};

/** What the clipboard has: pictures only where there is no text, as one from a page brings its address along. */
async function copied(): Promise<{ text: string; pictures: File[] }> {
  const { clipboard } = navigator;
  if (!clipboard.read) return { text: await clipboard.readText(), pictures: [] };
  const items = await clipboard.read(), texts = items.filter(({ types }) => types.includes("text/plain"));
  const text = (await Promise.all(texts.map(async (item) => (await item.getType("text/plain")).text()))).filter(Boolean).join("\n");
  const pictures = await Promise.all(text ? [] : items.map(async (item) => {
    const kinds = item.types.filter((type) => type.startsWith("image/")), type = kinds.find((kind) => kind === "image/png") ?? kinds[0];
    return type ? new File([await item.getType(type)], `image.${/[a-z]+/.exec(type.slice(6))?.[0] ?? "png"}`, { type }) : null;
  }));
  // Chrome gives an empty one where it could not read it
  return { text, pictures: pictures.filter((picture) => picture !== null).filter(({ size }) => size > 0) };
}

/** What stands under the screen: a line of its own to type in, and the keys. They take their room before there is a terminal, or it would change its size at once, for everybody. */
function Under({ box, at, pc, drafts, draftKey, room, keys, front, finding, quote, tellsPastes }: { tellsPastes: boolean; quote: ((text: string) => void) | null; box: TerminalBox | null; at: string; pc: string; drafts: FaceProps["drafts"]; draftKey: string; room: { current: HTMLDivElement | null }; keys: boolean; front: boolean; finding: boolean }) {
  const [shown, { state, types, caught }] = useBox(box);
  const held = useKeyboardHeld();
  useLayoutEffect(() => { if (box) box.view.field.inputMode = held ? "none" : ""; }, [box, held]);
  // words that were not sent bring their line
  const [line, setLine] = useState<boolean>(() => settings.line || drafts.of(draftKey).text !== ""), [plain, setPlain] = useState<string | null>(null), [unfolded, unfold] = useState(false);
  // also those of the terminal that was here before, which come once it is closed
  const given = useSyncExternalStore(drafts.subscribe, drafts.given);
  useEffect(() => { if (drafts.of(draftKey).text) setLine(true); }, [given]);
  // chosen in the settings of another window, or by the button of another terminal: it is one way of typing for the device
  const chosen = useSyncExternalStore(subscribeSettings, () => settings.line), follows = useRef(chosen);
  useEffect(() => {
    if (follows.current === chosen) return;
    follows.current = chosen;
    const waits = drafts.of(draftKey).text !== "";
    once.current = !chosen && waits;
    setLine(chosen || waits);
  }, [chosen]);
  const typed = useRef<TypedLine>(null), answer = useRef<HTMLInputElement>(null), picker = useRef<HTMLInputElement>(null);
  // a line is kept until it is sent, and a password never: with a line to type in it has its own field whatever is set
  const hidden = settings.hiddenField || line ? shown.question : null, open = line && hidden === null;
  const folds = touch && settings.foldBar && open, bar = keys && (!folds || unfolded);
  /** Nobody would get what is typed now. */
  const over = !box || !types || shown.broken || state === "exited" || state === "gone" || state === "taken" || state === "ended";
  // no key is held that nobody sees
  useEffect(() => () => { if (bar) box?.unhold(); }, [box, bar]);

  // ── Where one types ──
  const where = hidden !== null ? "answer" : open ? "line" : "screen", stood = useRef(where);
  const field = (is = where): HTMLElement | null | undefined => ({ answer: answer.current, line: typed.current?.field, screen: box?.view.field })[is];
  const enter = (): void => { if (where === "screen") box?.view.focus(); else field()?.focus({ preventScroll: true }); };
  useKey("write", box && front ? enter : undefined);
  // who typed in one of the three goes on in the one that takes its place, and the keyboard stays as it is
  const typing = where !== stood.current && field(stood.current) === document.activeElement;
  useLayoutEffect(() => {
    stood.current = where;
    if (!typing) return;
    if (!touch || keyboardIsUp()) enter();
    else (document.activeElement as HTMLElement | null)?.blur();
  }, [where]);
  // on a PC a terminal is opened to type in it; not by who has gone elsewhere until it is there
  const before = useRef<Element | null>(null), arrive = useRef<(typed: string, keyboard: boolean) => void>(() => {});
  arrive.current = (typed, keyboard) => {
    if ((keyboard || document.activeElement === document.body) && (!touch || typed || keyboardIsUp())) enter();
    if (!typed) return;
    // nobody typed it for a question for a password, which a shell may begin with
    if (where === "screen" && shown.question === null) box!.view.type(typed.replaceAll("\n", "\r"));
    else put.current(asText([new TextEncoder().encode(typed)]) + (/ *$/.exec(typed)![0]), shown.question === null ? asked.current.turn : -1);
  };
  // only its first screen tells whether it asks for a password
  const drawn = useRef(false);
  drawn.current = shown.ready;
  /** Takes the keyboard, and what somebody typed while the terminal was made. */
  const take = (): (() => void) | undefined => {
    if (typesAhead(at)) return handOver(() => drawn.current, (typed, keyboard) => arrive.current(typed, keyboard));
    enter();
  };
  useEffect(() => () => leave(at), [at]);
  useEffect(() => {
    before.current = document.activeElement;
    // with its keyboard up, so does a tablet that shows several
    return front && box && !cameAlone() && (!touch || typesAhead(at) || (keyboardIsUp() && document.activeElement?.closest(".terminal"))) ? take() : undefined;
  }, [front]);
  const sought = useRef(false);
  useEffect(() => {
    if (sought.current && !finding && !touch) enter();
    sought.current = finding;
  }, [finding]);
  useEffect(() => {
    return front && box && !cameAlone() && (typesAhead(at) || (!touch && takesFrom(document.activeElement, askedBy(), before.current))) ? take() : undefined;
  }, [box]);

  // ── What is put there ──
  /** Where it goes. What was asked for in another place, or before there was a question for a password or after it, goes nowhere. */
  const place = `${where} ${shown.question}`, asked = useRef({ place, turn: 0 }), to = asked.current.place === place ? asked.current.turn : asked.current.turn + 1;
  asked.current = { place, turn: to };
  const put = useRef<(text: string, there: number, dropped?: boolean, into?: (text: string) => boolean) => void>(() => {});
  /**
   * Each line of it would be a command at once, from a finger that saw none of it. An answer to a question is no such thing, and stands nowhere to be looked at.
   * herdr 1 says of every program that it takes several lines as one paste (`tellsPastes`): only of an agent is that known to be so.
   */
  const takesLines = (): boolean => tellsPastes && box?.view.brackets === true;
  const runs = (text: string, loose = touch): boolean => loose && types && where === "screen" && shown.question === null && box !== null && !takesLines() && /[\r\n]/.test(text);
  put.current = (text, there, dropped, into) => {
    if (!box || over) return;
    if (there !== to) box.note(shown.question === null ? t.notPut : t.asksSecret);
    // no hand let go of it over a question knowing that it would be the answer
    else if (dropped && hidden === null && (shown.question !== null || box.view.asks())) box.note(t.asksSecret);
    else if (hidden !== null) answer.current!.setRangeText(text, answer.current!.selectionStart!, answer.current!.selectionEnd!, "end");
    else if (open) { if (!into) typed.current!.put(text); else if (!into(text)) box.note(t.lineGone); }
    // whoever sends it ends its last line
    else if (runs(text, dropped)) { toWrite(text.replace(/\r?\n$|\r$/, "")); box.note(t.lookFirst); }
    else box.view.paste(text);
  };
  /** `into`: where in the line one types in it goes. */
  const upload = async (files: readonly File[], there = to, into?: (text: string) => boolean): Promise<void> => {
    if (files.length === 0 || !box) return;
    if (shown.question !== null) return box.note(t.asksSecret);
    const { fit, large } = fitting(files), tell = (trouble = "", same = ""): void => box.note([trouble, large && t.tooLarge(large), same && t.unchanged(same)].filter(Boolean).join(" · ") || null);
    if (fit.length === 0) return tell();
    box.note(t.uploading, true);
    const all: Attached[] = [], unread: string[] = [];
    afresh();
    for (const file of fit) await whole(file).then((file) => { all.push({ name: file.name, file }); }, () => { unread.push(file.name); });
    const left = unread.length > 0 ? t.unread(unread.join(", ")) : "";
    if (all.length === 0) return tell(left);
    const done = await carry(at, all, () => true, (part) => box.note(`${t.uploading} ${Math.floor(part * 100)} %`, true));
    // a line break in it would be an Enter
    if (!done || all.some(({ path }) => CONTROL.test(path!))) return tell(t.notUploaded);
    tell(left, all.filter(({ file, path }) => isHeic(file) && !path!.endsWith(".jpg")).map(({ name }) => name).join(", "));
    put.current(`${all.map(({ path }) => `'${path!.replaceAll("'", "'\\''")}'`).join(" ")} `, there, false, into);
  };
  const paste = async (): Promise<void> => {
    let text: string, pictures: File[];
    try { ({ text, pictures } = await copied()); } catch { return box?.note(await isShut() ? t.clipboardShut : t.cannotPaste); }
    // as it is by now, and not before the browser had asked for its permission
    if (pictures.length > 0) void files.current(pictures, to);
    else if (text) put.current(text, to);
    else box?.note(t.nothingCopied);
  };
  /** Of a pane of this PC. */
  const count = (name: Use): void => usedIn(room.current!, name);
  useEffect(() => { if (box) box.pastes = () => { if (!types) return; count("terminal_double_tap_paste"); void paste(); }; });
  /** It was opened for one line that was asked for, and goes with that. */
  const once = useRef(line && !settings.line);
  const toWrite = (text: string): void => {
    if (open) return typed.current!.put(text);
    const all = [drafts.of(draftKey).text, text].filter(Boolean).join(" ");
    drafts.write(draftKey, { text: all, files: [] }, !looksLikeKey(all));
    once.current = true;
    box?.view.commit();
    setLine(true);
  };
  const send = (written: string, insert: boolean): boolean => {
    // it may ask since the last drawing: what is put in would stand in the answer, and nobody would see it
    if (insert && box!.view.asks()) { box!.note(t.asksSecret); return false; }
    const text = insert ? written.replace(/\r?\n$/, "") : written;
    // without the Enter of the last line all others would run
    if (insert && text.includes("\n") && !takesLines()) { box!.note(t.oneLine); return false; }
    if (insert) { if (text.includes("\n")) box!.view.paste(text); else box!.view.type(text); }
    else if (text) box!.view.send(text);
    else box!.press("Enter");
    if (once.current) setLine(once.current = false);
    return true;
  };

  // files that are pasted or dropped on the screen, and what the browser's own menu pastes there
  const files = useRef(upload), looked = useRef(runs), ready = useRef(enter);
  files.current = upload;
  // whoever dropped something goes on typing behind it
  ready.current = enter;
  const refuses = useRef(over);
  refuses.current = over;
  looked.current = runs;
  useEffect(() => {
    // the lines one types in stand under the screen, and not in it
    const on = room.current!, whole = on.parentElement!;
    // the line one types in what to find stands there too. Of the lines for the terminal the browser has what is text, and knows nothing to do with a file
    const elsewhere = ({ target }: Event, data: DataTransfer | null): boolean => target === typed.current?.field || target === answer.current
      ? !data?.types.includes("Files") || data.types.includes("text/plain") : !on.contains(target as Node) || (target as Element).closest("form") !== null;
    const inLine = ({ target }: Event): ((text: string) => boolean) | undefined => target === typed.current?.field ? typed.current!.here() : undefined;
    const pasted = (event: ClipboardEvent): void => {
      if (elsewhere(event, event.clipboardData)) return;
      const all = [...event.clipboardData?.files ?? []], text = event.clipboardData?.getData("text/plain");
      if (text ? !looked.current(text) : all.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      if (text) put.current(text, asked.current.turn);
      else void files.current(all, undefined, inLine(event));
    };
    // a press that slips drags what the terminal shows, or a link of the app: neither is meant to be typed
    let slips = false;
    const drags = ({ target }: DragEvent): void => { const from = target instanceof Element ? target : (target as Node).parentElement; slips = on.contains(from) || from?.closest("a, button") != null; }, ends = (): void => { slips = false; };
    // what is dropped stays where it came from
    const over = (event: DragEvent): void => {
      if (elsewhere(event, event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = slips || refuses.current ? "none" : "copy";
    };
    const dropped = (event: DragEvent): void => {
      if (elsewhere(event, event.dataTransfer)) return;
      event.preventDefault();
      const all = [...event.dataTransfer?.files ?? []], text = event.dataTransfer?.getData("text/plain");
      if (slips) return ends();
      if (all.length > 0) return void files.current(all, undefined, inLine(event));
      if (!text) return;
      // several lines that would run at once go to the line one types in, which is drawn first
      flushSync(() => put.current(text, asked.current.turn, true));
      ready.current();
    };
    whole.addEventListener("paste", pasted, true);
    document.addEventListener("dragstart", drags, true);
    document.addEventListener("dragend", ends, true);
    whole.addEventListener("dragover", over);
    whole.addEventListener("drop", dropped);
    return () => { document.removeEventListener("dragstart", drags, true); document.removeEventListener("dragend", ends, true); whole.removeEventListener("paste", pasted, true); whole.removeEventListener("dragover", over); whole.removeEventListener("drop", dropped); };
  }, []);

  return <>
    {box && shown.marks?.at && createPortal(<Marks box={box} marks={shown.marks} room={room} into={types ? { answer: t.password, line: t.inputLine, screen: t.terminal }[where] : null} paste={() => void paste()} quote={quote} read={() => setPlain(box.view.plain())} />, room.current!)}
    {box && plain !== null && createPortal(<PlainText text={plain} box={box} close={() => setPlain(null)} />, room.current!.parentElement!)}
    {!types && <p className="border-t border-hair bg-panel px-safe-3 py-2 max-wide:pb-[max(.5rem,env(safe-area-inset-bottom,0px))] text-center text-sm text-dim">{t.onlyWatches}</p>}
    {types && hidden !== null && <div className="relative"><HiddenLine field={answer} question={hidden} send={over || state !== "live" || !caught ? null : (text) => { if (!box.view.asks()) return; box.view.send(text); }} cancel={() => { if (box?.view.asks()) box.press("ctrl-c", NO_MODIFIER_LATCH.held); }} /></div>}
    {types && open && <InputLine line={typed} drafts={drafts} draftKey={draftKey} send={over ? null : send} folded={folds ? { open: unfolded, turn: () => unfold(!unfolded) } : null} />}
    {types && bar && (box ? <KeyBar box={box} shown={shown} pc={pc} does={{
      line: open, answer: hidden === null ? null : () => answer.current!.form!.requestSubmit(), toWrite, paste: () => void paste(), attach: () => picker.current!.click(),
      toLine: () => { box.view.commit(); once.current = false; setLine(!line); follows.current = !line; keepLine(!line); },
      keyboard: () => { const to = field(); if (to) toggleKeyboard(to); },
    }} /> : <NoKeys line={open} />)}
    <input ref={picker} type="file" multiple hidden onChange={({ target }) => { void upload([...target.files ?? []]); target.value = ""; }} />
  </>;
}
