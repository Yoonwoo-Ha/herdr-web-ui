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

/** Time goes on only as a test says, for whatever waits for it. */
let now = 0, waits: { at: number; over: () => void }[] = [], asked: string[] = [], list: () => Promise<Response>, spies: { mockRestore(): void }[] = [];
const after = (ms: number): Promise<void> => new Promise((over) => waits.push({ at: now + ms, over })), turn = (): Promise<void> => new Promise((done) => setImmediate(done));
async function goes(to: number): Promise<void> {
  for (let next; (next = waits.filter(({ at }) => at <= to).sort((a, b) => a.at - b.at)[0]);) {
    waits = waits.filter((one) => one !== next);
    now = next.at;
    next.over();
    for (let turns = 0; turns < 4; turns++) await turn();
  }
  now = to;
}
beforeEach(() => {
  const maker: Mock<typeof fetch> = spyOn(globalThis, "fetch");
  maker.mockImplementation((async (url: string) => {
    asked.push(url);
    // a reset is left at the first look alone: at the next ones nobody asks until when
    return url.endsWith("/rate-limit-reset-credits") ? await list() : Response.json({ rate_limit: { primary_window: { used_percent: 40, limit_window_seconds: 18_000 } }, rate_limit_reset_credits: { available_count: asked.length > 1 ? 0 : 1 } });
  }) as unknown as typeof fetch);
  spies = [
    maker, spyOn(Date, "now").mockImplementation(() => now), spyOn(Bun, "sleep").mockImplementation((ms) => after(Number(ms))), spyOn(AbortSignal, "timeout").mockImplementation(() => new AbortController().signal), spyOn(console, "warn").mockImplementation(() => {}), spyOn(fs, "fsyncSync").mockImplementation(() => {}),
    ...AGENTS.flatMap(({ id, limits }) => limits ? [spyOn(limits, "accounts").mockImplementation(async () => id === "codex" ? [{ ids: ["codex:one"], name: "one@example.com", workspace: null, key: async () => ({ key: "key" }) }] : [])] : []),
  ];
});
afterEach(() => { for (const spy of spies) spy.mockRestore(); });

const SECOND = 1_000, MINUTE = 60 * SECOND;
/** What its maker says of the resets, and how long it wants to be left alone by that. */
const ANSWERS = {
  tells: () => [Response.json({ credits: [] }), 0], nonsense: () => [Response.json("no"), 0], down: () => [new Response("", { status: 503 }), 0], busy: () => [new Response("", { status: 429 }), 5 * MINUTE],
  waits: (wait) => [new Response("", { status: 429, headers: { "retry-after": `${wait}` } }), wait * SECOND], until: (wait) => [new Response("", { status: 503, headers: { "retry-after": new Date(now + wait * SECOND).toUTCString() } }), wait * SECOND],
} as const satisfies Record<string, (wait: number) => readonly [Response, number]>;

let homes = 0;
it("leaves a maker alone for as long as it says, also where that comes after its numbers were shown and Ovis was started again since, and then asks (#8892)", async () => {
  // in seconds. `later`: the next look, after that answer or about when what it says is over
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(ANSWERS) as (keyof typeof ANSWERS)[]), fc.integer({ min: 0, max: 14 }), fc.integer({ min: 1, max: 7_200 }), fc.oneof(fc.record({ from: fc.constant<"answer" | "end">("answer"), later: fc.integer({ min: 0, max: 900 }) }), fc.record({ from: fc.constant<"answer" | "end">("end"), later: fc.integer({ min: -10, max: 60 }) })), fc.boolean(), fc.boolean(), async (says, comes, wait, { from, later }, pressed, anew) => {
    const folder = join(root, `${++homes}`), begins = Date.UTC(2027, 0, 1), begin = (): Limits => new Limits(folder, () => new Set());
    mkdirSync(folder);
    [now, waits, asked] = [begins, [], []];
    let rest = 0;
    list = async () => { await after(comes * SECOND); const [answer, ms] = ANSWERS[says](wait); rest = ms; return answer; };
    let limits = begin(), told = 0;
    void limits.whole().then(() => { told = now; });
    for (let turns = 0; turns < 2_000 && waits.length < 2; turns++) await turn();
    await goes(begins + 15 * SECOND);
    expect(told).toBe(begins + Math.min(comes, 5) * SECOND);
    expect(limits.now()).toMatchObject([{ agent: "codex", windows: [{ used: 0.4 }], problem: null }]);

    // a look is one at the maker five minutes after the last reading, and one that somebody asks for after half a minute
    const next = Math.max(told + (pressed ? 0.5 : 5) * MINUTE, begins + comes * SECOND + rest);
    now = Math.max(now, (from === "end" ? next : now) + later * SECOND);
    if (anew) limits = begin();
    const before = asked.length;
    await (pressed ? limits.again() : limits.whole());
    expect(asked.length - before, `${(now - begins) / SECOND} s after the first look`).toBe(now >= next ? 1 : 0);
  }), { examples: [["waits", 6, 3_600, { from: "answer", later: 60 }, true, false], ["waits", 6, 3_600, { from: "answer", later: 400 }, false, true]] });
});
