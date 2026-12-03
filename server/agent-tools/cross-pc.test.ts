import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FAP_CONTRACT, FAP_FACE, type HarnessToolSetting } from "../../shared/harness-tool.ts";
import type { Machine } from "../../shared/machines.ts";
import type { Terminal, TerminalRunParams } from "../herdr-core/hc-api.generated.ts";
import { AcpChildren } from "../acp/children.ts";
import { lineCall } from "../line-call.ts";
import { CARD_COOLDOWN_MS, CrossPcCards, crossPcCards, type Card } from "./cards.ts";
import { handlePromptRequest } from "../prompt.ts";
import { Ledger } from "./ledger.ts";
import { chatSentThroughFap, revokeAlways, useAgentToolHub } from "./launch.ts";
import type { AgentToolHub as Hub } from "./hub.ts";
import type { FapCore } from "./drivers/core.ts";
import { AgentToolHub } from "./hub.ts";

// Two PCs of one owner: A, where the calling agent runs, and B ("desk"), which runs its own Ovis. A reaches B's FAP as
// one of B's paired devices; B's answers come back through A's RemoteDriver as they would over HTTP.
const A_AT_B = "a1b2c3d4e5f60718";
let dir: string, a: AgentToolHub, b: AgentToolHub, token: string, clock: number, cards: CrossPcCards;
let settingA: HarnessToolSetting, settingB: HarnessToolSetting, desk: Partial<Machine>, cardWaitMs: number | undefined;
const toB: Record<string, any>[] = [];
const reachedB: (() => void)[] = [];
// a call to B waits on this while it is set (the run's queue test)
let holdB: Promise<void> | null = null;
// told as herdr-core runs a program on the machine with no Ovis (its version lookup)
let onExec = () => {};
// told as hc starts a terminal
let onRun = () => {};
let reachedHold: Promise<void> = Promise.resolve();
let heldReached: (() => void) | null = null;
// a read of hc moves the clock on, so a wait measured on it ends (wait_s)
let tick = 0;
const runs: TerminalRunParams[] = [];
const terminals = new Map<string, Partial<Terminal>>();
let version: { mockRestore(): void };
const core: FapCore = {
  run: async spec => {
    onRun();
    runs.push(spec);
    const address = spec.on ? `lab/t${20 + runs.length}` : `t${20 + runs.length}`;
    const t = { address, labels: spec.labels ?? {}, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null } as Partial<Terminal>;
    terminals.set(address, t);
    return t as Terminal;
  },
  get: async address => { clock += tick; return (terminals.get(address) as Terminal | undefined) ?? null; },
  send: async () => ({ turn: 0, status: "working", started: true }),
  interrupt: async () => ({ key: "esc", outcome: "stopped" }),
  kill: async address => { terminals.set(address, { ...terminals.get(address), finished_ms: 1 }); },
  events: () => () => {},
};
const pc = (machine: Partial<Machine>) => ({ enabled: true, error: null, snapshot: null, state: "connected", ...machine }) as Machine;
const call = (verb: string, args: object, ms = 60_000) => lineCall(a.address, { id: 1, contract: FAP_CONTRACT, token, verb, args }, ms) as Promise<Record<string, any>>;
const raised = () => new Promise<Card>(done => { const off = cards.onRaise(card => { off(); done(card); }); });
const answer = (card: Card, option: 0 | 1 | 2) => { clock += 2_000; return cards.answer({ pane_id: card.ask.pane, prompt_id: card.id, option_index: option } as never, "phone"); };
const audit = (at: string) => readFileSync(join(at, "audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "fap-cross-pc-"));
  clock = Date.now(); toB.length = 0; runs.length = 0; terminals.clear(); cardWaitMs = undefined; tick = 0; holdB = null; onExec = () => {}; onRun = () => {};
  ({ promise: reachedHold, resolve: heldReached } = Promise.withResolvers<void>());
  settingA = { level: "start", depth: 1, harnesses: ["claude"] };
  settingB = { level: "start", depth: 1, harnesses: ["claude"] };
  desk = { id: "m-desk", name: "desk", kind: "relay", relay: { server_id: "relay-desk", relay: "relay.test" } };
  cards = new CrossPcCards(() => clock);
  version = spyOn(AcpChildren.prototype, "versionOutput").mockResolvedValue("2.1.330 (Claude Code)");
  terminals.set("t1", { address: "t1", labels: {}, reported: true, status: { state: "working" }, turn: 0, finished_ms: null });
  b = new AgentToolHub({ dir: join(dir, "b"), setting: () => settingB, acp: new AcpChildren(join(dir, "b", "acp")), core, resolve: () => null, which: () => "/bin/claude", now: () => clock, cards: new CrossPcCards(() => clock) });
  a = new AgentToolHub({ dir: join(dir, "a"), setting: () => settingA, acp: new AcpChildren(join(dir, "a", "acp")), core, resolve: () => null, which: () => "/bin/claude", now: () => clock, cards, get cardWaitMs() { return cardWaitMs; },
    machines: () => [pc({ id: "local", name: "here", kind: "local" }), pc(desk), pc({ id: "hc-abc", name: "lab", kind: "hc" })],
    reach: id => id === "m-desk" ? { url: "http://desk.test", token: "a-at-b" } : undefined,
    machineExec: async () => { onExec(); return { code: 0, stdout: "2.1.330 (Claude Code)", stderr: "" }; },
    fetch: (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (holdB && body.verb === "read") { const hold = holdB; holdB = null; heldReached?.(); await hold; }
      toB.push(body);
      for (const done of reachedB.splice(0)) done();
      return new Response(JSON.stringify(await b.device(body, { id: A_AT_B, role: "drive" }, new AbortController().signal)));
    }) as never });
  const key = a.runs.reserve();
  key.bind({ self: "t1", root: key.id, started_by: null, depth: 0, harness: "claude" });
  token = readFileSync(key.tokenFile, "utf8");
  a.listen();
});
afterEach(() => { version.mockRestore(); a.close(); b.close(); rmSync(dir, { recursive: true, force: true }); });

