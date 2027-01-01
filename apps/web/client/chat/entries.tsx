import { Brain, Check, ChevronRight, FileDiff, FilePenLine, FileText, Globe, Images, ListChecks, LoaderCircle, MessageCircleQuestion, Search, SquareTerminal, Wrench, X, type LucideIcon } from "lucide-react";
import { createContext, Fragment, memo, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { asksToAllow } from "../../../../packages/wire/plain.ts";
import type { Detail, Entry, Receipt } from "../../../../packages/wire/v1.ts";
import { SIGNS } from "../box/files.ts";
import { broken } from "../broken-words.ts";
import { saidOf, wordsOf } from "../card.tsx";
import { copyTold } from "../copy.ts";
import { Held } from "../held.tsx";
import { later } from "../later.ts";
import { type Attached, isTrouble, type Sent } from "../outbox.ts";
import { Counts } from "../line-counts.tsx";
import { useNow } from "../parts.tsx";
import { use } from "../used.ts";
import { chatSettings as settings } from "./settings.ts";
import { refusedFor, spent, t } from "./words.ts";
import { attachedIn, NAMED, sentAs } from "./attached.ts";
import { PICTURE } from "../image-name.ts";
import { answerOf } from "./card.tsx";
import { didOf, HELPS, isNoted, kindOf, LISTS, ownName, pathsOf, serverOf, workOf } from "./did.ts";
import { FileName } from "./file-name.tsx";
import { BoxAddress } from "./linked.tsx";
import { Labels, Markdown, Own, PictureAddress, Words } from "./markdown.tsx";
import { WorkingMark } from "./billowing.tsx";
import { Folded, NoteRow, Tries } from "./notes.tsx";
import { Answer, keepLast, useOpened } from "./left-open.ts";
import { sharedEnds } from "./paths.ts";
import type { ChatReader } from "./reader.ts";
import { mayCall, type Row, type UnreadRow } from "./rows.ts";
import { upTo } from "./scroll.ts";
import { toolsOf, type TurnRow } from "./turns.ts";

type Work = Extract<Row, { kind: "work" }>;
type Tool = Extract<Entry, { type: "tool" }>;

/** What the agent does now, for the row that says so: since when it works, or that it waits for an answer. */
export type Live = { status: "working" | "blocked" | "cut"; since: number | undefined; /** Why nobody can say how it goes on; or while it works, what it does that is no step of its own. */ says?: string | undefined } | null;

const LINE = "flex min-h-6 w-full items-center gap-2 rounded-md px-1 text-left text-sm text-dim touch:min-h-11";

/** One row of the chat. It is drawn again only when something in it changed, however long the chat is. */
export const RowView = memo((given: RowProps) => <Held of={given.row} instead={(again) => <RowBroke {...given} again={again} />}><RowIn {...given} /></Held>, (a, b) => a.reader === b.reader && a.act === b.act && a.live?.status === b.live?.status && a.live?.since === b.live?.since && a.live?.says === b.live?.says && a.agent === b.agent && a.steps === b.steps && a.onFold === b.onFold && same(a.row, b.row));

/** `agent`: what somebody calls the one that is talked with. `steps`: an open turn already has a heading, while always-visible steps need their own live status. `onFold` opens the turn that a line stands for, or closes it. */
interface RowProps { row: Row | TurnRow; live?: Live; agent?: string | undefined; reader: Reader; act: Acts; steps?: "turn" | "all" | undefined; onFold?: (turn: TurnRow) => void }
/** One that cannot be drawn takes no other with it, and its words are there as they were written. */
function RowBroke({ row, act, again }: RowProps & { again: () => void }) {
  const text = (row.kind === "entry" || row.kind === "queued") && "text" in row.entry ? row.entry.text : row.kind === "sent" && row.sent.what.kind === "message" ? row.sent.what.text : "";
  // of one's own message the same word sends it again
  const own = row.kind === "sent" && row.sent.what.kind === "message";
  return <><p className="text-sm text-dim">{broken.part} {!own && <button type="button" {...use("trouble_again")} className="min-h-11 px-2 font-medium text-accent" onClick={again}>{t.tryAgain}</button>}</p>{text && <p className="text-chat break-words whitespace-pre-wrap">{text}</p>}{own && <Went sent={row.sent} act={act} slow behind={row.behind} held={row.held} silent={row.silent} n={row.waits?.n} />}</>;
}
function RowIn({ row, live = null, agent = "", reader, act, steps, onFold }: RowProps) {
  if (row.kind === "turn") return <TurnLine turn={row} reader={reader} onFold={onFold!} />;
  if (row.kind === "work") return <WorkRow work={row} live={live} reader={reader} mode={steps} />;
  if (row.kind === "foot") return <Foot text={row.text} at={row.at} />;
  if (row.kind === "unread") return <Unread row={row} agent={agent} act={act} />;
  if (row.kind === "queued") return <Mine entry={row.entry} reader={reader} unread />;
  if (row.kind === "sent") return row.sent.what.kind === "answer" ? <AnswerRow sent={row.sent} act={act} /> : <MessageRow {...row} act={act} />;
  const { entry } = row;
  switch (entry.type) {
    case "user": return <Mine entry={entry} reader={reader} />;
    case "text": return <>{entry.text !== "" && <div className="says reply-prose"><Markdown text={entry.text} /></div>}<Pictures of={entry} reader={reader} /></>;
    case "note": return row.tries ? <Tries of={row.tries} /> : <NoteRow note={entry} />;
    // where they do not fit beside it, the files stand below what is said of all of them
    case "files": return <div className={`${LINE} flex-wrap gap-y-0 text-xs`}><FileDiff size={13} className="flex-none" /><b className="flex-none font-semibold text-strong">{t.filesChanged(entry.changed.length)}</b>{entry.changed.length > 1 && <Sum of={entry.lines} />}<Files names={entry.changed} of={entry} open /></div>;
  }
}

/** A message of a person, with its time and a copy of it: the same on its way and once the record has it. One that is `unread` is quieter. */
const Bubble = ({ text, copied = text, files, sent = [], at, look = "", unread = false }: { text: string; /** What a copy of it has. */ copied?: string; files: readonly string[]; /** Paths of files they sent along. */ sent?: readonly string[]; at: number | null; look?: string; unread?: boolean | undefined }): ReactNode => <div className="flex flex-col items-end gap-1 wide:flex-row-reverse wide:gap-2 touch:flex-col">
  <div className={`me m-0 ml-auto w-fit max-w-[92%] min-w-0 rounded-xl rounded-br-sm border border-bubble-line text-chat/[1.65] wide:max-w-[80%] ${unread ? "px-3.5 py-1.5" : "bg-bubble px-4 py-3 text-strong"} ${look}`}><Said text={text} /><Files names={files} /><Files names={sent} called={sentAs} open /></div><Foot text={copied} at={at} own />
</div>;

type Reader = Pick<ChatReader, "detail" | "picture">;

/** What somebody said. The pictures they sent along stand over it as they did on their way, the other files under it. */
function Mine({ entry, reader, unread = false }: { entry: Extract<Entry, { type: "user" }>; reader: Reader; unread?: boolean }) {
  const address = useContext(PictureAddress), { words, own, files, numbers } = attachedIn(entry.text, (path) => address(path) !== null), pictures = files.filter((file) => address(file)), others = files.filter((file) => !address(file)), shots = useShots(pictures.length > 0), [opens, labels] = useLabels(pictures.map((path) => numbers.get(path)));
  return <Labels.Provider value={labels}>
    <Pictures of={entry} reader={reader} look="justify-end" />
    {pictures.length > 0 && <div className={`${SHOTS} justify-end`}>{shots ? <shots.Shots urls={pictures.map((file) => address(file)!)} names={pictures.map(sentAs)} paths={pictures} numbers={pictures.map((path) => numbers.get(path))} opens={opens} /> : pictures.length > 1 && pictures.map((file) => <i key={file} className="size-36" />)}</div>}
    {((words !== "" && !(entry.pictures && NAMED.test(words))) || others.length + entry.files.length > 0 || !(entry.pictures || pictures.length > 0)) && <Bubble text={words} copied={own} files={entry.files} sent={others} at={entry.at} unread={unread} />}
  </Labels.Provider>;
}
/** What shows a picture by its number, once that is drawn, and what the labels in the words ask for it. */
function useLabels(numbers: readonly (number | undefined)[]) {
  const opens = useRef<(n: number) => void>(() => {}), all = numbers.join();
  return [opens, useCallback((n: number) => all.split(",").includes(String(n)) ? () => opens.current(n) : null, [all])] as const;
}

/** The home of the Collie that is talked with, whose steps stand as cards; null of every other agent. */
export const CollieHome = createContext<string | null>(null);
const useCards = later(() => import("./collie-cards.tsx"));
const useFoot = later(() => import("./foot.tsx")), useShots = later(() => import("./shots.tsx")), useStep = later(() => import("./step.tsx"));
const SHOTS = "mb-2 flex min-h-36 flex-wrap gap-2", NO_FILES: readonly Attached[] = [];
/** The pictures in what somebody said or a tool answered, and those that the agent drew. Their room is there before them. */
function Pictures({ of, reader, look = "", most = Infinity }: { of: Tool | Extract<Entry, { type: "user" | "text" }> | readonly Tool[]; reader: Reader; look?: string; /** Only so many, the last ones, and how many more there are. */ most?: number }) {
  const all = [of].flat().flatMap(({ id, pictures = 0 }) => Array.from({ length: pictures }, (_, n) => reader.picture(id, n)));
  const urls = all.slice(-most), part = useShots(urls.length > 0), late = useShots.useFailed();
  return urls.length > 0 && <div className={`${SHOTS} ${look}`} aria-busy={!part && !late}>{all.length > urls.length && <span className="self-end text-xs text-dim">+{all.length - urls.length}</span>}{part && <part.Shots urls={urls} />}</div>;
}
/** When it was said, and copies of it. With a mouse its room is there before it. */
function Foot(what: { text: string; at: number | null; own?: boolean }) {
  const part = useFoot();
  return <div className={`foot flex flex-none items-center text-xs text-dim ${what.own ? "min-h-5 gap-1" : "mt-2 min-h-6 gap-2 touch:gap-0"}`}>{part && <part.Foot {...what} />}</div>;
}

/** Where the PC tells the commands and skills of the pane's agent, which stand out in what somebody said; null where nobody asks. */
export const NamesAt = createContext<string | null>(null);
const useCalled = later(() => import("./called.ts"));

/** So long a message of one's own is shown by its beginning. */
const LONG_LINES = 12, LONG_SIGNS = 900;
/** A person's words, read as an agent's are. */
function Said({ text }: { text: string }) {
  const long = useMemo(() => {
    const plain = text.replace(/!?\[([^[\]\n]*)\]\([^\s()]*\)/g, "$1").trim();
    return plain.length > LONG_SIGNS || plain.split("\n").length > LONG_LINES;
  }, [text]);
  const [open, setOpen] = useOpened("said"), [cut, setCut] = useState(false), words = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = words.current;
    if (!long || open || !box) return;
    const measure = (): void => setCut(box.scrollHeight > box.clientHeight + 1), sizes = new ResizeObserver(measure);
    measure();
    sizes.observe(box);
    return () => sizes.disconnect();
  }, [long, open, text]);
  const names = useContext(NamesAt), calls = names !== null && mayCall(text), called = useCalled(calls);
  useLayoutEffect(() => calls ? called?.mark(words.current!, names) : undefined, [called, calls, names, text]);
  const fold = (): void => { setOpen(!open); if (open) upTo(words.current!); };
  return <>
    <div ref={words} className={`says ${long && !open ? `-ml-4 max-h-[calc(12*1.65*var(--chat-size))] overflow-hidden pl-4 ${cut ? "[-webkit-mask-image:linear-gradient(#000_calc(100%-1.65*var(--chat-size)),transparent)] [mask-image:linear-gradient(#000_calc(100%-1.65*var(--chat-size)),transparent)]" : ""}` : ""}`}><Own.Provider value><Markdown text={text} /></Own.Provider></div>
    {(open || (long && cut)) && <button type="button" {...use("chat_unfold_message")} className="-mr-1 mt-1 ml-auto block min-h-5 rounded-sm px-1 text-xs text-dim hover:bg-hover hover:text-strong touch:min-h-11" aria-expanded={open} onClick={fold}>{open ? t.showLess : t.wholeMessage}</button>}
  </>;
}

