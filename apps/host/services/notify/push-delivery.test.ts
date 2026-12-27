import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AlertPrefs } from "../../../../packages/protocol/notify-policy.ts";
import type { AgentStatus, DevicePairedEvent, HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { handClock, watchPushes } from "./alert-clock.fake.ts";
import { retryAfterMs } from "./push-payload.ts";
import { startFakePushService, type FakePushService } from "./push.fake.ts";
import { createPushService } from "./push.ts";

/** What becomes of a push on its way: one its push service did not take, one phone registered more than once, two PCs on one phone. */

function pane(paneId: string, status: AgentStatus, title: string): HerdrPane {
  return { pane_id: paneId, agent_status: status, terminal_title: title, focused: false, revision: 0, tab_id: "t1", terminal_id: `term_${paneId}`, workspace_id: "w1" };
}

let stateDir: string;
let fake: FakePushService;
let pushes: ReturnType<typeof watchPushes>;
beforeEach(async () => { stateDir = mkdtempSync(join(tmpdir(), "ovis-push-")); fake = await startFakePushService(); pushes = watchPushes(); });
afterEach(async () => { pushes.stop(); await fake.stop(); rmSync(stateDir, { recursive: true, force: true }); });

const now = { short: 0, long: 0, longTurn: 0 };
const bodies = () => fake.received.map(({ payload }) => payload.body);
const told = () => fake.received.map(({ payload }) => [payload.pane_id, payload.body]);
const service = (options: Partial<Parameters<typeof createPushService>[0]> = {}) => createPushService({ loopbackHttp: true, stateDir, timing: now, ...options });
/** the phone app's endpoints: the gateway's path, one key pair for the whole phone */
const phoneEndpoint = (id: string, phone = fake) => ({ ...phone.subscription, endpoint: `${new URL(phone.subscription.endpoint).origin}/v1/push/${id.repeat(22)}` });
const PAIRED: DevicePairedEvent = { type: "device-paired", event_id: "e1", device_id: "d1", label: "phone", enrolled_at: "2026-12-22T10:00:00.000Z" };

type Push = ReturnType<typeof service>;
/** The service on a clock moved by hand, a further try after 100 and one more after 1,000. */
function timed(options: Parameters<typeof service>[0] = {}) {
  const clock = handClock(() => pushes.over());
  const push = service({ timing: { ...now, retries: [100, 1_000] }, clock, ...options });
  return { push, clock };
}

describe("a push its service did not take", () => {
  it.each([503, 429])("tells a question again after the push service answered %d once", async (status) => {
    const push = service();
    push.subscribe(fake.subscription);
    push.seed([pane("w1:p1", "working", "claude")]);
    fake.answerWith(status);
    await push.onStatus("w1:p1", "blocked");
    await push.settled();
    expect(fake.tries).toBe(1);
    fake.answerWith(201);
    await fake.waitFor(() => true, "the second try", 10_000);
    expect(bodies()).toEqual(["waiting for your input"]);
  }, 20_000);

  it("tells a finish again when nothing answered", async () => {
    const { push, clock } = timed();
    push.subscribe(fake.subscription);
    push.seed([pane("w1:p1", "working", "claude")]);
    const sent = spyOn(globalThis, "fetch").mockRejectedValueOnce(new TypeError("no network"));
    try {
      await push.onStatus("w1:p1", "done");
      await clock.to(99);
      expect(bodies()).toEqual([]);
      await clock.to(10_000);
      expect(sent).toHaveBeenCalledTimes(2);
    } finally { sent.mockRestore(); }
    expect(bodies()).toEqual(["work finished"]);
  });

  it("waits as long as the push service asks", async () => {
    const { push, clock } = timed();
    push.subscribe(fake.subscription);
    push.seed([pane("w1:p1", "working", "claude")]);
    fake.answerWith(429, { "retry-after": "60" });
    await push.onStatus("w1:p1", "blocked");
    await clock.to(0);
    fake.answerWith(201);
    await clock.to(59_999);
    expect(fake.tries).toBe(1);
    await clock.to(60_000);
    expect(bodies()).toEqual(["waiting for your input"]);
  });

  it("reads Retry-After in seconds and as a date, and takes anything else for none", () => {
    const at = Date.parse("Tue, 22 Dec 2026 10:00:00 GMT");
    expect(retryAfterMs("120", at)).toBe(120_000);
    expect(retryAfterMs("Tue, 22 Dec 2026 10:00:30 GMT", at)).toBe(30_000);
    expect(retryAfterMs("Tue, 22 Dec 2026 09:00:00 GMT", at)).toBe(0);
    for (const none of [null, "", "-5", "soon", "1e3"]) expect(retryAfterMs(none, at)).toBe(0);
  });

  it.each([[400, 1], [401, 1], [403, 1], [413, 1], [500, 3]])("answered %d each time, is tried %d time(s) in all", async (status, tries) => {
    const { push, clock } = timed();
    push.subscribe(fake.subscription);
    push.seed([pane("w1:p1", "working", "claude")]);
    fake.answerWith(status);
    await push.onStatus("w1:p1", "blocked");
    await clock.to(100_000);
    expect(fake.tries).toBe(tries);
    expect(clock.waiting()).toBe(0);
  });

  it("tells each device once: the one that got it hears nothing of the other's second try", async () => {
    const other = await startFakePushService();
    try {
      const { push, clock } = timed();
      push.subscribe(other.subscription, undefined, null);
      push.subscribe(fake.subscription, undefined, null);
      push.seed([pane("w1:p1", "working", "claude")]);
      fake.answerWith(503);
      await push.onStatus("w1:p1", "blocked");
      await clock.to(0);
      fake.answerWith(201);
      await clock.to(10_000);
      expect([other.tries, other.received.length, fake.tries, fake.received.length]).toEqual([1, 1, 2, 1]);
    } finally { await other.stop(); }
  });

  /** An alert fails; `then` happens; the push service takes pushes again. */
  async function failedThen(then: (push: Push, clock: ReturnType<typeof timed>["clock"]) => unknown, status: AgentStatus = "blocked", options: Parameters<typeof service>[0] = {}) {
    const { push, clock } = timed(options);
    push.subscribe(fake.subscription, { input: true, done: "always" });
    push.seed([pane("w1:p1", "working", "claude")]);
    fake.answerWith(503);
    await push.onStatus("w1:p1", status);
    await clock.to(0);
    expect(fake.tries).toBe(1);
    fake.answerWith(201);
    await then(push, clock);
    await clock.to(10_000);
    return told();
  }

  it("repeats it when nothing happened in between", async () => {
    expect(await failedThen(() => undefined)).toEqual([["w1:p1", "waiting for your input"]]);
    fake.received.length = 0;
    fake.tries = 0;
    expect(await failedThen(() => undefined, "done")).toEqual([["w1:p1", "work finished"]]);
  });

  it.each<[string, AgentStatus, (push: Push) => unknown]>([
    ["a question that was answered", "blocked", (push) => push.onStatus("w1:p1", "working")],
    ["a question whose answer a snapshot tells", "blocked", (push) => push.resync([pane("w1:p1", "working", "claude")], new Set())],
    ["a question whose answer only the roster tells", "blocked", (push) => push.seed([pane("w1:p1", "working", "claude")], "local", undefined, undefined, { reconcileDeferrals: true })],
    ["a question of a pane that closed", "blocked", (push) => push.closed("w1:p1")],
    ["a question of a session that was replaced", "blocked", (push) => push.resetLocal()],
    // as the status hub does for a pane that picks another conversation: a question already told stays, for its card to be read again
    ["a question of a conversation the pane left for one at work", "blocked", (push) => push.newConversation(pane("w1:p1", push.toldQuestion("w1:p1") ? "blocked" : "working", "next"))],
    ["a finish the next prompt followed", "done", (push) => push.onStatus("w1:p1", "working")],
    ["an alert of a device that was revoked", "blocked", (push) => push.revokeDevice("phone")],
    ["an alert of a device that turned alerts off", "blocked", (push) => push.unsubscribe(fake.subscription.endpoint)],
    ["an alert of a device that wants no such alert any more", "blocked", (push) => push.subscribe(fake.subscription, { input: false, done: "off" })],
    ["an alert of a device another one registered since", "blocked", (push) => push.subscribe(fake.subscription, undefined, "thief")],
  ])("does not repeat %s", async (_what, status, then) => {
    expect(await failedThen(then, status)).toEqual([]);
    expect(fake.tries).toBe(1);
  });

  it("takes a question for told once one device got it, and tells the next conversation's own once", async () => {
    const other = await startFakePushService();
    try {
      const { push, clock } = timed();
      push.subscribe(fake.subscription, undefined, null);
      push.seed([pane("w1:p1", "working", "claude")]);
      fake.answerWith(503);
      await push.onStatus("w1:p1", "blocked");
      await clock.to(0);
      expect(push.toldQuestion("w1:p1")).toBe(false);
      push.newConversation(pane("w1:p1", "blocked", "next"));
      push.subscribe(other.subscription, undefined, null);
      await push.onStatus("w1:p1", "working");
      await push.onStatus("w1:p1", "blocked");
      await clock.to(1);
      expect(push.toldQuestion("w1:p1")).toBe(true);
      fake.answerWith(201);
      await clock.to(10_000);
      expect([fake.received.length, other.received.length]).toEqual([1, 1]);
    } finally { await other.stop(); }
  });

  it("does not repeat an alert of a device that lost its access", async () => {
    let allowed = true;
    expect(await failedThen(() => { allowed = false; }, "blocked", { canDeliver: () => allowed })).toEqual([]);
  });

  it("does not repeat a question muted since", async () => {
    let muted = false;
    expect(await failedThen((push) => { muted = true; push.mutesChanged(); }, "blocked", { muted: () => muted })).toEqual([]);
  });

  it("does not repeat an answered question over the next one", async () => {
    expect(await failedThen(async (push, clock) => {
      await push.onStatus("w1:p1", "working");
      await push.onStatus("w1:p1", "blocked");
      await clock.to(1);
    })).toEqual([["w1:p1", "waiting for your input"]]);
    expect(fake.tries).toBe(2);
  });

  it.each([["short", 1_000, 0], ["long", 60_000, 1]] as const)("tries a %s turn's finish again as the device wants it by then: only long ones", async (_turn, worked, times) => {
    let at = 0;
    const { push, clock } = timed({ timing: { ...now, longTurn: 60_000, retries: [100, 1_000] }, now: () => at });
    push.subscribe(fake.subscription, { input: true, done: "always" });
    push.seed([pane("w1:p1", "idle", "claude")]);
    await push.onStatus("w1:p1", "working");
    at = worked;
    fake.answerWith(503);
    await push.onStatus("w1:p1", "done");
    await clock.to(0);
    expect(fake.tries).toBe(1);
    fake.answerWith(201);
    push.subscribe(fake.subscription, { input: true, done: "long" });
    await clock.to(10_000);
    expect(fake.received).toHaveLength(times);
  });

  it.each([["at rest", "done", [["w2:p1", "work finished"]]], ["back at work", "working", []]] as const)("repeats a finish under the pane's new ID after a move, unless its agent works again (%s)", async (_state, status, expected) => {
    expect(await failedThen((push) => push.moved("w1:p1", "w2:p1", status), "done")).toEqual(expected.map((row) => [...row]));
  });

  it("repeats a question under the pane's new ID after a move", async () => {
    expect(await failedThen((push) => push.moved("w1:p1", "w2:p1", "blocked"))).toEqual([["w2:p1", "waiting for your input"]]);
  });

  it("does not repeat a question while a window is in use, nor once it was answered there", async () => {
    let inUse = false;
    expect(await failedThen(async (push, clock) => {
      inUse = true;
      await clock.to(150);
      expect(clock.waiting()).toBe(1);
      expect(fake.tries).toBe(1);
      await push.onStatus("w1:p1", "working");
    }, "blocked", { inUse: () => inUse })).toEqual([]);
  });

  it("gives a question up after the last further try", async () => {
    await failedThen(() => fake.answerWith(503));
    expect(fake.tries).toBe(3);
  });

  it("tells again of a terminal that ended, of terminals that all stopped and of a new device", async () => {
    const { push, clock } = timed();
    push.subscribe(fake.subscription, undefined, null);
    push.seed([pane("w1:p1", "working", "claude"), pane("w1:p2", "working", "codex")]);
    fake.answerWith(503);
    await push.onEnded("w1:p1");
    await push.onEnded("w1:p2");
    await push.onTerminalsLost();
    await push.devicePaired(PAIRED);
    expect(fake.tries).toBe(4);
    push.resetLocal();
    // another program already runs in the second pane: its end is old news, and would replace what comes next under its tag
    await push.onStatus("w1:p2", "working");
    fake.answerWith(201);
    await clock.to(10_000);
    expect(new Set(told())).toEqual(new Set([["w1:p1", "terminal ended"], [null, "all terminals stopped, likely out of memory"], [null, "New device paired: phone"]]));
    expect(fake.received).toHaveLength(3);
  });
});

describe("a terminal that ended", () => {
  it("is not told again once another program ran and ended under its ID", async () => {
    const { push, clock } = timed();
    push.subscribe(fake.subscription, undefined, null);
    push.seed([pane("w1:p1", "working", "first")]);
    fake.answerWith(503);
    await push.onEnded("w1:p1");
    await clock.to(50);
    fake.answerWith(201);
    push.closed("w1:p1");
    push.seed([pane("w1:p1", "working", "second")]);
    await push.onStatus("w1:p1", "idle");
    await push.onEnded("w1:p1");
    await clock.to(10_000);
    expect(fake.received.map(({ payload }) => [payload.title, payload.body])).toEqual([["second", "terminal ended"]]);
  });
});

describe("one phone, registered more than once", () => {
  async function ask(push: Push, paneId = "w1:p1") {
    push.seed([pane(paneId, "working", "claude")]);
    await push.onStatus(paneId, "blocked");
    await push.settled();
  }

  it("rings a phone once whose app registered again (opened another PC between, or came another way)", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), undefined, null);
    push.subscribe(phoneEndpoint("b"), undefined, null);
    await ask(push);
    expect(bodies()).toEqual(["waiting for your input"]);
  });

  it("is quiet once alerts are turned off on it, which names the newest endpoint only", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), undefined, null);
    push.subscribe(phoneEndpoint("b"), undefined, null);
    push.unsubscribe(phoneEndpoint("b").endpoint);
    await ask(push);
    expect(bodies()).toEqual([]);
  });

  it("ends every endpoint an older version collected, whichever one alerts are turned off by", async () => {
    writeFileSync(join(stateDir, "push-subscriptions.json"), JSON.stringify(["a", "b", "c"].map((id) => ({ ...phoneEndpoint(id), device_id: null }))), { mode: 0o600 });
    const push = service();
    push.unsubscribe(phoneEndpoint("b").endpoint);
    await ask(push);
    expect(bodies()).toEqual([]);
    expect(JSON.parse(readFileSync(join(stateDir, "push-subscriptions.json"), "utf8"))).toEqual([]);
  });

  it("leaves the address it came by before in order: healthy, testable, and able to turn alerts off", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), undefined, null);
    push.subscribe(phoneEndpoint("b"), undefined, null);
    expect(push.status(phoneEndpoint("a"), null)).toMatchObject({ registered: true, last_failure: null });
    expect(await push.sendTest(phoneEndpoint("a").endpoint)).toEqual({ ok: true });
    await ask(push);
    expect(bodies()).toEqual(["Alerts are on for this device", "waiting for your input"]);
    push.unsubscribe(phoneEndpoint("a").endpoint);
    await ask(push, "w1:p2");
    expect(fake.received).toHaveLength(2);
  });

  it("rings on by an address that is still allowed when the newest one's sign-in is removed or loses its access", async () => {
    const lost = new Set<string>();
    const push = service({ canDeliver: (device) => !lost.has(device ?? "") });
    push.subscribe(phoneEndpoint("a"), { input: true, done: "always" }, null);
    push.subscribe(phoneEndpoint("b"), undefined, "paired");
    // chosen at the newest address, and true for the phone
    push.subscribe(phoneEndpoint("b"), { input: true, done: "off" }, "paired");
    lost.add("paired");
    await ask(push);
    expect(bodies()).toEqual(["waiting for your input"]);
    push.revokeDevice("paired");
    await push.onStatus("w1:p1", "working");
    await push.onStatus("w1:p1", "done");
    await ask(push, "w1:p2");
    expect(told()).toEqual([["w1:p1", "waiting for your input"], ["w1:p2", "waiting for your input"]]);
  });

  it("repeats a push that failed to a phone that came by another address since, once", async () => {
    const { push, clock } = timed();
    push.subscribe(phoneEndpoint("a"), undefined, null);
    push.seed([pane("w1:p1", "working", "claude")]);
    fake.answerWith(503);
    await push.onStatus("w1:p1", "blocked");
    await clock.to(0);
    fake.answerWith(201);
    push.subscribe(phoneEndpoint("b"), undefined, null);
    await clock.to(10_000);
    expect(bodies()).toEqual(["waiting for your input"]);
  });

  it("keeps what the phone chose, whichever sign-in it comes back by", async () => {
    const chosen: AlertPrefs = { input: false, done: "always" };
    const push = service();
    push.subscribe(phoneEndpoint("a"), chosen, "paired");
    push.subscribe(phoneEndpoint("b"), undefined, null);
    await ask(push);
    expect(bodies()).toEqual([]);
    await push.onStatus("w1:p1", "working");
    await push.onStatus("w1:p1", "done");
    await push.settled();
    expect(bodies()).toEqual(["work finished"]);
  });

  it("does not tell the phone of a device its own app paired by the other sign-in", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), undefined, "paired", ["a".repeat(32)]);
    push.subscribe(phoneEndpoint("b"), undefined, null, ["b".repeat(32)]);
    await push.devicePaired(PAIRED, ["a".repeat(32)]);
    expect(bodies()).toEqual([]);
  });

  it("rings every browser and every other phone of the PC", async () => {
    const second = await startFakePushService();
    try {
      const push = service();
      push.subscribe({ ...fake.subscription, endpoint: `${fake.subscription.endpoint}-one` }, undefined, null);
      push.subscribe({ ...fake.subscription, endpoint: `${fake.subscription.endpoint}-two` }, undefined, null);
      push.subscribe(phoneEndpoint("a"), undefined, null);
      push.subscribe(phoneEndpoint("b", second), undefined, null);
      await ask(push);
      expect([fake.received.length, second.received.length]).toEqual([3, 1]);
      push.unsubscribe(phoneEndpoint("a").endpoint);
      await ask(push, "w1:p2");
      expect([fake.received.length, second.received.length]).toEqual([5, 2]);
    } finally { await second.stop(); }
  });
});

