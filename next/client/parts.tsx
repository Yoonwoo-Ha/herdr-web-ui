import { createContext, type MouseEvent, type ReactNode, useCallback, useContext, useSyncExternalStore } from "react";
import { Check, Settings, SquareTerminal, TriangleAlert, X } from "lucide-react";
import type { Status } from "../protocol/v1.ts";
import logoDark from "./logo-dark.png";
import logoLight from "./logo-light.png";
import { exit } from "./go.ts";
import { later } from "./later.ts";
import { type Signs, settings, subscribeSettings } from "./settings.ts";
import { marksOf } from "./marks-of.ts";
import { use } from "./used.ts";
import { FIRST_HERE, HOME, SERVED, settingsAt } from "./way.ts";
import { t } from "./words.ts";

/** The room in a head (`group/head`) for what its terminal has to say: on a touch screen nothing lies over the terminal. There is none while it is empty, and of several notes the first shows. */
export function NoticePlace({ of, tell, look = "" }: { of: string; tell: (change: (all: NoticePlaces) => NoticePlaces) => void; look?: string }) {
  const place = useCallback((element: HTMLElement | null) => tell((all) => ({ ...all, [of]: element })), [of, tell]);
  return <div ref={place} data-notice className={`flex min-w-0 flex-1 items-center empty:hidden [&>:not(:first-child)]:hidden ${look}`} />;
}
export type NoticePlaces = Readonly<Record<string, HTMLElement | null>>;
/** What of a head gives way to a note, what only to one with something to press, and what to one with two such things: a note with one may stand there for hours, and the other face of the pane is still to be reached. */
export const TO_NOTE = "group-has-[[data-notice]>*]/head:hidden", TO_ACTS = "group-has-[[data-notice]>:first-child_:is(a,button)]/head:hidden", TO_TWO = "group-has-[[data-notice]>:first-child_:is(a,button)~:is(a,button)]/head:hidden";
/** A button that is only its icon: 44px under a finger, less with a mouse. */
export const TOOL = "relative grid size-8.5 flex-none place-items-center rounded-sm hover:bg-hover touch:size-11";
/** Empties a search, whose field keeps the keyboard: with one that is a finger wide in place of the browser's own small sign (`SEARCH`). */
export const Clear = ({ act }: { act: () => void }) => <button type="button" tabIndex={-1} className="-mr-1.5 grid size-7 flex-none cursor-pointer place-items-center rounded-sm text-dim hover:bg-hover touch:-mr-2 touch:size-11" aria-label={t.clearSearch} title={t.clearSearch} onMouseDown={(event) => event.preventDefault()} onClick={act}><X size={16} /></button>;
export const SEARCH = "[&::-webkit-search-cancel-button]:hidden";

/** A tool in a row that is not as high as a button. */
export const SMALL = "relative grid size-6.5 flex-none place-items-center rounded-sm text-dim hover:bg-hover hover:text-strong touch:size-11";

/** On a PC each pane, and each box beside them, is a card. */
export const CARD = "flex min-h-0 flex-1 flex-col border-hair bg-panel wide:overflow-hidden wide:rounded-md wide:border data-on:border-accent/60";

