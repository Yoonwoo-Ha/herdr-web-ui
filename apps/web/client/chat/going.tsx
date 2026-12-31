/** What an agent works through beside its answer, at the message box: the plan it keeps, what it started in the background, the pages it put on the web, and what was asked beside the conversation. The looks are the old client's. */
import { Popover } from "@base-ui/react/popover";
import { AppWindow, ChevronDown, ChevronRight, Circle, CircleAlert, CircleCheck, CircleDashed, CircleDot, CircleSlash, CircleX, Clock, ExternalLink, Forward, Layers, ListChecks, type LucideIcon, MessagesSquare, Target, X } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { type Handed, type Page, type Pane, type Side, type Sides, type Step, type Task, Work } from "../../../../packages/wire/v1.ts";
import { handy, useBack } from "../back.ts";
import { bytes } from "../load.tsx";
import { within } from "../outbox.ts";
import { shortOf, StatusSign, useNarrow, useNow } from "../parts.tsx";
import { short } from "../ring.tsx";
import { use, useWhose } from "../used.ts";
import { chatSettings as settings } from "./settings.ts";
import { Sheet } from "../sheet.tsx";
import { fetch, HOME } from "../way.ts";
import { since } from "../times.ts";
import { Markdown } from "./markdown.tsx";
import { more } from "./more-words.ts";
import { goesOn, Stands, useShown } from "./task.tsx";
import { spent, t } from "./words.ts";

/** So long at least between two looks, as an agent at work writes all the time; and until the next one where no answer came. */
const PAUSE_MS = 2_000, AGAIN_MS = 10_000, PATIENCE_MS = 20_000;

/** What goes on there, read again when the record has grown or the agent does something else, as long as `asks`; null where nobody knows, as from an Ovis of before. With `steps` also what its helpers do now, of which nothing says that it is another. Nor does anything say that a task was handed to another pane, or how it stands with that, nor that something was asked beside the conversation: who wants to know has it asked now and then. The second one has it read now. `reads`: somebody has the list of the latter open. */
function useWork(at: string, { agent, chat, status, background }: Pane, asks: boolean, steps: boolean, reads: boolean): [Work | null, () => void] {
  const [work, setWork] = useState<Work | null>(null), look = useRef(() => {}), { handed } = settings, sides = settings.sides && agent?.id === "omp";
  useEffect(() => () => setWork(null), [at]);
  useEffect(() => {
    if (!asks) return;
    const over = new AbortController();
    let busy = false, wanted = false, timer: ReturnType<typeof setTimeout> | undefined;
    const read = async (): Promise<void> => {
      clearTimeout(timer);
      busy = true;
      wanted = false;
      // a PC that cannot be reached answers too, by whoever stands before it
      const told = await fetch(`${at}/work?${[...steps ? ["steps"] : [], ...settings.artifacts ? ["pages"] : [], ...handed ? ["handed"] : [], ...sides ? ["sides"] : []].join("&")}`, { signal: within(PATIENCE_MS, over.signal) }).then(async (answer) => answer.ok ? Work.safeParse(await answer.json()).data ?? null : answer.status === 404 ? null : undefined).catch(() => undefined);
      if (over.signal.aborted) return;
      if (told !== undefined) setWork(told);
      // one that does not know what is asked will not learn it on the way
      if (told === null) return;
      if (!told || (steps && told.tasks.some((task) => task.talks && goesOn(task)))) wanted = true;
      const some = told?.handed?.some(isOpen);
      timer = setTimeout(() => { busy = false; if (wanted) void read(); else if (handed || sides) timer = setTimeout(() => void read(), (steps && some) || (sides && reads) ? 0 : AGAIN_MS); }, told ? PAUSE_MS : AGAIN_MS);
    };
    look.current = () => { if (busy) wanted = true; else void read(); };
    return () => { over.abort(); clearTimeout(timer); look.current = () => {}; };
  }, [at, asks, steps, handed, sides, reads]);
  useEffect(() => { look.current(); }, [at, chat, status, background, asks, steps, handed, sides, reads]);
  return [work, () => look.current()];
}
/** What was asked in it last. */
const lastOf = (side: Sides["sides"][number]): Side => side.more.at(-1) ?? side;
/** Whoever gave it away still waits for it. */
const isOpen = ({ ended }: Handed): boolean => ended === null;

