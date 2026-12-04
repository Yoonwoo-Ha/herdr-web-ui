import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { freeAgentName } from "./agent-name.ts";

test("agent naming finds the first available suffix without exceeding the protocol's name limit (#328)", () => {
  const suffixDigits = fc.constantFrom("a", "z", "-", "_", "0", "9");
  const kind = fc.string({ unit: suffixDigits, maxLength: 31 }).map((tail) => `a${tail}`);
  fc.assert(fc.property(kind, fc.array(fc.boolean(), { maxLength: 30 }), (name, occupied) => {
    const available = occupied.findIndex((taken) => !taken);
    const suffix = `-${2 + (available === -1 ? occupied.length : available)}`;
    const taken = occupied.flatMap((present, index) => {
      const tail = `-${index + 2}`;
      return present ? [name.slice(0, 32 - tail.length) + tail] : [];
    });
    const next = freeAgentName(name, [...taken.reverse(), name, null]);
    expect(next).toBe(name.slice(0, 32 - suffix.length) + suffix);
    expect(next).toMatch(/^[a-z][a-z0-9_-]{0,31}$/);
    expect(taken).not.toContain(next);
  }));
});
