import { expect, it, spyOn } from "bun:test";
import { fstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Ask } from "../../../packages/protocol/ask.ts";
import { withTempDir } from "../../../packages/protocol/fs-test-helpers.ts";
import { privateStateFs } from "../platform/private-state.ts";
import { askJournal } from "./ask-journal.ts";
import { ASK_KEEP_MS, ASK_OPEN_MS, AskBook, type AskPorts } from "./asks.ts";
import type { SendResult } from "./delegations.ts";

const input = { from: "A", key: "k1", question: "Merge the worker list?", choices: [{ label: "Merge it" }, { label: "Not yet" }] };
const at = (conversation: string, paneId = "A") => ({ paneId, binding: `${conversation} in ${paneId}`, conversation });
const source = { ...at("talk-1"), terminal: "term-A", lifetime: "r1", agent: "claude" as const };
const person = { device: "phone-id", label: "Phone", grant: { deviceId: "phone-id" } };

/** Every port here answers in a microtask. */
async function until(holds: () => boolean): Promise<void> {
  for (let turn = 0; turn < 10_000; turn++) { if (holds()) return; await Promise.resolve(); }
  throw new Error("The book did not come to it");
}

function book(dir?: string) {
  const state = { now: 1_000, asks: [] as readonly Ask[], lifetime: "r1" as string | undefined, panes: [["term-A", "A"]] as [string, string][], gone: true, looks: 0, full: false, down: false };
  const orders: Parameters<AskPorts["send"]>[0][] = [];
  const ends: PromiseWithResolvers<SendResult>[] = [];
  const journal = askJournal(dir);
  const asks = new AskBook({
    ...journal,
    store: rows => { if (state.full) throw new Error("No space left on device"); journal.store(rows); },
    send(order) {
      orders.push(order);
      const end = Promise.withResolvers<SendResult>();
      ends.push(end);
      return { abort() {}, done: end.promise, scope: "scope" };
    },
    publish: all => { state.asks = all; },
    now: () => state.now,
    roster: async () => { state.looks++; if (state.down) throw new Error("The runtime did not answer"); return { lifetime: state.lifetime, panes: new Map(state.panes) }; },
    gone: async () => state.gone,
  });
  const end = async (result: SendResult) => { ends.at(-1)!.resolve(result); await until(() => !state.asks.some((ask) => ask.state === "sending")); };
  return { asks, state, orders, end };
}
const refusal = (run: () => unknown) => { try { run(); } catch (error) { return (error as { code: string }).code; } return null; };

it("sends the first answer once to the conversation that asked, with the device's own grant", async () => {
  const { asks, state, orders, end } = book();
  const ask = asks.create("o", input, source);
  expect(asks.create("o", input, source)).toEqual(ask);
  expect(refusal(() => asks.create("o", { ...input, question: "Another?" }, source))).toBe("ask_key_reused");
  expect(asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person)).toMatchObject({ state: "sending", choice: 0, answeredBy: "Phone" });
  // the same press again, its reply lost, and a second device's later press
  expect(asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person).state).toBe("sending");
  expect(refusal(() => asks.answer({ id: ask.id, rev: 1, choice: 1 }, at("talk-1"), person))).toBe("ask_changed");
  await end({ sent: true });
  expect(state.asks).toMatchObject([{ state: "delivered", choice: 0 }]);
  expect(orders).toMatchObject([{ paneId: "A", binding: "talk-1 in A", grant: person.grant }]);
  expect(orders[0]!.text).toStartWith("Merge it\n\n(Ovis: the person chose");
});

it("types nothing into another conversation until a person sends it there", async () => {
  const { asks, orders, end } = book();
  for (const [now, reason] of [[at("talk-2"), "conversation_changed"], [null, "conversation_unverified"]] as const) {
    const ask = asks.create("o", { ...input, key: reason }, source);
    expect(asks.answer({ id: ask.id, rev: 1, choice: 1 }, now, person)).toMatchObject({ state: "undelivered", reason, choice: 1 });
    expect(refusal(() => asks.resend(ask.id, 1, at("talk-2"), person))).toBe("ask_changed");
    expect(refusal(() => asks.resend(ask.id, 2, null, person))).toBe("ask_target_required");
    asks.withdraw(ask.id);
  }
  expect(orders).toEqual([]);
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 1 }, at("talk-2"), person);
  asks.resend(ask.id, 2, at("talk-2"), person);
  expect(orders).toMatchObject([{ binding: "talk-2 in A" }]);
  await end({ sent: true });
  expect(asks.get(ask.id).state).toBe("delivered");
});

