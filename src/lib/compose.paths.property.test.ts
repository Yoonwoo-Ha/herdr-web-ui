import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { composerStatusHint, MAX_COMPOSER_CHARS } from "./compose.ts";

test("a completed upload waiting for room has its own composer status (#872)", () => {
  fc.assert(fc.property(fc.integer({ min: 0, max: 600 }), fc.boolean(), (available, uploading) => {
    const text = "x".repeat(MAX_COMPOSER_CHARS - available);
    expect(composerStatusHint({ connected: true, uploading, text, noRoom: true })).toBe("no-room");
  }));
});
