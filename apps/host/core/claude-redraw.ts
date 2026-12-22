/**
 * One look at Claude's screen before a write. `redrawing`: it was read in the middle of a redraw and says neither yes
 * nor no. `refused` is an answer: a card, a dialog, a person's words, another conversation.
 */
export type ClaudeInputLook = "ready" | "redrawing" | "refused";

/** What one plain read shows where Claude's input box is, told without its colours. */
export type ClaudeBox =
  /** a card, a dialog or a masked prompt: something waits for a person there */
  | "waits"
  /** words in no `❯` box, as `! command`, or a draft taller than the pane */
  | "foreign"
  /** a paste or a picture, folded into its placeholder */
  | "folded"
  /** other words behind the `❯`: a draft, our message, or Claude's own suggestion */
  | "words"
  /** the prompt alone */
  | "empty"
  /** no box, or one with nothing in it yet; also words behind the prompt of a Claude that draws no box */
  | "none";

/** One look: what its plain reads showed, and what is known of the box on the last of them. */
export interface ClaudeLook {
  /** The write it is for: the paste, or the Enter after it. */
  readonly at: "paste" | "Enter";
  /** The write goes over a box the person saw and agreed to, whatever is in it. */
  readonly over?: boolean;
  readonly reads: readonly ClaudeBox[];
  /** The last reads agree on a box Claude has drawn whole. */
  readonly settled: boolean;
  /** Whether a person typed the words in it, by their colours. Null: the colours could not be checked. */
  readonly typed: boolean | null;
  /** It holds exactly what this write is about: our message, or the box the person agreed to. */
  readonly holds: boolean;
  /** A missing box is no answer: an earlier look of this write met a redraw. */
  readonly again: boolean;
}

/** What a look says. The order is the point: what stops a send is asked before whether the picture still changes. */
export function claudeLookSays({ at, over = false, reads, settled, typed, holds, again }: ClaudeLook): ClaudeInputLook {
  // known without colours, so any one read is enough. After the paste only what waits for a person is: words in our place may go
  if (reads.some((box) => box === "waits" || (at === "paste" && !over && (box === "foreign" || box === "folded")))) return "refused";
  if (!settled) return "redrawing";
  if (holds) return "ready";
  // nothing but the message itself says that the paste is there: not an empty box, nor half of it
  if (at === "Enter") return "redrawing";
  if (over || typed) return "refused";
  // without a box there are no colours to check
  return (reads.at(-1) === "none" ? again : typed === null) ? "redrawing" : "ready";
}

/**
 * What one whole check says: its looks at the screen and its target. `rewritten`: only a record Claude wrote again stopped
 * it (claudeWriteTarget), which the next check reads anew, as it does a screen that was redrawn.
 */
export function claudeCheckSays(passed: boolean, look: ClaudeInputLook, rewritten: boolean): ClaudeInputLook {
  if (passed) return "ready";
  return look === "redrawing" || rewritten ? "redrawing" : "refused";
}

/** How long one send waits in all for Claude to finish drawing, its paste and its Enter together. */
export const REDRAW_WAIT_MS = 1_000;
/** Between two looks. Real redraws were over 39 and 74 ms after the look that met them. */
export const REDRAW_POLL_MS = 40;

const pause = (ms: number): Promise<void> => Bun.sleep(ms);
const EMPTY_BOX = "❯";
const compact = (box: string): string => box.replace(/\s+/gu, "");

/**
 * One send's wait for Claude to finish drawing, and what the input box showed meanwhile. herdr-core asks a write's
 * check up to three times, and all of a send's checks draw on the same second.
 */
export class ClaudeRedraw {
  /** An earlier look of this write met a redraw: to a later one, a missing box is no answer. */
  waited = false;
  /** What stood above the empty prompt before the paste, of a Claude that draws for a screen reader (claudeReaderPast). */
  past: readonly string[] | undefined;
  /** The paste went into a box, seen whole and with nothing typed in it, and not to a Claude whose box was not on the screen. */
  intoBox = false;
  private left = REDRAW_WAIT_MS;
  private bare = EMPTY_BOX;
  /** The words the box showed since the paste: null for none, false for more than one kind. */
  private words: string | false | null = null;

  constructor(private readonly now: () => number = () => performance.now(), private readonly wait: (ms: number) => Promise<void> = pause) {}

  /** The box as the paste found it, with nothing typed in it: empty, or Claude's own tip. */
  untyped(box: string | null): void {
    this.intoBox = box !== null;
    if (box !== null) this.bare = compact(box);
  }

  /** The box on one read after the paste. `typed`: whether its colours tell its words from Claude's own; null if they cannot. */
  shows(box: string | null, typed: boolean | null = null): void {
    if (!box || typed === false) return;
    const words = compact(box);
    if (words === EMPTY_BOX || (!typed && words === this.bare)) return;
    this.words = this.words === null || this.words === words ? words : false;
  }

  /**
   * Whether the box showed these words and no others since the paste. Claude's `[Pasted text #1 +2 lines]` names only a
   * line count, so another paste can match ours: it counts only while nothing else was seen in its place.
   */
  only(box: string | null): boolean {
    return box !== null && this.words === compact(box);
  }

  /**
   * `check` is every check the write rests on, asked whole each time. `still` says whether the send may go on: asked
   * before each new look, and once a write that waited passes. False (cancelled, another target, somebody typed) ends it.
   */
  async passes(check: () => Promise<ClaudeInputLook>, still: () => boolean): Promise<boolean> {
    let look = await check();
    if (look !== "redrawing") return look === "ready" && (!this.waited || still());
    this.waited = true;
    const until = this.now() + this.left;
    while (look === "redrawing") {
      const left = until - this.now();
      if (left <= 0 || !still()) break;
      await this.wait(Math.min(REDRAW_POLL_MS, left));
      if (!still()) break;
      look = await check();
    }
    this.left = Math.max(0, until - this.now());
    return look === "ready" && still();
  }
}
