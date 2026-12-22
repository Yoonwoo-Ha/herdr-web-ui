import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentStatus } from "../../../packages/protocol/protocol.ts";
import type { CardRead } from "../panes/card-waits.ts";
import * as prompt from "../panes/prompt-read.ts";
import * as served from "../runtime/capabilities.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";
import { collectorSnapshot, handlers, line, useStatusFixtures } from "./status.fake.ts";

/**
 * A status names no conversation: Ovis learns that another one runs in a pane (`/clear`, `/new`, `/resume`) at its next
 * read of the roster, by when that one may have worked, asked and finished. The real hub and web push, to a phone.
 */
const { at, hub, root } = useStatusFixtures();
/** the wait before an alert goes out; its timers run only when a test says so (`due`) */
const ALERT_MS = 987_654;
let phone: FakePushService;
let timers = new Map<unknown, () => void>();
let spies: { mockRestore(): void }[] = [];

beforeEach(async () => {
  phone = await startFakePushService();
  timers = new Map();
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  spies = [
    spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
      const timer = start(run, ms, ...rest);
      if (ms === ALERT_MS) timers.set(timer, run);
      return timer;
    }) as typeof setTimeout),
    spyOn(globalThis, "clearTimeout").mockImplementation(((timer: Timer) => { timers.delete(timer); stop(timer); }) as typeof clearTimeout),
  ];
});
afterEach(async () => {
  for (const timer of [...timers.keys()]) clearTimeout(timer as Timer);
  for (const spy of spies.splice(0)) spy.mockRestore();
  await phone.stop();
});

function pane(agent: "claude" | "codex", runtime: "herdr" | "herdr-core") {
  spies.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE));
  const transcript = join(root, "no-tasks.jsonl");
  writeFileSync(transcript, line({ type: "user", origin: { kind: "human" }, timestamp: new Date(at).toISOString(), message: { role: "user", content: "go" } }));
  const h = hub(transcript, undefined, undefined, () => "same", { short: ALERT_MS, long: ALERT_MS, longTurn: 0 });
  (h.status.push.onStatus as unknown as { mockRestore(): void }).mockRestore();
  h.status.push.subscribe(phone.subscription, { input: true, done: "always" });
  /** as each runtime reads an agent whose turn is over, with nobody in front of it */
  const rest: AgentStatus = runtime === "herdr-core" ? "idle" : agent === "codex" ? "unknown" : "done";
  const says = (conversation: "A" | "B", status: AgentStatus, terminal_id = "t", pane_id = "p") => {
    h.herdrSays({
      pane_id, terminal_id, workspace_id: "w", tab_id: "w:t1", cwd: "/work/shop", focused: false, revision: 0,
      agent, agent_status: status, terminal_title: `about ${conversation}`,
      agent_session: { agent, kind: "id", source: "hook", value: conversation },
    });
  };
  return {
    h, rest, says,
    tells: (...statuses: AgentStatus[]) => { for (const status of statuses) handlers.onStatus("p", status, agent); },
    replays: (before: AgentStatus, status: AgentStatus) => { handlers.onStatus("p", status, agent, { before, agent, askedAt: Date.now() }); },
    /** the collector reads the roster, as when another pane opens, or by the minute */
    reads: async (...row: Parameters<typeof says>) => {
      says(...row);
      handlers.onBaseline((await collectorSnapshot()).panes);
    },
    /** what the phone shows once the waiting alerts are due. `some`: one is on its way, for which Codex's own files are looked at first */
    alerts: async (some = true) => {
      const deadline = Date.now() + 4000;
      while (some && timers.size === 0 && Date.now() < deadline) await Bun.sleep(1);
      for (const [timer, run] of [...timers]) { clearTimeout(timer as Timer); run(); }
      await h.status.push.settled();
      return phone.received.map(({ payload }) => `${payload.title}: ${payload.body}`);
    },
  };
}