const totalOf = ({ worked, whole, bytes: size }: NonNullable<Work["spent"]>): string => [more.worked(spent(worked), whole), ...size === undefined ? [] : [more.transcript(bytes(size))]].join(" · ");

type State = Task["state"] | Step["state"];
/** Where the conversation of a helper is shown. */
type TalkOf = (task: string) => string;
const SIGNS: Readonly<Record<State, [LucideIcon, string]>> = {
  unknown: [CircleDashed, "text-dim"],
  runs: [CircleDot, "text-working"], now: [CircleDot, "text-working"], open: [Circle, "text-dim"], done: [CircleCheck, "text-done"],
  failed: [CircleX, "text-blocked"], lost: [CircleAlert, "text-blocked"], cancelled: [CircleSlash, "text-dim"],
};

/** How far the plan is and how many run in the background, and beside it how many pages were put on the web and how much was asked beside the conversation, for who wants to know. A press shows all of it. `seen`: this chat is on the screen. `live`: its PC is there. */
export function Going({ address, pane, seen, live, watch = false }: { address: string; pane: Pane; seen: boolean; live: boolean; /** This device may only look. */ watch?: boolean }) {
  const its = encodeURIComponent(pane.id), [open, setOpen] = useState(false), [reads, setReads] = useState(false);
  const at = `${address}/v1/panes/${its}`, [work, again] = useWork(at, pane, useShown() && seen && live, open, reads);
  const { tasks, plan, pages = [], goal, spent: long } = work ?? { tasks: [], plan: [] }, handed = settings.handed && work?.handed || [], some = tasks.length + plan.length + handed.length > 0 || goal !== undefined;
  const listed = settings.artifacts && pages.length > 0, sides = settings.sides && pane.agent?.id === "omp" ? work?.sides : undefined, total = long && long.worked > 0 && totalOf(long);
  return <>
    {some && <Beside {...{ tasks, plan, goal, handed, at, again, watch }} spent={long} paneAt={(id) => `${HOME}${address}/pane/${encodeURIComponent(id)}`} pane={pane} seen={seen} tight={listed || sides !== undefined} talkOf={(task) => `${HOME}${address}/pane/${its}/helper/${encodeURIComponent(task)}`} onOpen={setOpen} />}
    {listed && <Chip label={more.pages} says={more.pagesOf(pages.length)} look={`text-dim hover:bg-hover ${some ? "@max-[17.5rem]:hidden" : ""}`} seen={seen} inside={(ref) => <Pages ref={ref} pages={pages} total={!some && total} />}>
      <AppWindow size={14} className="flex-none" /><span><span className="@min-[28rem]:hidden">{pages.length}</span><span className="hidden @min-[28rem]:inline">{more.pagesOf(pages.length)}</span></span></Chip>}
    {sides && <Chip label={more.sides} says={more.sidesOf(sides.sides.length)} look={`text-dim hover:bg-hover ${some ? "@max-[17.5rem]:hidden" : ""}`} seen={seen} onOpen={setReads} inside={(ref) => <Asked ref={ref} {...sides} />}>
      <MessagesSquare size={14} className="flex-none" /><span><span className="@min-[28rem]:hidden">{sides.sides.length}</span><span className="hidden @min-[28rem]:inline">{more.sidesOf(sides.sides.length)}</span></span></Chip>}
  </>;
}

