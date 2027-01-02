/**
 * Whose turn it is in a page that a person and an agent have together (browser-control.ts). Nobody has to say so.
 *
 * Whoever does something there has the page with that: a person at once, whatever its agent does there just then, and the agent again
 * once they have left the page alone for a while (`KEEPS`), or have said something to it. While they are in the middle of something, as
 * with a button down, or with a question of the page that they have not answered, they have not left it alone.
 *
 * Some pages wait for a word of theirs instead. One that they took by a button, as older screens have it, goes back as they press the
 * next one. One that they opened themselves, and one that its agent handed over to them, they may leave to an agent by a button too,
 * or by saying something to it: that may be that they are done.
 */
import { type ControlAction, PERSON_HOLD_MS, PERSON_LOOK_MS, PERSON_WRITE_MS } from "../../../../packages/protocol/browser-control.ts";
import type { ControlledPage } from "./controlled-page.ts";
import { type Control, taken } from "./page-control.ts";

/** How long a person keeps the page after something that they do there. */
export interface Keeps {
  readonly ms: number;
  /** it is theirs with that, if it was not yet */
  readonly begins: boolean;
  /** they only look: the page is as it was */
  readonly looks: boolean;
  /** another part of it is seen since */
  readonly moves?: true;
  /** a button is down with that, or none is any more: as long as one is, nothing else that they do makes it theirs for less */
  readonly button?: "down" | "up";
}
const does = (ms: number, begins = true): Keeps => ({ ms, begins, looks: false }), looks = (ms: number, begins: boolean): Keeps => ({ ms, begins, looks: true });
/** While they are in the middle of it: what ends that may be lost with their connection. */
const AMID_MS = 60_000;
/**
 * A press (`deed`), what they write, what they are in the `middle` of with a button down, what goes `on` with that and what ends it, and a list that is `open` for them. A turn of the
 * `wheel` shows them another part of the page, and a `copy` of what is marked there nothing new. And what is on its `way` there, as a mouse that only
 * goes over the page, takes it from nobody, and keeps it from nobody either: one that lies on a desk may tremble.
 */
export const KEEPS = { deed: does(PERSON_HOLD_MS), write: does(PERSON_WRITE_MS), middle: { ...does(AMID_MS), button: "down" }, on: { ...does(AMID_MS, false), button: "down" }, end: { ...does(PERSON_HOLD_MS, false), button: "up" }, open: does(AMID_MS, false), wheel: { ...looks(PERSON_LOOK_MS, true), moves: true }, copy: looks(PERSON_LOOK_MS, true), way: looks(0, false) } as const;

/** What the page asks of whoever has it. */
const asksOf = (page: ControlledPage): readonly (string | undefined)[] => [page.dialog()?.id, page.file()?.id];
/** Whether the page asks something that came up as the person used it: what somebody else would answer is not theirs. */
const asksThem = ({ page, askedBefore }: Control): boolean => page !== null && asksOf(page).some((id, nth) => id !== undefined && id !== askedBefore[nth]);

/** What turns in a page need of those who keep it. */
export interface Turning {
  readonly now: () => number;
  /** something of that is another one by now: whoever shows the page is told, or waits for it */
  readonly changed: (control: Control) => void;
  /** the number of the change that is told of next */
  readonly next: () => number;
  /** nobody is there to go on in it: its pane or its panel is gone */
  readonly isLeft: (control: Control) => boolean;
  /** it is its agent's again */
  readonly returned: (control: Control) => void;
}

export class Turns {
  constructor(private readonly around: Turning) {}

  /** Whether a person has the page now. */
  isTheirs(control: Control): boolean {
    this.lapse(control);
    return control.holder === "person";
  }

  /** It is the person's from this call on, until `until`; one that waits for their word does so whatever they do in it. */
  holds(control: Control, until: number, how: ControlAction = { by: "person", kind: "take-over", at: this.around.now() }): void {
    const has = this.isTheirs(control);
    if (!has) for (const tool of control.cdp.values()) tool.pause();
    if (!has || how.kind === "hand-over") Object.assign(control, { holder: "person", lastAction: how, heldAt: this.around.next() } satisfies Partial<Control>);
    control.turn += 1;
    control.going?.ends("stopped");
    control.inflight?.abort();
    if (control.personUntil !== Infinity) control.personUntil = until;
    this.arms(control);
    this.around.changed(control);
  }
  /** The panel hears when the page goes back to the agent, though nothing else changes then. */
  arms(control: Control): void {
    clearTimeout(control.release);
    if (control.personUntil === Infinity) return;
    control.release = setTimeout(() => this.lapse(control), Math.max(0, control.personUntil - this.around.now()) + 50);
    control.release.unref?.();
  }

  /**
   * A person does that in the page, and nobody had to say so before: it is theirs with that, and for as long after it as that keeps it,
   * unless it waits for their word. Answers whether it is. `rests`: no agent is at work there.
   */
  uses(control: Control, page: ControlledPage, { ms, begins, looks, moves, button }: Keeps, rests: boolean): boolean {
    const has = this.isTheirs(control) && taken(control), leaves = this.around.now() + ms;
    // with the page a tool of its agent's loses its connection: to look around is not worth that
    if (!has && (!begins || (looks && !rests && control.cdp.size > 0))) return false;
    // nobody's until now, it is theirs to leave to any agent, as one that they opened is
    if (begins && !looks && control.keyHash === null) {
      control.opened ??= page.url();
      control.driven = false;
    }
    if (button) control.pressedUntil = button === "down" ? leaves : 0;
    control.leftAt = Math.max(leaves, control.pressedUntil, has && looks ? control.leftAt : 0);
    if (!has) {
      Object.assign(control, { inUse: true, askedBefore: asksOf(page) } satisfies Partial<Control>);
      this.holds(control, control.leftAt);
      control.usedAt = control.turn;
    } else if (control.inUse) {
      control.personUntil = control.leftAt;
      this.arms(control);
    }
    control.unused = 0;
    if (moves) control.seen = { ...control.seen, moved: true };
    if (begins && !looks) Object.assign(control, { deeds: control.deeds + 1, told: false } satisfies Partial<Control>);
    return true;
  }

  /** The hold of a page they only used lapses once the person has left it alone long enough, and has answered what it asked them; whoever waits on the panel hears it. Where its pane or its panel went meanwhile it stays theirs: nobody is there to go on. */
  lapse(control: Control): void {
    if (control.holder !== "person" || this.around.now() < control.personUntil || (control.inUse && asksThem(control))) return;
    if (!control.inUse || !this.around.isLeft(control)) return this.gives(control);
    Object.assign(control, { inUse: false, personUntil: Infinity } satisfies Partial<Control>);
    this.around.changed(control);
  }
  /** It is the agent's again. */
  gives(control: Control): void {
    Object.assign(control, { holder: "agent", personUntil: 0, inUse: false, told: false, pressedUntil: 0, returns: control.returns + 1 } satisfies Partial<Control>);
    clearTimeout(control.release);
    // a tool heard nothing since the person took the page, and what it knew of it is old: it connects anew
    for (const socket of [...control.cdp.keys()]) socket.close("The page is yours again. Connect anew.");
    this.around.returned(control);
  }
}
