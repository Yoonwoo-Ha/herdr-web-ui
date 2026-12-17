import { afterEach, expect, it } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { targetRefusals } from "./session-targets.ts";

const pane = (pane_id: string, agent: string | null, agent_session: object | null = null) => ({ pane_id, terminal_id: `term-${pane_id}`, agent, agent_session });
const snapshot = {
  herdr_lifetime: "lifetime",
  panes: [
    pane("codex", "codex"),
    pane("claude", "claude"),
    pane("shell", null),
    // a session the runtime reported already makes the SDK's target: no reason goes beside it
    pane("reported", "codex", { agent: "codex", kind: "id", value: "thread", source: "herdr:codex" }),
  ],
} as unknown as SessionSnapshot;

const machine = process.env["OVIS_HC_MACHINE"];
afterEach(() => {
  if (machine === undefined) delete process.env["OVIS_HC_MACHINE"];
  else process.env["OVIS_HC_MACHINE"] = machine;
});

it("names why a Codex pane on Windows has no target, and names nothing where a target can exist", () => {
  delete process.env["OVIS_HC_MACHINE"];
  const refusals = targetRefusals(snapshot, "win32");
  expect(Object.keys(refusals)).toEqual(["codex"]);
  expect(refusals["codex"]?.code).toBe("platform_unsupported");
  expect(targetRefusals(snapshot, "linux")).toEqual({});
  expect(targetRefusals(snapshot, "darwin")).toEqual({});
});

it("leaves a machine bridge's panes, which run on another PC, without this PC's reason", () => {
  process.env["OVIS_HC_MACHINE"] = "other";
  expect(targetRefusals(snapshot, "win32")).toEqual({});
});
