import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { parseOmpTranscript } from "./transcript-records.ts";

test("an invisible wake-up never folds previously final answers into a new answer (#483)", () => {
  fc.assert(fc.property(fc.array(fc.integer(), { minLength: 2, maxLength: 8 }), (values) => {
    const timestamp = (seconds: number) => new Date(Date.UTC(2026, 9, 5, 22, 0, seconds)).toISOString();
    const content = (text: string) => [{ type: "text", text }];
    const answers = values.map((value, i) => `answer ${i}: ${value}`);
    const lines = [
      { type: "message", timestamp: timestamp(0), message: { role: "user", content: content("Check the files") } },
      ...answers.flatMap((answer, i) => [
        { type: "message", timestamp: timestamp(2 * i + 1), message: { role: "assistant", content: content(answer), stopReason: "stop" } },
        { type: "custom_message", customType: "senpi-monitor:notification", display: false, timestamp: timestamp(2 * i + 2), content: "<system-reminder>READY</system-reminder>" },
      ]),
    ];
    const turns = parseOmpTranscript(lines.map((line) => JSON.stringify(line)).join("\n"));
    expect(turns.filter((turn) => turn.role === "assistant").map((turn) =>
      turn.parts.flatMap((part) => part.kind === "text" ? [part.text] : []),
    )).toEqual(
      answers.map((text) => [text]),
    );
  }));
});