describe("one phone, held by two sign-ins", () => {
  const WATCH = "watch";
  const all: AlertPrefs = { input: true, done: "always" };
  const none: AlertPrefs = { input: false, done: "off" };
  const kept = () => (JSON.parse(readFileSync(join(stateDir, "push-subscriptions.json"), "utf8")) as { endpoint: string; device_id: string | null; alerts?: AlertPrefs }[])
    .map(({ endpoint, device_id, alerts }) => [endpoint.at(-1), device_id, alerts?.done]);
  const both = (options: Parameters<typeof service>[0] = {}) => service({ canAnswer: (device) => device !== WATCH, ...options });
  async function turn(push: Push, end: AgentStatus) {
    push.seed([pane("w1:p1", "working", "claude")]);
    await push.onStatus("w1:p1", end);
    await push.settled();
  }

  it.each([["a pairing", "drive"], ["the PC's own sign-in", null]])("keeps what %s holds when a watch-only pairing of the phone chooses, and turns alerts off", async (_name, holder) => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), all, holder);
    await push.sendTest(phoneEndpoint("a").endpoint);
    const before = push.status(phoneEndpoint("a"), holder);
    expect(before?.last_success_at).toBeString();
    push.subscribe(phoneEndpoint("b"), none, WATCH);
    expect(kept()).toEqual([["a", holder, "always"], ["b", WATCH, "off"]]);
    expect(push.status(phoneEndpoint("a"), holder)).toEqual(before);
    await turn(push, "blocked");
    expect(bodies()).toEqual(["Alerts are on for this device", "waiting for your input"]);
    push.unsubscribe(phoneEndpoint("b").endpoint);
    expect(kept()).toEqual([["a", holder, "always"]]);
  });

  it("keeps two driving pairings apart too, whichever chose last", () => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), all, "one");
    push.subscribe(phoneEndpoint("b"), none, "two");
    push.subscribe(phoneEndpoint("a"), { ...all, done: "long" }, "one");
    expect(kept()).toEqual([["b", "two", "off"], ["a", "one", "long"]]);
    push.unsubscribe(phoneEndpoint("a").endpoint);
    expect(kept()).toEqual([["b", "two", "off"]]);
  });

  it.each([["drive", null], [null, "drive"], [null, WATCH]])("is one phone to %p, which turns off what %p registered", (by, holder) => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), all, holder);
    push.subscribe(phoneEndpoint("b"), { ...all, done: "long" }, by);
    expect(kept()).toEqual([["a", holder, "long"], ["b", by, "long"]]);
    push.unsubscribe(phoneEndpoint("b").endpoint);
    expect(kept()).toEqual([]);
  });

  it("keeps both phone addresses and their new alert choices across restart and revocation of the former pairing", () => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), all, "former");
    push.subscribe(phoneEndpoint("b"), all, "former");
    push.subscribe(phoneEndpoint("a"), none, "again");
    const restarted = both();
    restarted.revokeDevice("former");
    expect(kept()).toEqual([["b", "again", "off"], ["a", "again", "off"]]);
  });

  it("takes over what the pairing before it left when the phone paired again at the same address", () => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), all, "former");
    push.subscribe(phoneEndpoint("b"), all, "former");
    push.subscribe(phoneEndpoint("c"), all, "other");
    push.subscribe(phoneEndpoint("b"), { ...all, done: "long" }, "again");
    expect(kept()).toEqual([["a", "again", "long"], ["c", "other", "always"], ["b", "again", "long"]]);
    push.unsubscribe(phoneEndpoint("b").endpoint);
    expect(kept()).toEqual([["c", "other", "always"]]);
  });

  it.each<[string, AlertPrefs, AlertPrefs, AgentStatus]>([
    ["both want it", all, all, "blocked"],
    ["the newest wants permissions only", all, { input: false, permission: true, done: "off" }, "blocked"],
    ["they wait differently for a finish", all, { input: true, done: "long" }, "done"],
    ["the newest wants no finish", { input: true, done: "long" }, none, "done"],
  ])("rings once, for whichever of them wants the alert (%s)", async (_name, first, second, end) => {
    const push = both({ timing: { short: 0, long: 20, longTurn: 0 } });
    push.subscribe(phoneEndpoint("a"), first, "drive");
    push.subscribe(phoneEndpoint("b"), second, WATCH);
    await turn(push, end);
    expect(bodies()).toEqual([end === "done" ? "work finished" : "waiting for your input"]);
  });

  it("still tells the other one of a question whose newest address was turned off while it waited", async () => {
    const { push, clock } = timed({ canAnswer: (device) => device !== WATCH, timing: { ...now, short: 100 } });
    push.subscribe(phoneEndpoint("a"), all, "drive");
    push.subscribe(phoneEndpoint("b"), all, WATCH);
    push.seed([pane("w1:p1", "working", "claude")]);
    void push.onStatus("w1:p1", "blocked");
    push.unsubscribe(phoneEndpoint("b").endpoint);
    await clock.to(1_000);
    expect(bodies()).toEqual(["waiting for your input"]);
  });

  it.each([
    ["an error", (push: Push) => push.onFailed("w1:p1"), "stopped on an error"],
    ["a terminal's end", (push: Push) => push.onEnded("w1:p1"), "terminal ended"],
    ["the loss of all terminals", (push: Push) => push.onTerminalsLost(), "all terminals stopped, likely out of memory"],
  ])("still tells the other one of %s when the newest was turned off while it was held", async (_name, happens, body) => {
    let inUse = true;
    const { push, clock } = timed({ canAnswer: (device) => device !== WATCH, inUse: () => inUse });
    for (const [id, device] of [["a", "drive"], ["b", WATCH]] as const) push.subscribe(phoneEndpoint(id), { ...all, error: true }, device);
    push.seed([{ ...pane("w1:p1", "idle", "claude"), agent: "claude" }]);
    void happens(push);
    await clock.to(1_000);
    push.unsubscribe(phoneEndpoint("b").endpoint);
    inUse = false;
    await clock.to(30_000);
    expect(bodies()).toEqual([body]);
  });

  it.each([["a", "the older"], ["b", "the newest"]])("does not tell the phone of a device it paired itself, by the address %p, %s", async (by) => {
    const push = both();
    const browser = { ...fake.subscription, endpoint: `${fake.subscription.endpoint}-desk` };
    push.subscribe(browser, undefined, null, ["d".repeat(32)]);
    push.subscribe(phoneEndpoint("a"), all, "drive", ["a".repeat(32)]);
    push.subscribe(phoneEndpoint("b"), all, WATCH, ["b".repeat(32)]);
    await push.devicePaired(PAIRED, [by.repeat(32)]);
    // the desk's browser alone
    expect(bodies()).toEqual(["New device paired: phone"]);
    await push.devicePaired(PAIRED, ["c".repeat(32)]);
    expect(fake.received).toHaveLength(3);
  });

  it.each([
    ["an error", (push: Push) => push.onFailed("w1:p1"), "stopped on an error"],
    ["a terminal's end", (push: Push) => push.onEnded("w1:p1"), "terminal ended"],
  ])("tells %s that only the older one wants", async (_name, happens, body) => {
    const push = both();
    push.subscribe(phoneEndpoint("a"), { ...all, error: true }, "drive");
    push.subscribe(phoneEndpoint("b"), { ...none, error: false }, WATCH);
    push.seed([{ ...pane("w1:p1", "idle", "claude"), agent: "claude" }]);
    await happens(push);
    await push.settled();
    expect(bodies()).toEqual([body]);
  });
});