/** Rows are made anew at each reading, from entries that stay the same objects. */
function same(a: Row | TurnRow, b: Row | TurnRow): boolean {
  if (a.kind === "turn" && b.kind === "turn") return a.open === b.open && a.took === b.took && a.way.length === b.way.length && a.way.every((row, i) => same(row, b.way[i]!));
  if (a.kind === "entry" && b.kind === "entry") return a.entry === b.entry && a.tries?.length === b.tries?.length;
  if (a.kind === "queued" && b.kind === "queued") return a.entry.text === b.entry.text;
  if (a.kind === "unread" && b.kind === "unread") return a.n === b.n && a.since === b.since && a.now === b.now;
  if (a.kind === "sent" && b.kind === "sent") return a.sent === b.sent && a.unread === b.unread && a.behind === b.behind && a.held === b.held && a.silent === b.silent && a.waits?.n === b.waits?.n && a.waits?.since === b.waits?.since;
  if (a.kind === "foot" && b.kind === "foot") return a.text === b.text && a.at === b.at;
  return a.kind === "work" && b.kind === "work" && a.took === b.took && a.turn === b.turn && a.entries.length === b.entries.length && a.entries.every((entry, i) => entry === b.entries[i]);
}

/** So many files stand on their line; a press shows the others. */
const FEW = 3;
/** The lines of several files together; nothing where one of them is not known, as less than all of them would be wrong. */
function Sum({ of = [] }: { of: Extract<Entry, { type: "files" }>["lines"] }) {
  const all = of.filter((lines) => lines !== null), sum = (which: "added" | "removed"): number => all.reduce((n, lines) => n + lines[which], 0);
  return all.length > 0 && all.length === of.length && <Counts added={sum("added")} removed={sum("removed")} />;
}
/** Files by their names, or their whole paths; with `open` a press on one shows it, and `called` tells another name of it. What each is, new or gone, stands before it, and behind it how many lines came and went. */
function Files({ names, of = {}, open = false, called }: { names: readonly string[]; of?: Partial<Pick<Extract<Entry, { type: "files" }>, "added" | "deleted" | "lines">>; open?: boolean; called?: (path: string) => string }) {
  const [all, setAll] = useOpened("files"), more = open && !called && !all ? names.length - FEW : 0;
  const address = useContext(BoxAddress), shared = useMemo(() => sharedEnds(names, true), [names]), look = "max-w-64 truncate text-xs/4.5 touch:py-3";
  return names.length === 0 ? null : <span className="flex min-w-0 flex-wrap gap-x-3 gap-y-1 touch:gap-y-0">{(more > 0 ? names.slice(0, FEW) : names).map((name, i) => {
    const what = of.added?.includes(name) ? "added" : of.deleted?.includes(name) ? "deleted" : null, lines = of.lines?.[i], file = open && what !== "deleted" ? address(name, true) : null, [letter, tint] = what && SIGNS[what] || [], said = <span className="file"><FileName path={name} shared={shared} sure words={called?.(name)} /></span>;
    return <span key={i} className="flex min-w-0 items-center gap-1">{letter && <b className={`text-xs font-semibold ${tint}`} title={t.what[what!]}>{letter}</b>}
      {file !== null ? <a {...use("chat_open_file")} className={`text-file hover:underline ${look}`} href={file} title={name} aria-label={called?.(name) ?? name}>{said}</a> : <span className={look} title={open ? name : undefined}>{said}</span>}{lines && <Counts {...lines} />}</span>;
  })}{more > 0 && <button type="button" {...use("chat_more_files")} className={`rounded-sm px-1 text-dim hover:bg-hover hover:text-strong ${look}`} aria-label={`${t.showMore} +${more}`} aria-expanded={false} onClick={() => setAll(true)}>+{more}</button>}</span>;
}