const ask = { harness: "claude", on: "desk", key: "k1", task: "say hi", cwd: tmpdir() };

it("refuses remote creates with content before raising a card that omits the first message", async () => {
  cardWaitMs = 0;
  const raised: Card[] = [];
  const off = cards.onRaise(card => raised.push(card));
  try {
    const create = (args: object) => lineCall(a.address, { id: 1, contract: FAP_FACE, token, verb: "thread_create",
      args: { harness: "claude", device: "desk", cwd: tmpdir(), idempotency_key: "face-start", ...args } }, 5_000);
    expect(await create({ model: "haiku", content: [{ type: "text", text: "x".repeat(4_001) }] })).toMatchObject({
      kind: "error", error: { code: "unsupported", details: { param: "content" } },
    });
    expect(raised).toEqual([]);
    expect(await create({ model: "haiku", prompt: "x".repeat(4_001) })).toMatchObject({ kind: "error" });
    expect(raised).toEqual([]);
    cardWaitMs = undefined;
    const card = new Promise<Card>(resolve => { const off = cards.onRaise(value => { off(); resolve(value); }); });
    const start = create({ model: "haiku", prompt: "visible first task" });
    const shown = await card;
    expect(raised).toHaveLength(1);
    expect(shown.ask).toMatchObject({ task: "visible first task" });
    expect(toB).toEqual([]);
    expect(answer(shown, 1)).toBe("answered");
    expect(await start).toMatchObject({ kind: "ok", prompt: { delivery: "new_turn" } });
    expect(toB).toEqual([expect.objectContaining({ verb: "open", args: expect.objectContaining({ task: "visible first task" }) })]);
  } finally { off(); }
});

it("nothing reaches the other PC until a person allows it on the card, and a denial starts nothing there", async () => {
  const card = raised();
  const pending = call("open", ask);
  const shown = await card;
  expect(shown.ask).toMatchObject({ pane: "t1", machine: { id: "m-desk", name: "desk" }, harness: "claude", task: "say hi" });
  expect(cards.shown("t1")?.id).toBe(shown.id);
  expect(toB).toEqual([]);
  expect(answer(shown, 0)).toBe("answered");
  expect(await pending).toMatchObject({ error: { code: "not_granted" } });
  expect(toB).toEqual([]);
  // the same key reads the same denial; it never asks again
  expect(await call("open", ask)).toMatchObject({ error: { code: "not_granted" } });
  expect(audit(join(dir, "a")).at(-1)).toMatchObject({ verb: "approve", principal: "device", run: "device:phone", machine: "m-desk", stop_reason: "denied" });
});