describe("two PCs, one phone app", () => {
  it("names the alerts of two PCs apart, so one does not take the other's question off the phone", async () => {
    for (const [index, status] of (["blocked", "done"] as const).entries()) {
      const push = service({ stateDir: mkdtempSync(join(stateDir, "pc-")), serverId: () => `${index}`.repeat(32) });
      push.subscribe(phoneEndpoint(`${index}`));
      push.seed([pane("w1:p1", "working", "claude")]);
      await push.onStatus("w1:p1", status);
      await push.settled();
    }
    expect(bodies()).toEqual(["waiting for your input", "work finished"]);
    expect(new Set(fake.received.map(({ payload }) => payload.tag)).size).toBe(2);
  });

  it("keeps one tag for a pane, across a restart, a relay ID that came later and an alert too large to name its PC", async () => {
    let serverId: string | undefined;
    for (const workspace of ["w1", "w1", "w".repeat(2_680)]) {
      const push = service({ serverId: () => serverId });
      push.subscribe(phoneEndpoint("a"));
      push.seed([{ ...pane("w1:p1", "working", "claude"), workspace_id: workspace }]);
      await push.onStatus("w1:p1", "blocked");
      await push.settled();
      serverId = "0".repeat(32);
    }
    expect(fake.received.map(({ payload }) => payload.endpoint !== undefined)).toEqual([true, true, false]);
    expect(new Set(fake.received.map(({ payload }) => payload.tag)).size).toBe(1);
  });

  it("names a PC's own alert for the PC too, and leaves a browser's tags as they are", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), undefined, null);
    await push.onTerminalsLost();
    push.unsubscribe(phoneEndpoint("a").endpoint);
    push.subscribe(fake.subscription, undefined, null);
    await push.onTerminalsLost();
    const [phone, browser] = fake.received.map(({ payload }) => payload.tag);
    expect(browser).toBe("herdr-pc-terminals-lost");
    expect(phone).toEndWith(`-${browser}`);
  });
});

