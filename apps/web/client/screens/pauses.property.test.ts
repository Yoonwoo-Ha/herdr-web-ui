import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { Pane } from "../../../../packages/wire/v1.ts";
import { PAUSE_MS, standing, type Stood } from "./pauses.ts";

const WORKS: Partial<Pane> = { status: "working" }, RESTS: Partial<Pane> = { status: "idle" };
/** What its PC tells of an agent, so many milliseconds after the word before. `rested`: for how long it has been so by then, null where nobody knows. `looks`: how much later the list is drawn again with nothing new. */
const word = fc.record({
  after: fc.oneof(fc.integer({ min: 0, max: PAUSE_MS - 1 }), fc.integer({ min: 0, max: 3 * PAUSE_MS })),
  is: fc.constantFrom<Partial<Pane>>(WORKS, WORKS, WORKS, RESTS, RESTS, RESTS, { status: "done" }, { status: "blocked" }, { status: "unknown" }, { ...RESTS, failed: true }, { ...RESTS, backgroundCount: 2 }, { ...WORKS, background: true }),
  rested: fc.constantFrom(null, 0, 0, 300, 3_600_000), agent: fc.constantFrom("claude", "claude", "claude", "codex"), looks: fc.array(fc.integer({ min: 0, max: PAUSE_MS + 1 }), { maxLength: 2 }),
});
type Word = typeof word extends fc.Arbitrary<infer One> ? One : never;
interface Told { pane: Pane; at: number; /** Since when it is so, as far as is known. */ from: number }

const works = ({ pane }: Told): boolean => pane.status === "working" && !pane.background, rests = ({ pane }: Told): boolean => pane.status === "idle" && !pane.failed && !pane.backgroundCount;
/** How long a rest right behind work lasted that ends before `to`; null where the word before `to` is none. */
function pauseBefore(all: readonly Told[], to: number, end: number): { begins: number; ms: number } | null {
  let begins = to;
  while (begins > 0 && rests(all[begins - 1]!)) begins--;
  return begins < to && begins > 0 && works(all[begins - 1]!) ? { begins, ms: end - all[begins]!.from } : null;
}
/** What the list has to show, from all that was told: at work as long as each rest was over in time, and since when that work goes on. */
function wanted(told: readonly Told[], now: number): Pick<Pane, "status" | "since"> {
  const agent = told.at(-1)!.pane.agent!.id, all = told.slice(told.findLastIndex(({ pane }) => pane.agent!.id !== agent) + 1), last = all.at(-1)!;
  const pause = rests(last) ? pauseBefore(all, all.length, now) : null, isPaused = pause !== null && pause.ms < PAUSE_MS;
  if (!isPaused && !works(last)) return { status: last.pane.status, since: last.pane.since };
  let at = isPaused ? pause.begins - 1 : all.length - 1, { since } = all[at]!.pane;
  for (;;) {
    while (at > 0 && works(all[at - 1]!)) at--;
    const before = pauseBefore(all, at, all[at]!.at);
    if (!before || before.ms >= PAUSE_MS) return { status: "working", since };
    at = before.begins - 1;
    ({ since } = all[at]!.pane);
  }
}

/** Tells the list each word and draws it again now and then; answers what it shows each time beside what it has to. */
function shownOver(words: readonly Word[]): { shows: Pick<Pane, "status" | "since">[]; has: Pick<Pane, "status" | "since">[] } {
  const told: Told[] = [], shows: Pick<Pane, "status" | "since">[] = [], has: Pick<Pane, "status" | "since">[] = [];
  let now = 1_700_000_000_000, stood: Stood | undefined;
  for (const { after, is, rested, agent, looks } of words) {
    now += after;
    const pane: Pane = { kind: "pane", id: "p", term: "t", title: "A", folder: "/", agent: { id: agent, name: agent }, status: "idle", ...is, ...rested === null ? {} : { since: now - rested } };
    told.push({ pane, at: now, from: now - (rested ?? 0) });
    for (const later of [0, ...looks]) {
      now += later;
      stood = standing(stood, pane, now);
      shows.push({ status: stood.shown.status, since: stood.shown.since });
      has.push(wanted(told, now));
    }
  }
  return { shows, has };
}

test("An agent stands at work, and since the same time, through each rest of less than 15 seconds, and whatever else ends its work is shown at once (#6994)", () => {
  const step = (after: number, is: Partial<Pane>, looks: number[] = []): Word => ({ after, is, rested: 0, agent: "claude", looks });
  fc.assert(fc.property(fc.array(word, { minLength: 1, maxLength: 12 }), (words) => {
    const { shows, has } = shownOver(words);
    expect(shows).toEqual(has);
  }), { examples: [
    // it pauses between two steps, twice, and then it has ended
    [[step(0, WORKS), step(60_000, RESTS, [700]), step(700, WORKS), step(30_000, RESTS, [14_999, 1])]],
    [[step(0, WORKS), step(5_000, RESTS), step(2_000, { status: "done" })]],
  ] });
});

test("No pause goes on for more than 15 seconds after the list was drawn last, however far somebody has set the clock of the device back meanwhile (#8891)", () => {
  const pane = (is: Partial<Pane>): Pane => ({ kind: "pane", id: "p", term: "t", title: "A", folder: "/", agent: { id: "claude", name: "claude" }, status: "idle", ...is });
  fc.assert(fc.property(fc.array(fc.record({ goes: fc.integer({ min: 0, max: PAUSE_MS }), back: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 1e11 })) }), { maxLength: 5 }), (all) => {
    let now = 1_700_000_000_000, stood = standing(standing(undefined, pane(WORKS), now), pane(RESTS), now);
    for (const { goes, back } of all) stood = standing(stood, pane(RESTS), now += goes - back);
    // so long at most the list waits until it is drawn again
    expect((stood.until ?? now) - now).toBeLessThanOrEqual(PAUSE_MS);
    expect(standing(stood, pane(RESTS), now + PAUSE_MS).shown.status).toBe("idle");
  }), { examples: [[[{ goes: 2_000, back: 3_600_000 }]]] });
});