it("an Allow starts exactly what the card showed, once, on that PC's own Ovis as the pc principal", async () => {
  const card = raised();
  const pending = call("open", ask);
  expect(answer(await card, 1)).toBe("answered");
  const opened = await pending;
  expect(opened).toMatchObject({ kind: "session", session: { address: "m-desk/t21", machine: "m-desk", harness: "claude", owner: "agent" }, sent: { accepted: true, key: "k1" }, receipt: { verb: "open" } });
  expect(toB).toHaveLength(1);
  expect(toB[0]).toMatchObject({ verb: "open", caller: { run: expect.any(String) }, args: { harness: "claude", task: "say hi", cwd: tmpdir() } });
  expect(runs[0]).toMatchObject({ argv: ["/bin/claude", "--permission-mode", "default"], no_parent: true });
  expect(audit(join(dir, "b")).find(row => row.verb === "open")).toMatchObject({ principal: "pc" });
  // the same key again: the same session, never a second start there
  expect(await call("open", ask)).toMatchObject({ kind: "session", session: { address: "m-desk/t21" }, receipt: { duplicate: true } });
  expect(await call("open", { ...ask, task: "something else" })).toMatchObject({ error: { code: "bad_request" } });
  expect(toB).toHaveLength(1);
  // the child is the run's: read and close go there, and close drops it here
  expect(await call("read", { session: "m-desk/t21", what: "state" })).toMatchObject({ kind: "state", session: "m-desk/t21" });
  expect(await call("close", { session: "m-desk/t21" })).toMatchObject({ kind: "closed", session: "m-desk/t21" });
  expect(await call("read", { session: "m-desk/t21", what: "state" })).toMatchObject({ error: { code: "unknown_session" } });
});

it("an Allow on a card for Antigravity reaches that PC's own launch of it as the pc principal, as any other harness", async () => {
  settingA = { level: "start", depth: 1, harnesses: ["agy"] };
  settingB = { level: "start", depth: 1, harnesses: ["agy"] };
  const card = raised();
  const pending = call("open", { ...ask, harness: "agy" });
  expect((await card).ask).toMatchObject({ harness: "agy" });
  expect(answer(await card, 1)).toBe("answered");
  // agy has an ACP launch only, which this desk has no adapter for: its start fails there, past its grant
  expect(await pending).toMatchObject({ error: { code: "start_failed", message: expect.stringContaining("no supported ACP adapter") } });
  expect(toB).toEqual([expect.objectContaining({ verb: "open", caller: { run: expect.any(String) }, args: expect.objectContaining({ harness: "agy" }) })]);
});

it("a call whose wait ends before a person answers starts nothing, and the Allow that comes later starts it at once", async () => {
  cardWaitMs = 0;
  const card = raised();
  expect(await call("open", ask)).toMatchObject({ error: { code: "waiting_human" } });
  const shown = await card;
  expect(toB).toEqual([]);
  expect(await call("open", ask)).toMatchObject({ error: { code: "waiting_human" } });
  expect(toB).toEqual([]);
  const started = new Promise<void>(done => reachedB.push(done));
  expect(answer(shown, 1)).toBe("answered");
  await started;
  expect(await call("open", ask)).toMatchObject({ kind: "session", session: { address: "m-desk/t21" } });
  expect(toB).toHaveLength(1);
});

it("a card is withdrawn when the grant changes, and an approved one is not started on a PC that is no longer the one it named", async () => {
  let card = raised();
  let pending = call("open", ask);
  const first = await card;
  settingA = { ...settingA, harnesses: [] };
  a.settingsChanged();
  expect(first.state).toMatchObject({ state: "withdrawn" });
  expect(cards.shown("t1")).toBeUndefined();
  expect(await pending).toMatchObject({ error: { code: "not_granted" } });
  settingA = { ...settingA, harnesses: ["claude"] };
  clock += CARD_COOLDOWN_MS;
  card = raised();
  pending = call("open", { ...ask, key: "k2" });
  const shown = await card;
  desk = { ...desk, kind: "relay", server_id: undefined, relay: { server_id: "another-pc", relay: "relay.test" } } as Partial<Machine>;
  answer(shown, 1);
  expect(await pending).toMatchObject({ error: { code: "not_granted", message: expect.stringContaining("no longer the one") } });
  expect(toB).toEqual([]);
});

it("an Allow in the card's first second, a task too long to show, and a second card while one waits are all refused", async () => {
  expect(await call("open", { ...ask, task: "x".repeat(4_001) })).toMatchObject({ error: { code: "bad_request" } });
  const card = raised();
  const pending = call("open", ask);
  const shown = await card;
  expect(cards.answer({ pane_id: "t1", prompt_id: shown.id, option_index: 1 } as never, "phone")).toBe("invalid");
  expect(await call("open", { ...ask, key: "k3" }, 5_000)).toMatchObject({ error: { code: "busy" } });
  answer(shown, 0);
  await pending;
  // a run turned down waits before it may ask again
  expect(await call("open", { ...ask, key: "k4" }, 5_000)).toMatchObject({ error: { code: "rate_limited" } });
});

