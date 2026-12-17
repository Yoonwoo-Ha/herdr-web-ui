import { AGENT_SOURCES } from "../skills/index.ts";
import { resolveAgent } from "../agents/common/pane-context.ts";
import { expect, it, mock, spyOn } from "bun:test";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { SUPPORTED_AGENT_KINDS } from "../../../packages/protocol/supported-agents.ts";
import { storeAgentVersion } from "../agents/common/agent-version.ts";
import { SESSION_HISTORY_AGENTS } from "../../../packages/protocol/session-history.ts";
import { agentDriver, driverApprovals, transcriptReader } from "../agents/agent-driver.ts";
import type { CommandAnswer } from "../agents/codex/codex-command.ts";
import type { CodexCommand } from "../agents/common/command-driver.ts";
import * as codex from "../approvals/codex.ts";
import * as herdr from "../herdr/client.ts";
import * as runtime from "../herdr-core/runtime.ts";
import { probeAgentModels } from "./agent-model-probe.ts";
import { storedSessionOfLaunch } from "./session-resume.ts";
import { commandDataRoute, sendCommandAsData } from "./command-data-send.ts";
import { prepareCommandSend } from "./command-sends.ts";
import { scanPaneCommands } from "./commands.ts";
import { builtinCommands } from "./command-catalog.ts";

const pane: HerdrPane = {
  pane_id: "driver", terminal_id: "term", tab_id: "tab", workspace_id: "workspace", agent_status: "idle", focused: true, revision: 1,
};

function route(agent: string, text: string) {
  const sent = prepareCommandSend({ ...pane, agent }, text);
  if (!sent) throw new Error(`No command recorded for ${agent} ${text}`);
  return commandDataRoute(sent, text);
}

it("routes commands from the pane's catalog with the provider's argument syntax", () => {
  expect(route("codex", "/plan  ")).toEqual({ agent: "codex", kind: "plan" });
  expect(route("codex", "/plan work")).toBeNull();
  expect(route("codex", "/compact")).toBeNull();
  expect(route("opencode", "/compact")).toEqual({ agent: "opencode", kind: "compact" });
  expect(route("opencode", "/compact focus")).toBeNull();
  expect(route("opencode", "/review  staged\nfiles")).toEqual({ agent: "opencode", kind: "command", name: "review", text: " staged\nfiles" });
  expect(route("opencode", "/review @skill")).toBeNull();
  expect(route("opencode", "/models")).toBeNull();
  expect(route("gentle-shell", "/efforts high")).toEqual({ agent: "omo", kind: "effort", level: "high" });
  expect(route("gentle-shell", "/plan")).toBeNull();
});

it("keeps ordinary commands typed on other agents and skips discovery where no source exists", async () => {
  for (const agent of SUPPORTED_AGENT_KINDS) {
    if (agent !== "opencode" && agent !== "codex") expect(route(agent, "/plan"), agent).toBeNull();
    if (agent !== "opencode" && agent !== "pi" && agent !== "omo") expect(route(agent, "/efforts high"), agent).toBeNull();
  }
  for (const agent of ["custom", "constructor", "__proto__", "toString", "dsh-tui", null, undefined]) {
    expect(builtinCommands(agent)).toEqual([]);
    expect(await scanPaneCommands(agent, null, {}, null, AbortSignal.abort())).toEqual([]);
    if (agent) expect(route(agent, "/review")).toBeNull();
  }
});

it("reads the version from the store the agent uses and keeps unknown or unreadable stores unverified", () => {
  const bytes = Buffer.from('{"type":"session_meta","payload":{"cli_version":"1.2.3"}}\n{"version":"4.5.6"}\n');
  const reader = { size: () => bytes.length, read: () => bytes };
  const source = { path: "store", sessionId: "session", readVersion: () => "7.8.9" };
  expect(storeAgentVersion("codex", source, reader)).toBe("1.2.3");
  expect(storeAgentVersion("claude", source, reader)).toBe("4.5.6");
  expect(storeAgentVersion("opencode", source, reader)).toBe("7.8.9");
  expect(storeAgentVersion("custom", source, reader)).toBeNull();
  expect(storeAgentVersion("opencode", { ...source, readVersion: () => { throw new Error("offline"); } }, reader)).toBeNull();
});