const SIGN = { edit: FilePenLine, read: FileText, search: Search, web: Globe, command: SquareTerminal, plan: ListChecks, ask: MessageCircleQuestion, other: Wrench };
/** A tool in the words of a person: what it did or, while the agent is at it, does, where that is plain from its name. One that waits for a yes did nothing yet, and is called what it is. */
function told(tool: Tool, working: boolean): { icon: LucideIcon; tint: string; words: string } {
  const { name, summary, ok } = tool, kind = workOf(tool), own = ownName(name), server = serverOf(name), called = server ? `${server}: ${own}` : name, said = ok !== null ? t.did : working ? t.does : t.waits;
  // of what nobody says what it was given, a word alone would tell nothing
  const what = HELPS.test(name) ? "helper" : kind === "other" || LISTS.test(own) || (summary === name && kind !== "plan" && kind !== "ask" && said !== t.waits) ? null : /^exit_?plan/i.test(name) && said === t.waits ? "plan" : kind === "edit" && /write|create/i.test(own) ? "write" : kind === "web" ? /search/i.test(own) ? "search" : "read" : kind;
  return { icon: SIGN[kind], tint: kind === "edit" || kind === "command" ? "text-accent" : "", words: (what && said[what as keyof typeof said]) ?? called };
}

/** The card below asks what this row waits for. */
export const Carded = createContext(false);

