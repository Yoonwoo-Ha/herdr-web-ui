import { FakeSocket, liveClient, openSocket, testClient, snapshot, installFakeSockets } from "./ws.fixture.ts";
import { afterEach, expect, it, jest } from "bun:test";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import { HerdrSocket, type SubmitDelivery } from "./ws.ts";
import { INPUT_WAIT_MS } from "./wsSubmit.ts";

// The frames HerdrSocket's submit and send paths put on the socket, what they settle with, and when the caller's
// onSent runs. ws.test.ts pins the waits and refusals around them; this file pins the frames and outcomes themselves.

installFakeSockets();
afterEach(() => { jest.useRealTimers(); });

const ready = (features: string[]) => liveClient(features, 80, 24);

it("puts every option of a submit on its frame, and calls onSent once, after the frame left", async () => {
  using connection = ready(["submit", "pending-input", "pending-hold", "agent-only"]);
  const { client, socket } = connection;
  const onSent = () => { socket.events.push("onSent"); };
  const queued = socket.nextFrame("submit");
  void client.submit("w1:p1", "text", "payload", true, "queue", "named draft", false, "copy-1", undefined, true, false, "cmd-1", onSent);
  expect(await queued).toEqual({ type: "submit", id: 1, pane_id: "w1:p1", text: "text", payload: "payload", typed: true, delivery: "queue",
    command_key: "cmd-1", clear_draft: "named draft", resend_id: "copy-1", resend_generation: 0, agent_only: true });
  const held = socket.nextFrame("submit");
  void client.submit("w1:p1", "later", "later", false, "hold", undefined, false, "copy-2", 4, false, true, undefined, onSent);
  expect(await held).toEqual({ type: "submit", id: 2, pane_id: "w1:p1", text: "later", payload: "later", delivery: "hold", resend_id: "copy-2", resend_generation: 4 });
  const anyway = socket.nextFrame("submit");
  void client.submit("w1:p1", "now", "now", false, "immediate", undefined, true, undefined, undefined, false, false, undefined, onSent);
  expect(await anyway).toEqual({ type: "submit", id: 3, pane_id: "w1:p1", text: "now", payload: "now", send_anyway: true });
  expect(socket.events.filter((event) => event === "sent:submit" || event === "onSent"))
    .toEqual(["sent:submit", "onSent", "sent:submit", "onSent", "sent:submit", "onSent"]);
});

it("types a submit to a bridge from before `submit` as input with Enter, then calls onSent, and answers unconfirmed", async () => {
  using connection = ready([]);
  const { client, socket } = connection;
  const result = await client.submit("w1:p1", "text", "payload", false, "immediate", undefined, false, undefined, undefined, false, false, undefined, () => { socket.events.push("onSent"); });
  expect(result).toEqual({ ok: true, unconfirmed: true });
  expect(socket.sent.at(-1)).toEqual({ type: "input", pane_id: "w1:p1", text: "payload\r" });
  expect(socket.events.slice(-2)).toEqual(["sent:input", "onSent"]);
});

it("numbers submits, pending actions, inserts and secrets in one sequence, and puts each one's fields on its frame", async () => {
  using connection = ready(["submit", "pending-input", "terminal-insert", "secret-input"]);
  const { client, socket } = connection;
  const frames: unknown[] = [];
  const submit = socket.nextFrame("submit");
  void client.submit("w1:p1", "text", "text");
  frames.push(await submit);
  const action = socket.nextFrame("pending-action");
  void client.pendingAction("w1:p1", "p1", "discard", 2, true);
  frames.push(await action);
  const insert = socket.nextFrame("insert");
  void client.insert("w1:p1", "one line");
  frames.push(await insert);
  const secret = socket.nextFrame("secret");
  void client.sendSecret("w1:p1", "Password:", "hunter2", () => true);
  frames.push(await secret);
  expect(frames).toEqual([
    { type: "submit", id: 1, pane_id: "w1:p1", text: "text", payload: "text" },
    { type: "pending-action", id: 2, pane_id: "w1:p1", pending_id: "p1", action: "discard", resend_generation: 2, launch_ended: true, withdrawal_only: true },
    { type: "insert", id: 3, pane_id: "w1:p1", text: "one line" },
    { type: "secret", id: 4, pane_id: "w1:p1", prompt: "Password:", secret: "hunter2" },
  ]);
});

