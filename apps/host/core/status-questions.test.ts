import { afterEach, beforeEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CardRead } from "../panes/card-waits.ts";
import * as prompt from "../panes/prompt-read.ts";
import * as served from "../runtime/capabilities.ts";
import { startFakePushService, type FakePushService } from "../services/notify/push.fake.ts";
import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import { collectorSnapshot, handlers, useStatusFixtures } from "./status.fake.ts";

/**
 * Ovis restarts (an update does it) while an agent waits; herdr and the agent go on. The same state folder, a new hub, a
 * real phone. What each roster may tell is services/notify/push-questions.test.ts's.
 */
const { hub } = useStatusFixtures();
let phone: FakePushService;
let stateDir: string;
const spies: { mockRestore(): void }[] = [];
beforeEach(async () => { phone = await startFakePushService(); stateDir = mkdtempSync(join(tmpdir(), "ovis-restart-")); });
afterEach(async () => { for (const spy of spies.splice(0)) spy.mockRestore(); await phone.stop(); rmSync(stateDir, { recursive: true, force: true }); });

function start(row: Record<string, unknown>, wait: number) {
  const h = hub(undefined, undefined, undefined, () => "same", { short: wait, long: wait, longTurn: 0 }, { stateDir, pushLoopbackHttp: true } as never);
  (h.status.push.onStatus as unknown as { mockRestore(): void }).mockRestore();
  h.herdrSays(row);
  handlers.onBaseline([row]);
  return h;
}

it.each(["herdr", "herdr-core"] as const)("tells a question whose alert was still waiting when Ovis restarted (%s)", async (runtime) => {
  spies.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE));
  const row = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "w:t1", agent: "claude", agent_status: "working", terminal_title: "build", focused: false, revision: 0 };
  const before = start(row, 60_000);
  before.status.push.subscribe(phone.subscription);
  handlers.onStatus("p", "blocked", "claude");
  before.status.collector.stop();
  const after = start({ ...row, agent_status: "blocked" }, 0);
  await after.snapshot();
  await after.status.push.settled();
  expect(phone.received.map(({ payload }) => payload.body)).toEqual(["waiting for your input"]);
});

it.each([["herdr", "the same question"], ["herdr-core", "the same question"], ["herdr", "a new question"], ["herdr-core", "a new question"]] as const)("tells a question read off the screen once, whatever restarts (%s, %s after it)", async (runtime, then) => {
  spies.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE));
  let card: CardRead = { kind: "question", id: "q1" };
  spies.push(spyOn(prompt, "waitingCard").mockImplementation(async () => card));
  const row = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "w:t1", agent: "codex", agent_status: "working", terminal_title: "build", focused: false, revision: 0 };
  for (const restart of [false, true]) {
    const h = start(row, 0);
    if (!restart) h.status.push.subscribe(phone.subscription);
    handlers.onStatus("p", "working", "codex");
    await h.snapshot();
    if (restart && then === "a new question") {
      card = null as unknown as CardRead;
      for (let i = 0; i < 3; i++) await h.status.cardTick();
      card = { kind: "question", id: "q2" };
    }
    for (let i = 0; i < 3; i++) await h.status.cardTick();
    await h.status.push.settled();
    h.status.collector.stop();
  }
  // "a new question" is the control: it passes, so the second start can alert
  expect(phone.received).toHaveLength(then === "a new question" ? 2 : 1);
});

it.each([
  ["herdr", "the same question", 1], ["herdr", "a new question", 2], ["herdr-core", "the same question", 1], ["herdr-core", "a new question", 2],
] as const)("knows by herdr's own rows whether a pane still waits on what it told (%s, %s)", async (runtime, then, told) => {
  spies.push(spyOn(served, "capabilities").mockReturnValue(runtime === "herdr" ? served.HERDR : served.HERDR_CORE));
  const base = { pane_id: "p", terminal_id: "t", workspace_id: "w", tab_id: "w:t1", agent: "claude", terminal_title: "build", focused: false, revision: 0 };
  /** the pane as the runtime lists it once its status changed for the `change`th time */
  const list = (h: ReturnType<typeof start>, agent_status: "working" | "blocked", change: number): void => {
    h.herdrSays({ ...base, agent_status, ...(runtime === "herdr" ? {} : { core_status_time: { state: agent_status, status_ms: change } }) });
    h.herdrAgents({ pane_id: "p", agent: "claude", agent_status, ...(runtime === "herdr" ? { state_change_seq: change } : {}) });
  };
  const roster = async (): Promise<void> => { handlers.onBaseline((await collectorSnapshot()).panes as HerdrPane[]); };
  const before = start({ ...base, agent_status: "working" }, 0);
  before.status.push.subscribe(phone.subscription);
  handlers.onStatus("p", "blocked", "claude");
  list(before, "blocked", 2);
  await roster();
  await before.status.push.settled();
  before.status.collector.stop();
  expect(phone.received).toHaveLength(1);
  const after = hub(undefined, undefined, undefined, () => "same", { short: 0, long: 0, longTurn: 0 }, { stateDir, pushLoopbackHttp: true } as never);
  list(after, "blocked", then === "a new question" ? 4 : 2);
  await roster();
  await after.status.push.settled();
  expect(phone.received).toHaveLength(told);
});
