import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import type { ConversationPart } from "../../shared/protocol.ts";
import { runNames, turnSegments } from "./workBlocks.ts";

test("Moving preceding prose into a work run preserves its fold identity (#2098)", () => {
  fc.assert(fc.property(fc.integer({ min: 1, max: 10 }), fc.integer({ min: 1, max: 10 }), (notes, calls) => {
    const prose = Array.from({ length: notes }, (_, index) => ({ kind: "text", text: `note ${index}` }) as const);
    const tools = Array.from({ length: calls }, (_, index) =>
      ({ kind: "tool", name: "Read", summary: `file-${index}`, input: "", output: "" }) as const);
    const before = [...prose, ...tools];
    const after = [...prose.map((part) => ({ ...part, phase: "commentary" as const })), ...tools];
    const index = (parts: readonly ConversationPart[]) => new Map<ConversationPart, number>(parts.map((part, at) => [part, at]));
    const runs = (parts: ConversationPart[]) => turnSegments(parts).filter((segment) => segment.kind === "work");
    const names = runNames(runs(before), index(before), new Map());
    const [name] = names;
    if (name === undefined) throw new Error("Missing initial work run");
    const previous = new Map(tools.map((_, at) => [notes + at, name]));
    expect(runNames(runs(after), index(after), previous)).toEqual(names);
  }));
});