type What = Pick<Work, "tasks" | "plan" | "goal" | "spent"> & { handed: readonly Handed[]; /** The address of the pane at its PC, where one is taken back. */ at: string; again: () => void; watch: boolean; paneAt: (pane: string) => string };
/** `tight`: another one stands beside it, and the name of the model has its place too. */
function Beside({ pane, seen, tight, talkOf, onOpen, ...what }: What & { pane: Pane; seen: boolean; tight: boolean; talkOf: TalkOf; onOpen: (open: boolean) => void }) {
  const { tasks, plan, goal, handed } = what, gave = handed.filter(isOpen).length, hands = handed.length > 0 && more.handedMany(gave, handed.length - gave);
  const run = tasks.filter(goesOn).length, done = plan.filter(({ state }) => state === "done").length, current = plan.find(({ state }) => state === "now")?.title;
  const works = pane.status === "working" && !pane.background, left = run > 0 || gave > 0 || done < plan.length || goal?.state === "active", bare = plan.length + tasks.length === 0;
  const label = bare ? goal ? more.goal : more.handed : plan.length === 0 ? more.behind : tasks.length === 0 ? more.plan : more.planAndBehind;
  const says = [...plan.length > 0 ? [`${more.plan}: ${more.doneOf(done, plan.length)}`] : [], ...current ? [current] : [], ...run > 0 ? [more.run(run)] : plan.length === 0 && !bare ? [more.behind] : [], ...goal ? [`${more.goal}: ${more.goalIs[goal.state]}`] : [], ...hands ? [hands] : []].join(" · ");
  return <Chip label={label} says={says} look={!left ? "text-dim hover:bg-hover" : pane.status === "blocked" ? "bg-blocked-soft text-blocked" : works ? "bg-working-soft text-working" : "bg-pill text-text"} seen={seen} onOpen={onOpen} inside={(ref, close) => <All ref={ref} {...what} done={done} talkOf={talkOf} close={close} />}>
    {plan.length > 0 && <><ListChecks size={14} className="hidden flex-none @min-[24rem]:block" /><span className="flex-none"><span className="hidden @min-[28rem]:inline">{more.plan} </span>{done}/{plan.length}</span>{current && <span className={`hidden max-w-56 truncate ${tight ? "@min-[48rem]:block" : "@min-[40rem]:block"}`}>· {current}</span>}</>}
    {plan.length > 0 && run > 0 && <i className="hidden h-4 w-px flex-none bg-current opacity-40 @min-[24rem]:block" />}
    {bare && goal && <><Target size={14} className="flex-none" /><span className="hidden @min-[28rem]:inline">{more.goal}</span></>}
    {(run > 0 || (plan.length === 0 && !bare)) && <>{run > 0 ? <StatusSign status="working" background={!works} /> : <Layers size={14} className="flex-none" />}
      <span className={`flex-none ${plan.length > 0 ? "hidden @min-[24rem]:block" : ""}`}>{run > 0 && <span className={plan.length > 0 ? "" : "@min-[28rem]:hidden"}>{run}</span>}{plan.length === 0 && <span className="hidden @min-[28rem]:inline">{run > 0 ? more.run(run) : more.behind}</span>}</span></>}
    {hands && <><Forward size={14} className="flex-none" /><span className="flex-none">{bare ? <><span className="@min-[28rem]:hidden">{gave || handed.length}</span><span className="hidden @min-[28rem]:inline">{hands}</span></> : gave || handed.length}</span></>}
  </Chip>;
}

