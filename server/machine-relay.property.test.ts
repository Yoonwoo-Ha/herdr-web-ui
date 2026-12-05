import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { OUTPUT_STALLED_CLOSE_CODE } from "../shared/terminal-flow.ts";
import { RelayStallClock } from "./machine-relay.ts";
import { OUTPUT_HIGH_BYTES, OUTPUT_STALL_MS } from "./output-window.ts";

test("clears the relay stall deadline on every sample below high water (#952)", () => {
  const queued = fc.integer({ min: 1, max: OUTPUT_HIGH_BYTES - 1 });
  const sample = fc.record({
    buffered: fc.oneof(queued, fc.integer({ min: OUTPUT_HIGH_BYTES, max: OUTPUT_HIGH_BYTES + 1024 })),
    elapsed: fc.integer({ min: 0, max: OUTPUT_STALL_MS + 100 }),
  });
  fc.assert(fc.property(fc.nat(50_000), fc.array(sample, { minLength: 2, maxLength: 24 }), (start, samples) => {
    const clock = new RelayStallClock();
    let now = start;
    const history: { readonly buffered: number; readonly at: number }[] = [];
    for (const { buffered, elapsed } of samples) {
      now += elapsed;
      history.push({ buffered, at: now });
      const lastDip = [...history].reverse().find((entry) => entry.buffered < OUTPUT_HIGH_BYTES);
      const firstBlocked = history[lastDip ? history.lastIndexOf(lastDip) + 1 : 0];
      const expected = firstBlocked && now - firstBlocked.at >= OUTPUT_STALL_MS ? OUTPUT_STALLED_CLOSE_CODE : 0;
      expect(clock.sample(buffered, now)).toBe(expected);
      if (expected) break;
    }
  }));
});
