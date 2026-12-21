import { expect, test } from "bun:test";
import { isAgentAtRest } from "../../../packages/protocol/agent-status.ts";
import { checksPromptCards, HERDR, HERDR_CORE, supportsJobs } from "./capabilities.ts";

const methods = ["terminal.run", "terminal.get", "terminal.read", "terminal.kill"];

for (const [runtime, core] of [[HERDR, false], [HERDR_CORE, true]] as const) {
  test(`${runtime.runtime} honors common prompt safety and declares its own history and job support`, () => {
    for (const agent of ["claude", "codex"]) expect(checksPromptCards(runtime, agent)).toBe(true);
    expect(checksPromptCards(runtime, null)).toBe(false);
    expect(checksPromptCards(runtime, "opencode")).toBe(core);
    for (const status of ["unknown", "blocked", "working", "unexpected", undefined]) expect(isAgentAtRest(status)).toBe(false);
    expect(runtime.attach).toBe(core ? "hc" : "pty-cli");
    expect(runtime.focus).toBe(!core);
    expect(runtime.seen).toBe(core ? "label" : null);
    expect(supportsJobs(runtime, methods)).toBe(core);
    for (const missing of methods) expect(supportsJobs(runtime, methods.filter(method => method !== missing))).toBe(false);
    expect(supportsJobs({ ...runtime, runtime: "renamed" }, methods)).toBe(core);
  });
}
