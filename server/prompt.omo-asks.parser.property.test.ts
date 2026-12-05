import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { openOmoAsks, parseInteractivePrompt } from "./prompt.ts";

const choice = fc.integer({ min: 1, max: 99 });
const rule = "─".repeat(60);

test("an OmO clipped form cannot bind to a call when multiple open questions fit it (#2237)", () => {
  fc.assert(fc.property(choice, (value) => {
    const prefix = "Continue deployment after completing the release safety".slice(0, 54);
    const suffix = `y check ${value}`;
    const call = (id: string, tails: readonly string[]) => JSON.stringify({ type: "message", message: {
      role: "assistant", stopReason: "toolUse", content: [{ type: "toolCall", id, name: "ask_user_question", arguments: {
        waitForAnswer: false, questions: tails.map((tail, i) => ({ header: `Q${i}`, question: `Question ${id}${i}`,
          options: [{ label: prefix + tail }, { label: "Cancel" }] })),
      } }],
    } }) + "\n";
    const screen = [rule, ` → 1. ${prefix}`, suffix, "   2. Cancel", "   Type your own answer...",
      " Your answer (enter to save, ↑↓ back to options, esc to", " discard)", " > custom draft", " Submit (0/1 answered) — Enter advances",
      " enter save and next  ↑↓ back to options  tab next question", " esc discard", rule, "/tmp/work • main", "(😺 OmO Native)", ""].join("\n");
    const read = (calls: string) => parseInteractivePrompt("pi", screen, null, false, openOmoAsks(calls));
    const one = call("visible", [suffix]);
    expect(read(one)?.question).toBe("Question visible0");
    expect(read(one + call("ambiguous", [suffix, suffix]))).toBeNull();
  }));
});
