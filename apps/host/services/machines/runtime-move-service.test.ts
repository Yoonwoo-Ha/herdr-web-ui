import { afterAll, describe, expect, it, spyOn } from "bun:test";
import * as omoModule from "../../agents/omo/omo.ts";
import * as transcriptPaths from "../../panes/transcript-paths.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MovePane, MovePlan } from "../../../../packages/protocol/runtime-move.ts";
import { HerdrError } from "../../herdr/client.ts";
import { herdrSource, sameShape, sessionAwarePane, withAgentSessions } from "./runtime-move-service.ts";

const plan = (panes: MovePane[]): MovePlan => ({ ready: true, revision: "r", workspaces: [{ workspace_id: "w1", name: "ovis", tabs: [{ tab_id: "t1", name: "1", root: { pane: "a" } }] }], panes });
const shown = plan([
  { pane_id: "a", cwd: "/a", name: null, verdict: { kind: "busy", reason: "agent_working", agent: "codex", command: null } },
  { pane_id: "b", cwd: "/b", name: null, verdict: { kind: "shell" } },
]);

it("lets a waiting move go only when what was shown is what moves", () => {
  const done = plan([{ ...shown.panes[0]!, verdict: { kind: "resume", agent: "codex", session_id: "s", argv: ["codex", "resume", "s"], ended: false } }, shown.panes[1]!]);
  expect(sameShape(shown, done)).toBe(true);
  expect(sameShape(shown, plan([{ ...done.panes[0]!, verdict: { kind: "fresh", agent: "claude" } }, shown.panes[1]!]))).toBe(false);
  expect(sameShape(shown, plan([{ ...done.panes[0]!, cwd: "/elsewhere" }, shown.panes[1]!]))).toBe(false);
  expect(sameShape(shown, plan([...done.panes, { pane_id: "c", cwd: "/c", name: null, verdict: { kind: "shell" } }]))).toBe(false);
  const waited = plan([{ pane_id: "a", cwd: "/a", name: null, verdict: { kind: "needs_you", agent: "copilot" } }, shown.panes[1]!]);
  expect(sameShape(waited, plan([{ ...waited.panes[0]!, verdict: { kind: "shell" } }, shown.panes[1]!]))).toBe(true);
  expect(sameShape(waited, plan([{ ...waited.panes[0]!, verdict: { kind: "resume", agent: "copilot" as never, session_id: "s", argv: ["copilot"], ended: true } }, shown.panes[1]!]))).toBe(true);
});

const HELD = Promise.resolve();
const inline = <T,>(_pane: string, task: () => T | Promise<T>): Promise<T> => HELD.then(task);
const idle = async () => ({ agent: "claude", agent_status: "idle" as const, agent_session: { value: "s1" } as never });

it("sends an exit only in the pane's input lane, after what was typed before it, and not over a message queued meanwhile", async () => {
  let tail: Promise<unknown> = Promise.resolve();
  const lane = <T,>(_pane: string, task: () => T | Promise<T>): Promise<T> => { const run = tail.catch(() => undefined).then(task); tail = run; return run; };
  const sent: string[] = [];
  let queued = false;
  const source = herdrSource(() => queued, async () => true, lane, async (pane, text) => { sent.push(`${pane} ${text}`); }, idle);
  let typed: (() => void) | null = null;
  void lane("p1", () => new Promise<void>((resolve) => { typed = resolve; }));
  const exit = source.sendExit("p1", "claude", "s1", "/exit");
  for (let turn = 0; turn < 10 && typed === null; turn++) await Promise.resolve();
  expect(sent).toEqual([]);
  typed!();
  expect(await exit).toBe("sent");
  expect(sent).toEqual(["p1 /exit"]);
  let release: (() => void) | null = null;
  void lane("p1", () => new Promise<void>((resolve) => { release = resolve; }));
  const second = source.sendExit("p1", "claude", "s1", "/exit");
  for (let turn = 0; turn < 10 && release === null; turn++) await Promise.resolve();
  queued = true;
  release!();
  expect(await second).toBe("agent_busy");
  expect(sent).toEqual(["p1 /exit"]);
});

