import { afterEach, expect, test } from "bun:test";
import { tempFolders } from "../../../packages/protocol/fs-test-helpers.ts";
import { TELEMETRY_COUNTERS, TELEMETRY_HARNESSES } from "../../../packages/protocol/telemetry.ts";
import { NOTICE_VERSION } from "../../../packages/protocol/telemetry-notice.ts";
import { createNext } from "../../../packages/api/index.ts";
import type { Runtime } from "../../../packages/api/runtime.ts";
import { stoppedAs } from "../herdr-core/next.ts";
import { cameBy, NEXT_AGENTS, NEXT_COUNTED, nextCounts } from "./next-counts.ts";
import { nextStopped } from "./next-stopped.ts";
import { Telemetry } from "./telemetry.ts";
import type { TelemetryVisit } from "./telemetry-records.ts";

const newDir = tempFolders("next-counts-");
afterEach(newDir.removeAll);

const none = (): never => { throw new Error("only the counts"); };
const runtime: Runtime = { kind: "herdr", read: none, state: none, screen: none, history: none, type: none, running: none, open: none, change: none, watched: none, seen: none };
const host = { usage: () => false, hidden: () => new Set<string>(), order: () => [], kept: [], run: () => undefined, access: () => "all" as const, mute: () => {}, muted: () => false, finish: () => undefined, typed: () => {}, seen: () => {}, server: () => undefined, others: () => [], ask: none };
const from = (screen?: string): Request => new Request("http://pc/v1/x", { method: "POST", headers: screen === undefined ? {} : { "x-ovis-screen": screen } });
function server(env: Record<string, string> = {}) {
  const visits: TelemetryVisit[] = [];
  const telemetry = new Telemetry({
    stateDir: newDir(), version: "0.6.0", env, previousVersion: () => null, countsOn: true, setTimer: () => ({ clear() {} }),
    fetch: (async () => new Response(null, { status: 204 })) as unknown as typeof fetch,
  });
  const today = () => { telemetry.next.narrow.flush(); telemetry.next.wide.flush(); const { counts, active } = telemetry.status(); return { narrow: counts?.next_narrow, wide: counts?.next_wide, old: counts?.narrow, usage: active.usage }; };
  return { counts: nextCounts(telemetry, (visit) => { visits.push(visit); }), today, visits };
}

test("the new client's uses are counted by the width of the screen that says so, once its notice was seen", () => {
  const { counts, today, visits } = server(), phone = from("narrow");
  counts.used(phone, ["chat_send"]);
  expect([counts.now().untold, today()]).toMatchObject([true, { narrow: null, wide: null }]);
  // a page kept from an older Ovis showed older words
  counts.told(NOTICE_VERSION - 1);
  expect(counts.now().untold).toBe(true);
  counts.told(NOTICE_VERSION);
  expect(counts.now().untold).toBe(false);
  counts.opened(phone, "somebody's own phone");
  cameBy(phone, "relay");
  counts.opened(phone, "mobile-pwa");
  expect(today()).toMatchObject({ narrow: { counts: {}, shown: [] }, wide: null });
  counts.used(phone, ["chat_send", "composer_attach", "chat_send", "chat_send", "secret words"], ["composer", "mcp", "more secrets"]);
  counts.used(from("wide"), ["view_terminal_claude"]);
  for (const screen of [undefined, "400"]) counts.used(from(screen), ["chat_send"]);
  expect(today()).toMatchObject({ narrow: { counts: { chat_send: 2, composer_attach: 1 }, shown: ["composer"] }, wide: { counts: { view_terminal_claude: 1 }, shown: [] }, old: null });
  expect(visits).toEqual([{ surface: "mobile-pwa", ingress: "relay", next: true }]);
});

test("an answer from its card is one of Ovis, and an alert it sent or that was tapped counts as today's do", () => {
  const { counts, today } = server();
  counts.told(NOTICE_VERSION);
  counts.answering("p")(true);
  counts.answering("p")(false);
  const since = counts.now().since!;
  counts.alert("delivered", since);
  counts.alert("opened", since);
  counts.alert("opened", since + 1);
  expect(today().usage).toMatchObject({ prompt_answers: 1, answers: { screen: 1 }, alerts_delivered: 1, alerts_opened: 1 });
});

test("a page tells its own presses, and none from before the counts were turned off; a device that may only watch, that it opened Ovis", async () => {
  const { counts, today, visits } = server(), next = createNext(runtime, null, { ...host, counts });
  const tell = async (body: object, drives = true): Promise<unknown> => (await next.fetch(new Request("http://pc/v1/counts", { method: "POST", headers: { "x-ovis-screen": "narrow" }, body: JSON.stringify(body) }), undefined, null, drives))!.json();
  expect(await tell({ opened: "mobile-pwa" })).toEqual({ untold: true, since: null });
  expect(visits).toEqual([]);
  const { since } = await tell({ opened: "mobile-pwa", used: ["usage_open", "usage_open", "usage_open", "to_next"], seen: NOTICE_VERSION }) as { since: number };
  expect(visits).toHaveLength(1);
  // the server knows itself what was sent and what agents did
  await tell({ since, used: ["usage_open", "view_chat_claude", "chat_send", "sdk_call"] });
  await tell({ since: since + 1, used: ["to_next"] });
  await tell({ used: ["to_next"] });
  expect(today().narrow?.counts).toEqual({ usage_open: 1, view_chat_claude: 1 });
  visits.length = 0;
  expect(await tell({ since, opened: "browser", used: ["to_next"] }, false)).toEqual({ untold: false, since: null });
  expect(await tell({ off: true }, false)).toMatchObject({ error: { code: "read_only" } });
  expect([visits.length, today().narrow?.counts]).toEqual([1, { usage_open: 1, view_chat_claude: 1 }]);
  expect(await tell({ off: true })).toEqual({ untold: false, since: null });
});