it("settles each request as not sent when the socket refuses its frame, never calling onSent, and takes no typing", async () => {
  using connection = ready(["submit", "pending-input", "terminal-insert", "secret-input", "ping"]);
  const { client, socket } = connection;
  socket.refuse = true;
  const sent: string[] = [];
  const outcomes = await Promise.all([
    client.submit("w1:p1", "text", "text", false, "immediate", undefined, false, undefined, undefined, false, false, undefined, () => { sent.push("submit"); }),
    client.pendingAction("w1:p1", "p1", "steer", undefined, false, () => { sent.push("pending-action"); }),
    client.insert("w1:p1", "one line"),
    client.sendSecret("w1:p1", "Password:", "hunter2", () => true),
  ]);
  expect(outcomes).toEqual([
    { ok: false, code: "not_transmitted", message: "the connection dropped before this message was sent" },
    { ok: false, code: "not_transmitted", message: "the connection dropped before this message was sent" },
    { ok: false, code: "not_transmitted", message: "the connection dropped before this message was sent" },
    { ok: false, code: "disconnected", message: "the connection dropped before the pane confirmed this message" },
  ]);
  expect(sent).toEqual([]);
  expect([client.sendInput("w1:p1", "typed"), client.sendKeys("w1:p1", ["Enter"])]).toEqual([false, false]);
  socket.refuse = false;
  for (const id of [1, 2, 3, 4]) socket.receive({ type: "submit-result", id, pane_id: "w1:p1", ok: true });
  const next = socket.nextFrame("submit");
  void client.submit("w1:p1", "again", "again");
  expect((await next).id).toBe(5);
});

it("answers null, sending nothing, while not connected or observing", () => {
  using client = testClient();
  const calls = () => [client.submit("w1:p1", "t", "t"), client.pendingAction("w1:p1", "p1", "steer"), client.insert("w1:p1", "t"), client.sendSecret("w1:p1", "Password:", "s", () => true)];
  expect(calls()).toEqual([null, null, null, null]);
  client.connect();
  const socket = FakeSocket.last;
  socket.open();
  socket.receive(snapshot(["submit", "pending-input", "terminal-insert", "secret-input"]));
  const before = socket.sent.length;
  client.setMode("observe");
  expect(calls()).toEqual([null, null, null, null]);
  expect(socket.sent.slice(before)).toEqual([{ type: "role", mode: "observe" }]);
});

it("refuses an insert into a pane whose input is not ready, sending nothing", async () => {
  using connection = ready(["submit", "terminal-insert"]);
  const { client, socket } = connection;
  socket.receive({ type: "input-ready", pane_id: "w1:p1", ready: false });
  expect(await client.insert("w1:p1", "one line")).toEqual({ ok: false, code: "input_not_ready", message: "Terminal input is not ready. Nothing was sent." });
  expect(socket.sent.filter((frame) => frame.type === "insert")).toEqual([]);
});

it("settles a secret with its own result when that comes at 14,999 ms", async () => {
  jest.useFakeTimers();
  using connection = ready(["submit", "secret-input"]);
  const { client, socket } = connection;
  const sent = socket.nextFrame("secret");
  const result = client.sendSecret("w1:p1", "Password:", "hunter2", () => true)!;
  const frame = await sent;
  jest.advanceTimersByTime(14_999);
  socket.receive({ type: "secret-result", id: frame.id, pane_id: "w1:p1", ok: true });
  expect(await result).toEqual({ ok: true });
});

it("settles a secret as timed out at 15 seconds, and never settles the pane's next secret with the late result", async () => {
  jest.useFakeTimers();
  using connection = ready(["submit", "secret-input"]);
  const { client, socket } = connection;
  const firstSent = socket.nextFrame("secret");
  const first = client.sendSecret("w1:p1", "Password:", "hunter2", () => true)!;
  const firstFrame = await firstSent;
  jest.advanceTimersByTime(15_000);
  expect(await first).toEqual({ ok: false, code: "timeout", message: "Check the terminal before trying again." });
  const secondSent = socket.nextFrame("secret");
  const second = client.sendSecret("w1:p1", "Password:", "hunter3", () => true)!;
  const secondFrame = await secondSent;
  expect(secondFrame.id).not.toBe(firstFrame.id);
  socket.receive({ type: "secret-result", id: firstFrame.id, pane_id: "w1:p1", ok: true });
  socket.receive({ type: "secret-result", id: secondFrame.id, pane_id: "w1:p1", ok: false, code: "prompt_gone" });
  expect(await second).toEqual({ ok: false, code: "prompt_gone", message: "Secret was not sent. Check the prompt and enter it again." });
});

