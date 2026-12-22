import type { ProcessInfo } from "../herdr/client.ts";

/**
 * What the agent's input box shows: our text alone, our text with something typed after it, neither (an empty box
 * included), or a screen that could not be read.
 */
export type BoxLook = "ours" | "more" | "other" | "unread";

/**
 * Codex on Windows gets no paste. The console hands it our text as single keys, and it works through about one every
 * 3.4 ms (0.179.0: 11 characters showed after 0.2 s, 400 after 1.4 s, 1200 after 4.5 s). It shows them once they have
 * stopped for 60 ms, and until 120 ms after the last one it takes an Enter for a line of the text: the message then stays
 * in the box, and the next one joins it. No pause fits every length, so the Enter waits for the box.
 */
const KEYS_ON: ReadonlyMap<string, NodeJS.Platform> = new Map([["codex", "win32"]]);
export const hostTakesKeys = (): boolean => [...KEYS_ON.values()].includes(process.platform);
export const takesKeysOn = (agent: string | null, platform: NodeJS.Platform): boolean => agent !== null && KEYS_ON.get(agent) === platform;
/** `processes`: the pane's. This PC's system says nothing about one on another PC: `far` is there where that one is Windows (far-program.ts). */
export const takesKeys = (agent: string | null, processes: ProcessInfo | undefined): boolean =>
  processes?.other_machine ? processes.far !== undefined && takesKeysOn(agent, "win32") : takesKeysOn(agent, process.platform);

/** How long the box may take to show our text: three times what was measured for a character, and a start. */
const SHOW_START_MS = 5_000;
const SHOW_CHARACTER_MS = 10;
/** The page waits 90 s for its answer, and a send may start as late as 45 s after it (SUBMIT_TIMEOUT_MS). */
export const SHOW_MAX_MS = 40_000;
/** How long the box may take to let our text go after the Enter. */
export const LEAVE_MS = 2_000;
export const KEYED_POLL_MS = 50;

const pause = (ms: number): Promise<void> => Bun.sleep(ms);

/** The two waits around the one Enter of a text that arrives as keys. Neither presses anything. */
export class KeyedPaste {
  /**
   * `look` reads the box. `still`: the send may go on, and nobody else has typed into the pane since the text; false ends
   * the wait before the Enter.
   */
  constructor(private readonly look: () => Promise<BoxLook>, private readonly still: () => boolean,
    private readonly now: () => number = () => performance.now(), private readonly wait: (ms: number) => Promise<void> = pause) {}

  /** Before the Enter: whether the box came to show our text whole. The keys have then stopped for 60 ms. */
  async shown(characters: number): Promise<boolean> {
    const until = this.now() + Math.min(SHOW_MAX_MS, SHOW_START_MS + characters * SHOW_CHARACTER_MS);
    while (this.still()) {
      if (await this.look() === "ours") return this.still();
      const left = until - this.now();
      if (left <= 0) return false;
      await this.wait(Math.min(KEYED_POLL_MS, left));
    }
    return false;
  }

  /** After the Enter: `other` once two looks in a row found our text gone, as one can fall into a redraw. Else the last look. */
  async left(): Promise<BoxLook> {
    const until = this.now() + LEAVE_MS;
    let before: BoxLook = "unread";
    for (;;) {
      const seen = await this.look();
      if (seen === "other" && before === "other") return seen;
      const left = until - this.now();
      // one look alone is no proof that it went
      if (left <= 0) return seen === "other" ? "unread" : seen;
      before = seen;
      await this.wait(Math.min(KEYED_POLL_MS, left));
    }
  }
}
