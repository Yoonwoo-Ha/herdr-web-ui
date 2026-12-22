import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { PaneModelState } from "../../../packages/protocol/pane-model.ts";
import type { LeaseServerFrame } from "../../../packages/protocol/typing-lease.ts";
import * as herdr from "../herdr/client.ts";
import * as codex from "../approvals/codex.ts";
import * as omoSocket from "../panes/omo-pane-socket.ts";
import * as omoControl from "../agents/omo/omo-control.ts";
import * as pi from "../agents/pi/pi.ts";
import * as runtime from "../herdr-core/runtime.ts";
import * as conversation from "../panes/conversation.ts";
import * as agyStore from "../agents/agy/agy-store.ts";
import * as agyModel from "./agy-model.ts";
import * as claude from "./claude-model.ts";
import { useTerminalCommandDeps } from "./type-command.ts";
import { PI_BRIDGE_MODEL_VERSION } from "../../../packages/protocol/pi-ask-bridge.ts";
import { handlePaneModelRequest } from "../panes/pane-model.ts";
import { HcError } from "../../../packages/hc/connection.ts";
import { inputLedger } from "../terminal/input-ledger.ts";
import { typingLeases } from "../terminal/typing-lease.ts";
import { paneControl, type PaneLane, terminalModelReason } from "./pane-control.ts";

const restores: (() => void)[] = [];
afterEach(() => { for (const restore of restores.splice(0)) restore(); });
function spy<T extends object, K extends keyof T & string>(module: T, name: K, impl: T[K]): void {
  const mocked = spyOn(module as Record<K, (...args: never[]) => unknown>, name).mockImplementation(impl as (...args: never[]) => unknown);
  restores.push(() => mocked.mockRestore());
}

let paneSeq = 0;
/** A pane id no other test touched: the ledger and the typing leases are the process's own. */
const freshPane = (): string => `w9:p${++paneSeq}-${crypto.randomUUID().slice(0, 8)}`;

type PaneSeen = { agent: string; agent_session?: unknown; terminal_id?: string };
const showing = (thread: string, agent = "codex"): PaneSeen => ({ agent, agent_session: { agent, kind: "id", value: thread, source: `herdr:${agent}` } });

/** herdr's answer for each pane, which a test changes as the pane changes. */
function panes(initial: Record<string, PaneSeen>) {
  const now = new Map(Object.entries(initial));
  spy(herdr, "paneGet", (async (paneId: string) => {
    const pane = now.get(paneId);
    if (!pane) throw new herdr.HerdrError("pane_not_found", "no such pane");
    return { pane_id: paneId, terminal_id: `t-${paneId}`, agent_status: "idle", ...pane } as HerdrPane;
  }) as typeof herdr.paneGet);
  return { set: (paneId: string, pane: PaneSeen) => now.set(paneId, pane) };
}

/** A pane's input lane as core/input.ts runs it: one task at a time, in the order they came. */
function fifoLane(): PaneLane {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(paneId: string, task: () => Promise<T>): Promise<T> => {
    const run = (tails.get(paneId) ?? Promise.resolve()).then(task, task);
    tails.set(paneId, run.catch(() => {}));
    return run;
  };
}

const STATE: PaneModelState = {
  via: "codex", models: [{ id: "m1", label: "M1" }, { id: "m2", label: "M2" }], efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }],
  current: { model: "m1", effort: "low" },
};

/**
 * Ovis's connection to the Codex server it started in the pane, as a control meets it (approvals/codex.ts Connection):
 * the thread it names, and each change it sent. The request goes only where `mayWrite` lets it, as changeSettings asks.
 */
function codexConnection(thread: { id: string }, beforeWrite?: () => void) {
  const changes: { threadId: string; change: unknown }[] = [];
  let answer: "applied" | "refused" | "unknown" = "applied";
  const connection = {
    closed: false,
    status: () => ({ threadId: thread.id }),
    modelState: async () => STATE,
    changeSettings: async (threadId: string, change: unknown, mayWrite: () => boolean) => {
      beforeWrite?.();
      if (!mayWrite()) return "unsent";
      changes.push({ threadId, change });
      return answer;
    },
  };
  return { connection: connection as unknown as codex.Connection, changes, answer: (next: typeof answer) => { answer = next; } };
}

/** The connection servedConnection names for every pane now, which a test replaces as a new launch would. */
function served(first: ReturnType<typeof codexConnection>) {
  let current: codex.Connection | null = first.connection;
  spy(codex, "servedConnection", (() => current) as typeof codex.servedConnection);
  return { replace: (next: codex.Connection | null) => { current = next; } };
}

const lane = fifoLane();
const route = (paneId: string, body?: Record<string, unknown>, readOnly = false) => {
  const url = new URL(`http://x/api/pane/model${body ? "" : `?pane_id=${encodeURIComponent(paneId)}`}`);
  const request = new Request(url, body ? { method: "POST", body: JSON.stringify({ pane_id: paneId, ...body }), headers: { "content-type": "application/json" } } : {});
  return handlePaneModelRequest(request, url, url.pathname, { control: (id) => paneControl(id, lane), readOnly, inTerminal: terminalModelReason });
};

const json = async (response: Response | null) => ({ status: response!.status, body: await response!.json() as Record<string, unknown> });