describe.each([["claude", "herdr"], ["codex", "herdr"], ["claude", "herdr-core"], ["codex", "herdr-core"]] as const)("a new conversation of %s on %s", (agent, runtime) => {
  async function atRestInA() {
    const p = pane(agent, runtime);
    await p.reads("A", "idle");
    return p;
  }

  it("leaves the alert of a finish right before it, which claims no conversation", async () => {
    const p = await atRestInA();
    p.tells("working");
    await p.reads("A", "working");
    p.tells(p.rest);
    await p.reads("B", p.rest === "done" ? "idle" : p.rest);
    expect(await p.alerts()).toEqual(["shop: work finished"]);
  });

  it("alerts once when it worked and finished before a read showed it", async () => {
    const p = await atRestInA();
    p.tells("working", p.rest);
    await p.reads("B", p.rest);
    await p.reads("B", p.rest);
    await p.h.status.clientSnapshot();
    expect(await p.alerts()).toEqual(["shop: work finished"]);
    await p.reads("B", p.rest);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("alerts when it finishes after a read showed it at work", async () => {
    const p = await atRestInA();
    p.tells("working");
    await p.reads("B", "working");
    p.tells(p.rest);
    expect(await p.alerts()).toEqual(["about B: work finished"]);
  });

  it("alerts when it began to work while the read that showed it was on its way", async () => {
    const p = await atRestInA();
    p.says("B", "idle");
    const release = await p.h.heldSnapshot();
    p.tells("working");
    expect((await release()).panes[0]?.agent_status).toBe("working");
    p.tells(p.rest);
    expect(await p.alerts()).toEqual(["about B: work finished"]);
  });

  it("alerts when it was heard at work and finished in a gap", async () => {
    const p = await atRestInA();
    p.tells("working");
    await p.reads("B", p.rest);
    p.replays("working", p.rest);
    expect(await p.alerts()).toEqual(["about B: work finished"]);
  });

  it("leaves one alert when it worked and finished in a gap right after the former one's finish", async () => {
    const p = await atRestInA();
    p.tells("working", p.rest);
    await p.reads("A", p.rest);
    await p.reads("B", p.rest);
    expect(await p.alerts()).toEqual(["shop: work finished"]);
  });

  it.each(["before", "after"])("calls off the finish right before it when it starts to work within the delay, %s a read shows it: somebody is at the keyboard", async (order) => {
    const p = await atRestInA();
    p.tells("working", p.rest);
    if (order === "before") p.tells("working");
    await p.reads("B", order === "before" ? "working" : p.rest);
    if (order === "after") p.tells("working");
    expect(await p.alerts(false)).toEqual([]);
    p.tells(p.rest);
    expect(await p.alerts()).toEqual(["about B: work finished"]);
  });

  it("calls off the question the former one asked, not its own", async () => {
    const p = await atRestInA();
    p.tells("working", "blocked");
    await p.reads("B", "idle");
    expect(await p.alerts(false)).toEqual([]);
    p.tells("working", "blocked");
    await p.reads("A", "blocked");
    expect(await p.alerts()).toEqual(["about A: waiting for your input"]);
  });

  it("calls off a finish when the pane ID names another terminal", async () => {
    const p = await atRestInA();
    p.tells("working", p.rest);
    await p.reads("A", p.rest);
    await p.reads("B", p.rest, "another");
    expect(await p.alerts(false)).toEqual([]);
  });
});

/** The agent goes on reporting work: Ovis finds the question on the screen, and nothing says which conversation asks it. */
describe.each(["herdr", "herdr-core"] as const)("a question of Codex's found on the screen on %s", (runtime) => {
  const ship: CardRead = { kind: "question", id: "ship" };
  const ASKS = ": waiting for your input";

  /** Codex works in A, a card on its screen from the first read on */
  async function shows(first: CardRead) {
    const p = pane("codex", runtime);
    let screen = first;
    let hold: Promise<void> | undefined;
    spies.push(spyOn(prompt, "waitingCard").mockImplementation(async () => { const seen = screen; await hold; return seen; }));
    await p.reads("A", "idle");
    p.tells("working");
    const ticks = async (...cards: CardRead[]) => { for (const card of cards) { screen = card; await p.h.status.cardTick(); } };
    await ticks(first);
    return { ...p, ticks, held: (until: Promise<void>) => { hold = until; } };
  }
  async function alerted() {
    const p = await shows(ship);
    expect(await p.alerts()).toEqual([`about A${ASKS}`]);
    return p;
  }

  it("is alerted for once when a read then shows the new conversation", async () => {
    const p = await alerted();
    await p.reads("B", "working");
    await p.ticks(ship, ship);
    await p.reads("B", "working");
    await p.ticks(ship);
    expect(p.h.status.cards.waiting("p")).toBe(true);
    expect(p.h.last().status).toBe("blocked");
    expect(await p.alerts(false)).toHaveLength(1);
  });

  const between: Record<string, (p: Awaited<ReturnType<typeof alerted>>) => unknown> = {
    "Codex repeats its report": (p) => p.tells("working"),
    "the subscription is synced again": async () => { handlers.onResync((await collectorSnapshot()).panes, new Set(), Date.now()); },
    "a read says nothing": (p) => p.ticks(undefined),
    "a read catches a repaint": (p) => p.ticks(null),
  };
  it.each(Object.keys(between))("is alerted for once when %s before it is found", async (what) => {
    const p = await alerted();
    await p.reads("B", "working");
    await between[what]!(p);
    await p.ticks(ship);
    expect(p.h.status.cards.waiting("p")).toBe(true);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("is alerted for once when a browser's snapshot is the first to show the new conversation", async () => {
    const p = await alerted();
    p.says("B", "working");
    await p.h.status.clientSnapshot();
    expect(p.h.status.cards.waiting("p")).toBe(false);
    await p.ticks(ship);
    expect(p.h.status.cards.waiting("p")).toBe(true);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("is not alerted for under the new conversation before a read finds it there", async () => {
    const p = await shows(ship);
    await p.reads("B", "working");
    expect(await p.alerts(false)).toEqual([]);
    await p.ticks(null, null);
    expect(await p.alerts(false)).toEqual([]);
  });

  it.each(["idle", "done"] as const)("is not told as finished when the new conversation is %s", async (rest) => {
    const p = await alerted();
    await p.reads("B", rest);
    await p.ticks(null);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("is not shown under the new conversation before a read finds it there", async () => {
    const p = await alerted();
    await p.reads("B", "working");
    expect(p.h.status.cards.waiting("p")).toBe(false);
    expect((await p.h.status.clientSnapshot()).panes[0]?.agent_status).toBe("working");
  });

  it("is alerted for once, after the switch, when its alert was still waiting", async () => {
    const p = await shows(ship);
    await p.reads("B", "working");
    await p.ticks(ship);
    expect(await p.alerts()).toEqual([`about B${ASKS}`]);
    await p.ticks(ship);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("drops a read begun before the switch, and alerts no second time", async () => {
    const p = await alerted();
    const until = Promise.withResolvers<void>();
    p.held(until.promise);
    const read = p.ticks(ship);
    await p.reads("B", "working");
    until.resolve();
    await read;
    expect(p.h.status.cards.waiting("p")).toBe(false);
    await p.ticks(ship);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  const other: CardRead = { kind: "question", id: "other" };
  const again: Record<string, (p: Awaited<ReturnType<typeof alerted>>) => Promise<void>> = {
    "in other words": async (p) => { await p.reads("B", "working"); await p.ticks(other); },
    "in the same words, after the former one's left the screen": async (p) => { await p.reads("B", "working"); await p.ticks(null, null, ship); },
    "in the same words, after the former one's was answered": async (p) => {
      p.h.status.cards.answer("p", p.h.status.cards.generation("p"));
      await p.reads("B", "working");
      await p.ticks(ship);
    },
    "in the same words, in a turn begun before the read that showed it": async (p) => { p.tells(p.rest, "working"); await p.reads("B", "working"); await p.ticks(ship); },
    "in the same words, in a turn begun after it": async (p) => { await p.reads("B", "working"); p.tells(p.rest, "working"); await p.ticks(ship); },
    "in the same words, in a turn begun while the former one's was read again": async (p) => {
      await p.ticks(null, null);
      const until = Promise.withResolvers<void>();
      p.held(until.promise);
      const read = p.ticks(ship);
      p.tells(p.rest, "working");
      until.resolve();
      await read;
      expect(p.h.status.cards.waiting("p")).toBe(false);
      await p.reads("B", "working");
      await p.ticks(ship);
    },
    "in the same words, read at rest first": async (p) => { await p.reads("B", "idle"); await p.ticks(null); p.tells("working"); await p.ticks(ship); },
    "by its own report": async (p) => { await p.reads("B", "working"); p.tells("blocked"); },
  };
  it.each(Object.keys(again))("alerts once for the new conversation's own question %s", async (how) => {
    const p = await alerted();
    await again[how]!(p);
    expect(await p.alerts()).toEqual([`about A${ASKS}`, `about B${ASKS}`]);
    await p.ticks(how === "in other words" ? other : ship);
    expect(await p.alerts(false)).toHaveLength(2);
  });

  const moves: Record<string, (p: Awaited<ReturnType<typeof alerted>>, status: AgentStatus) => unknown> = {
    "moves": async (p, status) => { handlers.onPaneMoved("p", "q", status); await p.reads("B", status, "t", "q"); },
    "moves, shown at its new place by a browser's snapshot first": async (p, status) => {
      p.says("B", status, "t", "q");
      await p.h.status.clientSnapshot();
      handlers.onPaneMoved("p", "q", status);
    },
  };
  const next: Record<string, (p: Awaited<ReturnType<typeof alerted>>) => unknown> = {
    "question in other words": (p) => p.ticks(other),
    "question after the former one's left the screen": (p) => p.ticks(null, null, other),
    "question by its own report": async (p) => { await p.ticks(null, null); handlers.onStatus("q", "blocked", "codex"); },
    "finish": (p) => { handlers.onStatus("q", "working", "codex"); handlers.onStatus("q", p.rest, "codex"); },
  };
  const moved = Object.keys(moves).flatMap((how) => (["working", "unknown"] as const).flatMap((status) => Object.keys(next).map((what) => [what, how, status] as const)));
  it.each(moved)("leaves the new conversation's %s its alert when the pane %s, Codex reporting %s", async (what, how, status) => {
    const p = await alerted();
    await p.reads("B", status);
    await moves[how]!(p, status);
    await next[what]!(p);
    expect(await p.alerts()).toEqual([`about A${ASKS}`, what === "finish" ? "about B: work finished" : `about B${ASKS}`]);
  });

  it.each(Object.keys(moves))("tells no finish when the pane %s and Codex stays at work", async (how) => {
    const p = await alerted();
    await p.reads("B", "working");
    await moves[how]!(p, "working");
    await p.ticks(null, null);
    expect(await p.alerts(false)).toHaveLength(1);
  });

  it("leaves the new conversation's finish its alert", async () => {
    const p = await alerted();
    await p.reads("B", "working");
    p.tells(p.rest);
    expect(await p.alerts()).toEqual([`about A${ASKS}`, "about B: work finished"]);
  });
});

it("a finish of Claude's that herdr itself calls idle at a /clear is called off", async () => {
  const p = pane("claude", "herdr");
  await p.reads("A", "idle");
  p.tells("working", "done", "idle");
  await p.reads("B", "idle");
  expect(await p.alerts(false)).toEqual([]);
});
