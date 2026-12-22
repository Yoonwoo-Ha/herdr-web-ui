import { afterEach, expect, it } from "bun:test";
import type { SessionSnapshot } from "../../../packages/protocol/protocol.ts";
import { HERDR, HERDR_CORE } from "../runtime/capabilities.ts";
import { codexVersionRefusal, targetRefusals } from "./session-targets.ts";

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
  for (const platform of ["linux", "darwin"] as const) {
    expect(targetRefusals(snapshot, platform, HERDR_CORE, "1")).toEqual({});
  }
});

it("names an Antigravity pane on Windows as one that takes no target, whatever was reported for it, and nowhere else", () => {
  delete process.env["OVIS_HC_MACHINE"];
  const agy = { ...snapshot, panes: [pane("agy", "agy"), pane("told", "agy", { agent: "agy", kind: "id", value: "session", source: "herdr:antigravity_cli" }), pane("pi", "pi")] } as unknown as SessionSnapshot;
  for (const runtime of [HERDR, HERDR_CORE]) {
    const refusals = targetRefusals(agy, "win32", runtime, "1");
    expect(Object.keys(refusals)).toEqual(["agy", "told"]);
    expect(refusals["told"]).toEqual({ code: "platform_unsupported", message: expect.stringContaining("Antigravity") });
    for (const platform of ["linux", "darwin"] as const) expect(targetRefusals(agy, platform, runtime, "1")).toEqual({});
  }
  process.env["OVIS_HC_MACHINE"] = "other";
  expect(targetRefusals(agy, "win32")).toEqual({});
});

it("names what a Codex without a target needs on each runtime", () => {
  delete process.env["OVIS_HC_MACHINE"];
  const off = targetRefusals(snapshot, "linux", HERDR_CORE, "0");
  expect(Object.keys(off)).toEqual(["codex"]);
  expect(off["codex"]).toEqual({ code: "codex_target_off", message: expect.stringContaining("OVIS_CODEX_SHELL=1") });
  const herdr = targetRefusals(snapshot, "linux", HERDR, "1");
  expect(Object.keys(herdr)).toEqual(["codex"]);
  expect(herdr["codex"]).toEqual({ code: "codex_first_prompt", message: expect.stringContaining("herdr integration install codex") });
});

it("reads from the start screen whether this Codex is one Ovis can confirm", () => {
  const start = (version: string) => `  >_ OpenAI Codex (v${version})\n     ~/work\n\n› Ask Codex to do anything\n`;
  const refusal = (screen: string, runtime = HERDR_CORE) => codexVersionRefusal(screen, runtime);
  expect([refusal(start("0.169.0")), refusal(start("0.179.0")), refusal("› Ask Codex to do anything")]).toEqual([null, null, null]);
  for (const version of ["0.163.0", "0.168.0", "0.180.0"]) {
    expect(refusal(start(version))).toEqual({ code: "codex_version_unsupported", message: expect.stringContaining(version) });
    // herdr is told the conversation by Codex's own hook, which every version has
    expect(refusal(start(version), HERDR)).toBeNull();
  }
  // the program in front drew the last header
  expect(refusal(start("0.163.0") + start("0.179.0"))).toBeNull();
});

it("leaves a machine bridge's panes, which run on another PC, without this PC's reason", () => {
  process.env["OVIS_HC_MACHINE"] = "other";
  expect(targetRefusals(snapshot, "win32")).toEqual({});
});
