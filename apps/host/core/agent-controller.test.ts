import { expect, it, spyOn } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { typingLeases } from "../terminal/typing-lease.ts";
import * as herdr from "../herdr/client.ts";
import * as claudeProgram from "../agents/claude/claude-program.ts";
import * as launcher from "../panes/agent-launch.ts";
import * as served from "../runtime/capabilities.ts";
import { launchedAgents } from "../panes/launched-agents.ts";
import { AgentController } from "./agent-controller.ts";
import { holdingCore, PAINTS } from "./holding-core.fake.ts";
import { SessionManager } from "./session-manager.ts";

it.skipIf(process.platform !== "linux" && process.platform !== "darwin")("only sets up the host's Codex home on launches without a pane-specific home", async () => {
  const root = mkdtempSync(join(tmpdir(), "ovis-native-codex-"));
  const host = join(root, "host");
  const sessions = new SessionManager(() => "runtime");
  const agents = new AgentController({ codexStatuslineHome: () => host }, sessions);
  const create = spyOn(sessions, "create").mockResolvedValue({ workspace_id: "w", pane_id: "local-codex", terminal_id: "local-codex" });
  const start = spyOn(herdr, "agentStart").mockResolvedValue({});
  const agent = { kind: "codex", name: "local-codex" };
  try {
    for (const key of ["HOME", "CODEX_HOME"]) {
      expect(await agents.open({ env: { [key]: join(root, "other") } }, agent)).toMatchObject({ agent_started: true });
      expect(readdirSync(root)).toEqual([]);
    }
    expect(await agents.open({}, agent)).toMatchObject({ agent_started: true });
    expect(readFileSync(join(host, "config.toml"), "utf8")).toContain("thread-id");
  } finally {
    launchedAgents.forget("local-codex");
    start.mockRestore();
    create.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

for (const result of ["ready", "unavailable", "replaced", "queue failed", "replaced while queuing"] as const) {
  it(`binds the first message to its requesting page and the launched process (${result})`, async () => {
    let runtime = "old";
    const sessions = new SessionManager(() => runtime);
    const agents = new AgentController({}, sessions);
    const steps: string[] = [];
    using _create = spyOn(sessions, "create").mockImplementation(async () => {
      steps.push("create");
      return { workspace_id: "w", pane_id: "p", terminal_id: "terminal" };
    });
    using _launch = spyOn(launcher, "agentLaunch").mockImplementation(async (paneId, agent, launched) => {
      steps.push(`launch ${paneId} ${String(agent.kind)}`);
      if (result === "unavailable") return { agent_started: false, error: { code: "agent_start_failed", message: "no agent" } };
      if (result === "replaced") runtime = "new";
      launched?.(42);
      return { agent_started: true };
    });
    const ask = { at: (pane: string) => { steps.push(`bound ${pane}`); }, end: () => { steps.push("end"); } };
    const agent = { kind: "omo" };
    agents.onStart(agent, async pane => { steps.push(`started ${pane}`); });
    const opening = agents.open({ workspaceId: "w" }, agent, {
      text: "message", requester: "page",
      ask: requester => { steps.push(`ask ${requester}`); return ask; },
      queue: async (pane, text, kind, request, pid) => {
        steps.push(`queue ${pane} ${kind} ${pid} ${text}`);
        expect(request).toBe(ask);
        if (result === "queue failed") throw new herdr.HerdrError("cancelled", "page left");
        if (result === "replaced while queuing") runtime = "new";
        return { id: "id", state: "held", error: { code: "unattended", message: "page left" }, created_at: "", request_id: 1, text };
      },
    });
    if (result === "replaced" || result === "replaced while queuing") {
      await expect(opening).rejects.toMatchObject(result === "replaced" ? { code: "connect_failed" }
        : { code: "first_message_interrupted", receipt: { id: "id", held: "unattended" } });
      expect(steps).toEqual(["ask page", "create", "bound p", "launch p omo", ...(result === "replaced" ? [] : ["started p", "queue p omo 42 message"]), "end"]);
      return;
    }
    const answer = await opening;
    expect(steps).toEqual(["ask page", "create", "bound p", "launch p omo", ...(result === "unavailable" ? [] : ["started p", "queue p omo 42 message"]), "end"]);
    expect(answer).toMatchObject({ workspace_id: "w", pane_id: "p", agent_started: result !== "unavailable" });
    if (result === "ready") expect(answer.first_message).toEqual({ id: "id", held: "unattended" });
    if (result === "unavailable") expect(answer.first_message).toBeNull();
    if (result === "queue failed") expect(answer.first_message).toMatchObject({ error: { code: "cancelled" } });
  });
}

it("sends an interrupt in the pane lane and drops one that outlives its runtime", async () => {
  let runtime = "one";
  const agents = new AgentController({}, new SessionManager(() => runtime));
  const steps: string[] = [];
  const keys = spyOn(herdr, "paneSendKeys").mockImplementation(async (paneId, keys) => { steps.push(`keys ${paneId} ${keys.join()}`); });
  const input = {
    serialize: async <T>(id: string, task: () => Promise<T>) => { steps.push("lane " + id); return await task(); },
    settleAfterTyping: async (id: string) => { steps.push("settle " + id); },
    personTyped: (id: string) => { steps.push("typed " + id); },
  };
  try {
    await agents.interrupt("p", input);
    expect(steps).toEqual(["lane p", "settle p", "typed p", "keys p ctrl+c"]);
    const queued = agents.interrupt("p", input);
    runtime = "two";
    await expect(queued).rejects.toMatchObject({ code: "connect_failed" });
    expect(keys).toHaveBeenCalledTimes(1);
  } finally {
    keys.mockRestore();
  }
});

// hc holds a key sent by name until nobody has typed for 3 s: the turn it was to stop can be over by then
it.each(["kitty", "kittyEvents", "legacy"] as const)("presses an interrupt at once on herdr-core, a longer list of keys by name (%s)", async (mode) => {
  const agents = new AgentController({}, new SessionManager(() => "one"));
  const root = mkdtempSync(join(tmpdir(), "ovis-interrupt-"));
  try {
    const pressed: string[] = [];
    let turn = "the turn";
    using _core = holdingCore(join(root, "core"), { paint: PAINTS[mode], held: () => { turn = "the next turn"; }, reached: (key) => { pressed.push(`${key} in ${turn}`); } });
    await agents.interrupt("p", {});
    expect(pressed).toEqual([`${JSON.stringify(mode === "legacy" ? "\u0003" : "\u001b[99;5u")} in the turn`]);
    // written as one, Esc and the key after it could read as Alt and that key
    await agents.send("p", { keys: ["esc", "down"] }, {});
    expect(pressed.slice(1)).toEqual(["esc down by name in the next turn"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("interrupts unless another agent is seen in front by the time the key can go, on herdr-core", async () => {
  const agents = new AgentController({}, new SessionManager(() => "one"));
  const root = mkdtempSync(join(tmpdir(), "ovis-interrupt-"));
  /** what stands in front at each look at the pane, the last of them from then on */
  let looks: string[] = [], front = "";
  const pane = spyOn(herdr, "paneGet").mockImplementation(async () => {
    front = looks.length > 1 ? looks.shift()! : looks[0]!;
    if (front === "no answer") throw new herdr.HerdrError("timeout", front);
    return { pane_id: "p", cwd: root, agent: front === "a shell" ? null : "claude" } as Awaited<ReturnType<typeof herdr.paneGet>>;
  });
  const info = spyOn(herdr, "paneProcessInfo").mockImplementation(async () => ({
    foreground_processes: [front === "its command" ? { pid: 200, argv: ["sleep", "60"], cwd: root } : { pid: front === "Claude" ? 41 : 42, argv: ["claude"], cwd: root }],
  }) as Awaited<ReturnType<typeof herdr.paneProcessInfo>>);
  try {
    for (const [asked, now, stops] of [
      ["Claude", "Claude", true], ["Claude", "another Claude", false],
      // hc names the job in front alone: while Claude runs a command there, that one
      ["Claude", "its command", true], ["Claude", "no answer", true], ["Claude", "a shell", true],
      ["its command", "Claude", true], ["a shell", "Claude", true],
    ] as const) {
      // as it is asked, and right before the key: the lane and the attach take time
      looks = [asked, now];
      const steps: string[] = [];
      using _core = holdingCore(join(root, "core"), { reached: () => { steps.push("key"); } });
      const failed = await agents.interrupt("p", { personTyped: () => { steps.push("typed"); } }).then(() => null, (error: unknown) => error);
      // told as typing before its bytes, and not at all where it did not go
      expect([asked, now, steps, failed === null]).toEqual([asked, now, stops ? ["typed", "key"] : [], stops]);
    }
  } finally {
    pane.mockRestore();
    info.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});

it("checks the runtime after admission, before notifying the pane of HTTP keys", async () => {
  let runtime = "one";
  const agents = new AgentController({}, new SessionManager(() => runtime));
  const admitted = typingLeases.admit.bind(typingLeases);
  using _admission = spyOn(typingLeases, "admit").mockImplementation(async (pane, writer) => {
    const pass = await admitted(pane, writer);
    runtime = "replacement";
    return pass;
  });
  using writes = spyOn(herdr, "paneSendKeys").mockResolvedValue(undefined);
  const typed: string[] = [];
  await expect(agents.interrupt("p", { personTyped: pane => typed.push(pane) })).rejects.toMatchObject({ code: "connect_failed" });
  expect(typed).toEqual([]);
  expect(writes).not.toHaveBeenCalled();
});

it("verifies an Antigravity side question in its pane lane and keeps the guard until dispatch", async () => {
  let runtime = "one";
  const agents = new AgentController({}, new SessionManager(() => runtime));
  const order: string[] = [];
  const serialize = async <T>(paneId: string, work: () => Promise<T>) => {
    order.push("start " + paneId);
    try { return await work(); } finally { order.push("end"); }
  };
  using transcript = spyOn(agents, "transcript").mockImplementation(async () => {
    order.push("check");
    return { source: "agy-transcript" as const, path: "history", agy: { root: "root", path: "history", session: "s", pid: 42, started: "now" } };
  });
  using prompt = spyOn(herdr, "agentPrompt").mockImplementation(async (_pane, _text, _socket, guard) => {
    order.push("prompt");
    expect(guard?.()).toBe(true);
    runtime = "replacement";
    expect(guard?.()).toBe(false);
  });
  const controller = new AbortController();
  const ask = (session: string) => agents.askAgy("p", "/btw hello", session, serialize, controller.signal);
  await ask("s");
  expect(order).toEqual(["start p", "check", "prompt", "end"]);
  await expect(ask("stale")).rejects.toMatchObject({ code: "pending_target_changed" });
  controller.abort();
  await expect(ask("s")).rejects.toMatchObject({ code: "cancelled" });
  expect(prompt).toHaveBeenCalledTimes(1);
  expect(transcript).toHaveBeenCalledTimes(2);
});

it("types no side question into an Antigravity whose conversation is known only for reading", async () => {
  const agents = new AgentController({}, new SessionManager(() => "one"));
  using _transcript = spyOn(agents, "transcript").mockResolvedValue({ source: "agy-transcript", path: "history", agy: { root: "root", path: "history", session: "s", pid: 42, started: "now", readOnly: true } });
  using prompt = spyOn(herdr, "agentPrompt").mockResolvedValue(undefined);
  await expect(agents.askAgy("p", "/btw hello", "s", async (_pane, work) => work(), new AbortController().signal)).rejects.toMatchObject({ code: "pending_target_changed" });
  expect(prompt).not.toHaveBeenCalled();
});

it("parallelizes and deduplicates has(kind) calls in available()", async () => {
  const agents = new AgentController({}, new SessionManager(() => "one"));
  const manifests = spyOn(herdr, "agentManifests").mockResolvedValue({
    manifests: [{ agent: "codex" }, { agent: "cmd" }],
  } as unknown as Awaited<ReturnType<typeof herdr.agentManifests>>);
  const which = spyOn(Bun, "which").mockReturnValue(null);
  const counts = new Map<string, number>();
  let active = 0;
  let peak = 0;
  const gates: (() => void)[] = [];
  try {
    const pending = agents.available(async (kind) => {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
      active++;
      peak = Math.max(peak, active);
      await new Promise<void>((resolve) => { gates.push(resolve); setImmediate(resolve); });
      active--;
      return kind === "gjc";
    });
    const list = await pending;
    expect(peak).toBeGreaterThan(1);
    for (const [, count] of counts) expect(count).toBe(1);
    expect(list.find((entry) => entry.kind === "gjc")?.installed).toBe(true);
    expect(list.find((entry) => entry.kind === "cmd")?.installed).toBe(false);
  } finally {
    for (const wake of gates) wake();
    which.mockRestore();
    manifests.mockRestore();
  }
});

it("counts a Claude Code only its native installer's file has as installed where the runtime starts it by that file", async () => {
  const agents = new AgentController({}, new SessionManager(() => "one"));
  using _manifests = spyOn(herdr, "agentManifests").mockResolvedValue({ manifests: [{ agent: "claude" }] } as unknown as Awaited<ReturnType<typeof herdr.agentManifests>>);
  using _which = spyOn(Bun, "which").mockReturnValue(null);
  using _file = spyOn(claudeProgram, "nativeClaude").mockReturnValue("/home/me/.local/bin/claude");
  using runtime = spyOn(served, "capabilities");
  const installed = async () => (await agents.available(async () => false)).find((entry) => entry.kind === "claude")?.installed;
  runtime.mockReturnValue(served.HERDR_CORE);
  expect(await installed()).toBe(true);
  runtime.mockReturnValue(served.HERDR);
  expect(await installed()).toBe(false);
});
