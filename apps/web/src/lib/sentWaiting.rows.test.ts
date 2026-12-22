import { afterEach, beforeEach, expect, it, mock, setSystemTime, spyOn } from "bun:test";
import { paneStorageId } from "../../../../packages/protocol/machines.ts";
import type { ConversationTurn, PendingMessage } from "../../../../packages/protocol/protocol.ts";
import { paneLifetimes } from "./paneLifetime.ts";
import { pendingMessages, PendingMessageStore } from "./pendingMessages.ts";
import { clearMachineWaitingSends, forgetWaitingSends, rememberWaitingSend, settleWaitingSends, shownRow, stampedBaseline, waitingKey } from "./sentWaiting.ts";

/** Each test has a pane of its own. */
let panes = 0, key = "", owner = "";
const PC = Date.parse("2026-12-22T10:00:00Z");
const LONG = "please deploy the fix to the staging machine";
const at = (ms: number): string => new Date(PC + ms).toISOString();
const turn = (text: string, ms: number): ConversationTurn => ({ role: "user", ts: at(ms), parts: [{ kind: "text", text }] });
const row = (id: string, text: string, extra: Partial<PendingMessage> = {}): PendingMessage => ({ id, request_id: 1, text, state: "queued", created_at: at(-100), ...extra });
/** `row` as the PC says it is typing it, from `ms` on. */
const sending = (id: string, text: string, ms = 0): PendingMessage => row(id, text, { state: "sending", sending_at: at(ms) });
const lose = (...rows: PendingMessage[]): void => { pendingMessages.publish(owner, rows, [], "first"); pendingMessages.suspend(owner, "first"); };
const left = (): string[] => pendingMessages.read(owner).map(({ id, state }) => `${id}:${state}`);
const shown = (...turns: ConversationTurn[]): string | undefined => shownRow(key, pendingMessages.read(owner), turns);

let data = new Map<string, string>();
beforeEach(() => {
  const pane = `rows-${++panes}`;
  key = waitingKey("local", pane); owner = paneStorageId("local", pane);
  data = new Map();
  const storage = paneLifetimes.paneStorage;
  spyOn(storage, "getItem").mockImplementation((name) => data.get(name) ?? null);
  spyOn(storage, "setItem").mockImplementation((name, value) => { data.set(name, value); });
  spyOn(storage, "removeItem").mockImplementation((name) => { data.delete(name); });
});
/** Another page load: only what was saved is known. */
const reload = (): void => { pendingMessages.forget("local"); forgetWaitingSends(key); };
afterEach(() => { reload(); mock.restore(); setSystemTime(); });

it.each([false, true])("finds a row not confirmed once the chat shows its turn (reloaded in between: %s)", (reloaded) => {
  lose(sending("a", LONG));
  if (reloaded) reload();
  expect(shown()).toBeUndefined();
  expect(shown(turn(LONG, 0))).toBe("a");
  expect(shown(turn(`${LONG}  \r\n`, 400))).toBe("a");
});

it("takes no turn but the user's, of exactly these words, from when the PC began to type them", () => {
  lose(sending("a", LONG));
  expect(shown(turn(LONG, -1), turn(`${LONG} now`, 400), { ...turn(LONG, 400), ts: null }, { ...turn(LONG, 400), role: "assistant" })).toBeUndefined();
});

it.each([["yes", undefined], ["x".repeat(29), undefined], [`  ${"x".repeat(29)}  \n`, undefined], ["🙂".repeat(29), undefined], ["x".repeat(30), "a"]])("keeps the row of a message under 30 characters: %j", (text, found) => {
  lose(sending("a", text));
  expect(shown(turn(text, 400))).toBe(found);
});

it.each([
  ["the PC still holds", () => { pendingMessages.publish(owner, [row("b", LONG)], [], "second"); }],
  ["its sender held", () => { pendingMessages.publish(owner, [row("b", `${LONG}\n`, { state: "held" })], [], "second"); }],
  ["is not confirmed either", () => { lose(sending("b", LONG, 100)); }],
] as const)("keeps a row while another of the same words %s", (_, other) => {
  lose(sending("a", LONG));
  other();
  expect(shown(turn(LONG, 400))).toBeUndefined();
  pendingMessages.publish(owner, [], [{ id: "b", outcome: "sent" }], "second");
  pendingMessages.removeCopy(owner, "b");
  expect(shown(turn(LONG, 400))).toBe("a");
});

