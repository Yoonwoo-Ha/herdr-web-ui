import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fc } from "../shared/property.test-helpers.ts";
import { forgetTranscriptState, transcriptPage } from "./conversation.ts";

test("the visible transcript after context reset depends only on records after the last reset (commit 41417d7b57)", () => {
  const root = process.env["TMPDIR"];
  if (!root) throw new Error("Set TMPDIR for the isolated transcript fixture");
  const dir = mkdtempSync(join(root, "ovis-property-transcript-"));
  try {
    const turns = fc.array(fc.nat(), { minLength: 1, maxLength: 10 });
    fc.assert(fc.property(turns, turns, turns, (first, second, last) => {
      const messages = (ids: number[], prefix: string) => ids.map((id, at) => ({
        type: "message", message: { role: "user", content: `${prefix}-${at}-${id}` },
      }));
      const suffix = messages(last, "suffix");
      const reset = { type: "custom", customType: "context_clear" };
      const path = join(dir, "session.jsonl");
      writeFileSync(path, [...messages(first, "first"), reset, ...messages(second, "second"), reset, ...suffix]
        .map((line) => JSON.stringify(line)).join("\n") + "\n");
      forgetTranscriptState();
      expect(transcriptPage("omp-transcript", path).turns.flatMap((turn) => turn.parts)).toEqual(
        suffix.map(({ message }) => ({ kind: "text", text: message.content })),
      );
    }));
  } finally {
    forgetTranscriptState();
    rmSync(dir, { recursive: true, force: true });
  }
});
