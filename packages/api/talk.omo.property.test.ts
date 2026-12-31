import { expect, it, setSystemTime } from "bun:test";
import { readFileSync } from "node:fs";
import { fc } from "../protocol/property.test-helpers.ts";
import { Chats } from "./chats.ts";
import { stateOf } from "./core.ts";
import { Questions } from "./questions.ts";
import { Receipts } from "./receipts.ts";
import type { Input, Runtime } from "./runtime.ts";
import { inNoTime, pane } from "./talk.fixture.ts";
import { Talk } from "./talk.ts";
import { Turns } from "./turns.ts";

const screen = (name: string): string => Bun.stripANSI(readFileSync(new URL(`../agents/omo/recordings/${name}.ansi`, import.meta.url), "utf8"));
const recorded = ["5.1.188-pending-56", "5.1.200-pending-61", "5.1.200-pending-dash-61", "5.1.200-pending-two-61"].map(screen);
const pendingScreens = [...recorded, recorded[3]!.replace("Question pending (2 unanswered)", "2 questions pending"), recorded[1]!.replace(/\n\[ [^]*?own answer… \]/, "\n[ own answer… ]")];
const works = screen("5.1.188-working-56"), form = screen("5.1.188-one-56");
const draft = (view: string, words: string): string => view.replace(/^❯.*$/m, () => `❯ ${words}`);

function asking(show: (after: number) => string) {
  const typed: Input[] = [], none = (): never => { throw new Error("Only the current pane"); };
  const runtime: Runtime = {
    kind: "herdr-core", read: none, change: none, open: none, watched: none, seen: none,
    running: async () => ({ folder: "/shop", processes: [], session: null }),
    screen: async () => show(typed.length), history: async () => show(typed.length),
    state: async () => stateOf({ address: "p", state: "live", cwd: "/shop", labels: {}, records: {}, turn: typed.length < 2 ? 1 : 2,
      status: { app: "omo", state: typed.length < 2 ? "blocked" : "working", kind: "question" } }, new Map()),
    type: async (_, input) => { typed.push(input); },
  };
  const chats = new Chats(runtime), questions = new Questions(runtime, chats), talk = new Talk(runtime, questions, chats, new Receipts(null), new Turns());
  return {
    typed, look: async () => (await questions.look("p"))!,
    send: (text: string) => talk.message("p", { request: crypto.randomUUID(), text, files: [], conversation: null }),
  };
}

it("sends a message to OmO's pending question only while that same question still takes the reply (#8888)", async () => {
  const changes = ["clock", "question", "option", "gone", "form", "draft"] as const;
  await fc.assert(fc.asyncProperty(fc.constantFrom(...pendingScreens), fc.constantFrom(...changes), fc.constantFrom("By sea", "기차로", "In the morning"), fc.integer({ min: 3_100, max: 60_000 }), async (pending, change, text, elapsed) => {
    const after = { clock: pending.replace("30m", "29m"), question: pending.replace(/^(\? .*\n)  /m, "$1  Another "), option: pending.replace("[ ", "[ Another "), gone: works, form, draft: pending }[change];
    const { look, send, typed } = asking((n) => n === 0 ? pending : n > 1 ? works : change === "form" ? form : draft(after, change === "draft" ? "other words" : text));
    await inNoTime(async () => {
      await look();
      setSystemTime(Date.now() + elapsed);
      expect((await look()).question).toBeNull();
      const reply = await send(text);
      expect(typed).toEqual(change === "clock" ? [{ text }, { key: "enter" }] : [{ text }]);
      expect(reply.result).toBe(change === "clock" ? "delivered" : "unclear");
    });
  }), { numRuns: 48, examples: pendingScreens.map((view): [string, "clock", "By sea", number] => [view, "clock", "By sea", 3_500]) });
}, 30_000);

it("leaves an existing answer alone and keeps an unrecognized blocked dialog closed to messages (#8888)", async () => {
  const pending = recorded[0]!;
  for (const view of [draft(pending, "someone else's words"), pending.replace("to answer · /answer", "to continue"), pending.replace(/^\?/m, " ?"), form]) {
    const { look, send, typed } = asking(() => view);
    await inNoTime(async () => {
      await look();
      setSystemTime(Date.now() + 3_500);
      expect((await send("By sea")).result).toBe("refused");
      expect(typed).toEqual([]);
    });
  }
});

it("leaves a reply untyped where the shell has taken the terminal from OmO (#8888)", async () => {
  const stale = `${recorded[0]!}\n$ `;
  const { message, typed } = pane("omo", () => stale, () => ({ status: "blocked" }), () => stale, { key: 0, look: 0, runs: "/bin/bash" });
  expect(await inNoTime(() => message("By sea"))).toBe("refused");
  expect(typed).toEqual([]);
});

it("never reuses the queue key from a different reply target during a redraw (#8888)", async () => {
  for (const [first, other] of [[recorded[0]!, works], [works, recorded[0]!]] as const) {
    let looks = 0;
    const { message, typed } = pane("omo", (n) => n === 0 ? ++looks === 2 ? other : first : n === 1 ? draft(first, "By sea") : works,
      (n) => ({ status: "working", mark: n > 1 ? "2" : "1" }), () => first);
    expect(await inNoTime(() => message("By sea"))).toBe("refused");
    expect(typed).toEqual([]);
  }
});