/** A connection holding pane `paneId`'s typing lease: `revoked` settles when the gate asks it back, `ack` gives it. */
function leaseHeld(paneId: string, connection = `c-${crypto.randomUUID()}`) {
  const told: LeaseServerFrame[] = [];
  const revoked = Promise.withResolvers<void>();
  typingLeases.request(paneId, connection, (frame) => { told.push(frame); if (frame.type === "lease-revoke") revoked.resolve(); });
  const grant = told.at(-1);
  if (grant?.type !== "lease-grant") throw new Error(`not granted: ${JSON.stringify(grant)}`);
  restores.push(() => typingLeases.release(paneId, connection, grant.seq));
  return { revoked: revoked.promise, ack: () => typingLeases.ack(paneId, connection, grant.seq) };
}

const newDir = tempFolders("pane-control-");
afterEach(newDir.removeAll);

describe("a pane's model controls, as each agent offers them (today's paths, kept)", () => {
  it("asks and tells a Codex on the server Ovis started for it as data, on the thread the pane shows", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    expect(await json(await route(paneId))).toEqual({ status: 200, body: { ...STATE, binding: expect.any(String) } });
    expect((await route(paneId, { effort: "high" }))!.status).toBe(200);
    expect(codexSide.changes).toEqual([{ threadId: "t1", change: { effort: "high" } }]);
  });

  it("keeps the binding across reads when herdr returns the same session fields in another order", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("t1") });
    const side = codexConnection({ id: "t1" });
    served(side);
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    herdrPanes.set(paneId, { agent: "codex", agent_session: { value: "t1", kind: "id", source: "herdr:codex", agent: "codex" } });
    expect((await json(await route(paneId))).body["binding"]).toBe(binding);
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { model: "m2", binding });
    await lease.revoked;
    herdrPanes.set(paneId, showing("t1"));
    lease.ack();
    expect(await json(await changing)).toMatchObject({ status: 200, body: { binding } });
    expect(side.changes).toEqual([{ threadId: "t1", change: { model: "m2" } }]);
  });

  it.each(["terminal", "thread", "launch", "source", "agent"])("rejects a pick after the %s changes between GET and POST", async (changed) => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("t1") });
    const thread = { id: "t1" };
    const first = codexConnection(thread);
    const launches = served(first);
    const binding = (await json(await route(paneId))).body["binding"];
    const before = inputLedger.mark(paneId);
    const second = codexConnection(thread);
    if (changed === "thread") { thread.id = "t2"; herdrPanes.set(paneId, showing("t2")); }
    if (changed === "launch") launches.replace(second.connection);
    if (changed === "terminal") herdrPanes.set(paneId, { ...showing("t1"), terminal_id: "replacement" });
    if (changed === "source") herdrPanes.set(paneId, { agent: "codex", agent_session: { agent: "codex", kind: "id", value: "t1", source: "other" } });
    if (changed === "agent") herdrPanes.set(paneId, { agent: "hermes" });
    const fresh = (await json(await route(paneId))).body["binding"];
    if (changed !== "agent") expect(fresh).toBeString();
    expect(fresh).not.toBe(binding);
    expect(await json(await route(paneId, { effort: "high", binding }))).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
    expect([first.changes, second.changes, inputLedger.mark(paneId)]).toEqual([[], [], before]);
  });

  it("rejects an old model list when Codex resumes the same thread, including during the final server lookup", async () => {
    const paneId = freshPane();
    const showing = (selection: string) => ({ agent: "codex", agent_session: { agent: "codex", source: "ovis:codex", kind: "id", value: "t1", selection } });
    const herdrPanes = panes({ [paneId]: showing("first") });
    let selection = "first";
    spy(codex, "servedSelection", () => ({ threadId: "t1", selection }));
    const side = codexConnection({ id: "t1" }, () => { selection = "third"; });
    served(side);
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    selection = "second";
    herdrPanes.set(paneId, showing(selection));
    const fresh = (await json(await route(paneId))).body["binding"];
    expect(fresh).toBeString();
    expect(fresh).not.toBe(binding);
    for (const token of [binding, fresh]) {
      expect(await json(await route(paneId, { binding: token, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
    }
    expect(side.changes).toEqual([]);
  });

  it("rejects a malformed or unknown binding without treating it as a legacy pick", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("t1") });
    const side = codexConnection({ id: "t1" });
    served(side);
    for (const binding of ["", false, null, 2]) expect((await route(paneId, { binding, model: "m1" }))!.status).toBe(400);
    expect((await route(paneId, { binding: "stale", model: "m1" }))!.status).toBe(409);
    expect(side.changes).toEqual([]);
  });

  it("names Codex's refusal, a change that may not have reached it, and refuses a choice it does not offer", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    codexSide.answer("refused");
    expect(await json(await route(paneId, { model: "m2" }))).toEqual({ status: 409, body: { error: { code: "model_change_failed", message: "Codex refused the change" } } });
    codexSide.answer("unknown");
    expect(await json(await route(paneId, { model: "m2" }))).toEqual({ status: 409, body: { error: { code: "outcome_unknown", message: "Codex did not answer the change; check its terminal" } } });
    expect((await route(paneId, { model: "nope" }))!.status).toBe(400);
    expect(codexSide.changes).toHaveLength(2);
  });

  it("offers nothing for a Codex pane herdr says shows another conversation", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("t2") });
    served(codexConnection({ id: "t1" }));
    expect((await route(paneId))!.status).toBe(404);
  });

  it("leaves Claude Code's model to its terminal where Ovis cannot type safely, and an agent with no controls to none", async () => {
    const claude = freshPane(), hermes = freshPane();
    panes({ [claude]: { agent: "claude" }, [hermes]: { agent: "hermes" } });
    expect(await paneControl(claude, lane)).toBeNull();
    expect(await json(await route(claude))).toEqual({ status: 404, body: { error: { code: "model_in_terminal", message: "Ovis types /model for Claude Code only on herdr-core: pick one in its terminal" } } });
    expect(await paneControl(hermes, lane)).toBeNull();
    expect((await json(await route(hermes))).body).toEqual({ error: { code: "no_model_control", message: "This pane's agent takes no model change from here" } });
  });

  function claudeTerminal(read: () => { model: string | null; history: string }, send: (text: string) => void) {
    const foreground = { pid: 7 };
    useTerminalCommandDeps({ heldApprovals: () => [], freeInput: async () => {}, inputEmpty: async () => true });
    restores.push(() => useTerminalCommandDeps(null));
    spy(runtime, "coreConnection", (() => ({
      call: async (method: string, params: { text: string }, _timeout?: number, _cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>) => {
        if (method === "terminal.get") return { foreground, created_ms: 123, status: { state: "idle" } };
        if (method === "terminal.send") {
          await confirmWrite?.();
          beforeWrite?.();
          send(params.text);
          return {};
        }
        throw new Error(method);
      },
    })) as unknown as typeof runtime.coreConnection);
    spy(claude, "claudeModelList", async () => STATE.models.map(({ id }) => ({ value: id, resolvedModel: id })));
    spy(conversation, "paneConversation", async () => {
      const { model, history } = read();
      return { metadata: { model, reasoning_effort: null }, history_id: history, source: "claude-transcript", turns: [], cursor: null, version: "1" };
    });
    return foreground;
  }

  it("keeps Claude's confirmed model and binding through a pending read", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "claude" } });
    const sent: string[] = [];
    let confirmed = false;
    claudeTerminal(() => {
      if (confirmed) throw new conversation.ConversationReadPending();
      // The first read after typing confirms the model. The response must use that same report.
      confirmed = sent.length > 0;
      return { model: confirmed ? "m2" : "m1", history: "first" };
    }, text => sent.push(text));
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({
      status: 200, body: { binding, applied: true, current: { model: "m2" } },
    });
    expect(sent).toEqual(["/model m2"]);
  });

  /** A Claude no one has prompted: its session is known, and Claude 2.1.354 writes its transcript with the first `/model`. */
  const UNUSED = { model: null as string | null, history: "unwritten:s1" };

  it("confirms a fresh Claude's model once its own /model wrote the first transcript of that same session", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    let now = UNUSED;
    claudeTerminal(() => now, text => { sent.push(text); now = { model: text.slice("/model ".length), history: "written" }; });
    const binding = (await json(await route(paneId))).body["binding"];
    const changed = await json(await route(paneId, { binding, model: "m2" }));
    expect(changed).toMatchObject({ status: 200, body: { applied: true, current: { model: "m2" }, binding: expect.any(String) } });
    // the pane shows a written conversation now: the list from before it is spent, the one the answer names is not
    expect(changed.body["binding"]).not.toBe(binding);
    expect((await json(await route(paneId, { binding, model: "m1" }))).status).toBe(409);
    expect(await json(await route(paneId, { binding: changed.body["binding"], model: "m1" }))).toMatchObject({ status: 200, body: { applied: true } });
    expect(sent).toEqual(["/model m2", "/model m1"]);
  });

  it("types nothing into a fresh Claude whose first transcript was written by someone else before the pick's turn", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    let now = UNUSED;
    claudeTerminal(() => now, text => sent.push(text));
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding, model: "m2" });
    await lease.revoked;
    now = { model: "m1", history: "written" };
    lease.ack();
    expect(await json(await changing)).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
    expect(sent).toEqual([]);
  });

  it.each([
    ["the pane went to another session", "unwritten:s1", "s2"],
    ["the written conversation gave way to another", "first", "s1"],
  ])("says a typed change is not confirmed, never that it failed, where %s", async (_name, history, after) => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    let now: typeof UNUSED = { model: "m1", history };
    claudeTerminal(() => now, text => { sent.push(text); now = { model: "m2", history: "second" }; herdrPanes.set(paneId, showing(after, "claude")); });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "outcome_unknown" } } });
    expect(sent).toEqual(["/model m2"]);
  });

  it("takes up only the first history a fresh Claude wrote: one that replaced it since proves nothing", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    let now = UNUSED, polls = -1;
    claudeTerminal(() => {
      if (polls >= 0 && ++polls > 1) now = { model: "m2", history: "B" };
      return now;
    }, () => { now = { model: "m1", history: "A" }; polls = 0; });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "outcome_unknown" } } });
  });

  it.each(["unwritten:launch:pane:1", "unwritten:other"])("types nothing into a Claude whose session is not identified yet (%s)", async (history) => {
    for (const pane of [{ agent: "claude" }, showing("s1", "claude")]) {
      const paneId = freshPane();
      panes({ [paneId]: pane });
      const sent: string[] = [];
      claudeTerminal(() => ({ model: null, history }), text => sent.push(text));
      const binding = (await json(await route(paneId))).body["binding"];
      expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
      expect(sent).toEqual([]);
    }
  });

  it("reports Claude's own \"model not changed\" as a refusal, and not one that stood before the pick", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    const notice = (ts: string) => ({ role: "user" as const, ts, parts: [{ kind: "notice" as const, text: "API error: 400 · model not changed", source: "local-command" as const }] });
    let turns = [notice("2026-12-22T00:00:00Z")], model = "m1", refuses = true;
    claudeTerminal(() => ({ model, history: "first" }), () => { if (refuses) turns = [...turns, notice("2026-12-22T00:00:09Z")]; else model = "m2"; });
    spy(conversation, "paneConversation", async () => ({ metadata: { model, reasoning_effort: null }, history_id: "first", source: "claude-transcript", turns, cursor: null, version: "1" }));
    const listed = await json(await route(paneId));
    expect(listed.body["current"]).toEqual({ model: "m1", effort: null });
    expect(await json(await route(paneId, { binding: listed.body["binding"], model: "m2" }))).toEqual({ status: 409, body: { error: { code: "model_change_failed", message: "Claude Code refused the change: API error: 400 · model not changed" } } });
    refuses = false;
    expect((await route(paneId, { binding: listed.body["binding"], model: "m2" }))!.status).toBe(200);
  });

  it("says a change is not confirmed where the core's answer to the typed line was lost", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    claudeTerminal(() => ({ model: "m1", history: "first" }), (text) => { sent.push(text); throw new HcError("timeout", "hc terminal.send timed out"); });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "outcome_unknown" } } });
    expect(sent).toEqual(["/model m2"]);
  });

  it.each([
    ["confirms a change whose answer was lost where the same Claude already reports it", "s1", 200],
    ["never takes another session's model as the proof of a change whose answer was lost", "s2", 409],
  ] as const)("%s", async (_name, after, status) => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    let model = "m1";
    claudeTerminal(() => ({ model, history: "first" }), (text) => {
      sent.push(text);
      model = "m2";
      herdrPanes.set(paneId, showing(after, "claude"));
      throw new HcError("timeout", "hc terminal.send timed out");
    });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status, body: status === 200 ? { applied: true, current: { model: "m2" } } : { error: { code: "outcome_unknown" } } });
    expect(sent).toEqual(["/model m2"]);
  });

  it("names the refusal Claude recorded for a line whose answer was lost, and none that stood before it", async () => {
    for (const [answers, code] of [[true, "model_change_failed"], [false, "outcome_unknown"]] as const) {
      const paneId = freshPane();
      panes({ [paneId]: showing("s1", "claude") });
      let turns = [refusedAt("2026-12-22T00:00:00Z")];
      claudeTerminal(() => UNUSED, () => {
        if (answers) turns = [...turns, refusedAt("2026-12-22T00:00:09Z")];
        throw new HcError("timeout", "hc terminal.send timed out");
      });
      spy(conversation, "paneConversation", async () => ({ metadata: { model: "m1", reasoning_effort: null }, history_id: "first", source: "claude-transcript", turns, cursor: null, version: "1" }));
      const binding = (await json(await route(paneId))).body["binding"];
      expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code } } });
    }
  });

  const refusedAt = (ts: string) => ({ role: "user" as const, ts, parts: [{ kind: "notice" as const, text: "API error: 400 · model not changed", source: "local-command" as const }] });

  it("takes no other session's first history, nor the refusal recorded in it, for the answer to a fresh Claude's change", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("s1", "claude") });
    let resumed = false, reads = 0;
    claudeTerminal(() => UNUSED, () => { resumed = true; herdrPanes.set(paneId, showing("s2", "claude")); });
    spy(conversation, "paneConversation", async () => ({
      // the other session's own model is the one asked for by the second look, which proves nothing either
      metadata: { model: resumed ? (++reads > 1 ? "m2" : "m1") : null, reasoning_effort: null }, history_id: resumed ? "s2-history" : "unwritten:s1", source: "claude-transcript",
      turns: resumed ? [refusedAt("2026-12-01T00:00:00Z")] : [], cursor: null, version: "1",
    }));
    const binding = (await json(await route(paneId))).body["binding"];
    expect(await json(await route(paneId, { binding, model: "m2" }))).toMatchObject({ status: 409, body: { error: { code: "outcome_unknown" } } });
    expect(resumed).toBeTrue();
  });

  it("does not take a refusal Claude recorded while the pick waited for a typing lease for this change's own", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("s1", "claude") });
    let turns: ReturnType<typeof refusedAt>[] = [], readsSince = -1;
    claudeTerminal(() => UNUSED, () => { readsSince = 0; });
    spy(conversation, "paneConversation", async () => {
      // the change shows only with the second read after the line
      if (readsSince >= 0) readsSince++;
      return { metadata: { model: readsSince > 1 ? "m2" : "m1", reasoning_effort: null }, history_id: "first", source: "claude-transcript", turns, cursor: null, version: "1" };
    });
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding, model: "m2" });
    await lease.revoked;
    turns = [refusedAt("2026-12-22T00:00:05Z")];
    lease.ack();
    expect(await json(await changing)).toMatchObject({ status: 200, body: { applied: true, current: { model: "m2" } } });
  });

  it("types nothing into a Claude that resumed another conversation while its box was read a last time", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "claude" } });
    const sent: string[] = [];
    let history = "A", looks = 0;
    claudeTerminal(() => ({ model: "m1", history }), text => sent.push(text));
    useTerminalCommandDeps({ heldApprovals: () => [], freeInput: async () => {}, inputEmpty: async () => { if (++looks === 2) history = "B"; return true; } });
    const binding = (await json(await route(paneId))).body["binding"];
    expect((await route(paneId, { binding, model: "m2" }))!.status).toBe(409);
    expect([looks, sent]).toEqual([2, []]);
  });

  it("requires fresh Claude history at the write gate even when the last read succeeded", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "claude" } });
    const sent: string[] = [];
    let pending = false;
    claudeTerminal(() => {
      if (pending) throw new conversation.ConversationReadPending();
      return { model: "m1", history: "first" };
    }, text => sent.push(text));
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding, model: "m2" });
    await lease.revoked;
    pending = true;
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("binds Claude's typed command to its terminal process and rechecks the session after a lease", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("s1", "claude") });
    const sent: string[] = [];
    let model = "m1", history = "first";
    const foreground = claudeTerminal(() => ({ model, history }), text => {
      sent.push(text);
      model = "m2";
      if (sent.length > 1) history = "replaced-after-send";
    });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    foreground.pid++;
    expect((await route(paneId, { binding, model: "m2" }))!.status).toBe(409);
    const next = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding: next, model: "m2" });
    await lease.revoked;
    herdrPanes.set(paneId, showing("s2", "claude"));
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect(sent).toEqual([]);
    herdrPanes.set(paneId, { agent: "claude" });
    const namedByTranscript = (await json(await route(paneId))).body["binding"];
    history = "second";
    expect((await route(paneId, { binding: namedByTranscript, model: "m2" }))!.status).toBe(409);
    const fresh = (await json(await route(paneId))).body["binding"];
    expect((await route(paneId, { binding: fresh, model: "m2" }))!.status).toBe(200);
    expect(sent).toEqual(["/model m2"]);
    model = "m1";
    expect((await route(paneId, { binding: fresh, model: "m2" }))!.status).toBe(409);
    expect(sent).toEqual(["/model m2", "/model m2"]);
  });

  it("asks and tells an OmO through its terminal's control socket", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "omo" } });
    const dir = newDir();
    const socket = join(dir, "t-0123456789abcdef.sock");
    writeFileSync(socket, "");
    spy(omoSocket, "omoPaneSocket", (async () => socket) as typeof omoSocket.omoPaneSocket);
    const sent: Record<string, unknown>[] = [];
    let sessionFile = "/private/sessions/a.jsonl";
    spy(omoControl, "omoControlCall", (async (_socket: string, request: Record<string, unknown>, mayWrite?: () => boolean) => {
      if (request["type"] === "get_available_models") return { success: true, data: { models: [{ provider: "p", id: "a", supportedThinkingLevels: ["off", "low", "high"] }, { provider: "p", id: "b" }] } };
      if (request["type"] === "get_state") return { success: true, data: { sessionFile, model: { provider: "p", id: "a" }, thinkingLevel: "low" } };
      if (mayWrite?.() === false) return "unsent";
      sent.push(request);
      return { success: true };
    }) as typeof omoControl.omoControlCall);
    const { body } = await json(await route(paneId));
    expect(body).toMatchObject({ via: "omo", current: { model: "p/a", effort: "low" } });
    expect(body["binding"]).toBeString();
    expect(JSON.stringify(body)).not.toContain(sessionFile);
    expect(JSON.stringify(body)).not.toContain(socket);
    const binding = body["binding"];
    expect(await json(await route(paneId, { model: "p/b", binding }))).toMatchObject({ status: 200, body: { binding } });
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { effort: "high", binding });
    await lease.revoked;
    sessionFile = "/private/sessions/b.jsonl";
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect((await route(paneId, { model: "p/b", binding }))!.status).toBe(409);
    const next = (await json(await route(paneId))).body["binding"];
    writeFileSync(`${socket}.new`, "");
    renameSync(`${socket}.new`, socket);
    expect((await route(paneId, { model: "p/b", binding: next }))!.status).toBe(409);
    expect(sent).toEqual([{ type: "set_model", provider: "p", modelId: "b" }]);
  });

  it("refuses a change from a device that may only watch, sending nothing", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    expect((await route(paneId, { effort: "high" }, true))!.status).toBe(403);
    expect(codexSide.changes).toEqual([]);
  });
});

