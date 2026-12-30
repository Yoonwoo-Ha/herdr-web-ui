import { afterAll, afterEach, beforeAll, beforeEach, expect, it, type Mock, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Limits } from "./limits.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** What the maker says. `refuses` is of a sign-in that holds: of a network that is kept out, or a company's account. */
const ANSWERS = {
  tells: () => Response.json({ five_hour: { utilization: 25 } }), refuses: () => Response.json({ error: { message: "Request not allowed" } }, { status: 403 }),
  ended: () => Response.json({ error: { message: "OAuth token has been revoked." } }, { status: 403 }), waits: () => new Response("", { status: 429, headers: { "retry-after": "1200" } }), busy: () => new Response("", { status: 429 }),
  down: () => new Response("", { status: 503 }), offline: () => { throw new Error("offline"); },
} as const;
type Answer = keyof typeof ANSWERS;
/** So long nobody asks again by themselves after that answer, and so long nobody at all, whoever wants to know. */
const RESTS: Readonly<Record<Answer, readonly [itself: number, anybody: number]>> = { tells: [5, 0.5], refuses: [5, 0.5], ended: [5, 0.5], waits: [20, 20], busy: [5, 5], down: [5, 0.5], offline: [1, 0.5] };
/** Some minutes after the last look somebody looks again, or presses for it. `line`: so many ago the program drew its own numbers last; null: not since. `anew`: Ovis was started again meanwhile. */
interface Look { after: number; pressed: boolean; line: number | null; says: Answer; anew: boolean }

const root = mkdtempSync(join(tmpdir(), "limits-")), home = join(root, "home"), kept = { ...process.env }, platform = process.platform, LINE = join(home, ".herdr", "statusline-last.json");
let maker: Mock<typeof fetch>, clock: Mock<typeof Date.now>, spies: { mockRestore(): void }[];
beforeAll(() => {
  // nor is the keychain asked of whoever runs this on a Mac
  Object.defineProperty(process, "platform", { value: "linux" });
  delete process.env["CLAUDE_CONFIG_DIR"];
  process.env["HOME"] = process.env["USERPROFILE"] = home;
  for (const folder of [".claude", ".herdr"]) mkdirSync(join(home, folder), { recursive: true });
  writeFileSync(join(home, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "one", emailAddress: "one@example.com" } }));
  writeFileSync(join(home, ".claude", ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken: "key" } }));
});
afterAll(() => { Object.defineProperty(process, "platform", { value: platform }); Object.assign(process.env, kept); rmSync(root, { recursive: true, force: true }); });
beforeEach(() => {
  [maker, clock] = [spyOn(globalThis, "fetch"), spyOn(Date, "now")];
  spies = [maker, clock, spyOn(console, "warn").mockImplementation(() => {}), spyOn(fs, "fsyncSync").mockImplementation(() => {}), ...AGENTS.flatMap(({ id, limits }) => limits && id !== "claude" ? [spyOn(limits, "accounts").mockImplementation(async () => [])] : [])];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); });

const look: fc.Arbitrary<Look> = fc.record({
  after: fc.oneof(fc.integer({ min: 1, max: 12 }), fc.integer({ min: 13, max: 400 })), pressed: fc.nat(4).map((n) => n === 0),
  line: fc.oneof(fc.constant(null), fc.integer({ min: 0, max: 30 }), fc.integer({ min: 31, max: 400 })), anew: fc.nat(6).map((n) => n === 0), says: fc.constantFrom<Answer>("tells", "refuses", "refuses", "refuses", "ended", "waits", "busy", "down", "offline"),
});

/** The program draws its own numbers. */
function draws(at: number): void {
  writeFileSync(LINE, JSON.stringify({ rate_limits: { seven_day: { used_percentage: 90 } }, _herdr: { account: { id: "one" } } }));
  utimesSync(LINE, at / 1000, at / 1000);
}