it("keeps a row while a send of the same words waits for its turn", () => {
  lose(sending("a", LONG));
  rememberWaitingSend(key, LONG, Date.now(), stampedBaseline(null, at(200)));
  expect(shown(turn(LONG, 400))).toBeUndefined();
});

it("leaves a row the PC holds as not confirmed to the PC", () => {
  pendingMessages.publish(owner, [row("a", LONG, { state: "uncertain", sending_at: at(0) })], [], "first");
  expect(shown(turn(LONG, 400))).toBeUndefined();
});

it.each([false, true])("keeps a message the PC refused and held, which it never typed, once its connection ends (reloaded: %s)", (reloaded) => {
  lose(row("a", LONG, { state: "held", error: { code: "agent_blocked", message: "the agent asks something" } }));
  if (reloaded) reload();
  expect(left()).toEqual(["a:uncertain"]);
  expect(shown(turn(LONG, 200))).toBeUndefined();
});

it.each(["its connection ends", "the receipt runs out"])("keeps a message the PC says it held after all, also once %s", (end) => {
  lose(sending("a", LONG));
  pendingMessages.publish(owner, [], [{ id: "a", outcome: "held", resumed: true, until: Date.now() + 60_000 }], "second");
  expect(left()).toEqual(["a:held"]);
  if (end === "the receipt runs out") setSystemTime(Date.now() + 61_000); else pendingMessages.suspend(owner, "second");
  expect(left()).toEqual(["a:uncertain"]);
  expect(shown(turn(LONG, 200))).toBeUndefined();
  reload();
  expect(left()).toEqual(["a:uncertain"]);
  expect(shown(turn(LONG, 200))).toBeUndefined();
});

it.each([["yes", undefined], [LONG, "lost"]])("after a lost connection forgot an earlier send that was confirmed, its late turn finds only a long row: %j", (text, found) => {
  rememberWaitingSend(key, text, Date.now(), stampedBaseline(null, at(0)));
  pendingMessages.publish(owner, [sending("lost", text, 100)], [], "first");
  clearMachineWaitingSends("local");
  pendingMessages.suspend(owner, "first");
  settleWaitingSends(key, [turn(text, 300)], Date.now(), true);
  // the same long words did arrive once after this one went
  expect(shown(turn(text, 300))).toBe(found);
});

it("keeps a message a PC took without a receipt: only this browser's clock dates it", () => {
  pendingMessages.keepUnconfirmed(owner, LONG);
  expect(shown(turn(LONG, Date.now() - PC + 60_000))).toBeUndefined();
});

/** One more tab of this browser: a memory of its own, the same storage. */
const tab = (): PendingMessageStore => new PendingMessageStore(() => paneLifetimes.paneStorage);
const heldAfterAll = (page: PendingMessageStore): void => { page.publish(owner, [], [{ id: "a", outcome: "held", resumed: true, until: Date.now() + 60_000 }], "B1"); };
/** Tab `a` showed the PC begin to type; its connection ended, and the PC told tab `b` that it held the message. */
const twoTabs = (): { a: PendingMessageStore; b: PendingMessageStore } => {
  const a = tab(), b = tab();
  a.publish(owner, [row("a", LONG)], [], "A1");
  b.read(owner);
  a.publish(owner, [sending("a", LONG)], [], "A1");
  b.refresh(owner);
  heldAfterAll(b);
  return { a, b };
};
/** Tab `a` hears only now that its connection ended, and tells the storage what it knew. */
const closes = (a: PendingMessageStore, b: PendingMessageStore): void => { a.suspend(owner, "A1"); b.refresh(owner); a.refresh(owner); };
const resend = (page: PendingMessageStore, uncertain: boolean): void => {
  expect(page.begin(owner, "a")).toBe(true);
  expect(page.unconfirm(owner, "a")).toBe(true);
  page.fail(owner, "a", { code: uncertain ? "disconnected" : "agent_blocked", message: "" }, uncertain, 0);
  page.end(owner, "a");
};
/** What `a`, `b` and a page loaded now each find for these turns. */
const found = (pages: { a: PendingMessageStore; b: PendingMessageStore }, ...turns: ConversationTurn[]): (string | undefined)[] => [pages.a, pages.b, tab()].map((page) => {
  expect(page.read(owner).map(({ id }) => id)).toEqual(["a"]);
  return shownRow(key, page.read(owner), turns);
});
const NOWHERE = [undefined, undefined, undefined], EVERYWHERE = ["a", "a", "a"];

