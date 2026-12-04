import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import * as output from "./output-window.ts";

function replayText(chunks: readonly string[], limit: number): string {
  // The old bridge kept the same late-join stream with a stateless tail function.
  const legacy = "replayTail" in output ? output.replayTail : null;
  if (typeof legacy === "function") {
    return chunks.reduce<string>((tail, chunk) => legacy(tail, chunk, limit), "");
  }
  const replay = new output.ReplayBuffer(limit);
  for (const chunk of chunks) replay.append(chunk);
  return replay.text();
}

test("late joiner receives the last switch for each mouse mode in the order they took effect (#d56fb59501)", () => {
  const modes = fc.constantFrom(1000, 1002, 1003, 1006, 1016);
  const switches = fc.array(fc.tuple(modes, fc.boolean()), { minLength: 1, maxLength: 20 });
  fc.assert(fc.property(switches, fc.integer({ min: 6, max: 30 }), (steps, limit) => {
    const modeSwitch = (mode: number, enabled: boolean) => `\x1b[?${mode}${enabled ? "h" : "l"}`;
    const tail = "x".repeat(limit);
    const input = steps.map(([mode, enabled]) => modeSwitch(mode, enabled));
    const final = steps.flatMap(([mode, enabled], at) =>
      steps.slice(at + 1).some(([later]) => later === mode) ? [] : [modeSwitch(mode, enabled)]);
    expect(replayText([...input, tail], limit)).toBe(final.join("") + tail);
  }));
});