it("asks a maker again no sooner than its last answer lets it, one that refuses seldom while something stands in, and then does (#4940)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(look, { minLength: 1, maxLength: 12 }), async (looks) => {
    const folder = join(root, `${++runs}`);
    mkdirSync(folder);
    let limits = new Limits(folder, () => new Set());
    let now = Date.UTC(2027, 0, 1), asked = 0, says: Answer = "tells", last: { at: number; says: Answer } | undefined, read = 0, drawn = 0, stood = 0, hasNumbers = false, isKnown = true;
    rmSync(LINE, { force: true });
    clock.mockImplementation(() => now);
    maker.mockImplementation((async () => { asked += 1; return ANSWERS[says](); }) as unknown as typeof fetch);
    for (const { after, pressed, line, says: next, anew } of looks) {
      if (anew) {
        limits = new Limits(folder, () => new Set());
        // of an account without numbers it is known only for how long its maker wants to be left alone
        if (!hasNumbers && last?.says !== "waits" && last?.says !== "busy") last = undefined;
        // a maker that could not be reached has said nothing: what it said before that is known
        isKnown &&= last?.says !== "offline";
      }
      now += after * MINUTE;
      says = next;
      if (line !== null && now - line * MINUTE > drawn) draws(drawn = now - line * MINUTE);
      const before = asked;
      await (pressed ? limits.again() : limits.whole());
      const did = asked - before, stands = drawn > 0 && now - drawn < 6 * HOUR && drawn >= read, told = `asked ${did} times ${last ? (now - last.at) / MINUTE : 0} minutes after it ${last?.says}`;
      const [itself, anybody] = last ? RESTS[last.says] : [0, 0], rests = pressed ? anybody : last?.says === "refuses" && stands ? 360 : itself;
      const may = !last || now - last.at >= rests * MINUTE;
      expect(did, told).toBeLessThanOrEqual(may ? 1 : 0);
      // numbers that the program itself has just drawn do for a while, and what stood in at the last look until the next one is due
      const does = now - (stands ? drawn : stood) < 5 * MINUTE;
      if (may && (pressed || (isKnown && !does))) expect(did, told).toBe(1);
      if (stands && !did) stood = now;
      if (did) { last = { at: now, says: next }; isKnown = true; if (next === "tells") read = now; }
      hasNumbers ||= read > 0 || stands;
    }
  }), {
    numRuns: 200,
    // a network where it is refused at any time, with the numbers of the status line for an hour
    examples: [[Array.from({ length: 12 }, (_, i): Look => ({ after: 5, pressed: false, line: i === 0 ? 10 : null, says: "refuses", anew: false }))]],
  });
});

it("knows after a restart what a maker said last, whichever of two Ovis on one folder it said that to: one that refuses is left alone (#4940)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(fc.tuple(fc.constantFrom<0 | 1>(0, 1), look), { minLength: 1, maxLength: 8 }), fc.integer({ min: 21, max: 500 }), async (looks, later) => {
    const folder = join(root, `both-${++runs}`), begin = (): Limits => new Limits(folder, () => new Set());
    mkdirSync(folder);
    rmSync(LINE, { force: true });
    let now = Date.UTC(2027, 0, 1), drawn = 0, says: Answer = "tells", last: { at: number; says: Answer } = { at: now, says }, asked = 0;
    clock.mockImplementation(() => now);
    maker.mockImplementation((async () => { asked += 1; last = { at: now, says }; return ANSWERS[says](); }) as unknown as typeof fetch);
    const both = [begin(), begin()] as [Limits, Limits];
    // each knows its numbers
    for (const one of both) await one.whole();
    for (const [who, { after, pressed, line, says: next, anew }] of looks) {
      now += after * MINUTE;
      says = next;
      if (line !== null && now - line * MINUTE > drawn) draws(drawn = now - line * MINUTE);
      if (anew) both[who] = begin();
      await (pressed ? both[who].again() : both[who].whole());
    }
    // the program's own numbers stand in: newer than all that is known, and not so new that they alone would do
    now += later * MINUTE;
    draws(now - 6 * MINUTE);
    const { at, says: said } = last;
    asked = 0;
    await begin().whole();
    expect(asked, `asked ${asked} times ${(now - at) / MINUTE} minutes after it ${said}`).toBe(said === "refuses" && now - at < 6 * HOUR ? 0 : 1);
  }), {
    examples: [
      // one is told the numbers, and the other one a moment later that nobody is
      [[[1, { after: 1, pressed: false, line: null, says: "tells", anew: false }], [0, { after: 5, pressed: false, line: null, says: "tells", anew: false }], [1, { after: 1, pressed: false, line: null, says: "refuses", anew: false }]], 30],
      // one hears that nobody is told them, and for the other one those of the program do a moment later
      [[[1, { after: 6, pressed: false, line: null, says: "refuses", anew: false }], [0, { after: 1, pressed: false, line: 0, says: "tells", anew: false }]], 30],
    ],
  });
});
