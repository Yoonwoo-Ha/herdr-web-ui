import type { Kind } from "./timings-kept.ts";

/** What took longer waited for a person, or for a phone that slept. */
const WAITED_MS = 30_000;

/** Notes `kind` from `start` until what stands now has been painted: a frame is asked for before that, and what comes after it is behind it. */
function painted(kind: Kind, start: number): void {
  if (typeof requestAnimationFrame !== "function") return;
  requestAnimationFrame(() => setTimeout(() => {
    const ms = performance.now() - start;
    if (!document.hidden && (kind === "first screen" || ms <= WAITED_MS)) import("./timings-kept.ts").then(({ record }) => { record(kind, ms); }).catch((error: unknown) => { console.warn(error); });
  }));
}

let isFirst = true, opening: { key: string; since: number } | null = null;
/** The screens stand there for the first time, with what their PC says; or that is away, and how long it stays so is no speed of this device. */
export function firstSeen(live: boolean): void { if (isFirst) { isFirst = false; if (live) painted("first screen", 0); } }
/** The panes whose content is there: of a split all of them, though one alone is the one of the address. */
const standing: string[] = [];
const come = (key: string): void => { if (opening?.key === key) { const { since } = opening; opening = null; painted("pane open", since); } };
/** Somebody goes to a pane, by its address and id, or to none. */
export function opens(key: string | null): void {
  opening = key === null ? null : { key, since: performance.now() };
  if (key !== null && standing.includes(key)) come(key);
}
/** What is in that pane stands there, until what this answers is called. */
export function paneStands(key: string): () => void {
  standing.push(key);
  come(key);
  return () => { standing.splice(standing.indexOf(key), 1); };
}
/** The PC took a message that went to it at `since`: what waited for a connection before that is no part of it. */
export const accepted = (since: number): void => painted("send", since);
