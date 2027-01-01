import { flushSync } from "react-dom";
import { change } from "./change.ts";
import { isPage, type Place } from "./open.ts";
import { goBack, isFile, opened, withOpen } from "./with-open.ts";

/** What somebody closed on this page, the last one last, each with its workspace, `address|id`: so many are kept. */
let closed: readonly (Place & { home: string })[] = [];
const MOST_CLOSED = 10;
export function close(home: string, id: number): void {
  flushSync(() => change(home, (all) => {
    const box = all.find((one) => one.id === id);
    // the word of a helper is of the moment
    if (box && (isFile(box) || isPage(box))) closed = [...closed, { home, pane: box.pane, at: box.at }].slice(-MOST_CLOSED);
    return all.filter((one) => one.id !== id);
  }));
  // whoever had the keyboard in it goes on where they opened it
  if (document.activeElement === null || document.activeElement === document.body) goBack(home, id);
}
/** `of`: a workspace, or `address|` for all of a PC. */
type Sees = (place: Place) => boolean;
const isOf = (of: string, sees: Sees = () => true) => ({ home, ...place }: Place & { home: string }): boolean => (of.endsWith("|") ? home.startsWith(of) : home === of) && sees(place);
/** `sees`: whether it would be in sight. The page of another tab waits until somebody is there. */
export const canReopen = (of: string, sees?: Sees): boolean => closed.some(isOf(of, sees));
/** Opens the one again that was closed last, and says beside which pane; `there`: whether its pane is. One that somebody has opened since is passed over, and one that is being edited (`busy`) stays. */
export function reopen(of: string, there: (pane: string) => boolean, busy: readonly number[] = [], sees?: Sees): string | undefined {
  let passed: string | undefined;
  for (let last = closed.findLast(isOf(of, sees)); last; last = closed.findLast(isOf(of, sees))) {
    const { home, ...place } = last;
    closed = closed.filter((one) => one !== last);
    let isOpened = false;
    if (there(place.pane)) change(home, (all) => { const then = withOpen(all, place, { busy }); isOpened = then !== all; return then; });
    if (isOpened) { opened(home, place); return place.pane; }
    passed = home;
  }
  // nothing is left to be opened: whoever still offers it hears of that
  if (passed !== undefined) change(passed, (all) => [...all]);
  return undefined;
}