/** A chip in the row of the box, or of what stands in its place for who may only look, whose press opens what is `inside`: over that, or from below in a narrow window. */
function Chip({ label, says, look, seen, onOpen, inside, children }: { label: string; says: string; look: string; seen: boolean; onOpen?: (open: boolean) => void; inside: (list: Ref<HTMLDivElement>, close: () => void) => ReactNode; children: ReactNode }) {
  const narrow = useNarrow(), [open, setOpen] = useState(false), button = useRef<HTMLButtonElement>(null), list = useRef<HTMLDivElement>(null), whose = useWhose();
  useEffect(() => { if (!seen) setOpen(false); }, [seen]);
  useEffect(() => { onOpen?.(open); }, [open]);
  const close = (): void => setOpen(false);
  // from below it is a sheet, which has this itself
  useBack(close, open && !narrow && handy());
  return <>
    <Popover.Root open={open && !narrow} onOpenChange={setOpen}>
      <Popover.Trigger ref={button} aria-label={says} title={says} className={`relative flex h-8.5 flex-none items-center gap-1.5 rounded-full px-2.5 text-xs tabular-nums touch:after:absolute touch:after:inset-x-0 touch:after:-inset-y-1.25 ${look}`}>{children}</Popover.Trigger>
      <Popover.Portal {...whose}>
        <Popover.Positioner anchor={() => button.current?.closest("form, footer") ?? null} side="top" align="start" sideOffset={8} collisionPadding={8} className="z-10">
          <Popover.Popup initialFocus={list} aria-label={label} className="flex max-h-[min(var(--available-height),26rem)] w-(--anchor-width) flex-col overflow-hidden rounded-lg border border-hair-strong bg-pop text-text shadow-menu outline-none">{inside(list, close)}</Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
    {open && narrow && <Sheet label={label} open onClose={() => { setOpen(false); button.current?.focus({ preventScroll: true }); }} focus={() => list.current}>{inside(list, close)}</Sheet>}
  </>;
}

const HEAD = "flex items-baseline gap-2 px-2 pt-2 pb-1 text-xs font-medium text-dim", LIST = "min-h-0 overflow-y-auto overscroll-contain p-1 outline-none max-wide:px-2 max-wide:pb-4 [scrollbar-width:thin]";

function All({ ref, tasks, plan, goal, handed, spent: long, at, again, watch, paneAt, done, talkOf, close }: What & { ref: Ref<HTMLDivElement>; done: number; talkOf: TalkOf; close: () => void }) {
  const run = tasks.filter(goesOn), ended = tasks.filter((task) => !goesOn(task)), failed = ended.filter(({ state }) => state === "failed" || state === "lost").length;
  const talk = ({ id, talks }: Task) => talks && { href: talkOf(id), close };
  const [unfolded, unfold] = useState(run.length + plan.length + handed.length === 0 && !goal), Fold = unfolded ? ChevronDown : ChevronRight;
  return (
    // its beginning is what whoever opens it reads first, and not what could be pressed at its end
    <div ref={ref} tabIndex={-1} className={LIST}>
      {goal && <section aria-label={more.goal} className={plan.length > 0 ? "mb-1 border-b border-hair pb-1" : ""}>
        <h3 className={HEAD}>{more.goal}<span className="font-normal">{more.goalIs[goal.state]}</span></h3>
        <p className="max-h-32 overflow-y-auto px-2 pb-1 text-sm wrap-anywhere whitespace-pre-wrap">{goal.text}</p>
      </section>}
      {plan.length > 0 && <section aria-label={more.plan}>
        <h3 className={HEAD}>{more.plan}<span className="font-normal tabular-nums">{more.doneOf(done, plan.length)}</span></h3>
        <i className="mx-2 mb-1.5 block h-1 overflow-hidden rounded-full bg-key"><i className={`block h-full rounded-full ${done === plan.length ? "bg-done" : "bg-working"}`} style={{ width: `${done / plan.length * 100}%` }} /></i>
        <ol>{plan.map((step, i) => <Row key={i} {...step} />)}</ol>
      </section>}
      {tasks.length > 0 && <section aria-label={more.behind} className={plan.length > 0 || goal ? "mt-1 border-t border-hair" : ""}>
        <h3 className={HEAD}>{more.behind}</h3>
        {run.length > 0 ? <ul>{run.map((task) => <Row key={task.id} {...task} talk={talk(task)} />)}</ul> : <p className="px-2 py-1 text-sm text-dim">{more.noneRuns}</p>}
        {ended.length > 0 && <><button type="button" {...use("chat_tasks_ended")} aria-expanded={unfolded} className="flex min-h-8 w-full items-center gap-1 rounded-md px-2 text-left text-xs text-dim tabular-nums hover:bg-hover hover:text-text touch:min-h-11" onClick={() => unfold(!unfolded)}>
          <Fold size={14} className="flex-none" />{more.ended(ended.length)}{failed > 0 && <span className="text-blocked">· {t.failedOnes(failed)}</span>}</button>
          {unfolded && <ul>{ended.map((task) => <Row key={task.id} {...task} talk={talk(task)} />)}</ul>}</>}
      </section>}
      {handed.length > 0 && <section aria-label={more.handed} className={tasks.length + plan.length > 0 || goal ? "mt-1 border-t border-hair" : ""}>
        <h3 className={HEAD}>{more.handed}</h3>
        <ul>{handed.map((task) => <Hand key={task.id} task={task} at={at} again={again} watch={watch} href={paneAt(task.pane)} close={close} />)}</ul>
      </section>}
      {long && long.worked > 0 && <Total>{totalOf(long)}</Total>}
    </div>
  );
}