it("sends the command and the next turn only to the thread still shown, asking the writer at delivery", async () => {
  const target = { ...pane, agent: "codex", agent_session: { kind: "id", source: "herdr:codex", value: "thread", agent: "codex" } } satisfies HerdrPane;
  const live = spyOn(herdr, "paneGet").mockResolvedValue(target);
  const status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  const plan = spyOn(codex, "servedPlan").mockImplementation(async (_pane, _thread, mayWrite) => mayWrite() ? "applied" : "unsent");
  const over = Promise.resolve(true);
  const turn = spyOn(codex, "servedTurn").mockImplementation(async (_pane, _thread, _text, _id, mayWrite) =>
    mayWrite() ? { turn: "started", over } : "unsent");
  try {
    const command = route("codex", "/plan")!;
    expect(await sendCommandAsData(target, command, () => false)).toBeNull();
    expect(await sendCommandAsData(target, command, () => true)).toMatchObject({ ran: true });
    const driver = agentDriver(resolveAgent(target).agent);
    expect(await driver.text?.send(target, "hello", () => true, "client")).toMatchObject({ turn: "started", over });
    expect(turn.mock.calls[0]?.slice(0, 4)).toEqual(["driver", "thread", "hello", "client"]);
    const sessionOnly = { ...pane, agent_session: target.agent_session };
    const sessionDriver = agentDriver(resolveAgent(sessionOnly).agent);
    expect(sessionDriver).toBe(driver);
    expect(await sessionDriver.text?.send(sessionOnly, "next", () => true, "client")).toMatchObject({ turn: "started", over });
    plan.mockResolvedValueOnce("unknown");
    await expect(sendCommandAsData(target, command, () => true)).rejects.toMatchObject({ code: "timeout" });
    live.mockResolvedValue({ ...target, agent_session: { ...target.agent_session, value: "replacement" } });
    expect(await sendCommandAsData(target, command, () => true)).toBeNull();
    await expect(driver.text?.send(target, "late", () => true)).rejects.toMatchObject({ code: "pending_target_changed" });
    expect(plan).toHaveBeenCalledTimes(3);
    expect(turn).toHaveBeenCalledTimes(2);
  } finally {
    live.mockRestore();
    status.mockRestore();
    plan.mockRestore();
    turn.mockRestore();
  }
});

it("takes a Codex command's answer from the thread still shown, leaves one that never went to the terminal, and refuses one that may have run", async () => {
  const target = { ...pane, agent: "codex", agent_session: { kind: "id", source: "herdr:codex", value: "thread", agent: "codex" } } satisfies HerdrPane;
  const live = spyOn(herdr, "paneGet").mockResolvedValue(target);
  const status = spyOn(codex, "servedStatus").mockReturnValue({ threadId: "thread", model: null, context: null });
  const chosen = { threadId: "thread", selection: "choice" };
  let selected: typeof chosen | null = chosen;
  let answer: CommandAnswer = { text: "State: idle" };
  const command = mock(async (_route: CodexCommand, _mayWrite: () => boolean): Promise<CommandAnswer> => answer);
  const connection = spyOn(codex, "servedConnection").mockReturnValue({ selection: () => selected, command } as unknown as codex.Connection);
  try {
    const asked = route("codex", "/status")!;
    expect(asked).toEqual({ agent: "codex", kind: "status" });
    expect(await sendCommandAsData(target, asked, () => true)).toMatchObject({ ran: true, resultText: "State: idle" });
    const over = Promise.resolve(true);
    answer = { over };
    const started = await sendCommandAsData(target, route("codex", "/review")!, () => true);
    expect(started).toMatchObject({ ran: true, over });
    expect(started).not.toHaveProperty("resultText");
    answer = "unsent";
    expect(await sendCommandAsData(target, asked, () => true)).toBeNull();
    answer = "changed";
    await expect(sendCommandAsData(target, asked, () => true)).rejects.toMatchObject({ code: "pending_target_changed" });
    answer = "unknown";
    await expect(sendCommandAsData(target, asked, () => true)).rejects.toMatchObject({ code: "timeout" });
    // the TUI moved to another thread and back while the command was out: its answer is of no thread Chat chose
    command.mockImplementationOnce(async () => { selected = { ...chosen }; return { text: "late" }; });
    await expect(sendCommandAsData(target, asked, () => true)).rejects.toMatchObject({ code: "timeout" });
    expect(command).toHaveBeenCalledTimes(6);
    live.mockResolvedValue({ ...target, agent_session: { ...target.agent_session, value: "replacement" } });
    await expect(sendCommandAsData(target, asked, () => true)).rejects.toMatchObject({ code: "pending_target_changed" });
    live.mockResolvedValue(target);
    selected = null;
    expect(await sendCommandAsData(target, asked, () => true)).toBeNull();
    connection.mockReturnValue(null);
    expect(await sendCommandAsData(target, asked, () => true)).toBeNull();
    expect(command).toHaveBeenCalledTimes(6);
  } finally {
    live.mockRestore();
    status.mockRestore();
    connection.mockRestore();
  }
});

