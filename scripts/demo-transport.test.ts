import assert from "node:assert/strict";
import { afterAll, beforeAll, describe, it } from "bun:test";
import { sessionBinding } from "../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../packages/protocol/protocol.ts";
import panes from "../apps/web/site/demo/fixtures/panes.json";

/**
 * The demo transport through the doors the page uses: window.fetch for /api, window.WebSocket for
 * /ws, window.EventSource for the machine events, and what it leaves on the page at load. One import
 * for the file; every check reads counters relative to what it saw first, so a transport another
 * file loaded earlier in the same process still passes.
 */
const WAIT_MS = 2000;
type Frame = { type: string; [key: string]: any };
interface PageSocket extends EventTarget { readonly connection: string; send(raw: string): void; close(): void }
class PageEventSource { constructor(readonly url: string) {} }
class PageWebSocket { static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3; }

const saved = new Map(["window", "location", "PushManager", "__APP_VERSION__"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
const pageFetches: string[] = [];
const storage = new Map<string, string>();
const opened: PageSocket[] = [];
let page: any;
/** the page's own service worker registration, which the demo must never reach */
const registered: unknown[] = [];
const savedServiceWorker = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");

beforeAll(async () => {
  (globalThis as any).__APP_VERSION__ = "9.9.9-pin";
  (globalThis as any).location = new URL("http://demo.test/demo/app/");
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { register: (...args: unknown[]) => { registered.push(args); return Promise.resolve({}); } } });
  (globalThis as any).window = {
    fetch: async (input: RequestInfo | URL) => { pageFetches.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url); return new Response("page"); },
    WebSocket: PageWebSocket, EventSource: PageEventSource, __ovisDemoHoldTurn: true,
    localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) },
  };
  const transport = "../apps/web/site/demo/transport.ts?pins";
  await import(transport);
  page = (globalThis as any).window;
});

afterAll(() => {
  for (const socket of opened) socket.close();
  if (savedServiceWorker) Object.defineProperty(navigator, "serviceWorker", savedServiceWorker);
  else Reflect.deleteProperty(navigator, "serviceWorker");
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete (globalThis as any)[key];
  }
});

