import { expect, test } from "bun:test";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import type { TerminalWheelHandler } from "./terminalInput/input.ts";
import { attachTerminalWheel } from "./terminalWheel.ts";

test("an interactive fixed mirror converts wheel and touch deltas to history steps, never to terminal input (#1446)", () => {
  const gesture = fc.record({ deltaY: fc.integer({ min: -500, max: 500 }), isTrusted: fc.boolean(),
    ctrlKey: fc.boolean(), shiftKey: fc.boolean() });
  fc.assert(fc.property(fc.array(gesture, { minLength: 1, maxLength: 16 }), fc.integer({ min: 1, max: 8 }), (events, speed) => {
    const lines: number[] = [];
    const handlers: TerminalWheelHandler[] = [];
    const term = {
      attachCustomWheelEventHandler(handler: TerminalWheelHandler) { handlers.push(handler); },
      hasSelection: () => false,
      clearSelection() {},
      modes: { mouseTrackingMode: "none" as const, bracketedPasteMode: false, synchronizedOutputMode: false,
        applicationCursorKeysMode: false, applicationKeypadMode: false, sendFocusMode: false },
    };
    attachTerminalWheel(term, { current: { speed, omoQuestion: false } }, {
      oneRow: () => false, drag: () => false, adopted: () => true, mirrored: () => true,
      scroll: (count) => lines.push(count),
    });
    const handler = handlers[0];
    if (!handler) throw new Error("terminal wheel routing did not register");
    const passed = events.map((event) => handler({ ...event, preventDefault() {} } as WheelEvent));
    const expected = events.flatMap(({ deltaY, isTrusted, ctrlKey, shiftKey }) =>
      deltaY && !ctrlKey && !shiftKey ? [-Math.sign(deltaY) * 3 * (isTrusted ? speed : 1)] : []);
    expect({ lines, passed }).toEqual({ lines: expected, passed: events.map(() => false) });
  }));
});