it("reads the agent again in the lane and types no exit into one that took work, changed or cannot be read", async () => {
  const sent: string[] = [];
  const type = async (pane: string, text: string) => { sent.push(`${pane} ${text}`); };
  const exit = (now: () => Promise<{ agent: string | null; agent_status: "idle" | "working" | "done" | "blocked" | "unknown"; agent_session?: never }>, session: string | null = "s1", empty = true) =>
    herdrSource(() => false, async () => empty, inline, type, now).sendExit("p1", "claude", session, "/exit");
  expect(await exit(async () => ({ agent: "claude", agent_status: "working" }))).toBe("agent_busy");
  expect(await exit(async () => ({ agent: "claude", agent_status: "blocked" }))).toBe("agent_busy");
  expect(await exit(async () => ({ agent: "codex", agent_status: "idle" }))).toBe("agent_busy");
  expect(await exit(async () => ({ agent: null, agent_status: "unknown" }))).toBe("agent_busy");
  expect(await exit(async () => { throw new Error("herdr did not answer"); })).toBe("agent_busy");
  expect(await exit(async () => undefined as never)).toBe("agent_busy");
  expect(await exit(idle, "s1", false)).toBe("input_left");
  expect(sent).toEqual([]);
  expect(await exit(async () => ({ agent: "claude", agent_status: "done", agent_session: { value: "s1" } as never }))).toBe("sent");
  expect(sent).toEqual(["p1 /exit"]);
});

it("types no exit into another conversation than the one the plan showed", async () => {
  const sent: string[] = [];
  const type = async (pane: string, text: string) => { sent.push(`${pane} ${text}`); };
  const source = herdrSource(() => false, async () => true, inline, type, idle);
  expect(await source.sendExit("p1", "claude", "s2", "/exit")).toBe("plan_changed");
  expect(await herdrSource(() => false, async () => true, inline, type, async () => ({ agent: "claude", agent_status: "idle" as const })).sendExit("p1", "claude", "s1", "/exit")).toBe("plan_changed");
  expect(sent).toEqual([]);
  expect(await source.sendExit("p1", "claude", null, "/exit")).toBe("sent");
  expect(await source.sendExit("p1", "claude", "s1", "/exit")).toBe("sent");
  expect(sent).toEqual(["p1 /exit", "p1 /exit"]);
});

it("reads the agent last: one that takes work while its input box is read is not typed into", async () => {
  const order: string[] = [];
  let status: "idle" | "working" = "idle";
  let boxRead: ((empty: boolean) => void) | null = null;
  const source = herdrSource(
    () => false,
    () => { order.push("box asked"); return new Promise<boolean>((resolve) => { boxRead = resolve; }); },
    inline,
    async () => { order.push("typed"); },
    async () => { order.push("agent asked"); return { agent: "claude", agent_status: status, agent_session: { value: "s1" } as never }; },
  );
  const exit = source.sendExit("p1", "claude", "s1", "/exit");
  for (let turn = 0; turn < 10 && boxRead === null; turn++) await Promise.resolve();
  expect(order).toEqual(["box asked"]);
  status = "working";
  boxRead!(true);
  expect(await exit).toBe("agent_busy");
  expect(order).toEqual(["box asked", "agent asked"]);
});

it("asks the queue again at herdr's write, and counts what herdr refuses before typing as not typed", async () => {
  let queued = false;
  const guards: boolean[] = [];
  const source = herdrSource(() => queued, async () => true, inline, async (_pane, _text, _socket, guard) => { queued = true; guards.push(guard!()); if (!guards.at(-1)) throw new HerdrError("cancelled", "not sent"); }, idle);
  expect(await source.sendExit("p1", "claude", "s1", "/exit")).toBe("agent_busy");
  expect(guards).toEqual([false]);
  const refusing = (code: string, fromReply = true) => herdrSource(() => false, async () => true, inline, async () => { throw new HerdrError(code, `herdr said ${code}`, fromReply); }, idle).sendExit("p1", "claude", "s1", "/exit");
  expect(await refusing("agent_blocked")).toBe("agent_busy");
  expect(await refusing("agent_not_found")).toBe("plan_changed");
  expect(await refusing("agent_not_ready")).toBe("plan_changed");
  expect(await refusing("connect_failed", false)).toBe("failed: herdr said connect_failed");
  expect(await refusing("timeout", false).then(() => "answered", (error: Error) => error.message)).toBe("herdr said timeout");
  expect(await refusing("socket_error", false).then(() => "answered", (error: Error) => error.message)).toBe("herdr said socket_error");
  for (const [code, fromReply] of [["connect_failed", true], ["cancelled", true], ["agent_blocked", false], ["agent_not_found", false], ["toString", true]] as const) {
    expect(await refusing(code, fromReply).then((answer) => `answered ${String(answer)}`, (error: Error) => error.message)).toBe(`herdr said ${code}`);
  }
});