it("fences named keys with one ping at a time on a bridge that answers pings, and with none on one that does not", () => {
  const labels = (socket: FakeSocket) => socket.sent.filter((frame) => frame.type === "keys" || frame.type === "ping").map((frame) => frame.type === "ping" ? `ping:${frame.id}` : "keys");
  const pinging = ready(["ping"]);
  const silent = ready([]);
  try {
    expect(pinging.client.sendKeys("w1:p1", ["C-c"])).toBe(true);
    expect(pinging.client.sendKeys("w1:p1", ["Enter"])).toBe(true);
    expect(labels(pinging.socket)).toEqual(["keys", "ping:1", "keys"]);
    pinging.socket.receive({ type: "pong", id: 1 });
    expect(labels(pinging.socket)).toEqual(["keys", "ping:1", "keys", "ping:2"]);
    pinging.socket.receive({ type: "pong", id: 2 });
    expect(labels(pinging.socket)).toEqual(["keys", "ping:1", "keys", "ping:2"]);
    expect(silent.client.sendKeys("w1:p1", ["C-c"])).toBe(true);
    expect(labels(silent.socket)).toEqual(["keys"]);
  } finally { pinging.client.close(); silent.client.close(); }
});

it("sends a named key to a bridge with keys receipts as one numbered keys frame and no ping, held unconfirmed until its input-result", () => {
  // what the socket tells a resuming transport: whether it holds anything the PC has not confirmed
  const checks: (() => boolean)[] = [];
  setTransport({ ...nativeTransport, onResumeCheck: (check) => { checks.push(check); return () => {}; } });
  const receipts = ready(["ping", "input-receipt", "keys-receipt"]);
  const settled = checks[0]!;
  const older = ready(["ping", "input-receipt"]);
  try {
    const before = receipts.socket.sent.length;
    expect(receipts.client.sendInput("w1:p1", "a")).toBe(true);
    expect(receipts.client.sendKeys("w1:p1", ["Left"])).toBe(true);
    expect(receipts.socket.sent.slice(before)).toEqual([
      { type: "input", pane_id: "w1:p1", text: "a", id: 1 },
      { type: "keys", pane_id: "w1:p1", keys: ["Left"], id: 2 },
    ]);
    receipts.socket.receive({ type: "input-result", id: 1, pane_id: "w1:p1", ok: true });
    // a pong proves only that the bridge read the key; its receipt says the pane took it
    receipts.socket.receive({ type: "pong", id: 99 });
    expect(settled()).toBe(false);
    receipts.socket.receive({ type: "input-result", id: 2, pane_id: "w1:p1", ok: true });
    expect(settled()).toBe(true);
    expect(receipts.socket.sent.slice(before).map((frame) => frame.type)).toEqual(["input", "keys"]);
    // a bridge that gives typing receipts but none for keys: the key goes without an id, fenced by a ping as before
    const earlier = older.socket.sent.length;
    expect(older.client.sendKeys("w1:p1", ["Left"])).toBe(true);
    expect(older.socket.sent.slice(earlier)).toEqual([{ type: "keys", pane_id: "w1:p1", keys: ["Left"] }, { type: "ping", id: 1 }]);
  } finally { receipts.client.close(); older.client.close(); setTransport(nativeTransport); }
});

it("numbers a named key sent before the bridge said what it takes, and fences it with a ping once the bridge says keys get no receipt", () => {
  const start = () => {
    const client = new HerdrSocket("ws://test/ws");
    // a features frame naming another herdr is not trusted: what the bridge takes waits for the snapshot
    client.trustFeatures(() => false);
    client.attach("w1:p1", 80, 24);
    client.connect();
    const socket = FakeSocket.last;
    socket.open();
    socket.receive({ type: "features", features: ["input-ready", "ping", "input-receipt"], connection: "c1", herdr_lifetime: "replaced" });
    socket.receive({ type: "input-ready", pane_id: "w1:p1" });
    expect(client.sendKeys("w1:p1", ["Enter"])).toBe(true);
    return { client, socket };
  };
  const pings = (socket: FakeSocket) => socket.sent.filter((frame) => frame.type === "ping");
  const older = start();
  try {
    expect(older.socket.sent.filter((frame) => frame.type === "keys")).toEqual([{ type: "keys", pane_id: "w1:p1", keys: ["Enter"], id: 1 }]);
    expect(pings(older.socket)).toEqual([]);
    older.socket.receive(snapshot(["input-ready", "ping", "input-receipt"]));
    expect(pings(older.socket)).toEqual([{ type: "ping", id: 1 }]);
  } finally { older.client.close(); }
  const current = start();
  try {
    current.socket.receive(snapshot(["input-ready", "ping", "input-receipt", "keys-receipt"]));
    expect(pings(current.socket)).toEqual([]);
  } finally { current.client.close(); }
});

