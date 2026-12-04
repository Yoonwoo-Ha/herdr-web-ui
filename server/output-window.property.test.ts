import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { ReplayBuffer, wireBytes } from "./output-window.ts";

test("a joiner needs a repaint exactly when a UTF-8 stream has lost bytes from its beginning (#1323)", () => {
  const chunks = fc.array(fc.string({ unit: fc.constantFrom("a", "é", "한", "😀"), minLength: 1, maxLength: 8 }), { minLength: 1, maxLength: 8 });
  fc.assert(fc.property(chunks, fc.integer({ min: 1, max: 32 }), (parts, limit) => {
    const replay = new ReplayBuffer(limit);
    let received = "";
    for (const part of parts) {
      replay.append(part);
      received += part;
      expect(replay.truncated === true).toBe(Buffer.byteLength(received) > limit);
    }
  }));
});

test("late joiner retains the last modifyOtherKeys level despite truncation, read boundaries and resets (#471)", () => {
  const commands = fc.array(fc.constantFrom(0, 1, 2), { maxLength: 8 });
  fc.assert(fc.property(commands, fc.constantFrom(1, 2), fc.integer({ min: 1, max: 24 }), (levels, final, limit) => {
    const replay = new ReplayBuffer(limit);
    const stream = [...levels, final].map((level) => level ? `\x1b[>4;${level}m` : "\x1b[>4n").join("a");
    for (const byte of stream) replay.append(byte);
    const tail = "z".repeat(limit);
    replay.append(tail);
    expect(replay.text()).toBe(`\x1b[>4;${final}m${tail}`);
    replay.append("\x1b[>4n" + tail);
    expect(replay.text()).toBe(tail);
  }));
});

test("wireBytes matches Buffer.byteLength(JSON.stringify(text)) across ASCII, controls, escapes, Unicode, and lone surrogates", () => {
  const unit = fc.oneof(
    fc.string({ minLength: 1, maxLength: 4 }),
    fc.constantFrom("\x00", "\b", "\t", "\n", "\f", "\r", "\x1f", '"', "\\", "\u2028", "\u2029", "\ud800", "\udfff", "한", "😀"),
  );
  fc.assert(fc.property(fc.array(unit, { maxLength: 16 }), (parts) => {
    const text = parts.join("");
    expect(wireBytes(text)).toBe(Buffer.byteLength(JSON.stringify(text)));
  }));
});