it("binds an Agy herdr names no conversation for to the one its store names, and leaves every other pane", async () => {
  const pane = (pane_id: string, agent: string | null, agent_session: unknown = null) => ({ pane_id, agent, agent_status: "idle", agent_session, tab_id: "t1", workspace_id: "w1", cwd: "/w" }) as never;
  const herdr = { source: "herdr:antigravity_cli", agent: "agy", kind: "id", value: "from-herdr" };
  const snapshot = { workspaces: [], tabs: [], layouts: [], agents: [], panes: [pane("fresh", "agy"), pane("known", "agy", herdr), pane("new", "agy"), pane("lost", "agy"), pane("broken", "agy"), pane("shell", null)] } as never;
  const asked: string[] = [];
  const bound = await withAgentSessions(snapshot, {
    agyStore: async (each) => { asked.push(each.pane_id); if (each.pane_id === "broken") throw new Error("lock read failed"); return each.pane_id === "fresh" ? { session: "c1" } : null; },
    agyFresh: async (each) => each.pane_id === "new",
    runsOmo: async () => false, omoSessionOf: async () => ({ path: null, pending: null }),
  });
  // no store, proven to hold none: no conversation; no store and no such proof, or a lookup that failed: one unread ("")
  expect(bound.panes.map((each) => [each.pane_id, each.agent_session?.value ?? null])).toEqual([["fresh", "c1"], ["known", "from-herdr"], ["new", null], ["lost", ""], ["broken", ""], ["shell", null]]);
  expect(asked.sort()).toEqual(["broken", "fresh", "lost", "new"]);
});

it("reads an Agy's status again after its store is looked up, so a turn begun meanwhile is seen", async () => {
  const reads: string[] = ["idle", "working"];
  const get = (async (pane_id: string) => ({ pane_id, agent: "agy", agent_status: reads.shift() ?? "working", agent_session: null })) as never;
  const pane = await sessionAwarePane("a", get, { agyStore: async () => ({ session: "c1" }), agyFresh: async () => false, runsOmo: async () => false, omoSessionOf: async () => ({ path: null, pending: null }) });
  expect(pane).toMatchObject({ agent_status: "working", agent_session: { source: "ovis:agy", value: "c1" } });
  expect(reads).toEqual([]);
});

const sessions = mkdtempSync(join(tmpdir(), "ovis-move-omo-"));
afterAll(() => rmSync(sessions, { recursive: true, force: true }));