it("keeps a named key numbered before a bridge without ping said it gives keys receipts until its receipt, and trusts the typing nothing will confirm", () => {
  const checks: (() => boolean)[] = [];
  setTransport({ ...nativeTransport, onResumeCheck: (check) => { checks.push(check); return () => {}; } });
  const client = new HerdrSocket("ws://test/ws");
  client.trustFeatures(() => false);
  client.attach("w1:p1", 80, 24);
  client.connect();
  const socket = FakeSocket.last;
  try {
    socket.open();
    socket.receive({ type: "features", features: ["input-ready"], connection: "c1", herdr_lifetime: "replaced" });
    socket.receive({ type: "input-ready", pane_id: "w1:p1" });
    expect(client.sendInput("w1:p1", "x")).toBe(true);
    expect(client.sendKeys("w1:p1", ["Enter"])).toBe(true);
    expect(socket.sent.filter((frame) => frame.type === "keys")).toEqual([{ type: "keys", pane_id: "w1:p1", keys: ["Enter"], id: 2 }]);
    // no ping and no input-receipt: the typing has nothing to confirm it and is trusted; the key has its receipt to come
    socket.receive(snapshot(["input-ready", "keys-receipt"]));
    expect(checks[0]!()).toBe(false);
    socket.receive({ type: "input-result", id: 2, pane_id: "w1:p1", ok: true });
    expect(checks[0]!()).toBe(true);
  } finally { client.close(); setTransport(nativeTransport); }
});

it("numbers typing for a bridge that gives input receipts, never xterm's own replies, and marks only a Stop as one", () => {
  const receipts = ready(["input-receipt"]);
  const older = ready(["ping"]);
  const typed = (socket: FakeSocket) => socket.sent.filter((frame) => frame.type === "input");
  try {
    expect(receipts.client.sendInput("w1:p1", "a")).toBe(true);
    expect(receipts.client.sendInput("w1:p1", "\u001b[1;1R", false, true)).toBe(true);
    expect(receipts.client.sendInput("w1:p1", "\u001b", true)).toBe(true);
    expect(older.client.sendInput("w1:p1", "b")).toBe(true);
    expect([...typed(receipts.socket), ...typed(older.socket)]).toEqual([
      { type: "input", pane_id: "w1:p1", text: "a", id: 1 },
      { type: "input", pane_id: "w1:p1", text: "\u001b[1;1R", automatic: true },
      { type: "input", pane_id: "w1:p1", text: "\u001b", stop: true, id: 2 },
      { type: "input", pane_id: "w1:p1", text: "b" },
    ]);
  } finally { receipts.client.close(); older.client.close(); }
});

it.each(["send", "take_back"] as const)("never repeats a withheld paste for %s when either feature is missing", async (action) => {
  for (const features of [["submit"], ["withheld-enter"], []]) {
    using connection = ready(features);
    const { client, socket } = connection;
    const before = socket.sent.length;
    const result = await client.submit("w1:p1", "text", "payload", false, "immediate", undefined, false, undefined, undefined, false, false, undefined, undefined, undefined, action);
    expect(result).toMatchObject({ ok: false, code: "withheld_unsupported" });
    expect(socket.sent.slice(before)).toEqual([]);
  }
});

it("never sends an agent-only message as raw input when submit is absent", async () => {
  using connection = ready(["agent-only"]);
  const { client, socket } = connection;
  const before = socket.sent.length;
  const result = await client.submit("w1:p1", "> quoted", "> quoted", false, "immediate", undefined, false, undefined, undefined, true);
  expect(result).toMatchObject({ ok: false, code: "agent_only_unsupported" });
  expect(socket.sent.slice(before)).toEqual([]);
});