/** What a tool did and what it was given: a file or a folder by its name, where `shared` has the ends of those beside it. */
function Given({ words, tool, shared = "" }: { words: string; tool: Tool; shared?: string }) {
  const paths = pathsOf(tool), { name, summary } = tool, kind = kindOf(name), carded = useContext(Carded);
  if (carded && kind === "ask" && tool.ok === null) return <span className="min-w-0 flex-1 truncate">{words}</span>;
  // the folder that it looks through: where there is no room for all of it, the first ones go
  if (paths.length === 0 && kind === "search" && /^[^\s:]*[\\/][^\s:]*$/.test(summary)) return <span className="flex min-w-0 flex-1 items-baseline gap-1"><span className="max-w-full flex-none truncate">{words}</span> <span className="truncate font-mono text-xs [direction:rtl]"><bdi dir="ltr">{summary}</bdi></span></span>;
  // words are read as words, and only what a program was given is code
  const isWords = tool.says || kind === "ask" || (kind === "web" && !/^https?:/i.test(summary));
  return <span className="min-w-0 flex-1 truncate">{words}{paths.length > 0 ? paths.map((path, i) => <Fragment key={path}>{i > 0 ? ", " : " "}<span className="file text-xs" title={path}><FileName path={path} shared={shared} sure folder={LISTS.test(ownName(name))} /></span></Fragment>)
    : summary !== name && kind !== "plan" && <> <span className={isWords ? "" : "font-mono text-xs"}>{summary}</span></>}</span>;
}

/** How long the agent has been at it, by the second. */
export const Elapsed = ({ since }: { since: number }) => <span className="flex-none tabular-nums">· {spent(useNow(1000) - since)}</span>;

/** In the place of its sign while a tool runs, which may be for minutes: a turn in eight steps. */
const Turning = () => <i className="work-turning flex-none animate-[spin_1.6s_steps(8)_infinite] text-working" aria-hidden><LoaderCircle size={13} /></i>;

/** The one line that says that the agent works, and at what: at its `tool`, or at what it `says`. */
export function Working({ since, says, tool, counts }: { since: number | undefined; says: string | undefined; tool?: Tool | undefined; counts?: string }) {
  const step = tool && !says && told(tool, true);
  return <>
    <WorkingMark /><b className="working-label shines flex-none font-medium text-text">{says ?? t.workingNow}</b>
    {step && <span className="flex min-w-0 items-center gap-1.5 text-xs text-text">· {tool.ok === null ? <Turning /> : <step.icon size={13} className={`flex-none ${step.tint}`} />}<Given words={step.words} tool={tool} /></span>}
    {since !== undefined && <Elapsed since={since} />}
    {counts && <span className="truncate max-wide:hidden">· {counts}</span>}
  </>;
}

