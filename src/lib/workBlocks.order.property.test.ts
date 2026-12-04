import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import type { ConversationPart } from "../../shared/protocol.ts";
import { turnSegments } from "./workBlocks.ts";

test("Flattening the chat's work and answer runs recovers the agent's original part order (#2060)", () => {
  const extra = fc.array(fc.constantFrom("tool", "answer", "commentary", "blank"), { maxLength: 25 });
  fc.assert(fc.property(extra, extra, (before, after) => {
    const parts = [...before, "answer", "tool", "answer", ...after].map((kind, index): ConversationPart => {
      if (kind === "tool") return { kind, name: "Read", summary: `file-${index}`, input: "", output: "" };
      if (kind === "commentary") return { kind: "text", phase: "commentary", text: `note ${index}` };
      return { kind: "text", text: kind === "blank" ? " \t" : `answer ${index}` };
    });
    expect(turnSegments(parts).flatMap((segment) => segment.parts))
      .toEqual(parts.filter((part) => part.kind !== "text" || part.text.trim() !== ""));
  }));
});