it("the other PC takes a pc call only from a paired device that drives it, on its own children, under its own setting", async () => {
  const peer = (who: { id: string; role: "drive" | "watch" }, verb: string, args: object, run = "r1") =>
    b.device({ contract: FAP_CONTRACT, verb, args, caller: { run } }, who, new AbortController().signal) as Promise<Record<string, any>>;
  const open = { harness: "claude", cwd: tmpdir(), key: "fap-on.x" };
  expect(await peer({ id: "open", role: "drive" }, "open", open)).toMatchObject({ error: { code: "not_granted" } });
  expect(await peer({ id: A_AT_B, role: "watch" }, "open", open)).toMatchObject({ error: { code: "not_granted" } });
  expect(await peer({ id: A_AT_B, role: "drive" }, "open", { ...open, on: "elsewhere" })).toMatchObject({ error: { code: "unsupported" } });
  expect(await peer({ id: A_AT_B, role: "drive" }, "ls", {})).toMatchObject({ error: { code: "unsupported" } });
  settingB = { ...settingB, harnesses: [] };
  expect(await peer({ id: A_AT_B, role: "drive" }, "open", open)).toMatchObject({ error: { code: "not_granted" } });
  settingB = { ...settingB, depth: 2, harnesses: ["claude"] };
  const opened = await peer({ id: A_AT_B, role: "drive" }, "open", open);
  expect(opened).toMatchObject({ kind: "session", session: { address: "t21" } });
  expect(runs).toHaveLength(1);
  // another PC's run is held to its own PC's grant at every call: nothing of it waits here to go later
  terminals.set("t21", { ...terminals.get("t21")!, status: { state: "working" } });
  expect(await peer({ id: A_AT_B, role: "drive" }, "send", { session: "t21", task: "more", delivery: "follow_up" })).toMatchObject({ error: { code: "busy" } });
  expect(JSON.parse(readFileSync(join(dir, "b", "children.json"), "utf8")).find((row: { terminal: string }) => row.terminal === "t21").queue).toBeUndefined();
  terminals.set("t21", { ...terminals.get("t21")!, status: { state: "idle" } });
  // another run of the same PC, or the same run through another device, does not reach it; nor any person's pane
  terminals.set("t7", { address: "t7", labels: { "ovis.owner": "user" }, reported: true, status: { state: "idle" }, turn: 0, finished_ms: null });
  expect(await peer({ id: A_AT_B, role: "drive" }, "close", { session: "t21" }, "r2")).toMatchObject({ error: { code: "unknown_session" } });
  expect(await peer({ id: "0f0e0d0c0b0a0908", role: "drive" }, "close", { session: "t21" })).toMatchObject({ error: { code: "unknown_session" } });
  expect(await peer({ id: A_AT_B, role: "drive" }, "send", { session: "t7", task: "hi" })).toMatchObject({ error: { code: "unknown_session" } });
  // what it opened is a leaf: its own run is at the depth limit and opens nothing more without a card of its own
  const child = JSON.parse(readFileSync(join(dir, "b", "runs.json"), "utf8")).find((row: { run: { self: string } }) => row.run.self === "t21");
  expect(child.run.depth).toBe(settingB.depth);
});

it("a machine with no Ovis runs the child through hc alone: no parent, no tools, no hook, and its results say they are a guess", async () => {
  const card = raised();
  const pending = call("open", { ...ask, on: "lab", cwd: "/home/elsewhere" });
  const shown = await card;
  expect(shown.ask.machine).toMatchObject({ id: "hc-abc", kind: "hc" });
  answer(shown, 1);
  const opened = await pending;
  expect(opened).toMatchObject({ kind: "session", session: { address: "lab/t21", machine: "hc-abc", tier: "C" } });
  expect(runs[0]).toMatchObject({ on: "abc", no_parent: true, env: {}, cwd: "/home/elsewhere", argv: ["claude", "--permission-mode", "default"] });
  expect(runs[0]!.parent).toBeUndefined();
  expect(runs[0]!.env).toEqual({});
  expect(toB).toEqual([]);
  // hc counts the turn and rests: past the grace a hook would have had, that is the end, and all there is to go by
  terminals.set("lab/t21", { ...terminals.get("lab/t21"), turn: 1, status: { state: "idle" } });
  await call("read", { session: "lab/t21", what: "state" });
  clock += 16_000;
  expect(await call("read", { session: "lab/t21", what: "result" })).toMatchObject({ kind: "result", end_from: "terminal", turn_end: "weak", fidelity: "guess", answer_from: null });
  // an agent whose mode no launch argument pins is refused there before any card
  settingA = { ...settingA, harnesses: ["claude", "pi"] };
  expect(await call("open", { ...ask, harness: "pi", on: "lab", key: "k9" }, 5_000)).toMatchObject({ error: { code: "unsupported" } });
});