it("offers a refused send again, and never repeats one that may have arrived", async () => {
  const { asks, orders, end } = book();
  const to = at("talk-1");
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, to, person);
  await end({ refused: { code: "agent_waiting", message: "" } });
  expect(asks.get(ask.id)).toMatchObject({ state: "undelivered", reason: "agent_waiting", rev: 3 });
  asks.resend(ask.id, 3, to, person);
  await end({ unknown: true });
  expect(asks.get(ask.id)).toMatchObject({ state: "unknown", rev: 5 });
  expect(refusal(() => asks.resend(ask.id, 5, to, person))).toBe("ask_changed");
  // each send is one of its own: the refused one's key would be answered with that refusal
  expect(new Set(orders.map(order => order.id)).size).toBe(2);
});

it("lets the asking pane or a person close it, holds two at a time, and expires", () => {
  const { asks, state } = book();
  const first = asks.create("o", input, source);
  asks.create("o", { ...input, key: "k2" }, source);
  expect(refusal(() => asks.create("o", { ...input, key: "k3" }, source))).toBe("ask_limit");
  expect(refusal(() => asks.withdraw(first.id, "term-B"))).toBe("ask_access");
  expect(asks.withdraw(first.id, "term-A")).toMatchObject({ state: "withdrawn", reason: "agent" });
  asks.create("o", { ...input, key: "k3" }, source);
  state.now += ASK_OPEN_MS;
  expect(asks.list().map(ask => ask.state)).toEqual(["expired", "expired"]);
  state.now += ASK_KEEP_MS + 10;
  expect(asks.list()).toEqual([]);
});

it("tells the page that a question expired, or is kept no longer, which nothing else would", async () => {
  const { asks, state } = book();
  asks.create("o", input, source);
  state.now += ASK_OPEN_MS;
  asks.observe({ type: "session-changed" });
  await until(() => state.asks[0]?.state === "expired");
  state.now += ASK_KEEP_MS + 10;
  asks.observe({ type: "session-changed" });
  await until(() => state.asks.length === 0);
});

it("ends a question whose terminal closed while its answer was on its way", async () => {
  const { asks, state, end } = book();
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person);
  state.panes = [];
  asks.observe({ type: "pane-exited", pane_id: "A" });
  await asks.settle();
  expect(asks.get(ask.id).state).toBe("sending");
  // nothing was typed, and no later change of the layout tells of this terminal again
  await end({ refused: { code: "pane_not_found", message: "" } });
  await asks.settle();
  expect(state.asks).toMatchObject([{ state: "withdrawn", reason: "terminal_ended" }]);
});

it("looks at an end that came while an earlier look was failing", async () => {
  const { asks, state } = book();
  asks.create("o", input, source);
  state.down = true;
  const settled = asks.settle();
  state.down = false;
  state.panes = [];
  asks.observe({ type: "pane-exited", pane_id: "A" });
  await settled;
  expect(state.asks).toMatchObject([{ state: "withdrawn", reason: "terminal_ended" }]);
});

it("looks for the terminal again when a press does not find it", async () => {
  const { asks, state } = book();
  const ask = asks.create("o", input, source);
  // the one look at the end of the terminal failed, as while the runtime reconnects
  state.panes = [];
  state.lifetime = undefined;
  asks.observe({ type: "pane-exited", pane_id: "A" });
  await asks.settle();
  state.lifetime = "r1";
  expect(refusal(() => asks.answer({ id: ask.id, rev: 1, choice: 0 }, undefined, person))).toBe("ask_unavailable");
  await until(() => state.asks[0]?.state === "withdrawn");
  expect(state.asks).toMatchObject([{ reason: "terminal_ended" }]);
});

it("sends to another conversation only when it is the one the person saw", () => {
  const { asks, orders } = book();
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-2"), person);
  // the page still shows the conversation before /clear
  expect(asks.resend(ask.id, 2, at("talk-2"), person, "talk-1")).toMatchObject({ state: "undelivered", reason: "conversation_changed", rev: 3 });
  // a page that cannot name what it shows stands for the one the card was told of, talk-2
  expect(asks.resend(ask.id, 3, at("talk-3"), person)).toMatchObject({ state: "undelivered", reason: "conversation_changed", rev: 4 });
  expect(orders).toEqual([]);
  expect(asks.resend(ask.id, 4, at("talk-3"), person).state).toBe("sending");
  expect(orders).toMatchObject([{ binding: "talk-3 in A" }]);
});

