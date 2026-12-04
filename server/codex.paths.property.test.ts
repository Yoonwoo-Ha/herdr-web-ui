import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { matchCodexTranscript } from "./codex.ts";

const folder = fc.string({ unit: fc.constantFrom("a", "Z", "7", "-", "한", "é"), minLength: 1, maxLength: 10 });

test("Codex finds a transcript when a rendered local link shortened its spaced destination (#2417)", () => {
  fc.assert(fc.property(folder, folder, fc.boolean(), (parent, child, bracketed) => {
    const answer = "I verified the exported report against the baseline and documented the measurements and expected variation";
    const filename = `${child} notes/report.md`;
    const path = `/work/${parent} project/${filename}`;
    const target = bracketed ? `<${path}>` : path;
    const text = JSON.stringify({ type: "event_msg", payload: { type: "agent_message", message: `${answer} [Daily report](${target})` } });
    expect(matchCodexTranscript(`• ${answer} Daily report (${filename})`, [{ path: "own", text }])).toBe("own");
  }));
});