it("ignores late, malformed and mismatched receipts while honoring a replayed copy from an older request", async () => {
  jest.useFakeTimers();
  using connection = ready(["submit", "pending-input"]);
  const { client, socket } = connection;
  const firstSent = socket.nextFrame("submit");
  const first = client.submit("w1:p1", "first", "first");
  const firstFrame = await firstSent;
  jest.advanceTimersByTime(90_000);
  expect(await first).toMatchObject({ ok: false, code: "timeout" });

  const secondSent = socket.nextFrame("submit");
  const second = client.submit("w1:p1", "second", "second", false, "queue", undefined, false, undefined, undefined, false, false, "cmd-2");
  const secondFrame = await secondSent;
  const receipt = { type: "submit-result", pane_id: "w1:p1", id: secondFrame.id, ok: true };
  const copy = { id: "copy", request_id: firstFrame.id, text: "second", state: "held" as const, created_at: "2026-01-01T00:00:00Z" };
  socket.receive({ ...receipt, id: firstFrame.id });
  socket.receive({ ...receipt, pane_id: "w1:p2" });
  socket.receive({ ...receipt, ok: "false" });
  socket.receive({ ...receipt, pending: copy });
  socket.receive({ ...receipt, replayed: true, pending: copy });
  expect(await second).toEqual({ ok: true, replayed: true, pending: copy });
  expect(socket.sent.filter((frame) => ["submit", "input", "keys"].includes(frame.type))).toHaveLength(2);
});

// A message the PC keeps for a turn needs a terminal that takes input, which comes a moment after Chat looks live: just
// after a restart of Ovis or a switch of panes. It waits for that here, and then goes once.
const KEEPS = ["input-ready", "submit", "agent-only", "pending-input", "pending-hold"];
const PANE = "w1:p1";
const takesInput = { type: "input-ready", pane_id: PANE };
/** `w1:p1` attached, its terminal not taking input yet. */
function attaching(features = KEEPS) {
  const client = testClient();
  client.attach(PANE, 80, 24);
  const socket = openSocket(client, features);
  return { client, socket, submits: () => socket.sent.filter((frame) => frame.type === "submit").map((frame) => frame["text"]), [Symbol.dispose]: client[Symbol.dispose] };
}
type Attaching = ReturnType<typeof attaching>;
/** A press of Send, with what the box and the conversation say as the message leaves. */
const press = ({ client }: Pick<Attaching, "client">, text: string, delivery: SubmitDelivery = "queue", asked?: () => boolean, current?: () => boolean) =>
  client.submit(PANE, text, text, false, delivery, undefined, false, undefined, undefined, false, false, undefined, undefined,
    current && { expectedTarget: undefined, current }, undefined, asked)!;
const turns = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

it.each(["queue", "hold", { queueAgent: "claude" }] as const)("keeps a message (%p) until the pane's terminal takes input, then sends it once", async (delivery) => {
  using page = attaching();
  const { socket, submits } = page;
  const answer = press(page, "next turn", delivery);
  await turns();
  expect(submits()).toEqual([]);
  socket.receive({ ...takesInput, ready: false });
  await turns();
  expect(submits()).toEqual([]);
  socket.receive(takesInput);
  socket.receive(takesInput);
  await turns();
  expect(submits()).toEqual(["next turn"]);
  socket.receive({ type: "submit-result", id: 1, pane_id: PANE, ok: true });
  expect(await answer).toEqual({ ok: true });
});

it("sends at once what needs no terminal of this page: a message for now, one to an older PC, and one to a pane this page does not show", async () => {
  using page = attaching();
  void press(page, "now", "immediate");
  await turns();
  expect(page.submits()).toEqual(["now"]);
  using older = attaching(["submit", "pending-input"]);
  void press(older, "older");
  await turns();
  expect(older.submits()).toEqual(["older"]);
  void page.client.submit("w1:p2", "elsewhere", "elsewhere", false, "queue");
  await turns();
  expect(page.submits()).toEqual(["now", "elsewhere"]);
});

it("sends a message whose terminal does not come within the wait, once, and answers what the PC says of it", async () => {
  jest.useFakeTimers();
  using page = attaching();
  const { socket, submits } = page;
  const answer = press(page, "late");
  await turns();
  jest.advanceTimersByTime(INPUT_WAIT_MS - 1);
  await turns();
  expect(submits()).toEqual([]);
  jest.advanceTimersByTime(1);
  await turns();
  expect(submits()).toEqual(["late"]);
  const refusal = { ok: false, code: "input_not_ready", message: "The pane is not attached and ready" } as const;
  socket.receive({ type: "submit-result", id: 1, pane_id: PANE, ...refusal });
  expect(await answer).toEqual(refusal);
  socket.receive(takesInput);
  await turns();
  expect(submits()).toEqual(["late"]);
});

