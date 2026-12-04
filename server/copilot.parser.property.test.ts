import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseCopilotTranscript } from "./copilot.ts";

test("Copilot preserves the exact bytes of string tool arguments whether or not they are JSON (#2024)", () => {
  fc.assert(fc.property(fc.string({ maxLength: 60 }), fc.boolean(), (value, json) => {
    const args = json ? `{\n  "command" : ${JSON.stringify(value)}\n}\n` : `opaque:${value}`;
    const entry = (type: string, data: unknown) => JSON.stringify({ type, data, timestamp: "2026-10-26T00:00:00Z" });
    const turns = parseCopilotTranscript([
      entry("user.message", { content: "Read a file" }),
      entry("assistant.message", { content: "On it", toolRequests: [{ toolCallId: "call-a", name: "bash", arguments: args }] }),
    ].join("\n"));
    expect(turns.flatMap((turn) => turn.parts.flatMap((part) =>
      part.kind === "tool" ? [part.input] : [],
    ))).toEqual([args]);
  }));
});
