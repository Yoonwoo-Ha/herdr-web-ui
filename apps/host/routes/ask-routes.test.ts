import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { SDK_CLIENT_HEADER } from "../../../packages/protocol/delegation.ts";
import type { Ask } from "../../../packages/protocol/ask.ts";
import { sessionBinding } from "../../../packages/protocol/live-session.ts";
import { createOvisClient } from "../../../packages/sdk/index.ts";
import { invokeSurface } from "../../../packages/sdk/surface.ts";
import { askJournal } from "../core/ask-journal.ts";
import { askRoster } from "../core/ask-target.ts";
import { AskBook, type AskPorts } from "../core/asks.ts";
import * as targets from "../core/session-targets.ts";
import * as herdr from "../herdr/client.ts";
import { askRoutes } from "./ask-routes.ts";

afterEach(() => { mock.restore(); });

const question = { from: "A", key: "k1", question: "Merge the worker list?", choices: [{ label: "Merge it" }, { label: "Not yet" }] };

function host() {
  const state = { readOnly: false, bridge: false, drive: true, session: "talk-1", peer: "socket", agent: "claude", collies: undefined as string[] | undefined, listed: true, pane: "A" };
  const orders: Parameters<AskPorts["send"]>[0][] = [];
  // this host's own look at the process in front, which confirms Claude's conversation
  spyOn(targets, "confirmedTargets").mockImplementation(async ({ panes, herdr_lifetime }) => Object.fromEntries(panes.flatMap(pane => {
    const binding = sessionBinding(pane, herdr_lifetime);
    return binding ? [[pane.pane_id, binding]] : [];
  })));
  spyOn(herdr, "paneProcessInfo").mockResolvedValue({ pane_id: "A", shell_pid: 1, foreground_processes: [{ pid: 2, name: "claude", argv: ["claude"] }] } as never);
  const asks = new AskBook({ ...askJournal(), send: order => { orders.push(order); return { abort() {}, done: Promise.resolve({ sent: true }), scope: "s" }; }, publish() {}, now: () => Date.now(),
    roster: async () => askRoster(await passiveSnapshot() as never), gone: async () => false });
  const session = (value: string) => value ? { agent: "claude", kind: "id", value, selection: value, source: "ovis:claude" } : null;
  const passiveSnapshot = async () => ({ herdr_lifetime: "r1", collies: state.collies ?? [state.pane], workspaces: [{ workspace_id: "w" }], tabs: [], agents: [], panes: [
    ...state.listed ? [{ pane_id: state.pane, terminal_id: "term-A", workspace_id: "w", tab_id: "t", agent: state.agent, agent_status: "working", agent_session: session(state.session) }] : [],
    { pane_id: "S", terminal_id: "term-S", workspace_id: "w", tab_id: "t2", agent: null, agent_status: "unknown", agent_session: null },
  ] });
  const call = async (path: string, init: RequestInit = {}) => {
    const url = new URL(path, "http://host");
    return askRoutes({ request: new Request(url, init), url, pathname: url.pathname, loginOwner: "token", readOnly: state.readOnly, bridgeAuthorized: state.bridge,
      pairedDevice: { id: "phone", label: "Phone", role: "drive" }, relayPeer: undefined,
      permissions: { terminalGrant: () => ({ deviceId: "phone", readOnly: state.readOnly }) },
      ctx: { services: { core: { asks, passiveSnapshot }, devices: { canDrive: () => state.drive } }, peer: { kind: state.peer } } } as never);
  };
  const client = createOvisClient({ transport: {
    openSocket() { throw new Error("unexpected socket"); },
    fetch: async (path, init) => call(path, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), [SDK_CLIENT_HEADER]: "ovis-sdk" } }) as Promise<Response>,
  } });
  const press = async (action: string, body: object, headers: Record<string, string> = {}) => {
    const response = await call(`/api/asks/${action}`, { method: "POST", body: JSON.stringify(body), headers }) as Response;
    return { status: response.status, body: await response.json() as Ask & { error?: { code: string }; ask?: Ask } };
  };
  return { state, orders, call, client, press };
}

it("carries a question from an agent's SDK call to a person's press and back into its conversation", async () => {
  const { client, press, orders } = host();
  const ask = await invokeSurface(client, "asks.create", question) as Ask;
  expect(ask).toMatchObject({ from: "A", agent: "claude", state: "open", rev: 1 });
  expect(await press("answer", { id: ask.id, rev: 1, choice: 0 })).toMatchObject({ status: 200, body: { choice: 0, answeredBy: "Phone" } });
  expect(orders).toMatchObject([{ paneId: "A", grant: { deviceId: "phone" } }]);
  expect(await press("answer", { id: ask.id, rev: 1, choice: 1 })).toMatchObject({ status: 409, body: { error: { code: "ask_changed" }, ask: { choice: 0 } } });
  expect(await invokeSurface(client, "asks.list", { from: "A" })).toMatchObject([{ id: ask.id, state: "delivered", choice: 0 }]);
  expect(await invokeSurface(client, "asks.list", { from: "S" })).toEqual([]);
  expect(orders).toHaveLength(1);
});