it("names an OmO pane omo and binds it to the session its file names, whatever herdr calls it", async () => {
  const file = join(sessions, "2026-12-09T09-33-26-030Z_s-omo.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "s-omo", cwd: "/w" }) + "\n" + JSON.stringify({ type: "message" }) + "\n");
  const pane = (pane_id: string, agent: string | null) => ({ pane_id, agent, agent_status: "idle", agent_session: null, tab_id: "t1", workspace_id: "w1", cwd: "/w" }) as never;
  writeFileSync(join(sessions, "no-header.jsonl"), "not json\n");
  const snapshot = { workspaces: [], tabs: [], layouts: [], agents: [{ pane_id: "omo", agent: "pi" }, { pane_id: "child", agent: "claude" }] as never,
    panes: [pane("omo", "pi"), pane("child", "claude"), pane("unbound", "pi"), pane("unknown", "pi"), pane("failed", "pi"), pane("headless", "pi"), pane("pi", "pi")] } as never;
  const bound = await withAgentSessions(snapshot, {
    agyStore: async () => null,
    agyFresh: async () => false,
    runsOmo: async (id) => id !== "pi",
    omoSessionOf: async (id) => {
      if (id === "failed") throw new Error("process read failed");
      // a session held with nothing written yet; none found at all (several OmOs share the folder); a file with no header
      if (id === "unbound") return { path: null, pending: "s-new" };
      if (id === "unknown") return { path: null, pending: null };
      return { path: id === "headless" ? join(sessions, "no-header.jsonl") : file, pending: null };
    },
  });
  // only a session held with nothing in it is none: every lookup that tells nothing is a session unread ("")
  expect(bound.panes.map((each) => [each.pane_id, each.agent, each.agent_session?.value ?? null])).toEqual([["omo", "omo", "s-omo"], ["child", "omo", "s-omo"],
    ["unbound", "omo", null], ["unknown", "omo", ""], ["failed", "omo", ""], ["headless", "omo", ""], ["pi", "pi", null]]);
  expect(bound.agents.map((each) => each.agent)).toEqual(["omo", "omo"]);
});

it("types OmO's exit into its box instead of herdr's agent.prompt, which refuses an OmO pane", async () => {
  const prompted: string[] = [];
  const typed: string[] = [];
  const omo = async () => ({ agent: "omo", agent_status: "idle" as const, agent_session: { value: "s-omo" } as never });
  const source = herdrSource(() => false, async () => true, inline, async (pane, text) => { prompted.push(`${pane} ${text}`); }, omo, async (pane, text) => { typed.push(`${pane} ${text}`); });
  expect(await source.sendExit("p1", "omo", "s-omo", "/quit")).toBe("sent");
  expect([prompted, typed]).toEqual([[], ["p1 /quit"]]);
  const claude = herdrSource(() => false, async () => true, inline, async (pane, text) => { prompted.push(`${pane} ${text}`); }, idle, async (pane, text) => { typed.push(`${pane} ${text}`); });
  expect(await claude.sendExit("p2", "claude", "s1", "/exit")).toBe("sent");
  expect([prompted, typed]).toEqual([["p2 /exit"], ["p1 /quit"]]);
});

it("reads only an OmO session file's header, however long its transcript", async () => {
  const file = join(sessions, "2026-12-09T09-33-26-030Z_s-long.jsonl");
  writeFileSync(file, JSON.stringify({ type: "session", version: 3, id: "s-long", cwd: "/w" }) + "\n" + (JSON.stringify({ type: "message", text: "x".repeat(1000) }) + "\n").repeat(5000));
  const pane = { pane_id: "omo", agent: "pi", agent_status: "idle", agent_session: null, tab_id: "t1", workspace_id: "w1", cwd: "/w" } as never;
  const snapshot = { workspaces: [], tabs: [], layouts: [], agents: [], panes: [pane] } as never;
  const bound = await withAgentSessions(snapshot, { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => true, omoSessionOf: async () => ({ path: file, pending: null }) });
  expect(bound.panes[0]).toMatchObject({ agent: "omo", agent_session: { value: "s-long" } });
});

it("counts OmO's exit as typed once it is in the box, though its Enter fails", async () => {
  const omo = async () => ({ agent: "omo", agent_status: "idle" as const, agent_session: { value: "s-omo" } as never });
  const refused = new HerdrError("cancelled", "the guard refused");
  // the paste went through, Enter was refused: the exit sits in the box, so no "nothing was typed" answer
  const afterPaste = herdrSource(() => false, async () => true, inline, undefined, omo, async (_pane, _text, _guard, pasted) => { pasted?.(); throw refused; });
  expect(await afterPaste.sendExit("p1", "omo", "s-omo", "/quit").then((answer) => `answered ${answer}`, (error: Error) => error.message)).toContain("typed, its Enter not pressed");
  // refused before anything was pasted: nothing was typed
  const beforePaste = herdrSource(() => false, async () => true, inline, undefined, omo, async () => { throw refused; });
  expect(await beforePaste.sendExit("p1", "omo", "s-omo", "/quit")).toBe("agent_busy");
});

describe("a pane that takes work while the move looks it up", () => {
  const header = join(sessions, "2026-12-09T09-33-26-030Z_s-race.jsonl");
  writeFileSync(header, JSON.stringify({ type: "session", version: 3, id: "s-race", cwd: "/w" }) + "\n");
  // herdr's answers, in order of the reads; a lookup may change what the next read answers
  const world = (agent: string, statuses: string[]) => {
    const state = { status: statuses, agent };
    const get = (async (pane_id: string) => ({ pane_id, agent: state.agent, agent_status: state.status.length > 1 ? state.status.shift()! : state.status[0]!, agent_session: null, cwd: "/w" })) as never;
    return { state, get };
  };
  const exitOf = async (agent: string, get: never, readers: Parameters<typeof sessionAwarePane>[2], session: string | null) => {
    const typed: string[] = [];
    const prompted: string[] = [];
    const source = herdrSource(() => false, async () => true, inline, async (_pane, text) => { prompted.push(text); },
      (paneId) => sessionAwarePane(paneId, get, readers, async () => []), async (_pane, text) => { typed.push(text); });
    return { answer: await source.sendExit("p1", agent, session, agent === "omo" ? "/quit" : "/exit"), sent: [...typed, ...prompted] };
  };

  it("sends no OmO its exit once a turn starts while its session is read", async () => {
    const { get } = world("pi", ["idle", "working"]);
    const readers = { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => true, omoSessionOf: async () => ({ path: header, pending: null }) };
    expect(await exitOf("omo", get, readers, "s-race")).toEqual({ answer: "agent_busy", sent: [] });
  });

  it("sends a plain agent no exit once a turn starts while the move asks whether it runs OmO", async () => {
    const { state, get } = world("claude", ["idle"]);
    const readers = { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => { state.status = ["working"]; return false; }, omoSessionOf: async () => ({ path: null, pending: null }) };
    expect(await exitOf("claude", get, readers, null)).toEqual({ answer: "agent_busy", sent: [] });
  });

  it("binds no OmO session to a pane whose agent changed during the read", async () => {
    const { state, get } = world("pi", ["idle"]);
    const readers = { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => true, omoSessionOf: async () => { state.agent = "claude"; return { path: header, pending: null }; } };
    // herdr names another agent now: not named omo, and the session looked up stands for none of it (unread, "")
    expect(await sessionAwarePane("p1", get, readers, async () => [])).toMatchObject({ agent: "claude", agent_session: { value: "" } });
    state.agent = "pi";
    expect(await exitOf("omo", get, readers, "s-race")).toEqual({ answer: "agent_busy", sent: [] });
  });

  it("still ends an OmO and a plain agent that stay idle", async () => {
    const omo = world("pi", ["idle"]);
    expect(await exitOf("omo", omo.get, { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => true, omoSessionOf: async () => ({ path: header, pending: null }) }, "s-race"))
      .toEqual({ answer: "sent", sent: ["/quit"] });
    const claude = world("claude", ["idle"]);
    expect(await exitOf("claude", claude.get, { agyStore: async () => null, agyFresh: async () => false, runsOmo: async () => false, omoSessionOf: async () => ({ path: null, pending: null }) }, null))
      .toEqual({ answer: "sent", sent: ["/exit"] });
  });
});

it("asks for an OmO session the pane holds itself, never one the chat would guess", async () => {
  const asked: unknown[][] = [];
  const spies = [
    spyOn(transcriptPaths, "paneRunsOmo").mockImplementation(async () => true),
    // a guessed transcript comes back only where heldOnly is not asked: held only, the pane has no file
    spyOn(omoModule, "omoSessionForPane").mockImplementation(async (...args: unknown[]) => { asked.push(args); return args[4] === true ? { path: null, pending: null } : { path: join(sessions, "2026-12-09T09-33-26-030Z_s-omo.jsonl"), pending: null }; }),
  ];
  try {
    const pane = { pane_id: "omo", agent: "pi", agent_status: "idle", agent_session: null, tab_id: "t1", workspace_id: "w1", cwd: "/w" } as never;
    const bound = await withAgentSessions({ workspaces: [], tabs: [], layouts: [], agents: [], panes: [pane] } as never);
    expect(asked.map((args) => args[4])).toEqual([true]);
    // no held file and no pending session: unread, which the plan stops for instead of ending and reopening a guess
    expect(bound.panes[0]).toMatchObject({ agent: "omo", agent_session: { value: "" } });
  } finally { for (const spy of spies) spy.mockRestore(); }
});