/** A press on a helper opens what it says. Of one that is over nobody may say how it came to that. */
function Row({ title, state, began, ended, step, kind, model, tokens, talk }: Pick<Task, "title" | "began" | "ended" | "step" | "kind" | "model" | "tokens"> & { state: State; talk?: { href: string; close: () => void } | undefined }) {
  const [Sign, tint] = SIGNS[state], stands = state === "unknown" && ended !== null ? "over" : state, look = "flex gap-2 px-2 py-1", about = [...kind ? [more.kinds[kind]] : [], ...model ? [model] : [], ...tokens ? [more.tokens(short(tokens))] : []];
  const said = <><Sign size={14} className={`mt-0.75 flex-none ${tint}`} aria-hidden />
    <span className="flex min-w-0 flex-1 flex-col text-sm"><span className={`wrap-anywhere ${state === "open" ? "text-dim" : ""}`}>{title}</span>
      <span className="flex text-xs text-dim tabular-nums max-wide:flex-wrap"><span className="min-w-0"><Stands of={{ state: stands, began, ended }} />{about.map((part) => ` · ${part}`)}</span>{step && <span className="min-w-0 truncate whitespace-pre"> · {step}</span>}</span></span></>;
  return <li data-state={state} className={talk ? "" : look}>{talk ? <a {...use("subagent_open")} href={talk.href} className={`${look} rounded-md hover:bg-hover touch:min-h-11`} onClick={talk.close}>{said}<ChevronRight size={14} className="flex-none self-center text-dim" aria-hidden /></a> : said}</li>;
}