describe("a model change at the pane's write gate", () => {
  it("waits while another connection holds the pane's typing lease, and goes once its holder acks", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    const lease = leaseHeld(paneId);
    // the change's own read goes first, unheld: a read writes nothing
    expect((await route(paneId))!.status).toBe(200);
    const changing = route(paneId, { effort: "high" });
    // the holder is asked to give the pane back before anything goes
    await lease.revoked;
    expect(Bun.peek.status(changing)).toBe("pending");
    expect(codexSide.changes).toEqual([]);
    lease.ack();
    expect((await changing)!.status).toBe(200);
    expect(codexSide.changes).toEqual([{ threadId: "t1", change: { effort: "high" } }]);
  });

  it.each([{ model: "m2" }, { effort: "high" }])("refuses a choice withdrawn while waiting for a lease (%j)", async (pick) => {
    const paneId = freshPane();
    panes({ [paneId]: showing("t1") });
    const side = codexConnection({ id: "t1" });
    served(side);
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const before = inputLedger.mark(paneId);
    const changing = route(paneId, { ...pick, binding });
    await lease.revoked;
    side.connection.modelState = async () => ({ ...STATE, models: STATE.models.slice(0, 1), efforts: [] });
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect([side.changes, inputLedger.mark(paneId)]).toEqual([[], before]);
  });

  it("rechecks the terminal of a bound pick after the typing lease clears", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("t1") });
    const side = codexConnection({ id: "t1" });
    served(side);
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { effort: "high", binding });
    await lease.revoked;
    herdrPanes.set(paneId, { ...showing("t1"), terminal_id: "replacement" });
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect(side.changes).toEqual([]);
  });

  it("refuses a replaced connection as Codex prepares to send its update", async () => {
    const paneId = freshPane();
    panes({ [paneId]: showing("t1") });
    const first = codexConnection({ id: "t1" });
    const second = codexConnection({ id: "t1" });
    const launches = served(first);
    const send = first.connection.changeSettings.bind(first.connection);
    first.connection.changeSettings = async (...args) => { launches.replace(second.connection); return await send(...args); };
    const binding = (await json(await route(paneId))).body["binding"];
    const before = inputLedger.mark(paneId);
    expect((await route(paneId, { model: "m2", binding }))!.status).toBe(409);
    expect([first.changes, second.changes, inputLedger.mark(paneId)]).toEqual([[], [], before]);
  });

  it("checks its binding once admitted: a thread the pane came to show while it waited for the holder gets nothing", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: { agent: "codex" } });
    const thread = { id: "t1" };
    const codexSide = codexConnection(thread);
    served(codexSide);
    const control = (await paneControl(paneId, lane))!;
    const lease = leaseHeld(paneId);
    const before = inputLedger.mark(paneId);
    const changing = control.change({ model: "m2" });
    await lease.revoked;
    thread.id = "t2";
    herdrPanes.set(paneId, showing("t2"));
    lease.ack();
    await expect(changing).rejects.toThrow("Codex shows another conversation in this pane now; change the model in its terminal");
    expect(codexSide.changes).toEqual([]);
    expect(inputLedger.mark(paneId)).toBe(before);
  });

  it("writes its request in its own turn of the pane's input lane, never beside another", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    const fifo = fifoLane();
    const running: string[] = [];
    const inLane: PaneLane = (id, task) => fifo(id, async () => { running.push(id); try { return await task(); } finally { running.pop(); } });
    const sentIn: string[][] = [];
    const changeSettings = codexSide.connection.changeSettings.bind(codexSide.connection);
    codexSide.connection.changeSettings = async (threadId, change, mayWrite) => { sentIn.push([...running]); return await changeSettings(threadId, change, mayWrite); };
    const control = (await paneControl(paneId, inLane))!;
    await control.change({ effort: "high" });
    expect(sentIn).toEqual([[paneId]]);
  });

  it("is told to the input ledger once, when the request goes, a refusal after it included; nothing when it never went", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const codexSide = codexConnection({ id: "t1" });
    served(codexSide);
    const before = inputLedger.mark(paneId);
    expect((await route(paneId, { effort: "high" }))!.status).toBe(200);
    expect(inputLedger.mark(paneId)).toBe(before + 1);
    // Codex answered no to this very request: it went, so it stays recorded, and nothing is typed instead
    codexSide.answer("refused");
    expect((await route(paneId, { effort: "low" }))!.status).toBe(409);
    expect(inputLedger.mark(paneId)).toBe(before + 2);
  });

  it("sends nothing to a thread the pane came to show after its choices were read, and records nothing", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: { agent: "codex" } });
    const thread = { id: "t1" };
    const codexSide = codexConnection(thread);
    served(codexSide);
    const control = (await paneControl(paneId, lane))!;
    expect(await control.read()).toEqual({ ...STATE, binding: expect.any(String) });
    // the person resumes another conversation in the same TUI: herdr and the server name it from now on
    thread.id = "t2";
    herdrPanes.set(paneId, showing("t2"));
    const before = inputLedger.mark(paneId);
    await expect(control.change({ model: "m2" })).rejects.toThrow("Codex shows another conversation in this pane now; change the model in its terminal");
    expect(codexSide.changes).toEqual([]);
    expect(inputLedger.mark(paneId)).toBe(before);
  });

  it("sends nothing through a launch that took the pane's place, even one on the same thread", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "codex" } });
    const first = codexConnection({ id: "t1" });
    const launches = served(first);
    const control = (await paneControl(paneId, lane))!;
    const second = codexConnection({ id: "t1" });
    launches.replace(second.connection);
    await expect(control.change({ effort: "high" })).rejects.toThrow("Codex shows another conversation");
    expect([first.changes, second.changes]).toEqual([[], []]);
  });

  it("sends nothing to an OmO control socket made again at the same path", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "omo" } });
    const dir = newDir();
    const socket = join(dir, "t-0123456789abcdef.sock");
    writeFileSync(socket, "");
    spy(omoSocket, "omoPaneSocket", (async () => socket) as typeof omoSocket.omoPaneSocket);
    const sent: unknown[] = [];
    spy(omoControl, "omoControlCall", (async (_socket: string, request: Record<string, unknown>) => { sent.push(request); return { success: true }; }) as typeof omoControl.omoControlCall);
    const control = (await paneControl(paneId, lane))!;
    // another listener at the same path: a new file there, whatever herdr still says of the pane
    writeFileSync(`${socket}.new`, "");
    renameSync(`${socket}.new`, socket);
    await expect(control.change({ effort: "high" })).rejects.toThrow("The agent in this pane changed: pick again from its list");
    expect(sent).toEqual([]);
  });

  it("binds a plain pi herdr names no session for to the one its extension names, and sends nothing once it names another", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "pi" } });
    spy(omoSocket, "omoPaneSocket", (async () => null) as typeof omoSocket.omoPaneSocket);
    const dir = newDir();
    const socket = join(dir, "4242.sock");
    let session = "/sessions/a.jsonl";
    let posts = 0;
    const server = Bun.serve({
      unix: socket,
      fetch: (request) => {
        if (new URL(request.url).pathname === "/v1/state") return Response.json({ version: 1, flows: [], pid: 4242, sessionFile: session });
        if (request.method === "POST") { posts++; return Response.json({ version: PI_BRIDGE_MODEL_VERSION, pid: 4242, ok: true }); }
        return Response.json({ version: PI_BRIDGE_MODEL_VERSION, pid: 4242, models: [{ id: "p/a", label: "A", levels: ["off", "low", "high"] }, { id: "p/b", label: "B", levels: [] }], current: "p/a", thinkingLevel: "low" });
      },
    });
    restores.push(() => { void server.stop(true); });
    spy(pi, "piForegroundBridge", (async () => ({ pid: 4242, socket, still: async () => true })) as typeof pi.piForegroundBridge);
    const control = (await paneControl(paneId, lane))!;
    const listing = await control.read();
    expect(listing?.binding).toBeString();
    expect(JSON.stringify(listing)).not.toContain(session);
    const lease = leaseHeld(paneId);
    const before = inputLedger.mark(paneId);
    const changing = control.change({ effort: "high" });
    await lease.revoked;
    // the person resumes another session in the same pi while the change waits for the holder
    session = "/sessions/b.jsonl";
    lease.ack();
    await expect(changing).rejects.toThrow("The agent in this pane changed: pick again from its list");
    expect([posts, inputLedger.mark(paneId)]).toEqual([0, before]);
    expect((await route(paneId, { effort: "high", binding: listing!.binding }))!.status).toBe(409);
    const again = (await paneControl(paneId, lane))!;
    const updated = await again.read();
    expect(updated?.binding).toBeString();
    expect(updated?.binding).not.toBe(listing!.binding);
    await again.change({ effort: "high" });
    expect([posts, inputLedger.mark(paneId)]).toEqual([1, before + 1]);
  });

  it("sends nothing to a pi whose session changed in the same terminal", async () => {
    const paneId = freshPane();
    const herdrPanes = panes({ [paneId]: showing("s1", "pi") });
    spy(omoSocket, "omoPaneSocket", (async () => null) as typeof omoSocket.omoPaneSocket);
    const dir = newDir();
    const socket = join(dir, "4242.sock");
    writeFileSync(socket, "");
    spy(pi, "piForegroundBridge", (async () => ({ pid: 4242, socket, still: async () => true })) as typeof pi.piForegroundBridge);
    const control = (await paneControl(paneId, lane))!;
    herdrPanes.set(paneId, showing("s2", "pi"));
    const before = inputLedger.mark(paneId);
    await expect(control.change({ effort: "high" })).rejects.toThrow("The agent in this pane changed: pick again from its list");
    expect(inputLedger.mark(paneId)).toBe(before);
  });
});

