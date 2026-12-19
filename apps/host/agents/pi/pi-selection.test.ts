import { afterEach, expect, it } from "bun:test";
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PI_ASK_BRIDGE_DIRECTORY, PI_ASK_EVENTS } from "../../../../packages/protocol/pi-ask-bridge.ts";
import { createPiAskBridge } from "../../integrations/pi-ask.ts";
import { transcriptPage } from "../../panes/transcript-pages.ts";
import { capturePiDeliveryAnchorAttempt, matchPiDeliveries } from "./pi-delivery.ts";
import { piTranscriptPath } from "./pi.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
const unix = it.skipIf(process.platform === "win32");
const record = (id: string, parentId: string | null, role: string) =>
  ({ type: "message", id, parentId, message: { role, content: [{ type: "text", text: id }] } });
const header = { type: "session", version: 3, id: "session" };
const prompt = record("ask", null, "user");
const left = record("left", "ask", "assistant");
const right = record("right", "ask", "assistant");
const line = (value: unknown) => JSON.stringify(value) + "\n";

function fixture() {
  const profile = mkdtempSync(join(tmpdir(), "p-"));
  mkdirSync(join(profile, "sessions"));
  const path = join(profile, "sessions", "s.jsonl");
  writeFileSync(path, [header, prompt, left, right].map(line).join(""));
  const socketPath = join(profile, PI_ASK_BRIDGE_DIRECTORY, "42.sock");
  const bus = new EventEmitter();
  const bridge = createPiAskBridge({ socketPath, pid: 42, events: {
    on(channel, handler) { bus.on(channel, handler); return () => bus.off(channel, handler); },
    emit(channel, data) { bus.emit(channel, data); },
  } });
  cleanup.push(async () => { await bridge.stop(); rmSync(profile, { recursive: true, force: true }); });
  const processes = [{ pid: 42, argv: ["pi"] }];
  const agent = { agent: "pi", agent_status: "idle", pane_id: "p", terminal_id: "t", tab_id: "tab",
    workspace_id: "w", focused: true, revision: 1 } as const;
  const resolve = (after?: () => void, reported?: string, requireBranch = false) => {
    // herdr's record for the pane, read again unchanged before the extension's last word
    const record = { ...agent, agent_session: reported ? { agent: "pi", source: "herdr:pi", kind: "path", value: reported } : null };
    return piTranscriptPath("p", undefined, {
      agent: record, agentAfter: async () => record,
      processes, environOf: () => [`PI_CODING_AGENT_DIR=${profile}`], confirmExtensionSession: true, requireBranch,
      processesAfter: async () => { after?.(); return processes; },
    });
  };
  const start = (branch: readonly unknown[], file = path) => bridge.start({ hasUI: true,
    sessionManager: { getSessionFile: () => file, getBranch: () => branch } });
  return { path, start, resolve, socketPath, bus, bridge };
}

unix("an empty live branch cannot select the abandoned file tail", async () => {
  const f = fixture();
  await f.start([]);
  expect(await f.resolve()).toBeNull();
});

unix("a live in-memory Pi entry does not authorize a zero-byte session file", async () => {
  const f = fixture();
  writeFileSync(f.path, "");
  await f.start([prompt]);
  expect(await f.resolve()).toBeNull();
});

unix("setup entries alone are not a conversation", async () => {
  const f = fixture();
  const setup = { type: "model_change", id: "setup", parentId: null };
  writeFileSync(f.path, line(header) + line(setup));
  await f.start([setup]);
  expect(await f.resolve()).toBeNull();
});

unix("without the extension, a session in the same store does not select a conversation", async () => {
  expect(await fixture().resolve()).toBeNull();
});

unix("a native report pins the file but cannot override a live branch or a conflicting fork", async () => {
  const f = fixture();
  expect(await f.resolve(undefined, f.path)).toMatchObject({ path: f.path });
  expect(await f.resolve(undefined, f.path, true)).toBeNull();
  await f.start([prompt, left]);
  expect(await f.resolve(undefined, f.path)).toMatchObject({ path: f.path, selection: { leaf: "left" } });
  expect(await f.resolve(undefined, `${f.path}.other.jsonl`)).toBeNull();
  await f.start([]);
  expect(await f.resolve(undefined, f.path)).toBeNull();
});

unix("rejects a late answer when the same file switched branches during the foreground check", async () => {
  const f = fixture();
  const branch = [prompt, left];
  await f.start(branch);
  expect(await f.resolve(() => { branch[1] = right; })).toBeNull();
});