/** A press opens the other pane, and one that was given away here can be taken back until it is over. */
function Hand({ task: { id, out, agent, title, state, began, ended }, at, again, watch, href, close }: { task: Handed; at: string; again: () => void; watch: boolean; href: string; close: () => void }) {
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState(false), name = agent ? shortOf(agent) : more.anAgent;
  const [Sign, tint] = SIGNS[state === "sent" || state === "asks" ? "runs" : state === "released" || state === "ended" ? "unknown" : state];
  const takeBack = async (): Promise<void> => {
    setBusy(true);
    const done = await fetch(`${at}/handed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task: id }), signal: within(PATIENCE_MS) }).then(({ ok }) => ok, () => false);
    setBusy(false);
    setFailed(!done);
    again();
  };
  return <li data-state={state} className="flex items-center"><a {...use("chat_open_handed")} href={href} className="flex min-w-0 flex-1 gap-2 rounded-md px-2 py-1 hover:bg-hover touch:min-h-11" onClick={close}><Sign size={14} className={`mt-0.75 flex-none ${tint}`} aria-hidden />
    <span className="flex min-w-0 flex-1 flex-col text-sm"><span className="wrap-anywhere">{title}</span><span className="text-xs text-dim tabular-nums">{(out ? more.handedTo : more.handedBy)(name)} · {more.handedIs[state]}{ended !== null && <> · {spent(ended - began)}</>}</span>
      {failed && <span className="text-xs text-blocked" role="alert">{more.notTakenBack}</span>}</span><ChevronRight size={14} className="flex-none self-center text-dim" aria-hidden /></a>
    {out && ended === null && !watch && <button type="button" {...use("chat_take_back")} className="grid size-8.5 flex-none place-items-center rounded-md text-dim hover:bg-hover hover:text-text disabled:opacity-50 touch:size-11" disabled={busy} aria-label={`${more.takeBack}: ${title}`} title={more.takeBack} onClick={() => void takeBack()}><X size={14} /></button>}</li>;
}

/** At the foot of a list. */
const Total = ({ children }: { children: ReactNode }) => <p className="mt-1 flex items-center gap-1.5 border-t border-hair px-2 pt-2 pb-1 text-xs text-dim tabular-nums"><Clock size={13} className="flex-none" />{children}</p>;

/** Each by its title, with when it was put there last. */
function Pages({ ref, pages, total }: { ref: Ref<HTMLDivElement>; pages: readonly Page[]; total: ReactNode }) {
  const now = useNow(60_000);
  return <div ref={ref} tabIndex={-1} className={LIST}>
    <h3 className={HEAD}>{more.pages}</h3>
    <ul>{pages.map(({ url, title, at }) => <li key={url}><a {...use("chat_open_artifact")} href={url} target="_blank" rel="noreferrer" className="flex gap-2 rounded-md px-2 py-1 hover:bg-hover touch:min-h-11">
      <AppWindow size={14} className="mt-0.75 flex-none text-dim" aria-hidden /><span className="flex min-w-0 flex-1 flex-col text-sm"><span className="wrap-anywhere">{title ?? url}</span>{at !== null && <span className="text-xs text-dim">{since(at, now)}</span>}</span><ExternalLink size={14} className="flex-none self-center text-dim" aria-hidden /></a></li>)}</ul>
    {total && <Total>{total}</Total>}
  </div>;
}

/** Each by its title, with when it was asked; a press shows what was asked and said in it. */
function Asked({ ref, sides, more: others }: Sides & { ref: Ref<HTMLDivElement> }) {
  const now = useNow(60_000), [shown, show] = useState<string | null>(null);
  const stands = ({ state, error }: Side): string[] => state === "complete" ? [] : [[more.sideIs[state], ...state === "error" && error ? [error] : []].join(": ")];
  return <div ref={ref} tabIndex={-1} className={LIST}>
    <h3 className={HEAD}>{more.sides}</h3>
    {others && <p className="px-2 pb-1 text-xs text-dim">{more.sidesLeft}</p>}
    <ul>{sides.map((side) => { const open = shown === side.id, Fold = open ? ChevronDown : ChevronRight; return <li key={side.id}>
      <button type="button" {...use("chat_side_earlier")} aria-expanded={open} className="flex w-full gap-2 rounded-md px-2 py-1 text-left hover:bg-hover touch:min-h-11" onClick={() => show(open ? null : side.id)}>
        <Fold size={14} className="mt-0.75 flex-none text-dim" aria-hidden /><span className="flex min-w-0 flex-1 flex-col text-sm"><span className={open ? "wrap-anywhere" : "line-clamp-2 wrap-anywhere"}>{side.title ?? side.question}</span>
          <span className="text-xs text-dim">{[since(side.at, now), ...side.more.length > 0 ? [more.followUps(side.more.length)] : [], ...stands(lastOf(side))].join(" · ")}</span></span></button>
      {open && <div className="mt-1 mr-2 mb-2 ml-3.5 flex flex-col gap-2 border-l border-hair pl-3.5 text-sm">{[side, ...side.more].map((one, i) => <div key={i} className="flex min-w-0 flex-col gap-1">
        <p className="font-semibold wrap-anywhere whitespace-pre-wrap text-strong">{one.question}</p>
        {one.answer.trim() && <div className="says [--chat-size:calc(.875rem*var(--chat))]"><Markdown text={one.answer} /></div>}
        {stands(one).map((said) => <p key={said} className="text-xs text-dim">{said}</p>)}
      </div>)}</div>}
    </li>; })}</ul>
  </div>;
}
