import { expect, spyOn, test } from "bun:test";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { HerdrError } from "../herdr/client.ts";
import { logSubmitRefused } from "../platform/connection-diagnostics.ts";
import { pendingFault, withheldEnter, WithheldEnterError } from "./composer.ts";

test("a withheld Claude Enter logs its check, never the paste or error text (#8958)", () => {
  using info = spyOn(console, "info").mockImplementation(() => {});
  fc.assert(fc.property(fc.string(), fc.constantFrom("target", "refused", "redrawing", "ready"), fc.boolean(), fc.boolean(), (text, look, cancelled, bound) => {
    const identity = bound ? { agent: "claude", terminalId: "t", session: null, processPid: 12, processBirth: 100, omoSession: null } : null;
    const error = withheldEnter(identity, text, look, new HerdrError(cancelled ? "cancelled" : "closed", text));
    expect(error instanceof WithheldEnterError).toBe(bound);
    expect(Object.keys(error)).not.toContain("check");
    const fault = pendingFault(error, undefined);
    logSubmitRefused(fault.code, fault.check, undefined, "now");
    const check = !cancelled ? "write" : look === "ready" ? "target" : look;
    expect(JSON.parse(String(info.mock.calls.at(-1)?.[0]))).toEqual({ time: expect.any(String), event: "submit.refused", code: "submit_partial", check: `claude-enter-${check}`, delivery: "now" });
  }), { examples: [["hello", "redrawing", true, true], ["hello", "target", true, true]] });
});