it("sends again only to the conversation that asked, until the card says that it changed", async () => {
  const { asks, orders, end } = book();
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person);
  await end({ refused: { code: "agent_waiting", message: "" } });
  // "Send again" was pressed for the conversation that asked: another one is there by now
  expect(asks.resend(ask.id, 3, at("talk-2"), person)).toMatchObject({ state: "undelivered", reason: "conversation_changed", rev: 4 });
  expect(orders).toHaveLength(1);
  expect(asks.resend(ask.id, 4, at("talk-2"), person).state).toBe("sending");
  expect(orders[1]!.binding).toBe("talk-2 in A");
});

it("counts the two open questions of a conversation, not of its terminal", () => {
  const { asks } = book();
  const old = ["k1", "k2"].map(key => asks.create("o", { ...input, key }, source));
  // the same terminal after /clear: its own two, and its own keys
  const next = { ...source, ...at("talk-2") };
  const first = asks.create("o", input, next);
  expect(old.map(ask => ask.id)).not.toContain(first.id);
  asks.create("o", { ...input, key: "k2" }, next);
  for (const from of [source, next]) expect(refusal(() => asks.create("o", { ...input, key: "k3" }, from))).toBe("ask_limit");
  expect(asks.list().map(ask => ask.state)).toEqual(["open", "open", "open", "open"]);
  // the same conversation in a tab that moved is still the same one
  expect(refusal(() => asks.create("o", { ...input, key: "k3" }, { ...source, ...at("talk-1", "B") }))).toBe("ask_limit");
});

it("answers the conversation that asked in a tab that moved", () => {
  const { asks, orders } = book();
  const ask = asks.create("o", input, source);
  expect(asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1", "B"), person).state).toBe("sending");
  expect(orders).toMatchObject([{ paneId: "B", binding: "talk-1 in B" }]);
});

it("leaves a question open while a roster misses its terminal, and closes it once the runtime confirms the end", async () => {
  const { asks, state, orders } = book();
  const ask = asks.create("o", input, source);
  state.panes = [];
  // reading, and a press, close nothing
  expect(asks.list()).toMatchObject([{ state: "open" }]);
  expect(asks.paneOf(ask.id, { lifetime: "r1", panes: new Map() })).toBeUndefined();
  expect(refusal(() => asks.answer({ id: ask.id, rev: 1, choice: 0 }, undefined, person))).toBe("ask_unavailable");
  expect(asks.get(ask.id)).toMatchObject({ state: "open", rev: 1 });
  // the runtime still has the pane; it could not be asked; the runtime itself is not known
  state.gone = false;
  await asks.settle();
  state.gone = true;
  state.lifetime = undefined;
  await asks.settle();
  expect(asks.get(ask.id)).toMatchObject({ state: "open", rev: 1 });
  expect(orders).toEqual([]);
  state.lifetime = "r1";
  await asks.settle();
  expect(state.asks).toMatchObject([{ state: "withdrawn", reason: "terminal_ended" }]);
});

it("keeps a question when the terminal is back in the second roster", async () => {
  const { asks, state } = book();
  const ask = asks.create("o", input, source);
  state.panes = [];
  const settled = asks.settle();
  // the first roster was read by now, without it
  state.panes = [["term-A", "A"]];
  await settled;
  expect(state.looks).toBe(2);
  expect(asks.get(ask.id).state).toBe("open");
});

it("follows its terminal, and ends with its runtime", async () => {
  const { asks, state, end } = book();
  const ask = asks.create("o", input, source);
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person);
  // moved while its answer is on its way: the end of that send still counts
  asks.observe({ type: "pane-moved", from: "A", to: "B" });
  await end({ sent: true });
  expect(asks.get(ask.id)).toMatchObject({ from: "B", state: "delivered" });
  // moved unseen, as while no host ran
  const second = asks.create("o", { ...input, key: "k2" }, source);
  state.panes = [["term-A", "C"]];
  await asks.settle();
  expect(asks.get(second.id)).toMatchObject({ from: "C", state: "open" });
  // a new runtime can give the same IDs to other terminals
  expect(asks.paneOf(second.id, { lifetime: "r2", panes: new Map([["term-A", "C"]]) })).toBeUndefined();
  state.lifetime = "r2";
  await asks.settle();
  expect(asks.get(second.id)).toMatchObject({ state: "withdrawn", reason: "terminal_ended" });
  const third = asks.create("o", { ...input, key: "k3" }, { ...source, lifetime: "r2" });
  asks.runtimeReplaced();
  expect(asks.get(third.id).state).toBe("withdrawn");
});

it("looks at the runtime only while a question waits", async () => {
  const { asks, state } = book();
  asks.observe({ type: "session-changed" });
  await asks.settle();
  expect(state.looks).toBe(0);
});

