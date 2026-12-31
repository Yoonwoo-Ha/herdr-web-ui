import { createContext, createElement, type ReactNode, useContext } from "react";
import { AGENTS, type Control, type PRESSED, type SHOWN, type View } from "../../../packages/wire/counted.ts";
import { isOwn } from "./way.ts";

type Kind = "chat" | "terminal";
export type Shown = typeof SHOWN[number];
export type Use = Control | View | typeof PRESSED[number];

/** What was pressed and shown here since the PC was last told (count.tsx). The PC counts it, if whoever uses it was told and lets it. */
export const uses: string[] = [];
export const shown = new Set<string>();
/** For what is done without a press on something that has a name. */
export const used = (...names: Use[]): void => { uses.push(...names); };
/** The same for something of the PC at `address`: of another PC's nothing is counted here. */
export const usedAt = (address: string, ...names: Use[]): void => { if (isOwn(address)) used(...names); };
/** Whether an element stands in what belongs to another PC. What is `data-own` in there belongs to this one. */
export const isAwayIn = (on: Element): boolean => on.closest("[data-away], [data-own]")?.matches("[data-away]") === true;
/** For what a key or a pointer does in the place of a press on something that has a name: `on` is where it did that. */
export const usedIn = (on: Element, ...names: Use[]): void => { if (!isAwayIn(on)) used(...names); };
export const wasShown = (name: Shown): void => { shown.add(name); };

/** Another face of a pane was asked for: by which control, and for whose pane. */
export const viewed = (to: Kind, by: "header" | "pane" | "shortcut", agent: { id: string } | null): Use[] => [`view_${to}_by_${by}`, `view_${to}_${agent ? AGENTS.find((name) => name === agent.id) ?? "other" : "shell"}`];

/**
 * For an element: a press of it is one of these, unless what it opens is open already, and so is what somebody writes or chooses in it. While it
 * stands there it is shown as well. In what is `data-away`, a pane of another PC, nothing is counted.
 */
export const use = (...names: Use[]): { "data-use": string } => ({ "data-use": names.join(" ") });
/** For an element that does not always stand there: while it does, this is shown. A press on it is counted elsewhere, if at all. */
export const shows = (name: Shown | Use): { "data-shown": string } => ({ "data-shown": name });
const AWAY = { "data-away": "" } as const;
/** For the element that something of the PC at `address` begins with. */
export const awayAt = (address: string): { "data-away"?: "" } => isOwn(address) ? {} : AWAY;
const Away = createContext(false);
/** Around it, for what it draws elsewhere on the page: a menu or a window over it, which then has `useWhose` where it begins. */
export const Whose = ({ address, children }: { address: string; children?: ReactNode }): ReactNode => createElement(Away, { value: !isOwn(address) }, children);
export const useWhose = (): { "data-away"?: "" } => useContext(Away) ? AWAY : {};
const listed = (names = ""): string[] => names.split(" ").filter(Boolean);
/** The names an element has, of either kind. */
export const namesOf = ({ dataset }: HTMLElement): string[] => [...listed(dataset["shown"]), ...listed(dataset["use"])];

/** What takes words or a choice: a press on it is none yet. */
const FIELD = "select, textarea, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=file])";
/** Counts what `on` stands for, as a press on it does. */
export function pressed(on: Element): void {
  if (isAwayIn(on)) return;
  const named = on.closest<HTMLElement>("[data-use]"), stood = on.closest<HTMLElement>("[data-shown], [data-use]");
  if (named && named.getAttribute("aria-expanded") !== "true") uses.push(...listed(named.dataset["use"]));
  // it may be gone before somebody looks what stands here
  if (stood) for (const name of namesOf(stood)) shown.add(name);
}
// before the press does anything: a button may be another one after it. A double tap is one press
globalThis.window?.addEventListener("click", ({ target, detail }) => { if (detail < 2 && target instanceof Element && !target.matches(FIELD)) pressed(target); }, true);
/** The field somebody writes or chooses in: once for each time they come to it. */
let field: EventTarget | null = null;
globalThis.window?.addEventListener("focusin", () => { field = null; }, true);
globalThis.window?.addEventListener("input", ({ target }) => {
  if (target === field || !(target instanceof HTMLElement) || !target.matches(FIELD) || target.dataset["use"] === undefined) return;
  field = target;
  pressed(target);
}, true);
