import { expect, test } from "bun:test";
import { fc } from "../shared/property.test-helpers.ts";
import { claudeAttachArgs } from "./claude-store.ts";

test("Claude attach reads a complete job id after its root options and their values (#1897)", () => {
  fc.assert(fc.property(fc.nat(0xffffffff), fc.constantFrom("opus", "sonnet", "haiku"), fc.boolean(), (value, model, inline) => {
    const job = value.toString(16).padStart(8, "0");
    const argv = ["claude", ...(inline ? [`--model=${model}`] : ["--model", model]), "attach", job];
    expect(claudeAttachArgs(argv)?.ref).toBe(job);
  }));
});