it("records which device answered, and this PC as none", () => withTempDir("asks-", async dir => {
  const { asks } = book(dir);
  const [phone, here] = ["k1", "k2"].map(key => asks.create("o", { ...input, key }, source));
  asks.answer({ id: phone!.id, rev: 1, choice: 0 }, at("talk-1"), person);
  expect(asks.answer({ id: here!.id, rev: 1, choice: 0 }, at("talk-1"), { device: null, grant: {} }).answeredBy).toBeUndefined();
  const rows = JSON.parse(readFileSync(join(dir, "asks-v1.json"), "utf8")) as { answered: unknown }[];
  expect(rows.map(row => row.answered)).toEqual([{ device: "phone-id", label: "Phone" }, { device: null }]);
}));

it("keeps nothing of an answer it could not record", () => withTempDir("asks-", async dir => {
  const { asks, state, orders } = book(dir);
  const ask = asks.create("o", input, source);
  state.full = true;
  for (const to of [at("talk-1"), at("talk-2")]) expect(() => asks.answer({ id: ask.id, rev: 1, choice: 0 }, to, person)).toThrow("No space");
  expect(asks.get(ask.id)).toMatchObject({ state: "open", rev: 1 });
  expect(orders).toEqual([]);
  state.full = false;
  asks.withdraw(ask.id);
  const [row] = JSON.parse(readFileSync(join(dir, "asks-v1.json"), "utf8")) as Record<string, unknown>[];
  expect([row!["answered"], row!["found"]]).toEqual([undefined, undefined]);
}));

it("keeps an open card across a host restart, and never sends an answer the last host was sending", () => withTempDir("asks-", async dir => {
  const before = book(dir);
  const [open, going] = ["k1", "k2"].map(key => before.asks.create("o", { ...input, key }, source));
  before.asks.answer({ id: going!.id, rev: 1, choice: 0 }, at("talk-1"), person);
  expect(readFileSync(join(dir, "asks-v1.json"), "utf8")).not.toContain("talk-1");
  const after = book(dir);
  expect(after.asks.list().map(({ id, state }) => [id, state])).toEqual([[open!.id, "open"], [going!.id, "unknown"]]);
  expect(after.asks.answer({ id: open!.id, rev: 1, choice: 1 }, at("talk-1"), person).state).toBe("sending");
  expect(after.orders).toHaveLength(1);
}));

it("writes down what time or a restart ended, so that no later host tells it anew", () => withTempDir("asks-", async dir => {
  const first = book(dir);
  const [, going] = ["k1", "k2"].map(key => first.asks.create("o", { ...input, key }, source));
  first.asks.answer({ id: going!.id, rev: 1, choice: 0 }, at("talk-1"), person);
  /** a host that starts at this time, and what it lists */
  const started = (now: number) => { const { asks, state } = book(dir); state.now = now; return asks.list().map(({ state: is, updatedAt }) => [is, updatedAt]); };
  expect(started(5_000)).toEqual([["open", 1_000], ["unknown", 5_000]]);
  expect(started(6_000)).toEqual([["open", 1_000], ["unknown", 5_000]]);
  const week = 1_000 + ASK_OPEN_MS;
  expect(started(week)).toEqual([["expired", week]]);
  expect(started(week + 10)).toEqual([["expired", week]]);
  expect(started(week + ASK_KEEP_MS + 10)).toEqual([]);
  expect(JSON.parse(readFileSync(join(dir, "asks-v1.json"), "utf8"))).toEqual([]);
}));

it("lists the questions also while the disk takes no change", () => {
  const { asks, state } = book();
  asks.create("o", input, source);
  state.full = true;
  state.now += ASK_OPEN_MS;
  expect(asks.list().map(ask => ask.state)).toEqual(["expired"]);
});

// Windows keeps no folder this way, and the writer says so there each time
it.skipIf(process.platform === "win32")("types no answer whose record a power cut could undo", () => withTempDir("asks-", async dir => {
  const { asks, orders } = book(dir);
  const ask = asks.create("o", input, source);
  const flush = privateStateFs.fsyncSync;
  const folder = spyOn(privateStateFs, "fsyncSync").mockImplementation(fd => { if (fstatSync(fd).isDirectory()) throw new Error("Invalid argument"); flush(fd); });
  try {
    expect(() => asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person)).toThrow();
    expect(orders).toEqual([]);
    expect(asks.get(ask.id)).toMatchObject({ state: "open", rev: 1 });
  } finally { folder.mockRestore(); }
  asks.answer({ id: ask.id, rev: 1, choice: 0 }, at("talk-1"), person);
  expect(orders).toHaveLength(1);
}));
