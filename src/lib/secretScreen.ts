import { promptHasCursor, secretPrompt } from "../../shared/secret-prompt.ts";
import { screenRows } from "./terminalScreen.ts";

/**
 * A script that asks twice prints its second prompt under the first, and that is all that tells the two apart.
 * Nothing else on the screen is part of an asking: the lines above a prompt change with the pane's width, scroll
 * away, or are a clock.
 */
interface Asking { prompt: string; repeats: number; cut: boolean }

function sameAsking(seen: Asking, now: Asking): boolean {
  return seen.prompt === now.prompt && (seen.repeats === now.repeats || (now.cut && now.repeats < seen.repeats));
}

/** sudo's pwfeedback echoes a star for each key typed after the prompt: the prompt still asks while they grow */
function withoutStars(lines: readonly string[]): string[] {
  let tail = lines.length - 1;
  while (tail >= 0 && !lines[tail]!.trim()) tail--;
  return lines.map((text, row) => row === tail ? text.replace(/([:：]) ?\*+\s*$/, "$1 ") : text);
}

/** Whether `prompt` ends a line of `lines` and the program printed text on a line below it: it asks no more. */
function printedPast(lines: readonly string[], prompt: string, columns: number): boolean {
  for (let below = lines.length - 1; below > 0; below--) {
    if (lines[below]!.trim() && secretPrompt(withoutStars(lines.slice(0, below)).join("\n"), columns) === prompt) return true;
  }
  return false;
}

/**
 * The masked prompt a terminal's screen shows now, if any (shared/secret-prompt.ts), read off its screen for
 * `pane`. `cursorKnown`: whether the screen's cursor is the program's (an attached pane). A mirrored pane's
 * repaints carry none, so its prompt counts while it is the last text; so does one not known to be attached.
 *
 * With the cursor known, a prompt whose cursor was seen on its line and then left has been answered: the program
 * printed its line break and works on, the prompt still the last text, and an answer sent again would wait in the
 * terminal for whatever reads next. A prompt whose cursor was never seen on it asks while it is the last text: a
 * script that prints its prompt with a line break and reads below it (`echo "Password:"; read -s`), or a screen
 * first seen after the answer. What was seen is one pane's: it is kept while that pane's screen is drawn again (a
 * reconnect, a phone that let the pane go while hidden), and dropped when the terminal shows another pane.
 * An unsettled redraw may reveal a prompt but may not dismiss one: a missing prompt or displaced cursor then
 * is not proof that typing is safe to keep in a draft. A `"reflow"` (herdr's own redraw for the pane's new size, which a
 * program that does not redraw leaves as its last screen) dismisses one only with the program's text printed below it:
 * herdr's redraw writes no text of its own.
 */
interface ReadTimers {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
}
const pageTimers: ReadTimers = {
  now: () => performance.now(),
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * Screen reads for a masked prompt, at most one every `gapMs`: a read asked for sooner waits out the gap, and only the
 * last one asked for then runs. A herdr-core stream comes a chunk at a time, thousands in a flood, and a read passes over
 * every row of the screen. `now` runs the read still waiting at once: whatever judges a key typed calls it first, so a
 * key is never judged on an older screen than the one parsed.
 */
export function throttledReads(gapMs: number, timers: ReadTimers = pageTimers): { read: (read: () => void) => void; now: () => void; cancel: () => void } {
  let readAt = -Infinity;
  let waiting: (() => void) | null = null;
  let timer: unknown = null;
  const cancel = (): void => {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    waiting = null;
  };
  const now = (): void => {
    const read = waiting;
    cancel();
    if (read === null) return;
    readAt = timers.now();
    read();
  };
  return {
    read(read: () => void): void {
      waiting = read;
      const wait = readAt + gapMs - timers.now();
      if (wait <= 0) now();
      else timer ??= timers.setTimeout(now, wait);
    },
    now,
    cancel,
  };
}

export function createSecretScreen(term: Parameters<typeof screenRows>[0] & { readonly cols: number }, cursorKnown: () => boolean): { read: (pane: string, settled?: boolean | "reflow") => string | null; peek: () => string | null; idle: () => boolean } {
  let seen: Asking | null = null;
  let seenOn: string | null = null;
  let active: string | null = null;
  const screen = (): { lines: string[]; starts: number[]; buffer: ReturnType<typeof screenRows> } => {
    const lines: string[] = [];
    const starts: number[] = [];
    const buffer = screenRows(term);
    // the screen only: a prompt is on its last lines, and a herdr-core pane's history (syncHistory) would
    // cost every output frame a pass over its 2,000 lines
    for (let row = buffer.baseY; row < buffer.length; row++) {
      const line = buffer.getLine(row);
      // As wide as the terminal and no wider: on the alternate screen, which herdr's attach draws on, a row keeps
      // the cells of a wider grid past the new edge, and herdr's redraw for a narrower one does not clear them
      const text = line?.translateToString(!buffer.getLine(row + 1)?.isWrapped, 0, term.cols) ?? "";
      if (line?.isWrapped && lines.length) lines[lines.length - 1] += text;
      else { lines.push(text); starts.push(row); }
    }
    return { lines, starts, buffer };
  };
  return {
    /**
     * The masked prompt the screen's text ends in, if any, judged by the text alone: nothing seen is kept or changed, so
     * a screen caught in the middle of a redraw cannot make a prompt read later look answered.
     */
    peek: (): string | null => secretPrompt(withoutStars(screen().lines).join("\n"), term.cols),
    /**
     * No prompt seen and none asking: what the next screens hold decides nothing that an earlier one of them could change,
     * so its reads may be skipped (throttledReads). Once a prompt is seen, every screen is read: whether it was answered is
     * told by the screens in between (the cursor leaving its line, a clear, a redraw).
     */
    idle: (): boolean => seen === null && active === null,
    read(pane: string, settled: boolean | "reflow" = true): string | null {
      if (pane !== seenOn) { seen = null; active = null; seenOn = pane; }
      const { lines, starts, buffer } = screen();
      const asked = withoutStars(lines);
      const prompt = secretPrompt(asked.join("\n"), term.cols);
      const dismisses = settled === true || (settled === "reflow" && active !== null && printedPast(asked, active, term.cols));
      if (!cursorKnown()) {
        if (dismisses || prompt !== null) active = prompt;
        return active;
      }
      if (prompt === null) {
        if (dismisses) { seen = null; active = null; }
        return active;
      }
      let last = asked.length - 1;
      while (last >= 0 && !asked[last]!.trim()) last--;
      const words = asked[last]!.trimEnd();
      let first = last;
      while (first > 0 && asked[first - 1]!.trimEnd() === words) first--;
      const asking: Asking = { prompt, repeats: last - first, cut: first === 0 };
      if (promptHasCursor(lines, starts, buffer.baseY + buffer.cursorY, buffer.cursorX, term.cols)) {
        seen = asking;
        active = prompt;
      } else if (seen === null || !sameAsking(seen, asking)) active = prompt;
      else if (settled === true) active = null;
      return active;
    },
  };
}