it("finds a row in each tab that keeps it", () => {
  const a = tab(), b = tab();
  a.publish(owner, [row("a", LONG)], [], "A1");
  b.read(owner);
  a.publish(owner, [sending("a", LONG)], [], "A1");
  closes(a, b);
  expect(found({ a, b }, turn(LONG, 5_000))).toEqual(EVERYWHERE);
});

it.each([
  ["", () => {}],
  [", once that tab's connection ends too", (b) => { b.suspend(owner, "B1"); }],
  [", once the receipt runs out", () => { setSystemTime(Date.now() + 61_000); }],
  [", once it was sent again and may not have arrived", (b) => { resend(b, true); }],
  [", once it was sent again and refused", (b) => { resend(b, false); b.suspend(owner, "B1"); }],
] as [string, (b: PendingMessageStore) => void][])("keeps a message the PC told another tab it held%s", (_, then) => {
  const before = twoTabs();
  closes(before.a, before.b);
  then(before.b);
  before.a.refresh(owner);
  expect(found(before, turn(LONG, 5_000))).toEqual(NOWHERE);
  data.clear();
  const after = twoTabs();
  then(after.b);
  closes(after.a, after.b);
  expect(found(after, turn(LONG, 5_000))).toEqual(NOWHERE);
});

it("keeps it also when the tab that lost its connection reads the PC's last frame only then", () => {
  const a = tab(), b = tab();
  a.publish(owner, [row("a", LONG)], [], "A1");
  heldAfterAll(b);
  a.publish(owner, [sending("a", LONG)], [], "A1");
  b.refresh(owner);
  closes(a, b);
  expect(found({ a, b }, turn(LONG, 5_000))).toEqual(NOWHERE);
});

it("takes the old time from no frame of the PC that comes after it", () => {
  const { a } = twoTabs();
  a.publish(owner, [sending("a", LONG)], [], "A1");
  a.suspend(owner, "A1");
  expect(found({ a, b: a }, turn(LONG, 5_000))).toEqual(NOWHERE);
});

it("does not take the turn of a first try for one sent again", () => {
  lose(sending("a", LONG));
  resend(pendingMessages, true);
  expect(shown(turn(LONG, 5_000))).toBeUndefined();
  reload();
  expect(left()).toEqual(["a:uncertain"]);
  expect(shown(turn(LONG, 5_000))).toBeUndefined();
});

it("takes the old time from no tab that still runs an Ovis without this rule", () => {
  const { a, b } = twoTabs();
  b.suspend(owner, "B1");
  data.set(`ovis:pending:${owner}`, JSON.stringify({ version: 1, messages: [{ ...sending("a", LONG), state: "uncertain" }] }));
  b.refresh(owner);
  a.refresh(owner);
  expect(found({ a, b }, turn(LONG, 5_000))).toEqual(NOWHERE);
});

it.each(["a", "b"] as const)("goes by the time the PC names for a message sent again: from tab %s", (from) => {
  const tabs = twoTabs();
  closes(tabs.a, tabs.b);
  resend(tabs[from], true);
  tabs[from].publish(owner, [sending("a", LONG, 60_000)], [], "next");
  // the other tab reads what was saved only now
  closes(tabs.a, tabs.b);
  tabs[from].suspend(owner, "next");
  closes(tabs.a, tabs.b);
  expect(found(tabs, turn(LONG, 5_000))).toEqual(NOWHERE);
  expect(found(tabs, turn(LONG, 60_400))).toEqual(EVERYWHERE);
});
