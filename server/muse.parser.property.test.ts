import { expect, test } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { forgetTranscriptState, transcriptPage } from "./conversation.ts";

test("Muse invalidates history when log growth eliminates overlap with the checked window (#2027)", () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-muse-window-property-"));
  try {
    const recorded = readFileSync(join(import.meta.dir, "fixtures", "muse", "recorded-1.4.13.jsonl"), "utf8");
    const name = recorded.split("\n").find((row) => row.includes('"payload_type":"session.name.changed"'));
    if (name === undefined) throw new Error("Expected a session name record in the Muse fixture");
    const session = join(root, "01a17441-bc95-7e23-b488-988dceb829cd");
    mkdirSync(session);
    const path = join(session, "session.jsonl");
    const row = `${name}\n`;
    const windowAndChunk = 16 * 1024 * 1024 + 64 * 1024;
    fc.assert(fc.property(fc.integer({ min: 1, max: 40 }), (extra) => {
      forgetTranscriptState();
      writeFileSync(path, recorded);
      const id = () => transcriptPage("muse-transcript", path).history_id;
      const before = id();
      appendFileSync(path, row.repeat(extra));
      expect(id()).toBe(before);
      appendFileSync(path, row.repeat(Math.ceil(windowAndChunk / row.length) + extra));
      expect(id()).not.toBe(before);
    }), { numRuns: 5 });
  } finally { forgetTranscriptState(); rmSync(root, { recursive: true, force: true }); }
});