it("a start under way when Ovis stopped is never made again, and a card that waited is withdrawn", async () => {
  const file = join(dir, "cards.json");
  const before = new CrossPcCards(() => clock);
  before.persist(file);
  const waiting = before.raise({ run: "r1", pane: "t1", caller: "claude", machine: { id: "m-desk", name: "desk", kind: "address", server_id: null }, harness: "claude", cwd: null, task: null, wire: null, key: "w" }) as Card;
  const going = before.raise({ run: "r2", pane: "t2", caller: "claude", machine: { id: "m-desk", name: "desk", kind: "address", server_id: null }, harness: "claude", cwd: null, task: null, wire: null, key: "g" }) as Card;
  clock += 2_000;
  before.answer({ pane_id: "t2", prompt_id: going.id, option_index: 1 } as never, "phone");
  const after = new CrossPcCards(() => clock);
  after.persist(file);
  expect(after.find(waiting.ask)).toMatchObject({ state: { state: "withdrawn" } });
  expect(after.find(going.ask)).toMatchObject({ state: { state: "approved" }, outcome: { error: { code: "unavailable" } } });
});

it("the card shows on the caller's pane through the prompt route, Deny first, and only the owner answers it", async () => {
  const card = crossPcCards.raise({ run: "r1", pane: "t-card", caller: "claude", machine: { id: "m-desk", name: "desk", kind: "address", server_id: null }, harness: "claude", cwd: null, task: "say hi", wire: null, key: "k" }) as Card;
  const get = new URL("http://127.0.0.1/api/pane/prompt?pane_id=t-card");
  const shown = await (await handlePromptRequest(new Request(get), get))!.json() as { prompt: { id: string; options: { label: string }[]; body: string } };
  expect(shown.prompt).toMatchObject({ id: card.id, kind: "approval", options: [{ label: "Deny" }, { label: "Allow once" }, { label: "Always allow this agent on desk" }] });
  expect(shown.prompt.body).toContain("say hi");
  const post = new URL("http://127.0.0.1/api/pane/prompt/answer");
  const body = JSON.stringify({ pane_id: "t-card", prompt_id: card.id, option_index: 0 });
  const visitor = await handlePromptRequest(new Request(post, { method: "POST", body }), post);
  expect(visitor!.status).toBe(403);
  expect(card.state.state).toBe("pending");
  const owner = await handlePromptRequest(new Request(post, { method: "POST", body }), post, { answeredBy: "phone" });
  expect(owner!.status).toBe(200);
  expect(card.state).toMatchObject({ state: "denied", by: "phone" });
});

it("Always allow lets that agent start on that PC with no card until the owner takes it back, which stops its sessions taking work", async () => {
  let card = raised();
  let pending = call("open", ask);
  expect(answer(await card, 2)).toBe("answered");
  const first = await pending;
  expect(first).toMatchObject({ kind: "session", session: { address: "m-desk/t21" } });
  const [pair] = a.alwaysAllowed();
  expect(pair).toMatchObject({ caller: expect.any(String), pane: "t1", machine: { id: "m-desk", name: "desk" }, by: "phone" });
  // the same agent, another start there: no card, and the start is still written down
  let shown = 0;
  const off = cards.onRaise(() => { shown++; });
  expect(await call("open", { ...ask, key: "k2", task: "and again" })).toMatchObject({ kind: "session", session: { address: "m-desk/t22" } });
  expect(shown).toBe(0);
  expect(toB).toHaveLength(2);
  expect(audit(join(dir, "a")).filter(row => row.verb === "approve").map(row => row.stop_reason)).toEqual(["always", "always"]);
  // taken back: what it opened under the pair takes no more tasks, though it may still be read and closed, and it asks again
  expect(a.revokeAlways(pair!.id)).toBe(true);
  expect(a.alwaysAllowed()).toEqual([]);
  expect(await call("send", { session: "m-desk/t22", task: "more", key: "s1" })).toMatchObject({ error: { code: "not_granted" } });
  expect(await call("read", { session: "m-desk/t22", what: "state" })).toMatchObject({ kind: "state" });
  expect(await call("close", { session: "m-desk/t22" })).toMatchObject({ kind: "closed" });
  card = raised();
  pending = call("open", { ...ask, key: "k3" });
  answer(await card, 0);
  expect(await pending).toMatchObject({ error: { code: "not_granted" } });
  expect(shown).toBe(1);
  off();
});