/** What leads to the settings, or to one page of them. Where they lead back here they take this screen's place in the history, so that Back does not open them once more. In an app they do not open without a PC that is `on`, and Back is the way here. */
export const settingsLink = (on: boolean, page?: string, section?: string, href = settingsAt(page, section)) => ({ href, onClick: (event: MouseEvent): void => {
  if (!FIRST_HERE || (!SERVED && !on) || event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  exit(href, true);
} });
export const SettingsLink = ({ size }: { size: number; on?: boolean }) => <a className={`${TOOL} text-dim`} {...use("settings_by_button")} aria-label={t.settings} title={t.settings} href={`${HOME}/settings`}><Settings size={size} /></a>;

/** How many lines came and went. */
export const Counts = ({ added, removed }: { added: number; removed: number }) => <span className="flex-none font-mono text-xs"><span className="text-done">+{added}</span> <span className="text-blocked">−{removed}</span></span>;

/** Where a phone's header ends. */
export const UNDER = "top-[calc(3.25rem+var(--top))]";

/** The name of the app, for dark and for light. */
export const Logo = ({ height }: { height: number }) => <>{[["for-dark", logoDark], ["for-light", logoLight]].map(([kind, src]) => <img key={kind} className={`${kind} flex-none`} style={{ height }} src={src} alt="Ovis" />)}</>;

/** What an agent is called in its own chat, where "Code" says nothing more. */
export const shortOf = ({ id, name }: { id: string; name: string }): string => id === "claude" ? "Claude" : name;

/** The marks of the agents most people have. The others come with the first of them. */
const MARKS = marksOf(import.meta.glob<string>("./marks/{claude,codex,agy,pi}.svg", { query: "?raw", import: "default", eager: true }));
export const useMarks = later(() => import("./marks.ts"));
export const useUpdates = later(() => import("./updates.tsx"));

/** The agent's mark; an unknown one has its first letter in a circle, a plain terminal its icon. */
export function Mark({ agent, size = 18, tint = "" }: { agent: { id: string; name: string } | null; size?: number; tint?: string }) {
  const usual = agent && MARKS.get(agent.id), others = useMarks(agent !== null && !usual), svg = usual || (agent && others?.MARKS.get(agent.id));
  const given = { className: `mark grid flex-none place-items-center overflow-hidden not-italic ${tint}`, style: { width: size, height: size }, "aria-hidden": true };
  if (svg) return <i {...given} dangerouslySetInnerHTML={{ __html: svg }} />;
  if (agent && !others) return <i {...given} />;
  return <i {...given}>{agent ? <b className="grid size-full place-items-center rounded-full border border-current bg-raised text-2xs" style={{ color: `oklch(0.65 0.13 ${hueOf(agent.id)})` }}>{agent.name.slice(0, 1).toUpperCase()}</b> : <SquareTerminal size={size} />}</i>;
}
/** Always the same colour for one name, and mostly another for another. */
const hueOf = (name: string): number => Array.from(name).reduce((hash, char) => (hash * 31 + char.codePointAt(0)!) % 360, 0);

export const useSigns = (): Signs => useSyncExternalStore(subscribeSettings, () => settings.signs);
type Stands = Status | "failed" | "background";
/** What the terminal app of herdr has for each, as today's Ovis draws them. Work in the background has the sign of work there, held still: here none of them moves, so it has its own colour. */
const GLYPHS: Record<"dots" | "symbols", Record<Stands, string>> = {
  dots: { idle: "○", working: "●", blocked: "●", done: "●", background: "●", failed: "!", unknown: "·" },
  symbols: { idle: "○", working: "◐", blocked: "×", done: "✓", background: "◐", failed: "!", unknown: "·" },
};
/** The ground of what the Herdr app says in red. It lets nothing through, so that the words are read the same on a row that is lit or under the pointer. */
const ALERTS = "bg-panel bg-[linear-gradient(var(--blocked-soft),var(--blocked-soft))]";
const INKS: Record<Stands, string> = { idle: "text-done", working: "text-working", blocked: "text-blocked", done: "text-done", background: "text-behind", failed: "text-blocked", unknown: "text-faint" };

/**
 * How a pane stands, as the one small sign the tabs and the list have for it, drawn as somebody chose. At rest Ovis has
 * none; one that others have for that is not told to a screen reader, which hears the same with all of them. `pill`: there
 * is room to say that it needs somebody, and nothing else there does.
 */
export function StatusSign({ status, failed = false, background = false, pill = false, count }: { status: Status; failed?: boolean | undefined; background?: boolean | undefined; pill?: boolean; count?: number | undefined }): ReactNode {
  const signs = useSigns();
  if (count) return <span className="inline-flex items-center gap-1">
    <small className="inline-flex items-center gap-0.5 text-xs text-behind tabular-nums" title={`${t.background} · ${count}`}><StatusSign status="working" background />{count}</small>
    <StatusSign status={status} failed={failed} background={background} pill={pill} />
  </span>;
  if (signs === "dots" || signs === "symbols") {
    const stands: Stands = failed ? "failed" : status === "working" && background ? "background" : status;
    const says = stands === "idle" || stands === "unknown" ? null : stands === "failed" ? t.stopped : stands === "blocked" ? t.question : t[stands];
    return <i className={`w-3 flex-none text-center font-mono text-sm/none font-semibold not-italic ${INKS[stands]}`} {...says === null ? { "aria-hidden": true } : { role: "img", "aria-label": says }}>{GLYPHS[signs][stands]}</i>;
  }
  // the ring of one that works is ours, and what nobody knows has none
  if (signs === "herdr" && !failed && status !== "working" && status !== "unknown") switch (status) {
    // 14px in the 12px that a sign has
    case "blocked": return pill ? <i className={`flex h-4.5 flex-none items-center rounded-[5px] ${ALERTS} px-1.5 text-[calc(.65625rem*var(--ui))]/none font-semibold whitespace-nowrap text-blocked not-italic`} role="img" aria-label={t.question}>{t.groups.blocked}</i>
      : <i className={`-m-px grid size-3.5 flex-none place-items-center rounded-xs ${ALERTS} text-[.65625rem]/none font-bold text-blocked not-italic`} role="img" aria-label={t.question}>!</i>;
    case "done": return <i className="mx-0.5 block size-1.75 flex-none rounded-full bg-behind" role="img" aria-label={t.done} />;
    case "idle": return <i className="mx-0.5 block size-1.75 flex-none rounded-full border-[1.5px] border-faint" aria-hidden />;
  }
  if (failed) return <TriangleAlert size={14} className="flex-none text-blocked" role="img" aria-label={t.stopped} />;
  switch (status) {
    case "working": return <i className={`block flex-none ${background ? "mx-[1.5px] size-2 rounded-full border-2 border-behind" : signs === "earlier" ? "mx-[1.5px] size-2 breathes rounded-full" : "size-2.75 turns"}`} role="img" aria-label={background ? t.background : t.working} />;
    case "blocked": return <i className="w-2.5 flex-none text-center text-sm/none font-semibold text-blocked not-italic" role="img" aria-label={t.question}>?</i>;
    case "done": return <Check size={12} strokeWidth={2.5} className="flex-none text-done" role="img" aria-label={t.done} />;
    case "idle": case "unknown": return null;
  }
}

export const matching = (query: string): (() => boolean) => {
  const media = matchMedia(query), listen = (changed: () => void): (() => void) => { media.addEventListener("change", changed); return () => media.removeEventListener("change", changed); };
  return () => useSyncExternalStore(listen, () => media.matches);
};
/** Whether the window has the one narrow layout, a phone's: one box at a time. */
export const useNarrow = matching("(max-width: 768px)");
/** Whether the bar of a pane has room for all its buttons beside the list, and for its tabs. */
export const useRoomy = matching("(min-width: 1000px)");

/** Whether nobody sees what stands in there, and its clocks rest. */
export const Rests = createContext(false);
const never = (): (() => void) => () => {}, clocks = new Map<number, (changed: () => void) => () => void>();
const clockOf = (every: number): ((changed: () => void) => () => void) => clocks.get(every) ?? clocks.set(every, (changed) => { const timer = setInterval(changed, every); return () => clearInterval(timer); }).get(every)!;
/** The time, anew every `every` milliseconds, for "8m" and the like. */
export const useNow = (every = 10_000): number => useSyncExternalStore(useContext(Rests) ? never : clockOf(every), () => Math.floor(Date.now() / every) * every);
