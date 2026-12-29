import { AGENTS, type PRESSED, type SHOWN } from "../../../packages/wire/counted.ts";
import { VISIT } from "../../../packages/wire/first.ts";

type Kind = "chat" | "terminal";
type Shown = typeof SHOWN[number];
export type Use = typeof PRESSED[number] | `view_${Kind}_${string}`;

/** What was pressed and shown here since the PC was last told (count.tsx). The PC counts it, if whoever uses it was told and lets it. */
export const uses: Use[] = [];
export const shown = new Set<string>();
export const used = (...names: Use[]): void => { uses.push(...names); };
export const wasShown = (name: Shown): void => { shown.add(name); };

/** Another face of a pane was asked for: by which control, and for whose pane. */
export const viewed = (to: Kind, by: "header" | "pane" | "shortcut", agent: { id: string } | null): Use[] => [`view_${to}_by_${by}`, `view_${to}_${agent ? AGENTS.find((name) => name === agent.id) ?? "other" : "shell"}`];

/** For an element: a press of it is one of these, unless what it opens is open already. In what is `data-away`, a pane of another PC, nothing is counted. */
export const use = (...names: Use[]): { "data-use": string } => ({ "data-use": names.join(" ") });
/** For an element that does not always stand there: while it does, this is shown. */
export const shows = (name: Shown): { "data-shown": string } => ({ "data-shown": name });
/** The names an element has, of either kind. */
export const namesOf = ({ dataset }: HTMLElement): string[] => `${dataset["shown"] ?? ""} ${dataset["use"] ?? ""}`.split(" ");
// before the press does anything: a button may be another one after it. A double tap is one press
window.addEventListener("click", ({ target, detail }) => {
  if (detail > 1 || !(target instanceof Element) || target.closest("[data-away]")) return;
  const pressed = target.closest<HTMLElement>("[data-use]:not([aria-expanded=true])"), stood = target.closest<HTMLElement>("[data-shown], [data-use]");
  if (pressed) uses.push(...pressed.dataset["use"]!.split(" ") as Use[]);
  // it may be gone before somebody looks what stands here
  if (stood) for (const name of namesOf(stood)) shown.add(name);
}, true);

/** Which of the two clients this tab showed last; today's writes itself there too (apps/web/bridge/lib/otherClient.ts). */
const LAST = "ovis:client";
/** Somebody came here from today's client. The PC is told once it has said that it counts. */
export const came = { over: false };
const arrive = (): void => {
  try {
    came.over ||= sessionStorage.getItem(LAST) === "today";
    sessionStorage.setItem(LAST, "next");
    // what today's were opened for in this window is over
    sessionStorage.removeItem(VISIT);
  } catch { /* the browser keeps nothing */ }
};
arrive();
// also where the browser goes back to a page it has kept
window.addEventListener("pageshow", arrive);