it("an Always allow holds for the PC it was given for, and goes with the run that had it", async () => {
  const card = raised();
  const pending = call("open", ask);
  answer(await card, 2);
  await pending;
  // another PC answering under the same entry is not the one the owner allowed: it asks again
  desk = { ...desk, relay: { server_id: "replaced", relay: "relay.test" } };
  const again = raised();
  const asking = call("open", { ...ask, key: "k2" });
  answer(await again, 0);
  expect(await asking).toMatchObject({ error: { code: "not_granted" } });
  desk = { ...desk, relay: { server_id: "relay-desk", relay: "relay.test" } };
  a.runs.revoke(JSON.parse(readFileSync(join(dir, "a", "runs.json"), "utf8"))[0].run.id);
  expect(a.alwaysAllowed()).toEqual([]);
});

it("an approved card never starts twice, though either PC restarts between", async () => {
  const card = raised();
  const pending = call("open", ask);
  answer(await card, 1);
  expect(await pending).toMatchObject({ kind: "session", session: { address: "m-desk/t21" } });
  // A restarts: the card and its outcome come back from disk
  a.close();
  const options = { dir: join(dir, "a"), setting: () => settingA, acp: new AcpChildren(join(dir, "a", "acp")), core, resolve: () => null, which: () => "/bin/claude", now: () => clock,
    machines: () => [pc(desk)], reach: () => ({ url: "http://desk.test", token: "a-at-b" }),
    fetch: (async (_url: string, init: RequestInit) => { const body = JSON.parse(String(init.body)); toB.push(body); return new Response(JSON.stringify(await b.device(body, { id: A_AT_B, role: "drive" }, new AbortController().signal))); }) as never };
  cards = new CrossPcCards(() => clock);
  a = new AgentToolHub({ ...options, cards });
  a.listen();
  expect(await call("open", ask)).toMatchObject({ kind: "session", session: { address: "m-desk/t21" }, receipt: { duplicate: true } });
  expect(toB).toHaveLength(1);
  // B restarts too: the same card's id asked again starts nothing new there
  b.close();
  b = new AgentToolHub({ dir: join(dir, "b"), setting: () => settingB, acp: new AcpChildren(join(dir, "b", "acp")), core, resolve: () => null, which: () => "/bin/claude", now: () => clock, cards: new CrossPcCards(() => clock) });
  const again = await b.device({ contract: FAP_CONTRACT, verb: "open", args: toB[0]!.args, caller: toB[0]!.caller }, { id: A_AT_B, role: "drive" }, new AbortController().signal);
  expect(again).toMatchObject({ kind: "session", session: { address: "t21" } });
  expect(runs).toHaveLength(1);
});

it("what the other PC opened for a pc run stays a leaf when its depth limit is raised later", async () => {
  settingB = { ...settingB, depth: 2 };
  const opened = await b.device({ contract: FAP_CONTRACT, verb: "open", args: { harness: "claude", cwd: tmpdir(), key: "fap-on.y" }, caller: { run: "r1" } }, { id: A_AT_B, role: "drive" }, new AbortController().signal) as Record<string, any>;
  expect(opened).toMatchObject({ kind: "session" });
  settingB = { ...settingB, depth: 3 };
  // its row says where it came from, which outlives its run when agent tools are turned off (no browser of this PC)
  const rows = [...readFileSync(join(dir, "b", "children.json"), "utf8").matchAll(/"fromPeer":true/g)];
  expect(rows).toHaveLength(1);
  const child = JSON.parse(readFileSync(join(dir, "b", "runs.json"), "utf8")).find((row: { run: { self: string } }) => row.run.self === "t21");
  b.listen();
  const scope = await lineCall(b.address, { id: 1, contract: FAP_CONTRACT, token: readFileSync(join(dir, "b", "tokens", `${child.run.id}.token`), "utf8"), verb: "scope", args: {} }, 5_000) as { verbs: string[] };
  expect(scope.verbs).not.toContain("open");
});