test("a tab or a workspace counts once it is there, and one that was refused does not", async () => {
  const { counts, today } = server(), full = new Error("There is no room");
  const next = createNext({ ...runtime, change: async (wanted) => { if (wanted.do === "split") throw full; return "p2"; } }, null, { ...host, counts });
  const change = async (body: object): Promise<number> => (await next.fetch(new Request("http://pc/v1/layout", { method: "POST", headers: { "x-ovis-screen": "wide" }, body: JSON.stringify(body) }), undefined, null, true))!.status;
  counts.told(NOTICE_VERSION);
  expect([await change({ do: "new_workspace", folder: newDir() }), await change({ do: "new_tab", workspace: "w1" }), await change({ do: "split", pane: "p1", to: "down" }), await change({ do: "close_tab", tab: "t1" })]).toEqual([200, 200, 409, 200]);
  expect(today().wide?.counts).toEqual({ new_workspace_by_button: 1, new_tab_by_button: 1 });
});

test("agents started again after a restart count once for a press, and only when one started", async () => {
  const { counts, today } = server(), record = { offers: () => ({ restart: null, sessions: [] }), dismiss: none, restore: async (_: string, panes: readonly string[]) => ({ results: panes.map((pane_id) => ({ pane_id, outcome: pane_id === "busy" ? "refused" as const : "started" as const, error: { code: "x", message: "why" } })) }) };
  const next = createNext(runtime, null, { ...host, counts, stopped: nextStopped(record) });
  const start = async (pane: string, more = {}): Promise<unknown> => (await next.fetch(new Request("http://pc/v1/stopped", { method: "POST", headers: { "x-ovis-screen": "wide" }, body: JSON.stringify({ restart: "r", do: "start", panes: [pane], ...more }) }), undefined, null, true))!.json();
  counts.told(NOTICE_VERSION);
  expect(await start("busy")).toEqual({ panes: [{ pane: "busy", result: "refused", why: "why" }] });
  expect(today().wide).toBeNull();
  await start("p1");
  // two more would be another bucket
  for (const pane of ["p2", "p3"]) await start(pane, { counted: true });
  expect(today().wide?.counts).toEqual({ stopped_restore: 1 });
});

test("an agent that a restart ended is offered at its pane though that went to another workspace", async () => {
  const access = new AbortController().signal, heard: unknown[] = [], asked: string[] = [], one = (pane: string) => ({ pane, agent: { id: "claude", name: "Claude Code" }, at: 1 });
  const ids: Record<string, string> = { "w1:p1": "w2:p5" }, stopped = stoppedAs({ offers: () => ({ restart: "r", panes: [one("w2:p5"), one("w1:p1"), one("w1:p2")] }), again: async ({ panes }, access) => { heard.push(access); asked.push(...panes); return { panes: panes.map((pane) => ({ pane, result: "started" })) }; } },
    { own: (pane) => ids[pane] ?? pane, told: (own) => own === "w2:p5" ? "w1:p1" : own === "w1:p1" ? undefined : own });
  // another one has that id at herdr now, and is told by none yet
  expect(stopped.offers()?.panes.map(({ pane }) => pane)).toEqual(["w1:p1", "w1:p2"]);
  expect(await stopped.again({ restart: "r", do: "start", panes: ["w1:p1"] }, access)).toEqual({ panes: [{ pane: "w1:p1", result: "started" }] });
  expect([asked, heard]).toEqual([["w2:p5"], [access]]);
});

test("nothing is kept once it is off, and nobody is asked where the environment forbids it", () => {
  const { counts, today } = server(), phone = from("narrow");
  counts.told(NOTICE_VERSION);
  counts.used(phone, ["chat_send"]);
  counts.off();
  counts.used(phone, ["chat_send"]);
  expect([counts.now().untold, today().narrow]).toEqual([false, null]);
  for (const env of [{ OVIS_TELEMETRY: "0" }, { DO_NOT_TRACK: "1" }] as Record<string, string>[]) {
    const { counts, today } = server(env);
    counts.told(NOTICE_VERSION);
    counts.used(phone, ["chat_send"]);
    counts.opened(phone, "mobile-pwa");
    expect([counts.now(), today().narrow]).toEqual([{ untold: false, since: null }, null]);
  }
});

test("every name the new client counts is one the receiver keeps, and it knows the same agents", () => {
  expect(NEXT_COUNTED.filter((name) => !TELEMETRY_COUNTERS.includes(name))).toEqual([]);
  expect(TELEMETRY_HARNESSES.filter((name) => !NEXT_AGENTS.includes(name))).toEqual(["other"]);
});