it("matches each native resume command to the session the host locks and rejects shell operands", () => {
  for (const name of SESSION_HISTORY_AGENTS) {
    const resume = agentDriver(name).resume!;
    const [kind, ...args] = resume.argv("session_42")!;
    expect(kind).toBe(name);
    expect(storedSessionOfLaunch(name, args)).toBe("session_42");
    expect(storedSessionOfLaunch(name, ["--", ...args])).toBeNull();
    expect(resume.argv("../outside")).toBeNull();
  }
  expect(storedSessionOfLaunch("claude", ["-r=first"])).toBe("first");
  expect(storedSessionOfLaunch("omo", ["--session", "second"])).toBe("second");
  expect(storedSessionOfLaunch("codex", ["-r=unrelated"])).toBeNull();
});

it("uses one transcript reader for history and live output, and only the agent's registered hook", () => {
  const entry = JSON.stringify({ type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "Answer" }] } });
  const reader = transcriptReader("claude-transcript");
  const live = reader.incremental!({ path: "unused" });
  live.write(entry + "\n");
  expect(live.snapshot()).toEqual(reader.parse(entry, { path: "unused" }));
  expect(live.snapshot()[0]?.parts).toEqual([{ kind: "text", text: "Answer", phase: "final_answer" }]);
  expect(driverApprovals.map(adapter => adapter.kind).sort()).toEqual(["claude", "cmd", "copilot", "omo", "omp", "pi"]);
  for (const hook of driverApprovals) expect(agentDriver(hook.kind).approval).toBe(hook);
});

it("exposes only implemented operations and keeps unsupported sends off native channels", () => {
  for (const name of SUPPORTED_AGENT_KINDS) {
    const driver = agentDriver(name);
    expect(Boolean(driver.stream) !== Boolean(driver.page), name).toBe(true);
    expect(Boolean(driver.model), name).toBe(["claude", "codex", "pi", "omo", "agy"].includes(name));
  }
  for (const name of ["constructor", "__proto__", "toString", "other"]) {
    expect(agentDriver(name).resume).toBeUndefined();
    expect(agentDriver(name).model).toBeUndefined();
    expect(agentDriver(name).text).toBeUndefined();
  }
});

it("names a model-switch picker only on a builtin of an agent whose driver has that switch", () => {
  const named = Object.entries(AGENT_SOURCES).flatMap(([agent, source]) => Object.keys(source.pickers ?? {}).map((name) => ({ agent, name, source })));
  expect(named.map(({ agent }) => agent)).toContain("agy");
  for (const { agent, name, source } of named) {
    expect(source.builtins, `${agent} /${name}`).toContain(name);
    expect(agentDriver(agent).model, `${agent} /${name}`).toBeDefined();
  }
});

it("binds native prompts to the owning reader and keeps inactive pickers out of the command path", () => {
  const screen = [
    "Would you like to run the following command?", "echo first", "› 1. Yes, proceed",
    "  2. No, cancel", "Press enter to confirm or esc to cancel",
  ].join("\n");
  const codexPrompt = agentDriver("codex").prompt;
  const approval = codexPrompt.parse(screen, null, true, [], null, false);
  expect(approval?.responder).toBe("codex-approval");
  expect(approval && codexPrompt.live?.answer(pane.pane_id, approval, { pane_id: pane.pane_id, prompt_id: approval.id })).toBeNull();
  expect(agentDriver("copilot").prompt.reads("idle")).toBe(false);
  expect(agentDriver("copilot").prompt.reads("blocked")).toBe(true);
  expect(agentDriver("kiro").prompt.owns?.("fallback-menu")).toBe(false);
  expect(agentDriver("kiro").prompt.owns?.("kiro-approval")).toBe(true);
});

it.skipIf(process.platform === "win32")("locates only the installed agent's declared model probe", async () => {
  const binaries: string[] = [];
  const locate = async (name: string, binary: string) => { binaries.push(name, binary); return null; };
  const machine = spyOn(runtime, "hcMachine").mockReturnValue(null);
  try {
    expect(await probeAgentModels("codex", locate)).toBe("not_installed");
    expect(await probeAgentModels("prime-agent", locate)).toBe("not_installed");
    expect(await probeAgentModels("opencode", locate)).toBeNull();
    expect(await probeAgentModels("constructor", locate)).toBeNull();
    expect(binaries).toEqual(["codex", "codex", "prime-agent", "prime-agent"]);
    machine.mockReturnValue({ name: "remote", id: "other" });
    expect(await probeAgentModels("codex", locate)).toBeNull();
    expect(binaries).toHaveLength(4);
  } finally {
    machine.mockRestore();
  }
});