/** What some steps did, each part in words. */
function counted(tools: readonly Tool[]): string[] {
  const { edited, read, searched, looked, ran, asked, planned, helped, others } = didOf(tools), known = [
    (edited > 0 || read > 0) && t.files(edited, read), searched > 0 && t.searches(searched), looked > 0 && t.lookups(looked), ran > 0 && t.commands(ran), asked && t.did.ask, planned && t.did.plan, helped > 0 && t.helpers(helped),
  ].filter((part) => part !== false);
  return [...known, ...others.length > 2 ? [t.tools(others.reduce((all, [, n]) => all + n, 0), known.length > 0)] : others.map(([name, n]) => n > 1 ? t.times(name, n) : name)];
}

/** Where the browser's own search opens what it finds, words that are folded away can stand in the page for it. */
const FINDS = "onbeforematch" in document.body;
/** Only that search shows it. React knows only that something is hidden. */
const shut = (words: HTMLElement | null): void => words?.setAttribute("hidden", "until-found");
/** So many of what an agent looked at stand under a line that is closed, the last ones: all of them are at their steps. */
const LOOKED = 6;

/** What an agent did and said on its way to its last words, as one line. */
/** The same steps as cards, once somebody has them here: what was done, and what was noted by itself. Null where they stand as a line. */
function useCarded(tools: readonly Tool[], isAway: boolean, more: readonly string[], open: boolean, onOpen: () => void, reader: Reader): { done: ReactNode; notes: ReactNode } | null {
  const home = useContext(CollieHome), cards = useCards(home !== null);
  // what still goes on is looked at as it does
  if (home === null || cards === null || !isAway || tools.some(({ ok }) => ok === null)) return null;
  const notes = tools.filter((tool) => isNoted(tool, home)), rest = tools.filter((tool) => !notes.includes(tool)), what = [...rest.length > 0 ? counted(rest) : [], ...more];
  return {
    done: (what.length > 0 || notes.length === 0 || open) && <cards.Done what={what.length > 0 ? what : [t.worked]} purposes={rest.filter(({ says }) => says).map(({ summary }) => summary)} lone={rest.length === 1 ? rest[0]!.summary : null} open={open} onOpen={onOpen} />,
    notes: notes.map((tool) => <cards.Noted key={tool.id} tool={tool} reader={reader} />),
  };
}
function TurnLine({ turn: { id, way, took, open }, turn, reader, onFold }: { turn: TurnRow; reader: Reader; onFold: (turn: TurnRow) => void }) {
  const home = useContext(CollieHome);
  const tools = toolsOf(way), notes = way.flatMap((row) => row.kind === "entry" && row.entry.type === "note" ? row.tries ?? [row.entry] : []), many = (of: "session" | "task"): number => notes.filter((note) => note.of === of).length;
  const failed = tools.filter(({ ok }) => ok === false).length + notes.filter((note) => note.failed || note.ended === "failed").length, got = many("session"), ended = many("task");
  const what = [took !== null && took >= 500 ? t.workedFor(spent(took)) : t.worked, ...counted(tools), ...got > 0 ? [t.messagesGot(got)] : [], ...ended > 0 ? [t.tasksEnded(ended)] : [], ...failed > 0 ? [t.failedOnes(failed)] : []];
  const said = way.some((row) => row.kind !== "work" || row.entries.some(({ type }) => type === "thinking")), only = tools.every((tool) => isNoted(tool, home ?? ""));
  // what it said and thought on the way is opened by that card, also where it did nothing but note
  const carded = useCarded(tools, true, failed > 0 ? [t.failedOnes(failed)] : said && only ? [t.worked] : [], open, () => onFold(turn), reader);
  return (
    <div className="work" data-turn={id}>
      {/* what is opened stands in rows of its own right below, the notes behind their steps */}
      {carded ? <>{carded.done}{!open && carded.notes}</> : <button type="button" {...use("chat_unfold_work")} className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => onFold(turn)}>
        <ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} />
        {/* where it takes two lines, no number is parted from its word */}
        <span className="min-w-0">{what.map((one, i) => <Fragment key={i}>{i > 0 && " "}<span className="inline-block">{one}{i < what.length - 1 && " ·"}</span></Fragment>)}</span>
      </button>}
      {!open && FINDS && way.map((row) => row.kind === "entry" && "text" in row.entry && <p key={row.id} ref={shut} data-said={row.id}>{(row.tries ?? [row.entry]).map(({ text }) => text).join("\n")}</p>)}
      {!open && <Pictures of={tools} reader={reader} look="mt-1" most={LOOKED} />}
    </div>
  );
}

