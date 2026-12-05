import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { applyHealthRead, machineHealth, type HealthBook } from "./healthPresentation.ts";

test("health capabilities come from the newest successful poll regardless of failed replies and completion order (#1581)", () => {
  const poll = fc.record({ success: fc.boolean(), order: fc.nat({ max: 25 }) });
  fc.assert(fc.property(fc.array(poll, { minLength: 1, maxLength: 25 }), (polls) => {
    const responses = polls.map((answer, index) => ({ ...answer, read: index + 1 }));
    const expected = responses.filter(({ success }) => success).at(-1)?.read ?? 0;
    const failures = responses.filter(({ success, read }) => !success && read > expected).length;
    let book: HealthBook<number> = new Map();
    for (const { success, read } of [...responses].sort((a, b) => a.order - b.order)) {
      book = applyHealthRead(book, "pc", read, success ? { ok: true, value: read } : { ok: false });
    }
    const actual = machineHealth(book, "pc");
    expect(actual.confirmed).toBe(expected || null);
    expect(actual.failures).toBe(Math.min(2, failures));
  }));
});