describe("Antigravity's model switch: its own /model and /effort, typed for the Agy the terminal names", () => {
  const LISTED = [
    { id: "gemini-4-neon-high", label: "Gemini 4 Neon (High)" }, { id: "gemini-4-neon-low", label: "Gemini 4 Neon (Low)" },
    { id: "gemini-4-carbon-medium", label: "Gemini 4 Carbon (Medium)" },
  ];
  /**
   * An Agy at its prompt on herdr-core: the process the terminal names and the one Agy's lock scan names (agyShown),
   * the conversation it shows, and the status row of its live screen. A line typed into it is answered by `send`.
   */
  function agyTerminal(send: (text: string, agy: { row: string | null; session: string | null }) => void = (text, agy) => {
    if (text === "/model gemini-4-carbon") agy.row = "Gemini 4 Carbon · medium";
    if (text === "/effort high") agy.row = "Gemini 4 Neon · high";
  }) {
    const agy = { pid: 7, front: 7 as number | null, started: "boot:100", session: "a" as string | null, row: "Gemini 4 Neon · low" as string | null, listed: LISTED as typeof LISTED | null, unused: true };
    const sent: string[] = [];
    useTerminalCommandDeps({ heldApprovals: () => [], freeInput: async () => {}, inputEmpty: async () => true });
    restores.push(() => useTerminalCommandDeps(null));
    spy(runtime, "coreConnection", (() => ({
      call: async (method: string, params: { text: string }, _timeout?: number, _cancel?: AbortSignal, beforeWrite?: () => void, confirmWrite?: () => Promise<void>) => {
        if (method === "terminal.get") return { foreground: { pid: agy.pid }, created_ms: 123, status: { state: "idle" } };
        if (method === "terminal.send") {
          await confirmWrite?.();
          beforeWrite?.();
          sent.push(params.text);
          send(params.text, agy);
          return {};
        }
        throw new Error(method);
      },
    })) as unknown as typeof runtime.coreConnection);
    spy(agyModel, "agyModelList", async () => agy.listed);
    spy(agyStore, "agyShown", async () => agy.front === null ? undefined : { pid: agy.front, started: agy.started, session: agy.session });
    spy(agyStore, "agyFreshSession", async () => agy.session === null && agy.unused ? `unwritten:agy:${agy.pid}` : null);
    spy(herdr, "paneRead", (async () => ({
      text: ["> /effort", "  ⎿  Effort set to low", "", "─".repeat(60), ">", "─".repeat(60), agy.row === null ? "~/work · main · 42%" : `? for shortcuts${" ".repeat(12)}${agy.row}`].join("\n"),
    })) as unknown as typeof herdr.paneRead);
    return { agy, sent };
  }
  const TERMINAL = { status: 404, body: { error: { code: "model_in_terminal", message: "Ovis could not read Antigravity's models or its status row: pick one in its terminal with /model" } } };

  it("lists Agy's models as its status row names them, and types the slug of a pick once, confirmed by that row", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { sent } = agyTerminal();
    const listed = await json(await route(paneId));
    expect(listed).toEqual({ status: 200, body: {
      via: "agy", binding: expect.any(String), models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon" }, { id: "gemini-4-carbon", label: "Gemini 4 Carbon" }],
      efforts: [{ id: "low", label: "low" }, { id: "high", label: "high" }], current: { model: "gemini-4-neon", effort: "low" },
    } });
    const { binding } = listed.body;
    expect(await json(await route(paneId, { binding, effort: "high" }))).toMatchObject({ status: 200, body: { binding, applied: true, current: { model: "gemini-4-neon", effort: "high" } } });
    expect(await json(await route(paneId, { binding, model: "gemini-4-carbon" }))).toMatchObject({
      status: 200, body: { binding, applied: true, current: { model: "gemini-4-carbon", effort: "medium" }, efforts: [{ id: "medium", label: "medium" }] },
    });
    // a level the model in force does not list is refused before anything is typed
    expect((await route(paneId, { binding, effort: "high" }))!.status).toBe(409);
    expect(sent).toEqual(["/effort high", "/model gemini-4-carbon"]);
  });

  it.each(["process", "birth", "conversation", "front"])("types nothing for a pick listed before the %s changed", async (changed) => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    const before = inputLedger.mark(paneId);
    if (changed === "process") { agy.pid = 8; agy.front = 8; }
    if (changed === "birth") agy.started = "boot:200";
    if (changed === "conversation") agy.session = "b";
    // the terminal still names the process, but another Agy than it is in front of the pane
    if (changed === "front") agy.front = 9;
    expect(await json(await route(paneId, { binding, model: "gemini-4-carbon" }))).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
    expect([sent, inputLedger.mark(paneId)]).toEqual([[], before]);
    if (changed === "front") return;
    // the list read again is bound to what the pane shows now
    const fresh = (await json(await route(paneId))).body["binding"];
    expect(fresh).toBeString();
    expect(fresh).not.toBe(binding);
    expect((await route(paneId, { binding: fresh, model: "gemini-4-carbon" }))!.status).toBe(200);
    expect(sent).toEqual(["/model gemini-4-carbon"]);
  });

  it("types nothing where Agy came to show another conversation while the pick waited for a typing lease", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding, model: "gemini-4-carbon" });
    await lease.revoked;
    agy.session = "b";
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("types nothing into an Agy that locked another conversation while its box was read a last time", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    let looks = 0;
    useTerminalCommandDeps({ heldApprovals: () => [], freeInput: async () => {}, inputEmpty: async () => { if (++looks === 2) agy.session = "b"; return true; } });
    const binding = (await json(await route(paneId))).body["binding"];
    expect((await route(paneId, { binding, model: "gemini-4-carbon" }))!.status).toBe(409);
    expect([looks, sent]).toEqual([2, []]);
  });

  it("types nothing into an Agy that holds no lock and is not at a start nobody used, as between two conversations", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    Object.assign(agy, { session: null, unused: false });
    const binding = (await json(await route(paneId))).body["binding"];
    expect(binding).toBeString();
    expect(await json(await route(paneId, { binding, model: "gemini-4-carbon" }))).toMatchObject({ status: 409, body: { error: { code: "model_change_failed" } } });
    expect(sent).toEqual([]);
  });

  it("types nothing where a new process came to show a first conversation of someone else's while the pick waited for a typing lease", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    agy.session = null;
    const binding = (await json(await route(paneId))).body["binding"];
    const lease = leaseHeld(paneId);
    const changing = route(paneId, { binding, model: "gemini-4-carbon" });
    await lease.revoked;
    // the lease's holder sent the process its first prompt: that conversation is not one this pick's own command opened
    agy.session = "theirs";
    lease.ack();
    expect((await changing)!.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("lets a process that showed no conversation take up the one its first command opens, and refuses the list from before it", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    // Agy 1.5.32 takes its lock, and so names its conversation, with the first command of a new process
    const { agy, sent } = agyTerminal((text, shown) => {
      shown.session = "first";
      if (text === "/effort high") shown.row = "Gemini 4 Neon · high";
      if (text === "/model gemini-4-carbon") shown.row = "Gemini 4 Carbon · medium";
    });
    agy.session = null;
    const binding = (await json(await route(paneId))).body["binding"];
    const changed = await json(await route(paneId, { binding, effort: "high" }));
    expect(changed).toMatchObject({ status: 200, body: { applied: true, current: { effort: "high" } } });
    expect(changed.body["binding"]).not.toBe(binding);
    expect((await route(paneId, { binding, model: "gemini-4-carbon" }))!.status).toBe(409);
    expect((await route(paneId, { binding: changed.body["binding"], model: "gemini-4-carbon" }))!.status).toBe(200);
    expect(sent).toEqual(["/effort high", "/model gemini-4-carbon"]);
  });

  it("leaves the pick to Agy's terminal where the Agy in front, its conversation, its status row or its list cannot be read", async () => {
    const paneId = freshPane();
    panes({ [paneId]: { agent: "agy" } });
    const { agy, sent } = agyTerminal();
    const binding = (await json(await route(paneId))).body["binding"];
    for (const unread of [() => { agy.front = null; }, () => { agy.row = null; }, () => { agy.listed = null; }]) {
      const was = { ...agy };
      unread();
      expect(await json(await route(paneId))).toEqual(TERMINAL);
      expect((await route(paneId, { binding, model: "gemini-4-carbon" }))!.status).toBe(409);
      expect(await json(await route(paneId, { model: "gemini-4-carbon" }))).toEqual(TERMINAL);
      Object.assign(agy, was);
    }
    expect(sent).toEqual([]);
    useTerminalCommandDeps(null);
    expect(await json(await route(paneId))).toEqual({ status: 404, body: { error: { code: "model_in_terminal", message: "Ovis types /model for Antigravity only on herdr-core: pick one in its terminal" } } });
  });
});
