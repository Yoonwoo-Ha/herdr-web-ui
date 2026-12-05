import { expect, test } from "bun:test";
import type { ConversationTurn } from "../../shared/protocol.ts";
import { fc } from "../../shared/property.test-helpers.ts";
import { currentWaitingSends, forgetWaitingSends, rememberWaitingSend, settleWaitingSends } from "./sentWaiting.ts";

test("on the first read, the final matching whole-second turn settles its send throughout that second (#2365)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 2000 }), fc.integer({ min: 1, max: 999 }), fc.string({ maxLength: 30 }), (seconds, offset, suffix) => {
    const at = seconds * 1000;
    const text = `check this ${suffix} now`;
    const turn: ConversationTurn = { role: "user", ts: new Date(at).toISOString(), parts: [{ kind: "text", text }] };
    const key = "local:property-whole-second";
    try {
      rememberWaitingSend(key, text, at + offset, null);
      settleWaitingSends(key, [turn], at + offset + 1, true);
      expect(currentWaitingSends(key)).toEqual([]);
    } finally {
      forgetWaitingSends(key);
    }
  }));
});
