import { expect, test } from "bun:test";
import { fc } from "../../shared/property.test-helpers.ts";
import { ConversationFinishEvidence } from "./panePresentation.ts";

test("new final answers advance the accepted finish across any gaps in observed IDs (#1802)", () => {
  fc.assert(fc.property(fc.array(fc.integer({ min: 2, max: 100 }), { minLength: 1, maxLength: 12 }), (gaps) => {
    const evidence = new ConversationFinishEvidence();
    let id = 1;
    for (const [index, gap] of [0, ...gaps].entries()) {
      id += gap;
      const conversation = {
        source: "codex-transcript", history_id: "rollout", turns: [{
          role: "assistant", ts: new Date(index * 1000).toISOString(),
          parts: [{ kind: "text", phase: "final_answer", text: `Answer ${index}` }],
        }],
      } satisfies Parameters<ConversationFinishEvidence["accept"]>[2];
      expect(evidence.accept("skipped-finishes:property", id, conversation)).toBe(true);
    }
  }));
});
