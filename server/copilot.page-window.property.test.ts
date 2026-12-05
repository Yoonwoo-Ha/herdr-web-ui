import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { forgetTranscriptState, transcriptPage } from "./conversation.ts";

test("padding a Copilot turn with interned assets cannot split its prompt from its tool output (#2483)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated Copilot fixture");
  const records = readFileSync(new URL("./fixtures/copilot-recorded.jsonl", import.meta.url), "utf8").trimEnd().split("\n");
  const start = records.findIndex((record) => record.includes('"tool.execution_complete"'));
  const end = records.findIndex((record) => record.includes('"assistant.turn_end"'));
  if (start < 0 || end <= start) throw new Error("The recorded turn is missing its tool result or end");
  const dir = mkdtempSync(join(root, "ovis-property-copilot-"));
  try {
    const plain = join(dir, "plain.jsonl");
    writeFileSync(plain, `${records.join("\n")}\n`);
    const expected = transcriptPage("copilot-transcript", plain, { prompts: 1 }).turns;
    expect(expected.map((turn) => turn.role)).toEqual(["user", "assistant"]);
    // Each run reads over 16 MiB. Vary the placement and split, not the recorded message content.
    fc.assert(fc.property(fc.integer({ min: start, max: end }), fc.integer({ min: 8, max: 10 }), (at, firstMiB) => {
      const asset = (id: string, mib: number) => JSON.stringify({
        type: "session.binary_asset", id, timestamp: "2026-01-01T00:00:00.000Z", parentId: null,
        data: {
          assetId: `sha256:${id.repeat(64)}`, type: "image", mimeType: "image/png",
          byteLength: mib * 768 * 1024, data: "A".repeat(mib * 1024 * 1024),
        },
      });
      const padded = join(dir, "events.jsonl");
      writeFileSync(padded, [...records.slice(0, at), asset("1", firstMiB), asset("2", 18 - firstMiB), ...records.slice(at)].join("\n") + "\n");
      forgetTranscriptState();
      expect(transcriptPage("copilot-transcript", padded, { prompts: 1 }).turns).toEqual(expected);
    }), { numRuns: 8 });
  } finally {
    forgetTranscriptState();
    rmSync(dir, { recursive: true, force: true });
  }
});