it.each([
  ["the page lets the pane go", ({ client }: Attaching) => { client.detach(PANE); }],
  ["the page lets the pane go and takes it again", ({ client }: Attaching) => { client.detach(PANE); client.attach(PANE, 80, 24); }],
  ["someone else has the pane", ({ socket }: Attaching) => { socket.receive({ type: "error", code: "attach_held", message: "held", pane_id: PANE }); socket.receive({ type: "attach-resumed", pane_id: PANE }); }],
  ["the pane's program ended", ({ socket }: Attaching) => { socket.receive({ type: "pty-exit", pane_id: PANE, code: 0 }); }],
])("sends nothing once %s, also when the terminal takes input after that", async (_what, happens) => {
  using page = attaching();
  const answer = press(page, "for the pane as it was");
  await turns();
  happens(page);
  page.socket.receive(takesInput);
  expect(await answer).toEqual({ ok: false, code: "input_not_ready", message: "Terminal input changed before the text left. Nothing was sent." });
  expect(page.submits()).toEqual([]);
});

it("keeps waiting while the page only attaches the same pane anew for its size", async () => {
  using page = attaching();
  const answer = press(page, "next turn");
  await turns();
  page.client.attach(PANE, 120, 40);
  await turns();
  expect(page.submits()).toEqual([]);
  page.socket.receive(takesInput);
  await turns();
  expect(page.submits()).toEqual(["next turn"]);
  page.socket.receive({ type: "submit-result", id: 1, pane_id: PANE, ok: true });
  expect(await answer).toEqual({ ok: true });
});

it("sends nothing when the message was changed, the conversation is another or the page only watches by the time the terminal takes input", async () => {
  using page = attaching();
  let asked = true, current = true;
  const changed = press(page, "changed", "queue", () => asked), other = press(page, "other", "queue", undefined, () => current);
  await turns();
  asked = false; current = false;
  page.socket.receive(takesInput);
  expect(await changed).toMatchObject({ ok: false, code: "draft_changed" });
  expect(await other).toMatchObject({ ok: false, code: "pending_target_changed" });
  using watching = attaching();
  const watched = press(watching, "watched");
  await turns();
  watching.client.setMode("observe");
  expect(await watched).toMatchObject({ ok: false, code: "read_only" });
  expect([...page.submits(), ...watching.submits()]).toEqual([]);
});

/** A message whose terminal took input while a liveness probe was out, which holds its frame back. */
async function heldByAProbe() {
  const page = attaching([...KEEPS, "ping"]);
  const answer = press(page, "next turn");
  await turns();
  page.client.wake();
  page.socket.receive(takesInput);
  await turns();
  expect(page.submits()).toEqual([]);
  return { ...page, answer, pong: () => { page.socket.receive({ type: "pong", id: page.socket.sent.findLast((frame) => frame.type === "ping")!["id"] }); } };
}

it("sends nothing when the page only watched for a moment while a liveness probe was out", async () => {
  using page = await heldByAProbe();
  page.client.setMode("observe");
  page.client.setMode("interact");
  page.pong();
  await turns();
  expect(page.submits()).toEqual([]);
  expect(await page.answer).toMatchObject({ ok: false, code: "input_not_ready" });
});

it("waits on when the terminal went while a liveness probe was out, and sends once it is back", async () => {
  using page = await heldByAProbe();
  page.socket.receive({ ...takesInput, ready: false });
  page.pong();
  await turns();
  expect(page.submits()).toEqual([]);
  page.socket.receive(takesInput);
  await turns();
  expect(page.submits()).toEqual(["next turn"]);
  page.socket.receive({ type: "submit-result", id: 1, pane_id: PANE, ok: true });
  expect(await page.answer).toEqual({ ok: true });
});

it("ends the wait with the connection, and sends nothing on the next one", async () => {
  using page = attaching();
  const answer = press(page, "for this connection");
  await turns();
  page.socket.disconnect();
  expect(await answer).toMatchObject({ ok: false, code: "not_transmitted" });
  const next = openSocket(page.client, KEEPS);
  next.receive(takesInput);
  await turns();
  expect(next.sent.map((frame) => frame.type)).toEqual(["role", "attach"]);
});