unix("two independent bridges keep their own replies when one forks and the other navigates", async () => {
  const a = fixture(), b = fixture();
  const reply = async (f: ReturnType<typeof fixture>) => {
    const found = await f.resolve();
    if (!found || !("path" in found)) throw new Error("Expected a selected session");
    return transcriptPage("pi-transcript", found.path, {}, undefined, found.agentDir, found.selection).turns.at(-1)?.parts;
  };
  await a.start([prompt, right]);
  await b.start([prompt, left]);
  expect(await reply(a)).toEqual([{ kind: "text", text: "right" }]);
  expect(await reply(b)).toEqual([{ kind: "text", text: "left" }]);
  const fork = a.path.replace(/s\.jsonl$/, "fork.jsonl");
  const answer = record("forked", "ask", "assistant");
  writeFileSync(fork, [{ ...header, id: "fork" }, prompt, answer].map(line).join(""));
  await a.start([prompt, answer], fork);
  await b.start([prompt, right]);
  expect(await reply(a)).toEqual([{ kind: "text", text: "forked" }]);
  expect(await reply(b)).toEqual([{ kind: "text", text: "right" }]);
});

unix("the pre-write pin survives an append but not navigation back to the same entry", async () => {
  const f = fixture();
  const branch = [prompt, left];
  await f.start(branch);
  const pin = async () => {
    const found = await f.resolve();
    if (!found || !("path" in found)) throw new Error("Expected a confirmed Pi branch");
    if (!found.selection) throw new Error("Missing navigation evidence");
    return { file: found.identity, generation: found.selection.generation };
  };
  const original = await pin();
  const next = record("next", "left", "user");
  appendFileSync(f.path, line(next));
  branch.push(next);
  expect(await pin()).toEqual(original);
  await f.start([prompt, right]);
  await f.start(branch);
  const returned = await pin();
  expect(returned.file).toBe(original.file);
  expect(returned.generation).not.toBe(original.generation);
});

unix("Chat follows a tree move without a write and ignores a late append to the other branch", async () => {
  const f = fixture();
  const branch = [prompt, right];
  await f.start(branch);
  const page = async () => {
    const found = await f.resolve();
    if (!found || !("path" in found)) throw new Error("Expected Pi to select a session");
    return transcriptPage("pi-transcript", found.path, {}, undefined, found.agentDir, found.selection);
  };
  const before = await page();
  expect(before.turns.at(-1)?.parts).toEqual([{ kind: "text", text: "right" }]);
  branch[1] = left;
  const moved = await page();
  expect(moved.turns.at(-1)?.parts).toEqual([{ kind: "text", text: "left" }]);
  expect(moved.history_id).not.toBe(before.history_id);
  appendFileSync(f.path, line(record("late", "right", "assistant")));
  expect((await page()).turns.at(-1)?.parts).toEqual([{ kind: "text", text: "left" }]);
});

function form(f: ReturnType<typeof fixture>) {
  const flow = { version: 1, flowId: "answer", createdAt: 1, source: "answer", questions: [] };
  f.bus.emit(PI_ASK_EVENTS.started, flow);
  return async () => (await fetch("http://localhost/v1/submit", { unix: f.socketPath, method: "POST",
    body: JSON.stringify({ ...flow, sessionFile: f.path, response: { kind: "cancel" } }) })).json();
}

unix("a late form acceptance from before navigation cannot settle the current branch", async () => {
  const f = fixture();
  await f.start([prompt, left]);
  const submit = form(f);
  f.bus.on(PI_ASK_EVENTS.submit, ({ requestId }) => {
    void f.start([prompt, right]).then(() => f.bus.emit(PI_ASK_EVENTS.submitResult, { requestId, ok: true }));
  });
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
});

unix("a duplicate acceptance cannot submit the same Pi form twice", async () => {
  const f = fixture();
  await f.start([prompt, left]);
  const submit = form(f);
  const sent: string[] = [];
  f.bus.on(PI_ASK_EVENTS.submit, ({ requestId }) => {
    sent.push(requestId);
    f.bus.emit(PI_ASK_EVENTS.submitResult, { requestId, ok: true });
    f.bus.emit(PI_ASK_EVENTS.submitResult, { requestId, ok: true });
  });
  expect(await submit()).toEqual({ ok: true });
  expect(await submit()).toMatchObject({ ok: false, error: "flow_not_found" });
  expect(sent).toHaveLength(1);
});

it("a repeated receipt ID does not take another send's durable acceptance", () => {
  const { path } = fixture();
  const { anchor } = capturePiDeliveryAnchorAttempt(path);
  if (!anchor) throw new Error("Expected a durable Pi anchor");
  const first = { id: "first", text: "one", anchor };
  appendFileSync(path, line(record("one", "right", "user")) + line(record("two", "one", "user")));
  const entries = new Set<string>();
  expect(matchPiDeliveries(path, [first, first], entries).consumed).toEqual(["first"]);
  expect(matchPiDeliveries(path, [first], entries).consumed).toEqual([]);
  expect(matchPiDeliveries(path, [{ id: "second", text: "two", anchor }], entries).consumed).toEqual(["second"]);
});