describe("a very long name", () => {
  it("fits the largest push a service takes, whatever a terminal calls itself", async () => {
    const sizes: number[] = [];
    const measuring = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(request) { sizes.push((await request.arrayBuffer()).byteLength); return new Response(null, { status: 201 }); } });
    const push = service();
    push.subscribe({ ...fake.subscription, endpoint: `http://127.0.0.1:${measuring.port}/push/a` });
    push.seed([pane("w1:p1", "working", "x".repeat(6_000))]);
    await push.onStatus("w1:p1", "blocked");
    await push.settled();
    await measuring.stop(true);
    expect(sizes).toHaveLength(1);
    expect(sizes[0]).toBeLessThanOrEqual(4_096);
  });

  it("is cut between characters, on every alert, and leaves the phone its PC", async () => {
    const push = service();
    push.subscribe(phoneEndpoint("a"), { input: true, done: "always", error: true });
    push.seed([pane("w1:p1", "working", "🙂".repeat(3_000))]);
    for (const status of ["blocked", "working", "done"] as const) { await push.onStatus("w1:p1", status); await push.settled(); }
    await push.onFailed("w1:p1");
    await push.settled();
    await push.onEnded("w1:p1");
    expect(bodies()).toEqual(["waiting for your input", "work finished", "stopped on an error", "terminal ended"]);
    for (const { payload } of fake.received) {
      expect(payload.title).toMatch(/^(?:🙂)+…$/u);
      expect(payload.endpoint).toBe(phoneEndpoint("a").endpoint);
    }
  });
});