const call = async (path: string, init?: RequestInit): Promise<{ status: number; body: any }> => {
  const response: Response = await page.fetch(path, init);
  return { status: response.status, body: response.status === 204 ? null : await response.json() };
};
const send = (path: string, body: unknown, method = "POST") => call(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const session = async () => (await call("/api/session")).body.snapshot;
const serial = (id: string): number => parseInt(id.replace(/^w/, "").split(":")[0]!, 36);

/** The next frame `socket` sends that `match` takes; subscribe before acting. */
function frame(socket: PageSocket, match: (frame: Frame) => boolean): Promise<Frame> {
  let take: (frame: Frame) => void = () => undefined;
  const seen = new Promise<Frame>((resolve) => { take = resolve; });
  const listen = (event: Event): void => {
    const data = JSON.parse(String((event as MessageEvent).data)) as Frame;
    if (match(data)) { socket.removeEventListener("message", listen); take(data); }
  };
  socket.addEventListener("message", listen);
  return Promise.race([seen, Bun.sleep(WAIT_MS).then(() => Promise.reject(new Error(`no matching frame within ${WAIT_MS} ms`)))]);
}
const say = (socket: PageSocket, message: Record<string, unknown>): void => socket.send(JSON.stringify(message));
async function connect(): Promise<{ socket: PageSocket; snapshot: Frame }> {
  const socket = new page.WebSocket("ws://demo.test/ws") as PageSocket;
  opened.push(socket);
  return { socket, snapshot: await frame(socket, (message) => message.type === "snapshot") };
}

describe("the demo transport's entry", () => {
  it("answers /api in the page and hands every other path to the page's own fetch", async () => {
    assert.equal(await (await page.fetch("/assets/app.js")).text(), "page");
    assert.deepEqual(pageFetches, ["/assets/app.js"]);
    const unknown = await call("/api/not-a-route", { method: "post" });
    assert.deepEqual([unknown.status, unknown.body.error], [404, { code: "demo", message: "POST /api/not-a-route is not part of the demo" }]);
    const file = await call("/api/fs/read");
    assert.deepEqual([file.status, file.body.error.code], [404, "not_found"]);
    const remote = await call("/api/machines/other/session");
    assert.deepEqual([remote.status, remote.body.error], [404, { code: "demo", message: "remote PCs need a real machine" }]);
  });

  it("marks the page as the demo, opens agent panes in chat, and leaves no push or service worker", async () => {
    assert.equal(Reflect.get(page, "__ovisDemo"), true);
    for (const paneId of [panes.api, panes.web, panes.flaky, panes.omp, panes.cli, panes.hermes]) assert.equal(storage.get(`ovis:view:${paneId}`), "chat");
    assert.equal(storage.get(`ovis:view:${panes.shell}`), undefined);
    // the page's register of /sw.js gets an answer that never comes, and the browser's own is never called
    const registration: Promise<unknown> = Reflect.get(navigator, "serviceWorker").register("/sw.js");
    // an answer already given settles its then() first, in the same turn as the then() registered after it
    assert.equal(await Promise.race([registration.then(() => "settled"), Promise.resolve().then(() => "pending")]), "pending");
    assert.deepEqual(registered, []);
    const push = Object.getOwnPropertyDescriptor(globalThis, "PushManager");
    assert.ok(push !== undefined && push.value === undefined);
    assert.deepEqual([page.WebSocket.CONNECTING, page.WebSocket.OPEN, page.WebSocket.CLOSING, page.WebSocket.CLOSED], [0, 1, 2, 3]);
  });

  it("holds the opening turn for the page, and ends it when the page asks", async () => {
    const before = (await call(`/api/pane/conversation?pane_id=${panes.api}`)).body.turns.at(-1);
    assert.deepEqual([before.role, before.end_ts], ["assistant", undefined]);
    assert.equal(typeof Reflect.get(page, "__ovisDemoFinishTurn"), "function");
    Reflect.get(page, "__ovisDemoFinishTurn")();
    const after = (await call(`/api/pane/conversation?pane_id=${panes.api}`)).body.turns.at(-1);
    assert.equal(typeof after.end_ts, "string");
    assert.match(after.parts.at(-1).text, /payments_idempotent_replays_total/);
    assert.equal((await session()).panes.find((pane: any) => pane.pane_id === panes.api).agent_status, "done");
  });
});

describe("the demo's session state", () => {
  it("lists this PC under its relay identity, and a new identity after a reset", async () => {
    const identity = async () => (await call("/api/machines")).body.machines.find((machine: any) => machine.kind === "local").server_id as string;
    const first = await identity();
    assert.match(first, /^[0-9a-f]{32}$/);
    const status = (await call("/api/relay")).body;
    assert.equal(status.server_id, first);
    assert.equal(atob(status.public_key).length, 32);
    assert.equal((await send("/api/relay/reset-identity", {})).status, 200);
    const second = await identity();
    assert.notEqual(second, first);
    const reset = (await call("/api/relay")).body;
    assert.equal(reset.server_id, second);
    assert.notEqual(reset.public_key, status.public_key);
    const snapshot = await session();
    assert.equal(snapshot.herdr_lifetime, `demo-${(await call("/api/machines")).body.machines.find((machine: any) => machine.kind === "local").id}`);
  });

  it("streams the PC, then the preferences, then a new workspace to an event source", async () => {
    const source = new page.EventSource("http://demo.test/api/machines/events") as EventTarget & { close(): void };
    const events: Frame[] = [];
    let wake: () => void = () => undefined;
    source.addEventListener("message", (event) => { events.push(JSON.parse(String((event as MessageEvent).data))); wake(); });
    const reach = (count: number) => Promise.race([new Promise<void>((resolve) => { wake = () => { if (events.length >= count) resolve(); }; wake(); }), Bun.sleep(WAIT_MS).then(() => Promise.reject(new Error(`fewer than ${count} events within ${WAIT_MS} ms`)))]);
    await reach(2);
    assert.deepEqual(events.slice(0, 2).map((event) => event.type), ["machines", "preferences"]);
    assert.deepEqual(events[1]!.preferences, (await call("/api/preferences")).body);
    const made = (await send("/api/workspace/create", { cwd: "/home/demo/pin-events", label: "pin-events" })).body;
    await reach(3);
    const local = events[2]!.machines.find((machine: any) => machine.kind === "local");
    assert.ok(local.snapshot.workspaces.some((workspace: any) => workspace.workspace_id === made.workspace_id));
    source.close();
    assert.ok(new page.EventSource("/api/other-stream") instanceof PageEventSource);
  });
});

describe("the demo's PC routes", () => {
  it("answers its fixed routes", async () => {
    const updates = (await call("/api/updates")).body;
    assert.deepEqual([updates.managed, updates.current_version], [false, "9.9.9-pin"]);
    assert.deepEqual((await call("/api/plugins/actions")).body.plugins.map((plugin: any) => plugin.plugin_id), ["example.layout"]);
    assert.deepEqual((await send("/api/pane/input", { pane_id: panes.shell, text: "x" })).body, { ok: true });
    assert.equal((await call("/api/runtime/move")).body.available, false);
  });

  it("turns the relay on, its direct path on, and the relay off", async () => {
    const phase = async () => (await call("/api/health")).body.relay.phase;
    assert.equal(await phase(), "off");
    assert.equal((await send("/api/relay/start", {})).body.phase, "online");
    assert.equal(await phase(), "online");
    for (const retired of ["link", "link/close", "code", "code/cancel", "join", "pairing"]) {
      assert.ok((await send(`/api/relay/${retired}`, {})).status >= 400, retired);
    }
    assert.ok((await call("/api/relay/joins")).status >= 400);
    assert.equal((await send("/api/relay/offer/keep", { id: "missing" })).body.state, "unknown");
    const direct = (await send("/api/relay/direct", { on: true })).body.direct;
    assert.deepEqual([direct.on, direct.carriers.length], [true, 1]);
    assert.equal((await send("/api/relay/stop", {})).body.phase, "off");
    assert.equal(await phase(), "off");
  });

  it("keeps the status line flag", async () => {
    assert.equal((await send("/api/usage/statusline", { enabled: true })).body.installed, true);
    assert.equal((await call("/api/usage/statusline")).body.installed, true);
    assert.equal((await send("/api/usage/statusline", { enabled: false })).body.installed, false);
  });

  it("keeps a push subscription, and an alert webhook until it is removed", async () => {
    assert.equal(typeof (await call("/api/push")).body.public_key, "string");
    const subscription = { endpoint: "https://push.example/pin", keys: { p256dh: "pin-key", auth: "pin-auth" } };
    assert.equal((await send("/api/push/subscribe", { subscription })).status, 204);
    assert.equal((await send("/api/push/status", { subscription })).body.last_success_at, null);
    assert.equal((await send("/api/push/test", { endpoint: subscription.endpoint })).status, 204);
    assert.equal(typeof (await send("/api/push/status", { subscription })).body.last_success_at, "string");

    assert.equal((await call("/api/alerts/webhook")).body.configured, false);
    const saved = (await send("/api/alerts/webhook", { preset: "ntfy", url: "https://hooks.example.com/pin" }, "PUT")).body;
    assert.deepEqual([saved.configured, saved.target], [true, "hooks.example.com/…"]);
    assert.equal((await send("/api/alerts/webhook/test", {})).status, 204);
    assert.equal(typeof (await call("/api/alerts/webhook")).body.last_success_at, "string");
    assert.equal((await call("/api/alerts/webhook", { method: "DELETE" })).status, 204);
    assert.equal((await call("/api/alerts/webhook")).body.configured, false);
  });
});

describe("the demo's pane routes", () => {
  it("numbers new workspaces, tabs and split panes from one counter", async () => {
    const first = (await send("/api/workspace/create", { cwd: "/home/demo/pin-a", label: "pin-a" })).body.workspace_id as string;
    const second = (await send("/api/workspace/create", { cwd: "/home/demo/pin-b", label: "pin-b" })).body.workspace_id as string;
    assert.match(first, /^w[0-9a-z]+$/);
    assert.equal(serial(second), serial(first) + 1);
    const tab = (await send("/api/tab/create", { workspace_id: second })).body;
    assert.equal(tab.pane_id, `${second}:p${(serial(second) + 1).toString(36)}`);
    const split = (await send("/api/pane/split", { pane_id: tab.pane_id, direction: "right" })).body;
    assert.equal(split.pane.pane_id, `${second}:p${(serial(second) + 2).toString(36)}`);
    const third = (await send("/api/workspace/create", { cwd: "/home/demo/pin-c", label: "pin-c" })).body.workspace_id as string;
    assert.equal(serial(third), serial(second) + 3);
  });

  it("reads one more event of a background agent on each read", async () => {
    const tasks = (await call(`/api/pane/omo-tasks?pane_id=${panes.flaky}`)).body.tasks;
    const task = tasks.find((candidate: any) => candidate.detail_kind !== null);
    const read = async () => (await call(`/api/pane/background-agent?pane_id=${panes.flaky}&agent_id=${task.id}`)).body.events.length as number;
    const once = await read();
    assert.equal(await read(), once + 1);
  });

  it("answers a checkout's diff and its branch's pull request", async () => {
    const files = (await call(`/api/workspace/diff/files?pane_id=${panes.api}`)).body.files;
    assert.ok(files.some((file: any) => file.path === "src/money.ts"));
    const patch = (await call(`/api/workspace/diff/file?pane_id=${panes.api}&path=${encodeURIComponent(files[0].path)}`)).body;
    assert.equal(patch.file.path, files[0].path);
    assert.ok((await call(`/api/workspace/diff/refs?pane_id=${panes.api}`)).body.refs.length > 0);
    const branch = (await call(`/api/workspace/diff/files?pane_id=${panes.api}&scope=branch&base=main`)).body;
    assert.deepEqual(branch.files.map((file: any) => file.path), [...files.map((file: any) => file.path), "src/routes/payments.ts"].sort((a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)));
    assert.equal(branch.comparison.head_oid, branch.repository.head);

    assert.equal((await call(`/api/workspace/pr?pane_id=${panes.api}`)).status, 404);
    const pr = await call(`/api/workspace/pr?pane_id=${panes.flaky}`);
    assert.deepEqual([pr.status, pr.body.head_ref], [200, "fix/flaky-retry-test"]);
    const log = (await call(`/api/workspace/pr/log?pane_id=${panes.flaky}&job_id=7`)).body;
    assert.deepEqual([log.job_id, log.truncated, log.text.length > 0], ["7", true, true]);
    assert.equal((await send(`/api/workspace/pr/merge?pane_id=${panes.flaky}`, {})).status, 409);
  });

  it("answers the web pane's open prompt once", async () => {
    const prompt = (await call(`/api/pane/prompt?pane_id=${panes.web}`)).body.prompt;
    assert.ok(prompt !== null);
    assert.deepEqual((await send("/api/pane/prompt/answer", { pane_id: panes.web, prompt_id: prompt.id, option_index: 2 })).body, { ok: true });
    assert.equal((await call(`/api/pane/prompt?pane_id=${panes.web}`)).body.prompt, null);
    assert.equal((await send("/api/pane/prompt/answer", { pane_id: panes.web, prompt_id: prompt.id, option_index: 2 })).status, 409);
  });

  it("runs a plugin's action and refuses an unknown one", async () => {
    assert.equal((await send("/api/plugin/action", { plugin_id: "example.layout", action_id: "apply" })).body.status, "succeeded");
    assert.equal((await send("/api/plugin/action", { plugin_id: "example.layout", action_id: "nope" })).status, 404);
  });
});

describe("the demo's socket", () => {
  it("opens with the session, numbers its connections, and answers a ping", async () => {
    const one = await connect();
    const two = await connect();
    assert.ok(one.snapshot.snapshot.panes.length > 0);
    assert.ok(one.snapshot.features.includes("submit"));
    const number = (socket: PageSocket) => Number(/^demo-connection-(\d+)$/.exec(socket.connection)![1]);
    assert.equal(number(two.socket), number(one.socket) + 1);
    const pong = frame(one.socket, (message) => message.type === "pong");
    say(one.socket, { type: "ping", id: 7 });
    assert.equal((await pong).id, 7);
  });

  it("uses one selected Claude session across the roster and socket and rejects stale sends", async () => {
    const created = await send("/api/workspace/create", { cwd: "/home/demo/selected", agent: { kind: "claude" } });
    const { socket, snapshot: opening } = await connect();
    assert.ok(opening.features.includes("session-target"));
    assert.ok(opening.features.includes("pending-target"));
    const roster: SessionSnapshot = await session();
    const target = (snapshot: SessionSnapshot, paneId: string) =>
      sessionBinding(snapshot.panes.find(pane => pane.pane_id === paneId)!, snapshot.herdr_lifetime);
    const paneId = created.body.pane_id;
    const current = target(roster, paneId);
    const other = target(roster, panes.api);
    assert.ok(current && other);
    assert.notEqual(current, other);
    assert.equal(target(opening.snapshot, paneId), current);
    assert.equal(target(opening.snapshot, panes.api), other);
    say(socket, { type: "attach", pane_id: paneId, cols: 80, rows: 24, keep_size: true });
    const submit = async (id: number, options: Record<string, string>) => {
      const reply = frame(socket, event => event.type === "submit-result" && event.id === id);
      say(socket, { type: "submit", id, pane_id: paneId, text: "demo message", payload: "demo message", agent_only: true, ...options });
      return reply;
    };
    assert.equal((await submit(1, { expected_target: other })).code, "pending_target_changed");
    assert.equal((await submit(2, { pending_target: other, delivery: "hold" })).code, "pending_target_changed");
    assert.equal((await submit(3, { pending_target: current, delivery: "hold" })).pending.pending_target, current);
    assert.equal((await submit(4, { expected_target: current })).ok, true);
    const chat = (await call(`/api/pane/conversation?pane_id=${paneId}`)).body;
    assert.equal(chat.turns.filter((turn: { role: string }) => turn.role === "user").length, 1);
  });

  it("draws the demo's notice for an agent, and a shell that answers what is typed", async () => {
    const { socket } = await connect();
    const notice = frame(socket, (message) => message.type === "pty-data" && message.pane_id === panes.web);
    say(socket, { type: "attach", pane_id: panes.web, cols: 80, rows: 24 });
    assert.match((await notice).data, /This is the demo\./);

    const prompt = "\x1b[38;5;214mrelease\x1b[0m $ ";
    const workspace = (await send("/api/workspace/create", { cwd: "/home/demo/pin-shell", label: "pin-shell" })).body.workspace_id as string;
    const shell = (await send("/api/tab/create", { workspace_id: workspace })).body.pane_id as string;
    const output = (match: (data: string) => boolean) => frame(socket, (message) => message.type === "pty-data" && message.pane_id === shell && match(message.data));
    const opening = output(() => true);
    say(socket, { type: "attach", pane_id: shell, cols: 80, rows: 24 });
    assert.equal((await opening).data, `\x1b[2J\x1b[H${prompt}`);
    const answered = output((data) => data.includes("\r\n"));
    say(socket, { type: "input", pane_id: shell, text: "pwd\r" });
    assert.equal((await answered).data, `pwd\r\n/tmp/herdr-demo/release\r\n${prompt}`);
    const interrupted = output(() => true);
    say(socket, { type: "keys", pane_id: shell, keys: ["ctrl+c"] });
    assert.equal((await interrupted).data, `^C\r\n${prompt}`);
  });

  it("marks an idle queue submission as typed once, only on its first receipt", async () => {
    const { socket } = await connect();
    const pane = panes.omp;
    say(socket, { type: "attach", pane_id: pane, cols: 80, rows: 24, keep_size: true });
    const submit = (id: number) => {
      const reply = frame(socket, message => message.type === "submit-result" && message.id === id);
      say(socket, { type: "submit", id, pane_id: pane, text: "demo follow-up", payload: "demo follow-up",
        agent_only: true, queue_agent: "omp", delivery: "queue" });
      return reply;
    };
    assert.equal((await submit(1)).typed_now, true);
    assert.equal((await submit(1)).typed_now, undefined);
    const queued = await submit(2);
    assert.equal(queued.pending.state, "queued");
    assert.equal(queued.typed_now, undefined);
  });

  it("holds a message under its own pending id, and sends an immediate one to the agent's chat", async () => {
    const { socket } = await connect();
    say(socket, { type: "attach", pane_id: panes.cli, cols: 80, rows: 24, keep_size: true });
    const held = async (id: number) => {
      const reply = frame(socket, (message) => message.type === "submit-result" && message.id === id);
      say(socket, { type: "submit", id, pane_id: panes.cli, text: `pin held ${id}`, payload: `pin held ${id}`, delivery: "hold" });
      const result = await reply;
      assert.equal(result.ok, true);
      return Number(/^demo-pending-(\d+)$/.exec(result.pending.id)![1]);
    };
    const first = await held(1);
    assert.equal(await held(2), first + 1);

    const agent = panes.hermes;
    const status = async () => (await session()).panes.find((pane: any) => pane.pane_id === agent).agent_status;
    assert.equal(await status(), "idle");
    say(socket, { type: "attach", pane_id: agent, cols: 80, rows: 24, keep_size: true });
    say(socket, { type: "conversation-watch", pane_id: agent, enabled: true });
    const changed = frame(socket, (message) => message.type === "conversation-changed" && message.pane_id === agent);
    const reply = frame(socket, (message) => message.type === "submit-result" && message.id === 3);
    say(socket, { type: "submit", id: 3, pane_id: agent, text: "pin hello", payload: "pin hello" });
    assert.equal((await reply).ok, true);
    assert.match((await changed).signature, /^demo:\d+$/);
    const last = (await call(`/api/pane/conversation?pane_id=${agent}`)).body.turns.at(-1);
    assert.deepEqual([last.role, last.parts[0].text], ["user", "pin hello"]);
    assert.equal(await status(), "working");
  });
});