function WorkRow({ work, live, reader, mode }: { work: Work; live: Live; reader: Reader; mode: RowProps["steps"] }) {
  const [open, setOpen] = useOpened("work");
  const tools = work.entries.filter((entry): entry is Tool => entry.type === "tool"), failed = tools.filter(({ ok }) => ok === false).length;
  // of a single step one sees at once what it is, and by one press what it was given and answered
  const lone = tools.length === 1 ? tools[0] : undefined, step = lone && told(lone, false), isBare = lone !== undefined && work.entries.length === 1;
  const shared = useMemo(() => open || mode ? sharedEnds(tools.flatMap(pathsOf), true) : "", [open, mode, work.entries]), what = tools.length > 0 ? counted(tools) : [t.thought];
  const took = live ? "" : [work.took !== null && work.took >= 500 && spent(work.took), work.turn !== undefined && t.inAll(spent(work.turn), work.took === null)].filter(Boolean).join(" ");
  const state = live && (live.says ?? t.needsYou), ends = [failed > 0 && (lone ? t.failedTool : t.failedOnes(failed)), took].filter(Boolean), apart = (live?.status === "working" || step) && ends.length > 0 && <span className="flex-none">{ends.map((end) => `· ${end}`).join(" ")}</span>;
  const line = live?.status === "working" ? <Working since={live.since} says={live.says} tool={tools.findLast(({ ok }) => ok === null) ?? tools.at(-1)} counts={tools.length > 1 ? what.join(" · ") : ""} />
    : <>{live && !live.says && <i className="size-1.75 flex-none rounded-full bg-blocked" />}
      {step ? <span className="flex min-w-0 items-center gap-1.5">{state && <span className="flex-none">{state} ·</span>}<step.icon size={13} className="flex-none" /><Given words={step.words} tool={lone!} /></span>
        : <span className="min-w-0">{[state, ...what, ...ends].filter(Boolean).join(" · ")}</span>}</>;
  const steps = (look: string, isNamed: boolean): ReactNode => <ul className={look}>{work.entries.map((entry) => <li key={entry.id}>{entry.type === "tool" ? <ToolRow tool={entry} isNamed={isNamed} shared={shared} working={live?.status === "working"} reader={reader} /> : <Thought id={entry.id} text={entry.text} />}</li>)}</ul>;
  // beside a note alone stands what it thought before, and that is opened by a card of steps
  const home = useContext(CollieHome), isThought = tools.length < work.entries.length && tools.every((tool) => isNoted(tool, home ?? ""));
  const carded = useCarded(tools, !live && tools.length > 0, failed > 0 ? [t.failedOnes(failed)] : isThought ? [t.thought] : [], open, () => setOpen(!open), reader);
  return mode ? <div className="work">{mode === "all" && live && <div className={LINE}>{line}</div>}{steps("", false)}{carded?.notes}</div> : (
    <div className="work">
      {carded ? carded.done : (isBare && !lone.detail ? <div className={LINE}>{line}{apart}</div>
        : <button type="button" {...use("chat_unfold_work")} className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} />{line}{apart}</button>)}
      {open && steps(isBare ? "" : "mt-1 ml-2.5 border-l border-line pl-3", lone !== undefined)}
      {carded?.notes}
      {/* what an agent looked at is often the answer itself: it is seen without a press, and at its own step where the line is open */}
      {!open && <Pictures of={tools} reader={reader} look="mt-1" most={LOOKED} />}
    </div>
  );
}

const Thought = ({ id, text }: { id: string; text: string }) => <Folded look="" words={text} name={id} open={settings.thoughtsOpen} line={<summary {...use("chat_unfold_thought")} className={`${LINE} cursor-pointer list-none hover:bg-row-hover`}><Brain size={13} className="flex-none" /><span className="flex-1">{t.thinking}</span><ChevronRight size={13} className="flex-none opacity-50 group-open:rotate-90" /></summary>}>
  <div className="says py-1 text-dim [--chat-size:calc(.8125rem*var(--chat))]"><Markdown text={text} /></div>
</Folded>;

/** What the last steps that were open were given and answered: whoever comes back to one reads on at once. */
const known = new Map<string, Detail>(), KNOWN = 20;
/** So long after what it had said by then a step that goes on is asked for more. */
const MORE_MS = 1_000;

/** A step, and what it was given and answered where that is open. `isNamed`: the line above says what it is, and what somebody opened there stays open when it gets one of its own. */
function ToolRow({ tool, isNamed, shared, working, reader }: { tool: Tool; isNamed: boolean; shared: string; working: boolean; reader: Reader }) {
  const answer = useContext(Answer), own = answer && `${answer}|${tool.id}`, [first] = useState(isNamed && tool.detail), [open, setOpen] = useOpened(tool.id, first);
  const [more, setMore] = useState<Detail | string | null>(() => (open ? known.get(own) : undefined) ?? null), part = useStep(more !== null && typeof more !== "string"), late = useStep.useFailed();
  /** `asked`: since it was opened, or somebody came back to it, its answer has not come. What it had before is shown until then. */
  const [asked, setAsked] = useState(open);
  // a call that goes on has more to tell once it has ended
  useEffect(() => {
    if (!open) return;
    let over = false, again: ReturnType<typeof setTimeout> | undefined, goesOn = false, waits = MORE_MS;
    const show = (more: Detail | string): void => { if (!over) { setMore(more); setAsked(false); } };
    const look = (): void => void reader.detail(tool.id).then((all) => {
      const tells = all.answer?.trim() || Object.keys(all.given).length > 0;
      // one that comes late says less than the one that was asked for after it
      if (tells && own && !over) keepLast(known, own, all, KNOWN);
      show(tells || all.goesOn ? all : t.nothingMore);
      [goesOn, waits] = [all.goesOn === true, MORE_MS];
      if (goesOn && !over) again = setTimeout(look, waits);
    }, () => {
      if (!goesOn) return show(t.chatFailed);
      // what it had said so far stays, and it is asked again
      if (!over) again = setTimeout(look, waits = Math.min(waits * 2, 15_000));
    });
    look();
    return () => { over = true; clearTimeout(again); };
  }, [open, own, reader, tool.id, tool.summary, tool.ok]);
  const { icon: Icon, tint, words } = told(tool, working);
  const line = <>{working && tool.ok === null ? <Turning /> : <Icon size={13} className={`flex-none ${tint}`} />}<Given words={words} tool={tool} shared={shared} />{tool.ok === false && <b className="flex-none text-xs font-medium text-blocked">{t.failedTool}</b>}{tool.pictures && <Images size={13} className="flex-none" />}</>;
  return <>
    {!isNamed && (tool.detail ? <button type="button" {...use("chat_unfold_step")} className={`${LINE} hover:bg-row-hover`} aria-expanded={open} onClick={() => { setOpen(!open); setAsked(!open); }}>{line}<ChevronRight size={13} className={`flex-none opacity-50 ${open ? "rotate-90" : ""}`} /></button> : <div className={LINE}>{line}</div>)}
    {open && <div aria-busy={asked || (typeof more !== "string" && !part && !late)}>
      {part && more !== null && typeof more !== "string" ? <Answer.Provider value={own}><part.Step detail={more} ok={tool.ok} summary={tool.summary} command={kindOf(tool.name) === "command"} /></Answer.Provider> : <p className="px-3 pb-2 text-xs text-dim">{typeof more === "string" ? more : "…"}</p>}
    </div>}
    <Pictures of={tool} reader={reader} />
  </>;
}

