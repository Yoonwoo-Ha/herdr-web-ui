import { expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AGENTS, whoIsIn } from "../../../packages/agents/index.ts";
import { argvOf, asking } from "../../../packages/api/work.ts";
import { AGENT_PERMISSIONS, CLAUDE_EFFORTS, CLAUDE_LAUNCH_MODES, CODEX_EFFORTS, CODEX_LAUNCH_MODES, launchModeArgs, PERMISSION_ON } from "../../../packages/protocol/launch-rules.ts";
import { agentDriver } from "../agents/agent-driver.ts";
import { isGeminiProcess } from "../agents/gemini-process.ts";
import { isHermesForeground } from "../agents/hermes/hermes-process.ts";
import { ALLOW_LABEL, DENY_LABEL } from "../approvals/extension.ts";
import { ALLOW_SESSION_LABEL } from "../approvals/pi.ts";
import { earlierHermesLauncher, hermesLauncherArgv, hermesRelaunchedArgv } from "../fixtures/hermes-installed-launcher.ts";

const agent = (id: string) => AGENTS.find((one) => one.id === id)!;

it("starts each agent of the new screens with the words that today's settings stand for", () => {
  const modes = (id: string): readonly string[] => {
    const known = AGENT_PERMISSIONS[id];
    return id === "claude" ? CLAUDE_LAUNCH_MODES : id === "codex" ? CODEX_LAUNCH_MODES : !known ? [] : known.kind === "switch" ? [PERMISSION_ON] : known.modes;
  };
  const words = (id: string, mode: string) => launchModeArgs(id, id === "claude" ? { claudeLaunchMode: mode } : id === "codex" ? { codexLaunchMode: mode } : { agentPermissions: { [id]: mode } });
  for (const { id, permissions = {} } of AGENTS) expect([id, permissions]).toEqual([id, Object.fromEntries(modes(id).flatMap((mode) => words(id, mode).length > 0 ? [[mode, words(id, mode)]] : []))]);
  expect([Object.keys(agent("claude").efforts!), Object.keys(agent("codex").efforts!)]).toEqual([[...CLAUDE_EFFORTS], [...CODEX_EFFORTS]]);
});

it("puts what was chosen before the conversation, and takes no word it does not know", () => {
  expect(argvOf({ agent: "claude", permission: "plan", model: "opus[1m]", effort: "high" })).toEqual(["claude", "--permission-mode", "plan", "--effort", "high", "--model", "opus[1m]"]);
  expect(argvOf({ agent: "codex", permission: "readOnly", resume: "a2" })).toEqual(["codex", "--sandbox", "read-only", "--ask-for-approval", "on-request", "resume", "a2"]);
  for (const start of [{ permission: "fullAccess" }, { effort: "ultra" }, { permission: "constructor" }]) expect(() => argvOf({ agent: "claude", ...start })).toThrow("cannot be started with");
});

it("has Pi ask before each command as today's does, unless the setting says not to", async () => {
  const folder = mkdtempSync(join(tmpdir(), "next starts-")), pi = { agent: "pi", resume: "a2" }, yes = () => true, no = () => false;
  try {
    expect(argvOf(pi, asking(folder, no))).toEqual(["pi", "--session", "a2"]);
    expect(() => argvOf(pi, asking(null, yes))).toThrow("no place");
    expect(argvOf({ agent: "codex" }, asking(folder, yes))).toEqual(["codex"]);
    const [program, load, path, ...rest] = argvOf(pi, asking(folder, yes));
    expect([program, load, rest]).toEqual(["pi", "-e", ["--session", "a2"]]);

    type Call = (event: object, ctx: object) => Promise<object | undefined>;
    let call!: Call, said: string | undefined;
    const asked: unknown[] = [];
    (await import(path!) as { default(pi: object): void }).default({ on: (name: string, does: Call) => { if (name === "tool_call") call = does; } });
    const runs = async (answer?: string, toolName = "bash", mode = "tui") => { said = answer; return await call({ toolName, input: { command: "ls" } }, { mode, ui: { select: async (...words: unknown[]) => { asked.push(words.slice(0, 2)); return said; } } }); };
    const declined = { block: true, reason: "The user declined this command." };
    // Escape is no answer
    expect([await runs(ALLOW_LABEL), await runs(DENY_LABEL), await runs()]).toEqual([undefined, declined, declined]);
    expect(asked).toEqual(Array(3).fill(["Permission required: bash\n\nCommand: $ ls", [ALLOW_LABEL, ALLOW_SESSION_LABEL, DENY_LABEL]]));
    // reading a file needs no leave, and nobody could give it without the terminal
    expect([await runs(DENY_LABEL, "read"), await runs(DENY_LABEL, "bash", "print"), await runs(DENY_LABEL, "powershell")]).toEqual([undefined, undefined, declined]);
    expect([await runs(ALLOW_SESSION_LABEL), await runs(DENY_LABEL)]).toEqual([undefined, undefined]);
    expect(asked.length).toBe(5);
  } finally { rmSync(folder, { recursive: true, force: true }); }
});

it("knows a Gemini and a Hermes, and what an agent runs itself, as the new screens do", () => {
  const isOne = (id: string, argv: readonly string[]): boolean => whoIsIn({ told: null, commands: [argv] }).agent === id;
  for (const [argv, is] of [[["node", "/usr/bin/gemini", "--model", "m"], true], [["bun", "--smol", "/x/@google/gemini-cli/bundle/gemini.js"], true], [["C:\\npm\\gemini.cmd"], true], [["vim", "gemini"], false], [["node", "/srv/server.js", "gemini"], false], [[], false]] as const) expect([argv, isGeminiProcess(argv), isOne("gemini", argv)]).toEqual([argv, is, is]);
  const [python, ...inline] = hermesLauncherArgv, script = "/home/u/v/bin/hermes";
  for (const [argv, is] of [[[python, ...inline, "chat"], true], [[python, "-I", "-c", earlierHermesLauncher], true], [hermesRelaunchedArgv(["-q", "it's"]), true], [hermesRelaunchedArgv(["chat"], { script, marked: false }), true], [["python3.12", "-uX", "dev", script], true],
    [[python, ...inline, "--run-module", "http.server"], false], [hermesRelaunchedArgv(["--run-module", "http.server"]), false], [hermesRelaunchedArgv([], { script: "/home/u/bin/forge" }), false], [["python3", "-c", "print(1)", script], false], [["python3", "-m", "http.server", script], false], [["node", ...inline], false]] as [string[], boolean][]) expect([argv.at(-1), isHermesForeground({ argv }), isOne("hermes", argv)]).toEqual([argv.at(-1), is, is]);
  for (const { id, signs } of AGENTS) expect([id, agentDriver(id).signs]).toEqual([id, signs]);
});
