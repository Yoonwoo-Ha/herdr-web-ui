import { afterAll, afterEach, beforeEach, expect, it, type Mock, spyOn } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS } from "../agents/index.ts";
import { fc } from "../protocol/property.test-helpers.ts";
import { Limits } from "./limits.ts";

const root = mkdtempSync(join(tmpdir(), "limits-late-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Each case plays its own. */
let maker: Mock<typeof fetch>, clock: Mock<typeof Date.now>, sleeps: Mock<typeof Bun.sleep>, spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  [maker, clock, sleeps] = [spyOn(globalThis, "fetch"), spyOn(Date, "now"), spyOn(Bun, "sleep")];
  spies = [
    maker, clock, sleeps, spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal), spyOn(console, "warn").mockImplementation(() => {}), spyOn(fs, "fsyncSync").mockImplementation(() => {}),
    ...AGENTS.flatMap(({ id, limits }) => limits ? [spyOn(limits, "accounts").mockImplementation(async () => id === "codex" ? [{ ids: ["codex:one"], name: "one@example.com", workspace: null, key: async () => ({ key: "key" }) }] : [])] : []),
  ];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); });

const turn = (): Promise<void> => new Promise((done) => setImmediate(done));
/** The disk has a time of its own, which no few turns tell: on a busy PC they are over before a file is read. So the end of this is far off, and only for what never comes. */
async function until(is: () => boolean, what: string): Promise<void> {
  for (let turns = 0; !is(); turns++) { if (turns === 1_000_000) throw new Error(`waited in vain until ${what}`); await turn(); }
}

const SECOND = 1_000, MINUTE = 60 * SECOND;
/** What its maker says of the resets, and how long it wants to be left alone by that. */
const ANSWERS = {
  tells: () => [Response.json({ credits: [] }), 0], nonsense: () => [Response.json("no"), 0], down: () => [new Response("", { status: 503 }), 0], busy: () => [new Response("", { status: 429 }), 5 * MINUTE],
  waits: (wait) => [new Response("", { status: 429, headers: { "retry-after": `${wait}` } }), wait * SECOND], until: (wait, now) => [new Response("", { status: 503, headers: { "retry-after": new Date(now + wait * SECOND).toUTCString() } }), wait * SECOND],
} as const satisfies Record<string, (wait: number, now: number) => readonly [Response, number]>;

let homes = 0;
it("leaves a maker alone for as long as it says, also where that comes after its numbers were shown and Ovis was started again since, and then asks (#8892)", async () => {
  // in seconds. `later`: the next look, after that answer or about when what it says is over
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]), fc.integer({ min: 0, max: 14 }), fc.integer({ min: 1, max: 7_200 }), fc.oneof(fc.record({ from: fc.constant<"answer" | "end">("answer"), later: fc.integer({ min: 0, max: 900 }) }), fc.record({ from: fc.constant<"answer" | "end">("end"), later: fc.integer({ min: -10, max: 60 }) })), fc.boolean(), fc.boolean(), async (says, comes, wait, { from, later }, pressed, anew) => {
    const folder = join(root, `${++homes}`), begins = Date.UTC(2027, 0, 1), begin = (): Limits => new Limits(folder, () => new Set());
    mkdirSync(folder);
    let now = begins, asked = 0, rest = 0, told = 0, looks = 0;
    const waits: { at: number; over: () => void }[] = [], after = (ms: number): Promise<void> => new Promise((over) => { waits.push({ at: now + ms, over }); });
    clock.mockImplementation(() => now);
    sleeps.mockImplementation((ms) => after(Number(ms)));
    maker.mockImplementation((async (url: string) => {
      asked += 1;
      // a reset is left at the first look alone: at the next ones nobody asks until when
      if (!url.endsWith("/rate-limit-reset-credits")) return Response.json({ rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000 } }, rate_limit_reset_credits: { available_count: asked > 1 ? 0 : 1 } });
      await after(comes * SECOND);
      const [answer, ms] = ANSWERS[says](wait, now);
      rest = ms;
      return answer;
    }) as unknown as typeof fetch);
    /** Time goes on to there for whatever waits for it, and with each that is over comes all that it leads to, as nothing is read from the disk for that. */
    const goes = async (to: number): Promise<void> => {
      for (let next; (next = waits.filter(({ at }) => at <= to).sort((a, b) => a.at - b.at)[0]); await turn()) { waits.splice(waits.indexOf(next), 1); now = next.at; next.over(); }
      now = to;
    };
    const look = async (by: Promise<unknown>): Promise<void> => { looks += 1; try { await by; } finally { looks -= 1; } };
    try {
      let limits = begin();
      void look(limits.whole().then(() => { told = now; }));
      await until(() => waits.length === 2 || told > 0, "the list of resets was asked for");
      await goes(begins + Math.min(comes, 5) * SECOND);
      await until(() => told > 0, "the numbers were told");
      expect(told).toBe(begins + Math.min(comes, 5) * SECOND);
      await goes(begins + 15 * SECOND);
      expect(limits.now()).toMatchObject([{ agent: "codex", windows: [{ used: 0.4 }], problem: null }]);

      // a look is one at the maker five minutes after the last reading, and one that somebody asks for after half a minute
      const next = Math.max(told + (pressed ? 0.5 : 5) * MINUTE, begins + comes * SECOND + rest);
      now = Math.max(now, (from === "end" ? next : now) + later * SECOND);
      if (anew) limits = begin();
      const before = asked;
      await look(pressed ? limits.again() : limits.whole());
      expect(asked - before, `${(now - begins) / SECOND} s after the first look`).toBe(now >= next ? 1 : 0);
    } finally {
      // one that failed is still at it, and would ask the maker of the next one
      await until(() => { for (const { over } of waits.splice(0)) over(); return looks === 0; }, "nothing of this case went on");
      await turn();
    }
  }), { examples: [["waits", 6, 3_600, { from: "answer", later: 60 }, true, false], ["waits", 6, 3_600, { from: "answer", later: 400 }, false, true]] });
});
