import { remember } from "../remember.ts";
import { boxesOf, KEPT, type Open, put, written } from "./open.ts";

/** So many workspaces have their boxes kept. */
const MOST = 50;
/** Changes the boxes of a `workspace`, or with `SHOWN` what is only shown there. */
export function change(workspace: string, how: (all: readonly Open[]) => readonly Open[], key = KEPT): void {
  const before = boxesOf(workspace, key), after = how(before);
  if (after === before) return;
  // another tab may have written those of other workspaces since
  const kept = written(key);
  kept.delete(workspace);
  if (after.length > 0) kept.set(workspace, after);
  remember(key, JSON.stringify([...kept].slice(-MOST)));
  put(workspace, after, key);
}