/** What can be done with something sent from here. */
/** `again`: null where this device may only watch. */
export interface Acts { forget(sent: Sent): void; /** The record has it as this entry, or never had it. */ recorded(sent: Sent, entry?: string): void; /** It is over as far as the terminal tells. */ showed(sent: Sent): void; again: ((sent: Sent) => void) | null; edit(sent: Sent): void; /** Has the agent read now what waits, and is over once the chat shows what came of it; null where this device may only watch. */ now: (() => Promise<Receipt | null>) | null; /** The way there. */ terminal: ReactNode }

/** Where it was only asked whether it may, or whether to go on, the last that was said about it tells more. */
function AnswerRow({ sent, act }: { sent: Sent; act: Acts }) {
  if (sent.what.kind !== "answer") return null;
  const { about, command, plan, sends, text, prose, screen } = sent.what.question;
  // the last line of what is to be written into a file says nothing: its name stands before that, or in the question
  const said = about?.trim().split("\n") ?? [], tells = /^(?:[~/]|[A-Z]:\\)/.test(said[0] ?? "") ? said[0] : said.some((line) => /^ *\d+ /.test(line)) ? null : said.at(-1);
  // a yes to something that is over allows nothing any more, and must not be taken for one to something else
  const bad = isTrouble(sent), Sign = bad ? X : Check, answer = answerOf(sent.what), isSkipped = sent.what.options.length === 0 && !sent.what.text, late = bad && !isSkipped && !screen && (prose || sent.what.text), asks = sends ? "" : prose ? text.split("\n")[0]! : plan ? about!.trim().split("\n")[0]!.replace(/^#+ /, "") : command ?? (tells && (text.includes("?") || asksToAllow(sent.what.question)) ? tells : wordsOf(sent.what.question));
  return (
    <div className="answered px-1 text-sm text-dim">
      <p className="flex min-h-8.5 items-center gap-2"><Sign size={13} className={`flex-none ${bad ? "text-blocked" : "text-done"}`} /><span className="line-clamp-2">{answer || (isSkipped && t.skipped)}{(answer || isSkipped) && asks && " · "}{prose || plan ? <Words text={asks} /> : asks}</span></p>
      {sent.state !== "delivered" && <p className={bad ? "text-blocked" : ""} role="status">{saidOf(sent)}{late && act.again && sent.state !== "unclear" && !(sent.state === "expired" && sent.unsure) && <button type="button" {...use("chat_answer_as_message")} className={DO} onClick={() => act.again!(sent)}>{t.asMessage}</button>}{late && <button type="button" {...use("chat_copy_message")} className={DO} onClick={() => void copyTold(answer, "text")}>{t.copy}</button>}{bad && <button type="button" className={DO} onClick={() => act.forget(sent)}>{t.dismiss}</button>}</p>}
    </div>
  );
}

const DO = "min-h-8.5 px-2 font-medium text-accent touch:min-h-11";

/** So long nothing is said of a message on its way: by then most have gone, and an agent at work has read them. */
const WHILE_MS = 2_000;
/** Whether it is a while since then. Once it is, it stays so: what is told by it does not go for a moment because the first of several was read. */
function useWhile(since: number): boolean {
  const [over, setOver] = useState(() => Date.now() - since >= WHILE_MS);
  useEffect(() => { const timer = setTimeout(() => setOver(true), since + WHILE_MS - Date.now()); return () => clearTimeout(timer); }, [since]);
  return over;
}
interface News { sent: Sent; /** It takes a while. */ slow: boolean; behind: true | undefined; held: true | undefined; /** Only the terminal has its answer. */ silent: boolean | undefined; /** So many wait for the agent, of which it is the last. */ n: number | undefined }
/** What is to be told of a message, but for one that simply goes or went. */
function newsOf({ sent, slow, behind, held, silent, n }: News): string | null {
  if (silent) return t.answersThere;
  if (held) return slow ? t.waitsForOne : null;
  if (sent.state === "refused") return refusedFor(sent);
  if (sent.opened) return t.opensThere;
  if (sent.state !== "sending" && sent.state !== "delivered") return saidOf(sent);
  if (sent.state === "sending") return !slow ? null : behind ? t.waitsForOne : t.sending;
  return n ? t.waitsTurn(n) : null;
}
/** What became of it, and what can still be done with it. It is there before there is anything to say, or nobody hears it. */
function Went({ act, ...news }: News & { act: Acts }) {
  const { sent, slow, held, silent } = news, missing = sent.state === "missing", expired = sent.state === "expired", sending = slow && sent.state === "sending", far = sending ? sent.far : undefined, said = newsOf(news);
  // once it is their turn words alone may be with the PC, and those with files are not before all of these are
  const stays = sending && !sent.went && (!sent.turn || (sent.what.kind === "message" && sent.what.files.length > 0));
  return <p className={`text-right text-xs not-empty:mt-1 ${isTrouble(sent) ? "text-blocked" : "text-dim"} ${!stays && !silent && !sent.opened && (sent.state === "sending" || sent.state === "delivered") ? "passing" : ""}`} role="status">{said}{far !== undefined && <span aria-hidden="true"> {far} %</span>}{sent.draft?.trim() && <q className="block max-h-24 overflow-y-auto break-words text-text">{sent.draft}</q>}
    {(sent.state === "refused" || (expired && !sent.unsure)) && act.again && <>{sent.waits !== "before" && <button type="button" {...use("chat_send_again")} className={DO} onClick={() => act.again!(sent)}>{sent.draft === undefined ? (expired ? t.send : t.tryAgain) : t.clearAndSend}</button>}<button type="button" {...use("chat_edit_unsent")} className={DO} onClick={() => act.edit(sent)}>{t.edit}</button></>}
    {(missing || (expired && sent.unsure)) && act.again && <button type="button" {...use("chat_edit_unsent")} className={DO} onClick={() => act.edit(sent)}>{t.edit}</button>}
    {(sent.opened || silent || missing || (expired && sent.unsure) || (sent.state === "refused" && (sent.why === "draft" || sent.why === "no_input"))) && <span className="[&>a]:inline-flex [&>a]:min-h-8.5 [&>a]:items-center [&>a]:px-2 [&>a]:font-medium touch:[&>a]:min-h-11">{act.terminal}</span>}
    {/* its PC says it, whatever this device does */}
    {!held && (sent.state === "waiting" || stays) && <button type="button" {...use("chat_edit_unsent")} className={DO} onClick={() => act.edit(sent)}>{t.cancel}</button>}
    {(missing || sent.state === "unclear" || (expired && (sent.unsure || sent.waits || !act.again)) || (sent.state === "refused" && !act.again)) && <button type="button" className={DO} onClick={() => act.forget(sent)}>{sent.waits ? t.discard : t.dismiss}</button>}
  </p>;
}
const useReadNow = later(() => import("./read-now.tsx"));
/** Of what waits by the agent's record: that it was not read yet, and how it can be. Its line is as high without the button, which comes and goes with each command. */
function Unread({ row: { n, since, now }, agent, act }: { row: UnreadRow; agent: string; act: Acts }) {
  const late = useWhile(since), part = useReadNow(act.now !== null);
  return <div className={late ? "flex min-h-8.5 flex-wrap items-center justify-end text-xs text-dim touch:min-h-11" : ""}><p role="status">{late && t.notRead(agent, n)}</p>{late && act.now && part && <part.ReadNow can={now} act={act.now} terminal={act.terminal} />}</div>;
}
function MessageRow({ sent, waits, unread, behind, held, silent, act }: Omit<Extract<Row, { kind: "sent" }>, "kind" | "id"> & { act: Acts }) {
  const late = useWhile(waits?.since ?? sent.made), slow = useWhile(sent.made), isSilent = useWhile(sent.settled ?? sent.made) && silent, look = sent.state === "waiting" || sent.waits || (slow && sent.state === "sending") ? "opacity-65" : "";
  const files = sent.what.kind === "message" ? sent.what.files : NO_FILES, others = files.filter(({ name }) => !PICTURE.test(name)), pictures = useMemo(() => files.filter(({ name }) => PICTURE.test(name)), [files]), shots = useShots(pictures.length > 0), [opens, labels] = useLabels(pictures.map(({ n }) => n));
  if (sent.what.kind !== "message") return null;
  const words = pictures.length > 0 && NAMED.test(sent.what.text) ? "" : sent.what.text;
  return (
    <Labels.Provider value={labels}><div className="mine">
      {pictures.length > 0 && <div className={`${SHOTS} justify-end ${look}`}>{shots && <shots.Leaving files={pictures} opens={opens} />}</div>}
      {(words !== "" || others.length > 0) && <Bubble text={words} copied={sent.what.text} files={others.map(({ name }) => name)} at={sent.made} look={look} unread={unread && slow} />}
      {!unread && <Went sent={sent} act={act} slow={slow} behind={behind} held={held} silent={isSilent} n={late ? waits?.n : 0} />}
    </div></Labels.Provider>
  );
}