it("lets no SDK caller answer, and only the asking pane withdraw", async () => {
  const { client, press, orders } = host();
  const ask = await client.asks.create(question);
  const sdk = { [SDK_CLIENT_HEADER]: "ovis-sdk" };
  expect(await press("answer", { id: ask.id, rev: 1, choice: 0 }, sdk)).toMatchObject({ status: 403, body: { error: { code: "ask_person_only" } } });
  expect(await press("withdraw", { id: ask.id }, sdk)).toMatchObject({ status: 400 });
  for (const by of ["S", "gone"]) await expect(client.asks.withdraw(ask.id, { by })).rejects.toMatchObject({ code: "ask_access" });
  expect(await client.asks.withdraw(ask.id, { by: "A" })).toMatchObject({ state: "withdrawn", reason: "agent" });
  expect(orders).toEqual([]);
});

it("keeps an answer whose conversation changed, and sends it there only on the person's press", async () => {
  const { client, press, orders, state } = host();
  const ask = await client.asks.create(question);
  state.session = "talk-2";
  expect(await press("answer", { id: ask.id, rev: 1, choice: 1 })).toMatchObject({ body: { state: "undelivered", reason: "conversation_changed" } });
  expect(orders).toEqual([]);
  state.session = "";
  expect(await press("send", { id: ask.id, rev: 2 })).toMatchObject({ status: 409, body: { error: { code: "ask_target_required" } } });
  state.session = "talk-2";
  expect(await press("send", { id: ask.id, rev: 2 })).toMatchObject({ status: 200 });
  expect(orders[0]!.binding).toContain("talk-2");
});

it("sends to another conversation only when the page shows that one", async () => {
  const { client, press, orders, state } = host();
  const ask = await client.asks.create(question);
  state.session = "talk-2";
  await press("answer", { id: ask.id, rev: 1, choice: 1 });
  const target = (value: string) => sessionBinding({ pane_id: "A", terminal_id: "term-A", agent: "claude", agent_session: { agent: "claude", kind: "id", value, selection: value, source: "ovis:claude" } } as never, "r1");
  expect(await press("send", { id: ask.id, rev: 2, target: "talk-2" })).toMatchObject({ status: 400 });
  expect(await press("send", { id: ask.id, rev: 2, target: target("talk-1") })).toMatchObject({ status: 200, body: { state: "undelivered", reason: "conversation_changed", rev: 3 } });
  expect(orders).toEqual([]);
  expect(await press("send", { id: ask.id, rev: 3, target: target("talk-2") })).toMatchObject({ status: 200 });
  expect(orders[0]!.binding).toContain("talk-2");
});

it("takes a question only from a project's Collie, and none from Codex", async () => {
  const { client, call, state } = host();
  await expect(client.asks.create({ ...question, from: "S" })).rejects.toMatchObject({ code: "ask_collie_only", message: expect.stringContaining("Ask in your reply instead") });
  // nobody called one, and a host that cannot say
  for (const collies of [[], ["S"]]) {
    state.collies = collies;
    await expect(client.asks.create(question)).rejects.toMatchObject({ code: "ask_collie_only" });
  }
  state.collies = undefined;
  state.agent = "codex";
  await expect(client.asks.create(question)).rejects.toMatchObject({ code: "ask_agent_unsupported", message: expect.stringContaining("Codex") });
  expect(await (await call("/api/asks") as Response).json()).toEqual({ asks: [] });
});

it("refuses a conversation it cannot verify, a watching device and another PC", async () => {
  const { client, state } = host();
  state.session = "";
  await expect(client.asks.create(question)).rejects.toMatchObject({ code: "ask_target_required" });
  state.session = "talk-1";
  await expect(client.asks.create({ ...question, choices: [{ label: "/clear" }, { label: "No" }] })).rejects.toMatchObject({ code: "invalid_ask" });
  for (const change of [{ readOnly: true }, { bridge: true }, { drive: false }, { peer: "channel" }]) {
    Object.assign(state, change);
    await expect(client.asks.create(question)).rejects.toMatchObject({ code: "ask_access" });
    await expect(client.asks.list()).rejects.toMatchObject({ code: "ask_access" });
    Object.assign(state, { readOnly: false, bridge: false, drive: true, peer: "socket" });
  }
});

it("answers a moved tab, and refuses a press while the roster misses the terminal without closing the question", async () => {
  const { client, press, orders, state } = host();
  const ask = await client.asks.create(question);
  state.listed = false;
  expect(await press("answer", { id: ask.id, rev: 1, choice: 0 })).toMatchObject({ status: 503, body: { error: { code: "ask_unavailable" }, ask: { state: "open", rev: 1 } } });
  expect(await client.asks.list()).toMatchObject([{ id: ask.id, state: "open", rev: 1 }]);
  Object.assign(state, { listed: true, pane: "w2:p1" });
  expect(await press("answer", { id: ask.id, rev: 1, choice: 0 })).toMatchObject({ status: 200, body: { choice: 0 } });
  expect(orders).toMatchObject([{ paneId: "w2:p1" }]);
});