it("a card whose run ended or whose PC went is withdrawn, and a PC that takes no start is refused before any card", async () => {
  const card = raised();
  const pending = call("open", ask, 5_000).catch(() => null);
  const shown = await card;
  a.runs.revoke(JSON.parse(readFileSync(join(dir, "a", "runs.json"), "utf8"))[0].run.id);
  expect(cards.shown("t1")).toBeUndefined();
  expect(shown.state).toMatchObject({ state: "withdrawn" });
  await pending;
});

it("an SSH bridge, a PC this one only watches, and a named wire on a PC with no Ovis are refused before any card", async () => {
  let shown = 0;
  const off = cards.onRaise(() => { shown++; });
  desk = { ...desk, view_only: true };
  expect(await call("open", ask, 5_000)).toMatchObject({ error: { code: "unsupported" } });
  desk = { ...desk, view_only: undefined, kind: "ssh" };
  expect(await call("open", { ...ask, key: "k2" }, 5_000)).toMatchObject({ error: { code: "unsupported" } });
  expect(await call("open", { ...ask, key: "k3", on: "lab", wire: "acp" }, 5_000)).toMatchObject({ error: { code: "unsupported" } });
  // the card shows no fork: a fork goes on in a session of this PC
  expect(await call("open", { ...ask, key: "k4", on: "lab", fork_from: "t5" }, 5_000)).toMatchObject({ error: { code: "unsupported", message: expect.stringContaining("fork without device") } });
  // the card shows no preset: a wider one is for children on this PC
  expect(await call("open", { ...ask, key: "k4", on: "lab", permission_preset: "auto" }, 5_000)).toMatchObject({ error: { code: "unsupported", message: expect.stringContaining("preset wider than read-only") } });
  expect(shown).toBe(0);
  off();
});

it("wait_s with a start on another PC waits for the first turn there once the person allowed it", async () => {
  const card = raised();
  const pending = call("open", { ...ask, wait_s: 5 });
  answer(await card, 1);
  tick = 1_000;
  const opened = await pending;
  expect(opened).toMatchObject({ kind: "session", session: { address: "m-desk/t21" }, sent: { accepted: true } });
  expect("state" in opened || "result" in opened).toBe(true);
  expect(toB.map(body => [body.verb, body.args.what, body.args.wait_s])).toContainEqual(["read", "result", 5]);
});

it("a start on another PC needs a key, and a device's FAP call reaches no other PC's session", async () => {
  let shown = 0;
  const off = cards.onRaise(() => { shown++; });
  const { key: _key, ...keyless } = ask;
  expect(await call("open", keyless, 5_000)).toMatchObject({ error: { code: "bad_request" } });
  expect(shown).toBe(0);
  off();
  for (const verb of ["read", "close", "interrupt"]) {
    expect(await a.device({ contract: FAP_CONTRACT, verb, args: { session: "lab/t3", ...(verb === "read" && { what: "state" }) } }, { id: "phone", role: "drive" }, new AbortController().signal)).toMatchObject({ error: { code: "unsupported" } });
  }
});

it("a send queued behind another call of the run is refused once the owner took back the pair it runs under", async () => {
  const card = raised();
  const pending = call("open", ask);
  answer(await card, 2);
  await pending;
  // B holds the run's next call: the send queued behind it reads the pair only when its turn comes
  const held = Promise.withResolvers<void>();
  holdB = held.promise;
  const slow = call("read", { session: "m-desk/t21", what: "state" });
  const queued = call("send", { session: "m-desk/t21", task: "more", key: "s1" });
  await reachedHold;
  expect(a.revokeAlways(a.alwaysAllowed()[0]!.id)).toBe(true);
  held.resolve();
  await slow;
  expect(await queued).toMatchObject({ error: { code: "not_granted" } });
  expect(toB.filter(body => body.verb === "send")).toEqual([]);
});

it("only the owner takes a pair back over HTTP", () => {
  useAgentToolHub(a);
  try {
    expect(revokeAlways("any", false)).toBe("owner_only");
    expect(revokeAlways("none-such", true)).toBe("not_found");
  } finally { useAgentToolHub(null); }
});

it("a keeper started for another PC's run, with no parent, is its own again after a restart", async () => {
  const ledger = Object.assign(Object.create(Ledger.prototype), { children: new Map(), launches: new Map([["r", { run: "r", parent: "", starter: "pc", harness: "claude", created: 1 }]]), save: () => {}, saveLaunches: () => {}, audit: () => ({}) }) as unknown as Ledger;
  const acp = { terminals: async () => [{ address: "t1", parent: null, state: "live", labels: { "ovis.run": "r", "ovis.acp": "k" } }], forPane: () => ({ id: "k", harness: "claude" }), runsKeeper: () => true };
  await ledger.reconcile(acp as never);
  expect(ledger.children.get("t1")).toMatchObject({ id: "k", parent: "" });
});

