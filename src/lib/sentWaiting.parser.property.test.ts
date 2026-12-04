import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import type { ConversationTurn } from "../../shared/protocol.ts";
import * as waiting from "./sentWaiting.ts";

const base = Date.UTC(2026, 9, 29, 10, 0, 2);
const stamp = (at: number) => new Date(at).toISOString();
const turn = (role: "user" | "assistant", text: string, at: number): ConversationTurn =>
  ({ role, ts: stamp(at), parts: [{ kind: "text", text }] });
const left = (key: string) => waiting.currentWaitingSends(key).map((send) => send.text);

test("Pi's tab-expanded turn consumes the pasted send exactly once; other sources retain it (#4333)", () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 1, max: 999 }), { minLength: 2, maxLength: 8 }), (words) => {
    const pasted = words.join("\t");
    const recorded = words.join("    ");
    for (const source of ["pi-transcript", "claude-transcript"] as const) {
      const key = `property:tabs:${source}`;
      try {
        waiting.rememberWaitingSend(key, pasted, base + 20);
        waiting.rememberWaitingSend(key, recorded, base + 30);
        waiting.settleWaitingSends(key, [turn("user", recorded, base + 40)], base + 50, true, source);
        expect(left(key)).toEqual([source === "pi-transcript" ? recorded : pasted]);
      } finally { waiting.forgetWaitingSends(key); }
    }
  }));
});

test("before the first read, an older answered turn in the same whole second cannot claim a stamped send (#3192)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 850 }), (offset) => {
    const key = "property:whole-second";
    const send = base + offset;
    const prior = [turn("user", "repeat", base), turn("assistant", "old answer", base)];
    try {
      waiting.rememberWaitingSend(key, "repeat", send, waiting.stampedBaseline(waiting.waitingBaseline(key, 0, send), stamp(send), send));
      waiting.settleWaitingSends(key, prior, send + 20, true);
      expect(left(key)).toEqual(["repeat"]);
      waiting.settleWaitingSends(key, [...prior, turn("user", "repeat", base), turn("assistant", "new answer", base + 1_000)], base + 1_100, true);
      expect(left(key)).toEqual([]);
    } finally { waiting.forgetWaitingSends(key); }
  }));
});

test("clock offsets never make an older identical turn claim a different device's send (#2898)", () => {
  fc.assert(fc.property(fc.integer({ min: 1_000, max: 90_000 }), (skew) => {
    const key = "property:clock-offset";
    const prior = turn("user", "earlier", base + 37);
    const other = turn("user", "repeat", base + 11_037);
    const own = turn("user", "repeat", base + 12_800);
    const read = (turns: readonly ConversationTurn[], onPC: number, onClient: number) => {
      const serverTime = stamp(base + onPC);
      waiting.observeWaitingClock(key, serverTime, onClient, base + onClient + skew);
      waiting.settleWaitingSends(key, turns, base + onClient + skew, true);
    };
    const send = base + 12_500 + skew;
    try {
      read([prior], 10_037, 10_100);
      waiting.rememberWaitingSend(key, "repeat", send, waiting.waitingBaseline(key, 12_500, send));
      read([prior, other], 12_937, 13_000);
      expect(left(key)).toEqual(["repeat"]);
      read([prior, other, own], 13_137, 13_200);
      expect(left(key)).toEqual([]);
    } finally { waiting.forgetWaitingSends(key); }
  }));
});

test("a sent message without a transcript record remains recoverable after the agent rests and the transcript is read (#3738)", () => {
  fc.assert(fc.property(fc.integer({ min: 60_001, max: 15 * 60_000 }), (elapsed) => {
    const key = "property:unanswered";
    const then = base + elapsed;
    const prior = turn("user", "earlier", base - 1_000);
    try {
      waiting.settleWaitingSends(key, [prior], base - 10, true);
      waiting.rememberWaitingSend(key, "missing", base);
      waiting.restingSince(key, then);
      waiting.expireWaitingSends(key, then);
      expect(left(key)).toEqual(["missing"]);
      waiting.observeWaitingClock(key, stamp(then + 1), then + 1, then + 1);
      waiting.settleWaitingSends(key, [prior], then + 1, true);
      waiting.markUnanswered(key, then + 2);
      expect(waiting.currentWaitingSends(key).map(({ text, unanswered }) => [text, unanswered])).toEqual([["missing", true]]);
    } finally { waiting.forgetWaitingSends(key); }
  }));
});