// A Pi that has just started: its extension says the branch is readable and empty, and its file is not written yet.
function freshFixture() {
  const f = fixture();
  const file = join(f.path, "..", "2026-12-18T10-00-00-000Z_0198f2c4-1b2a-7c3d-8e4f-123456789abc.jsonl");
  let started = 1000;
  const lookup = (over: Partial<NonNullable<Parameters<typeof piTranscriptPath>[2]>> = {}) => {
    const rec = { agent: "pi", agent_status: "idle", pane_id: "p", terminal_id: "t", tab_id: "tab", workspace_id: "w", focused: true, revision: 1, agent_session: null } as const;
    return piTranscriptPath("p", undefined, { agent: rec, agentAfter: async () => rec, processes: [{ pid: 42, argv: ["pi"] }],
      environOf: () => [`PI_CODING_AGENT_DIR=${join(f.path, "..", "..")}`], confirmExtensionSession: true, requireBranch: true,
      allowFresh: true, processesAfter: async () => [{ pid: 42, argv: ["pi"] }], processStart: async () => started, ...over });
  };
  return { ...f, file, lookup, restart: () => { started += 1; } };
}

unix("a fresh Pi (readable, empty branch, unwritten file) names its prospective session and its process", async () => {
  const f = freshFixture();
  await f.start([], f.file);
  const found = await f.lookup();
  expect(found).toMatchObject({ unwritten: { path: f.file }, fresh: { named: f.file, pid: 42, started: 1000 } });
  expect(found && "fresh" in found && typeof found.fresh?.generation).toBe("string");
});

unix("a fresh Pi keeps its generation when its first message appends, and rejects a /tree change mid-lookup", async () => {
  const f = freshFixture();
  const branch: unknown[] = [];
  await f.start(branch, f.file);
  const first = await f.lookup();
  if (!first || !("fresh" in first) || !first.fresh?.generation) throw new Error("Expected fresh generation");
  // writing the first message on the same branch keeps the generation
  writeFileSync(f.file, line(header) + line(prompt));
  branch.push(prompt);
  const written = await f.lookup({ withStart: true });
  expect(written).toMatchObject({ path: f.file, selection: { generation: first.fresh.generation, leaf: "ask" }, process: { pid: 42, started: 1000 } });
  // a PID restart during the final round on a written withStart upgrade is refused
  let calls = 0;
  expect(await f.lookup({ withStart: true, processStart: async () => ++calls })).toBeNull();
  // a /tree navigation during a fresh lookup's final round changes freshGeneration and is refused
  const secondFile = join(f.path, "..", "2026-12-18T10-00-01-000Z_0198f2c4-1b2a-7c3d-8e4f-123456789abd.jsonl");
  await f.start([], secondFile);
  let navigated = false;
  expect(await f.lookup({
    processesAfter: async () => {
      if (!navigated) { navigated = true; await f.start([], secondFile); }
      return [{ pid: 42, argv: ["pi"] }];
    },
  })).toBeNull();
});

unix("a fresh Pi names no session to a lookup that did not ask for one", async () => {
  const f = freshFixture();
  await f.start([], f.file);
  expect(await f.lookup({ allowFresh: false })).toBeNull();
});

unix("a resumed session (its file exists) is not fresh", async () => {
  const f = freshFixture();
  await f.start([], f.path);
  expect(await f.lookup()).toBeNull();
});

unix("an unreadable branch is not fresh", async () => {
  const f = freshFixture();
  await f.bridge.start({ hasUI: true, sessionManager: { getSessionFile: () => f.file, getBranch: () => { throw new Error("not bound"); } } });
  expect(await f.lookup()).toBeNull();
});

unix("a Pi whose start cannot be read is not bound", async () => {
  const f = freshFixture();
  await f.start([], f.file);
  expect(await f.lookup({ processStart: async () => null })).toBeNull();
});

unix("a process that restarts during the last round is refused", async () => {
  const f = freshFixture();
  await f.start([], f.file);
  let calls = 0;
  expect(await f.lookup({ processStart: async () => ++calls })).toBeNull();
});

unix("a session that gains an entry or whose file appears during the last round is refused", async () => {
  const f = freshFixture();
  await f.start([], f.file);
  expect(await f.lookup({ processesAfter: async () => { writeFileSync(f.file, line(header)); return [{ pid: 42, argv: ["pi"] }]; } })).toBeNull();
});

unix("an old extension that does not say fresh names no session", async () => {
  const f = freshFixture();
  await f.bridge.stop();
  // the bridge as it was before `fresh`: the same state, without the field
  const server = createServer((_request, response) => {
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ version: 1, pid: 42, sessionFile: f.file, flows: [], openCalls: [], selection: null }));
  });
  mkdirSync(join(f.socketPath, ".."), { recursive: true, mode: 0o700 });
  await new Promise<void>((done) => server.listen(f.socketPath, done));
  cleanup.push(async () => { server.close(); });
  chmodSync(f.socketPath, 0o600);
  expect(await f.lookup()).toBeNull();
  expect(await f.lookup({ allowFresh: false })).toBeNull();
});
