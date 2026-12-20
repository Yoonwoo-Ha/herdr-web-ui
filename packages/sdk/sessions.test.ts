import { describe, expect, it } from "bun:test";
import { createNativeClient } from "./core.ts";
import { createOvisClient, createSurface } from "./index.ts";
import type { OvisTransport } from "./transport.ts";

const model = { via: "codex", models: [], efforts: [], current: { model: "old", effort: null } } as const;

const snapshot = {
  herdr_lifetime: "generation",
  workspaces: [{ workspace_id: "w" }],
  tabs: [{ tab_id: "t", workspace_id: "w" }],
  agents: [{ pane_id: "p", agent: "codex" }],
  panes: [
    { pane_id: "shell", workspace_id: "w", tab_id: "t", agent_status: "working" },
    { pane_id: "p", workspace_id: "w", tab_id: "t", terminal_id: "term", agent_status: "idle", agent: "codex",
      agent_session: { agent: "codex", kind: "id", value: "thread", source: "herdr:codex" } },
  ],
};

function nativeHost() {
  const calls: string[] = [];
  const changes: unknown[] = [];
  const transport: OvisTransport = {
    openSocket(path) { throw new Error(`Unexpected socket ${path}`); },
    async fetch(path, init) {
      calls.push(`${init?.method ?? "GET"} ${path}`);
      const route = new URL(path, "http://ovis.test").pathname.replace(/^\/api\/machines\/worker\//, "/api/");
      switch (route) {
        case "/api/session/passive": return Response.json({ snapshot });
        case "/api/pane/read": return Response.json({ read: { text: "terminal" } });
        case "/api/pane/conversation": return Response.json({ source: "codex-transcript", turns: [] });
        case "/api/pane/commands": return Response.json({ commands: [{ name: "review", trigger: "$", source: "skill" }] });
        case "/api/pane/model":
          if (!init?.body) return Response.json(model);
          changes.push(JSON.parse(typeof init.body === "string" ? init.body : ""));
          return Response.json({ ...model, applied: false });
        default: throw new Error(`Unexpected route ${path}`);
      }
    },
  };
  return { transport, calls, changes };
}

function httpHost(...answers: Response[]) {
  const calls: { path: string; body: unknown; method: string }[] = [];
  const transport: OvisTransport = {
    openSocket(path) { throw new Error(`Unexpected socket ${path}`); },
    async fetch(path, init) {
      calls.push({ path, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined, method: init?.method ?? "GET" });
      const response = answers.shift();
      if (!response) throw new Error(`Unexpected request ${path}`);
      return response;
    },
  };
  return { calls, transport };
}

describe("tracked background tasks", () => {
  const native = { from: "A", key: "first", agent: "codex", prompt: "Review the diff" } as const;
  const parentId = "12345678-1111-4aaa-80a0-000000000123";
  const background = { ...native, backend: "fap", agent: "agy-acp", surface: "acp-v1", permission: "read-only", model: "gemini-4-neon-high", parentId } as const;
  const result = { id: "task", state: "opening", backend: "fap", agent: background.agent, from: native.from, createdAt: 1, updatedAt: 1 } as const;

  it("sends explicit FAP starts by HTTP and preserves native endpoints and task grouping", async () => {
    const { calls, transport } = httpHost(Response.json(result), Response.json(result), ...Array.from({ length: 3 }, () => Response.json({ id: "native" })));
    const pc = createNativeClient({ transport });
    const { id } = await pc.tasks.start({ ...background, signal: new AbortController().signal });
    await pc.tasks.cancel(id, { by: "A", backend: "fap" });
    await pc.tasks.start({ ...native, backend: "native", parentId });
    const target = { machineId: "local", paneId: "B", binding: "selection" };
    await pc.tasks.assign({ ...native, to: "B", target, parentId });
    await pc.tasks.cancel("native", { by: "A" });
    expect(calls).toEqual([
      { path: "/api/native-tasks/background", body: background, method: "POST" },
      { path: "/api/native-tasks/cancel", body: { id, by: "A", backend: "fap" }, method: "POST" },
      { path: "/api/native-tasks/start", body: { ...native, parentId }, method: "POST" },
      { path: "/api/native-tasks/assign", body: { ...native, parentId, to: "B", target: "selection" }, method: "POST" },
      { path: "/api/native-tasks/cancel", body: { id: "native", by: "A" }, method: "POST" },
    ]);
  });

  it("cannot broaden a read link into a background write through the task API", async () => {
    const { calls, transport } = httpHost(Response.json(result));
    await using sdk = createOvisClient({ transport, fapMode: "read" });
    for (const pc of [sdk, sdk.machine("local"), sdk.machines.get("local")]) {
      await expect(pc.tasks.start(background)).rejects.toMatchObject({ code: "read_only" });
      await expect(pc.tasks.cancel("id", { by: "A", backend: "fap" })).rejects.toMatchObject({ code: "read_only" });
      await expect(pc.tasks.release("id", { by: "A" })).rejects.toMatchObject({ code: "read_only" });
    }
    await expect(sdk.tasks.read("task")).resolves.toEqual(result);
    expect(calls.map(call => call.method)).toEqual(["GET"]);
  });

  it("fails closed for a missing FAP route, an invalid backend or a remote machine", async () => {
    const { calls, transport } = httpHost(Response.json({ error: { code: "not_found" } }, { status: 404 }));
    await using sdk = createOvisClient({ transport });
    const remote = sdk.machine("away");
    await expect(remote.tasks.start(background)).rejects.toMatchObject({ code: "task_remote_unsupported" });
    await expect(remote.tasks.cancel("id", { by: "A", backend: "fap" })).rejects.toMatchObject({ code: "task_remote_unsupported" });
    await expect(remote.tasks.release("id", { by: "A" })).rejects.toMatchObject({ code: "task_remote_unsupported" });
    for (const invalid of [
      { ...native, backend: "unknown" }, { ...native, parentId: "unverified" },
      { ...background, surface: "" }, { ...background, permission: undefined }, { ...background, permission: "unspecified" },
      { ...background, parentId: "bad" }, { ...background, model: "--help" }, { ...background, extra_args: [] },
    ]) {
      await expect(sdk.tasks.start(invalid as never)).rejects.toMatchObject({ kind: "usage" });
    }
    await expect(sdk.tasks.start(background)).rejects.toMatchObject({ kind: "not_found" });
    expect(calls.map(call => call.path)).toEqual(["/api/native-tasks/background"]);
  });

  it("releases an unknown FAP task through one local request and never interrupts its worker", async () => {
    const released = { ...result, state: "released" } as const;
    const { calls, transport } = httpHost(Response.json(released));
    await using sdk = createOvisClient({ transport, fapMode: "operate" });
    await expect(sdk.tasks.release("task", { by: "" })).rejects.toMatchObject({ kind: "usage" });
    await expect(sdk.tasks.release("task", { by: "A", backend: "native" } as never)).rejects.toMatchObject({ kind: "usage" });
    await expect(sdk.tasks.release("task", { by: "A" })).resolves.toEqual(released);
    expect(calls).toEqual([{ path: "/api/native-tasks/release", body: { id: "task", by: "A", backend: "fap" }, method: "POST" }]);
  });

  it("distinguishes a pending task from a lost interrupt without retrying either write", async () => {
    const { calls, transport } = httpHost(
      Response.json({ error: { code: "task_unconfirmed" } }, { status: 409 }),
      Response.json({ error: { code: "fap_delivery_unknown" } }, { status: 502 }),
    );
    const { tasks } = createNativeClient({ transport });
    const interrupt = () => tasks.cancel("task", { backend: "fap", by: "A" });
    await expect(interrupt()).rejects.toMatchObject({ kind: "conflict", code: "task_unconfirmed" });
    await expect(interrupt()).rejects.toMatchObject({ kind: "outcome_unknown", code: "fap_delivery_unknown" });
    expect(calls).toHaveLength(2);
  });
});

describe("native Ovis sessions", () => {
  it("resolves only an unambiguous local pane with matching terminal and folder, independently of focus", async () => {
    const own = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "edit", cwd: "/repo" };
    const answer = (...panes: unknown[]) => Response.json({ snapshot: { panes } });
    const { calls, transport } = httpHost(answer({ ...own, pane_id: "other", terminal_id: "other", focused: true }, own),
      answer(own, own), answer(own), answer(own));
    const pc = createNativeClient({ transport });
    expect(await pc.sessions.self({ terminalId: "t", cwd: "/link", physicalCwd: "/repo" }))
      .toEqual({ paneId: "p", terminalId: "t", workspaceId: "w", tabId: "edit" });
    await expect(pc.sessions.self({ terminalId: "t", cwd: "/repo" })).rejects.toMatchObject({ code: "self_unconfirmed" });
    await expect(pc.sessions.self({ paneId: "p", cwd: "/other" })).rejects.toMatchObject({ code: "self_unconfirmed" });
    await expect(pc.sessions.self({ paneId: "p", terminalId: "other", cwd: "/repo" })).rejects.toMatchObject({ code: "self_unconfirmed" });
    await expect(pc.sessions.self({ cwd: "/repo" })).rejects.toMatchObject({ code: "invalid_self" });
    expect(calls.map(call => call.path)).toEqual(Array(4).fill("/api/session/passive"));
  });

  it("binds a remote target to the observed selection and leaves an unconfirmed Codex thread untargetable", async () => {
    const reported = (selection: unknown) => {
      const agent_session = { agent: "codex", kind: "id", value: "thread", source: "ovis:codex", selection };
      return Response.json({ snapshot: { ...snapshot, panes: [{ ...snapshot.panes[1], agent_session }] } });
    };
    const invalid = [undefined, null, {}, 1, "", " "];
    const { transport } = httpHost(reported("one"), reported("two"), ...invalid.map(reported));
    await using client = createOvisClient({ transport });
    const sessions = client.machine("worker").sessions;
    const [first] = await sessions.list();
    const [again] = await sessions.list();
    expect(first).toMatchObject({ session: { value: "thread", selection: "one" }, target: { machineId: "worker", paneId: "p" } });
    expect(again).toMatchObject({ session: { value: "thread", selection: "two" }, target: { machineId: "worker", paneId: "p" } });
    expect(first!.target!.binding).not.toBe(again!.target!.binding);
    for (const _ of invalid) expect((await sessions.list())[0]!.target).toBeNull();
  });

  it("takes a Claude Code or Pi target from the host's own confirmation, never from a reported session", async () => {
    const pane = (agent: string) => ({ pane_id: agent, workspace_id: "w", tab_id: "t", terminal_id: `term-${agent}`, agent_status: "idle", agent,
      agent_session: { agent, kind: "id", value: "reported", source: `herdr:${agent}` } });
    const roster = { ...snapshot, agents: [{ pane_id: "claude", agent: "claude" }, { pane_id: "pi", agent: "pi" }], panes: [pane("claude"), pane("pi")] };
    // An older host answers the roster alone. A newer one names what it confirmed beside it.
    const { transport } = httpHost(Response.json({ snapshot: roster }), Response.json({ snapshot: roster, targets: { claude: "confirmed", pi: 7 } }));
    await using client = createOvisClient({ transport });
    expect((await client.sessions.list()).map(row => row.target)).toEqual([null, null]);
    const rows = await client.sessions.list();
    expect(rows.map(row => row.target)).toEqual([{ machineId: "local", paneId: "claude", binding: "confirmed" }, null]);
    expect(rows.map(row => row.session?.value)).toEqual(["reported", "reported"]);
  });

  it("names the host's reason for a row it can give no target, and never beside a target", async () => {
    const refusal = { code: "platform_unsupported", message: "why" };
    const roster = { ...snapshot, panes: [{ ...snapshot.panes[1], agent_session: null }] };
    const malformed = [null, "why", { code: "platform_unsupported" }, { code: "", message: "why" }];
    const { transport } = httpHost(
      // An older host names no reason. A newer one names it beside the roster.
      Response.json({ snapshot: roster, targets: {} }),
      Response.json({ snapshot: roster, targets: {}, refusals: { p: refusal } }),
      Response.json({ snapshot, targets: {}, refusals: { p: refusal } }),
      ...malformed.map(bad => Response.json({ snapshot: roster, targets: {}, refusals: { p: bad } })),
    );
    await using client = createOvisClient({ transport });
    const row = async () => (await client.sessions.list())[0]!;
    expect(await row()).toMatchObject({ target: null, targetRefusal: null });
    expect(await row()).toMatchObject({ target: null, targetRefusal: refusal });
    expect(await row()).toMatchObject({ target: { paneId: "p" }, targetRefusal: null });
    for (const _ of malformed) expect(await row()).toMatchObject({ target: null, targetRefusal: null });
  });

  it("joins agents to panes like the sidebar and keeps the chat and terminal on the same machine", async () => {
    const { transport, calls } = nativeHost();
    await using client = createOvisClient({ transport });
    const machine = client.machine("worker");
    const sessions = await machine.sessions.list();
    expect(sessions.map(s => [s.paneId, s.agent, s.workspaceId, s.terminalId])).toEqual([["p", "codex", "w", "term"]]);
    const live = machine.sessions.get(sessions[0]!.paneId);
    const target = sessions[0]!.target;
    expect(target).toMatchObject({ machineId: "worker", paneId: "p" });
    if (!target) throw new Error("Expected a bound session");
    await expect(client.sessions.get("p").send("hi", { target })).rejects.toMatchObject({ code: "pending_target_changed" });
    expect((await live.read({ before: "a/b", prompts: 2 })).source).toBe("codex-transcript");
    expect((await live.terminal.read()).text).toBe("terminal");
    expect((await live.commands())[0]).toMatchObject({ name: "review", trigger: "$" });
    expect(calls).toEqual([
      "GET /api/machines/worker/session/passive?targets=1",
      "GET /api/machines/worker/pane/conversation?pane_id=p&before=a%2Fb&prompts=2",
      "GET /api/machines/worker/pane/read?pane_id=p",
      "GET /api/machines/worker/pane/commands?pane_id=p",
    ]);
  });

  it("uses the displayed prompt id and the selected PC through the SDK and the tool registry", async () => {
    const shown = { prompt: { id: "card" } };
    const { transport, calls } = httpHost(Response.json(shown), Response.json(shown), Response.json({ ok: true }),
      Response.json({ error: { code: "prompt_changed" } }, { status: 409 }));
    await using client = createOvisClient({ transport });
    const surface = createSurface(client, { only: ["sessions.*"] });
    const input = { paneId: "w1:p2", machineId: "remote" };
    const answer = { prompt_id: "card", option_index: 0 };
    expect(await client.machine("remote").sessions.get(input.paneId).prompt()).toMatchObject(shown);
    expect(await surface.call("sessions.prompt", input)).toEqual(shown);
    expect(await surface.call("sessions.answer", { ...input, answer })).toEqual({ ok: true });
    await expect(client.machine("remote").sessions.get(input.paneId).answer(answer)).rejects.toMatchObject({ kind: "conflict", code: "prompt_changed" });
    expect(calls.slice(0, 2)).toEqual(Array(2).fill({
      path: "/api/machines/remote/pane/prompt?pane_id=w1%3Ap2", method: "GET", body: undefined,
    }));
    expect(calls.slice(2)).toEqual(Array(2).fill({
      path: "/api/machines/remote/pane/prompt/answer", method: "POST", body: { pane_id: "w1:p2", ...answer },
    }));
    await expect(surface.call("sessions.answer", { ...input, answer: { ...answer, pane_id: "other" } })).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(calls).toHaveLength(4);
  });

  it.each([
    [400, "invalid_answer", "usage"],
    [409, "prompt_changed", "conflict"],
    [504, "reply_unconfirmed", "outcome_unknown"],
  ] as const)("preserves a known prompt refusal from HTTP %i", async (status, code, kind) => {
    const { transport, calls } = httpHost(Response.json({ error: { code } }, { status }));
    await using client = createOvisClient({ transport });
    await expect(client.sessions.get("p").answer({ prompt_id: "card", option_index: 1 })).rejects.toMatchObject({ code, kind });
    expect(calls).toHaveLength(1);
  });

  it("preserves the host's confirmation for model and effort changes, including an unapplied choice", async () => {
    const { transport, calls, changes } = nativeHost();
    const live = createNativeClient({ transport }).sessions.get("p");
    expect(await live.model()).toMatchObject(model);
    expect(await live.setModel("small", { binding: "selection" })).toMatchObject({ ...model, applied: false });
    expect(await live.setReasoning("high")).toMatchObject({ ...model, applied: false });
    expect(changes).toEqual([{ pane_id: "p", model: "small", binding: "selection" }, { pane_id: "p", effort: "high" }]);
    expect(calls).toEqual(["GET /api/pane/model?pane_id=p", "POST /api/pane/model", "POST /api/pane/model"]);
  });

  it("refuses empty ids, invalid pages and blank choices before dispatch", async () => {
    const { transport, calls } = nativeHost();
    await using client = createOvisClient({ transport });
    expect(() => client.sessions.get(" ")).toThrow();
    const live = client.sessions.get("p");
    await expect(live.read({ prompts: 0 })).rejects.toMatchObject({ kind: "usage" });
    await expect(live.setModel("")).rejects.toMatchObject({ kind: "usage" });
    expect(calls).toEqual([]);
  });

  it("passes cancellation to every pane read and never submits an already cancelled change", async () => {
    const { transport, calls } = nativeHost();
    const fetch = transport.fetch.bind(transport);
    const reads: RequestInit[] = [];
    transport.fetch = (path, init) => {
      reads.push(init ?? {});
      return fetch(path, init);
    };
    const controller = new AbortController();
    const signal = controller.signal;
    const live = createNativeClient({ transport }, "worker").sessions.get("p/1");
    await live.read({ since: "a+b", from: "x & y", signal });
    await live.commands({ signal });
    await live.model({ signal });
    controller.abort();
    await expect(live.setReasoning("high", { signal })).rejects.toMatchObject({ kind: "timeout", code: "aborted" });
    expect(calls).toEqual([
      "GET /api/machines/worker/pane/conversation?pane_id=p%2F1&since=a%2Bb&from=x+%26+y",
      "GET /api/machines/worker/pane/commands?pane_id=p%2F1",
      "GET /api/machines/worker/pane/model?pane_id=p%2F1",
    ]);
    for (const init of reads) {
      expect(init.signal).toBe(signal);
      expect(init.cache).toBe("no-store");
    }
  });

  it("never treats an unanswered model change as safe to retry", async () => {
    const { transport } = nativeHost();
    transport.fetch = async () => { throw new Error("lost reply"); };
    await expect(createNativeClient({ transport }).sessions.get("p").setModel("small"))
      .rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
  });

  it("treats a host failure after a model change was asked as an unknown outcome, never a retryable one", async () => {
    const { transport } = nativeHost();
    // the host answers 500 for an error thrown after the change may already have applied
    transport.fetch = async () => new Response(JSON.stringify({ error: { code: "internal_error", message: "boom" } }), { status: 500, headers: { "content-type": "application/json" } });
    await expect(createNativeClient({ transport }).sessions.get("p").setModel("small"))
      .rejects.toMatchObject({ kind: "outcome_unknown", retryable: false });
  });
});

it("exposes failure and background state without changing native status or target identity", async () => {
  const variants = [
    { agent_status: "idle", turn_failed: true },
    { agent_status: "done", background_wait: true },
    { agent_status: "blocked", background_wait: true },
    { agent_status: "future" },
  ];
  const { transport } = httpHost(...variants.map(fields => Response.json({
    snapshot: { ...snapshot, panes: [{ ...snapshot.panes[1]!, ...fields }] },
  })));
  await using client = createOvisClient({ transport });
  const seen = [];
  for (const _ of variants) seen.push((await client.sessions.list())[0]!);
  expect(seen.map(row => [row.status, row.displayStatus])).toEqual([
    ["idle", "failed"], ["done", "waiting"], ["blocked", "blocked"], ["future", "unknown"],
  ]);
  expect(seen[0]!.target).not.toBeNull();
  expect(new Set(seen.map(row => row.target?.binding)).size).toBe(1);
});