it("a keeper's terminal a lost holder brought back as a shell is no keeper, and no reason to refuse the rest", async () => {
  const ledger = Object.assign(Object.create(Ledger.prototype), { children: new Map(), launches: new Map(), save: () => {}, saveLaunches: () => {}, audit: () => ({}) }) as unknown as Ledger;
  const shell = { address: "t1", parent: "t0", state: "live", argv: ["/bin/bash"], labels: { "ovis.run": "r", "ovis.acp": "k" } };
  const acp = { terminals: async () => [shell], forPane: () => undefined, runsKeeper: (terminal: typeof shell) => terminal.argv[0] !== "/bin/bash" };
  expect(await ledger.reconcile(acp as never)).toEqual([shell] as never);
  expect(ledger.children.size).toBe(0);
});

it("an Always allow taken back while a start on a PC with no Ovis is being made stops it before its task goes", async () => {
  let card = raised();
  let pending = call("open", { ...ask, on: "lab" });
  answer(await card, 2);
  await pending;
  const sentBefore = runs.length;
  onExec = () => { const [pair] = a.alwaysAllowed(); if (pair) a.revokeAlways(pair.id); };
  pending = call("open", { ...ask, on: "lab", key: "k2", task: "go on" });
  expect(await pending).toMatchObject({ error: { code: "not_granted" } });
  expect(runs).toHaveLength(sentBefore);
});

it("a device's events stream that ended before its first line writes none", async () => {
  const card = raised();
  const pending = call("open", ask);
  answer(await card, 1);
  await pending;
  const held = Promise.withResolvers<void>();
  holdB = held.promise;
  const lines: unknown[] = [], stop = new AbortController();
  const done = a.deviceEvents("phone", undefined, () => true, line => lines.push(line), stop.signal);
  await reachedHold;
  stop.abort();
  held.resolve();
  await done;
  expect(lines).toEqual([]);
});

it("a turn record that cannot be written costs the chat its receipt, never the send's answer", () => {
  useAgentToolHub({ chatSent: () => { throw new Error("disk full"); } } as unknown as Hub);
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try { expect(chatSentThroughFap("t1", "claude", "hi", "phone", Date.now())).toBeNull(); }
  finally { warn.mockRestore(); useAgentToolHub(null); }
});

it("a key whose card was trimmed from the kept list never asks or starts again", () => {
  const list = new CrossPcCards(() => clock);
  list.persist(join(dir, "spent-cards.json"));
  const ask = (key: string) => ({ run: "r1", pane: "t1", caller: "claude", machine: { id: "m-desk", name: "desk", kind: "relay", server_id: null }, harness: "claude", cwd: null, task: null, wire: null, key });
  for (let i = 0; i <= 256; i++) {
    const card = list.raise(ask(`k${i}`)) as Card;
    clock += 2_000;
    list.answer({ pane_id: "t1", prompt_id: card.id, option_index: 1 } as never, "phone");
  }
  expect(list.find(ask("k0"))).toBe("spent");
  const again = new CrossPcCards(() => clock);
  again.persist(join(dir, "spent-cards.json"));
  expect(again.find(ask("k0"))).toBe("spent");
});

it("a start whose run ended while hc started it keeps nothing running there", async () => {
  onRun = () => b.runs.revokeAll();
  expect(await b.device({ contract: FAP_CONTRACT, verb: "open", args: { harness: "claude", cwd: tmpdir(), key: "fap-on.z" }, caller: { run: "r1" } }, { id: A_AT_B, role: "drive" }, new AbortController().signal)).toMatchObject({ error: { code: "start_failed" } });
  expect(terminals.get("t21")).toMatchObject({ finished_ms: 1 });
});

it("a device's events stream that ended while its first state was read writes no queued event", async () => {
  const card = raised();
  const pending = call("open", ask);
  answer(await card, 1);
  await pending;
  const held = Promise.withResolvers<void>();
  holdB = held.promise;
  const lines: unknown[] = [], stop = new AbortController();
  const done = a.deviceEvents("phone", undefined, () => true, line => lines.push(line), stop.signal);
  await reachedHold;
  a.events.emit({ session: "m-desk/t21", type: "turn_started" });
  stop.abort();
  held.resolve();
  await done;
  expect(lines).toEqual([]);
});
