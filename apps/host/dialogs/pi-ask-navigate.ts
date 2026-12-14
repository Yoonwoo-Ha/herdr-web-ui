import { sameClaudeAsk } from "./claude.ts";
import { KEY, type ParsedPrompt } from "./shared.ts";

type Tabs = { identity: string; index: number };

/** How long a tab lit over the question it left must stay so before it counts: two tabs may ask the same. */
const SAME_QUESTION_SETTLE_MS = 150;

const questionOf = (prompt: ParsedPrompt): string => JSON.stringify([prompt.kind, prompt.question, prompt.options]);

export async function navigatePiAsk(initial: ParsedPrompt, target: number, io: {
  read(): Promise<ParsedPrompt | null>;
  send(key: string, from: (shown: ParsedPrompt) => boolean): Promise<void>;
  active(): boolean;
  /** the move's deadline, on its request's clock: `now` reads that clock, `sleep` waits on it */
  deadline: number;
  now(): number;
  sleep(ms: number): Promise<void>;
}, tabsOf: (prompt: ParsedPrompt) => Tabs | undefined = (prompt) => prompt.piAskForm): Promise<ParsedPrompt | null> {
  const form = tabsOf(initial);
  if (!form || !Number.isInteger(target) || target < 0 || target === form.index
    || !initial.steps?.[target]?.can_navigate) return null;
  let previous = initial;
  let index = form.index;
  while (index !== target) {
    if (!io.active() || io.now() >= io.deadline) return null;
    // The request's first read can already be stale; recheck before the first arrow too.
    let before = await io.read();
    while (before && tabsOf(before) === undefined && initial.claudeTabs !== undefined && io.active() && io.now() < io.deadline) {
      await io.sleep(Math.min(50, Math.max(0, io.deadline - io.now())));
      before = await io.read();
    }
    if (!before || tabsOf(before)?.identity !== form.identity || tabsOf(before)!.index !== index
      || previous === initial && before.id !== initial.id || !io.active()
      || (previous.claudeAsk && !sameClaudeAsk(previous, before))) return null;
    previous = before;
    const direction = target > index ? 1 : -1;
    const at = index;
    const left = previous;
    await io.send(direction === 1 ? KEY.right : KEY.left,
      (shown) => tabsOf(shown)?.identity === form.identity && tabsOf(shown)!.index === at && shown.id === left.id
        && (!left.claudeAsk || sameClaudeAsk(left, shown)) && io.active());
    const expected = index + direction;
    let moved = false;
    let litOverOld: number | undefined;
    while (io.active() && io.now() < io.deadline) {
      const shown = await io.read();
      if (!shown) return null;
      const tabs = tabsOf(shown);
      // a Claude read whose colors could not be checked (a frame mid-redraw) shows no tab: no evidence
      // either way, so look again; pi's reads stop as before
      if (tabs === undefined) {
        if (initial.claudeTabs === undefined) return null;
        await io.sleep(Math.min(50, Math.max(0, io.deadline - io.now())));
        continue;
      }
      if (tabs.identity !== form.identity) return null;
      if (tabs.index === expected) {
        // the bar can light the new tab before the question under it is redrawn
        litOverOld ??= io.now();
        if (questionOf(shown) !== questionOf(previous) || io.now() - litOverOld >= SAME_QUESTION_SETTLE_MS) {
          previous = shown; index = expected; moved = true; break;
        }
        await io.sleep(Math.min(50, Math.max(0, io.deadline - io.now())));
        continue;
      }
      litOverOld = undefined;
      if (tabs.index !== index || shown.id !== previous.id) return null;
      await io.sleep(Math.min(50, Math.max(0, io.deadline - io.now())));
    }
    if (!moved) return null;
  }
  return io.active() ? previous : null;
}
