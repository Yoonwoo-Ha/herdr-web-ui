import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { muteOffered, otherPcMutesTold, readOtherPcMutes, shownPaneMutes, subscribeShownPaneMutes, togglePaneAlerts } from "./otherPcMutes.ts";
import { currentPaneMutes, setPaneMutes } from "./paneMutes.ts";
import { openPage } from "./page.fixture.ts";
import { otherPcId, type OtherPcTransport } from "./relay/otherPcs.ts";
import { pagePcDeps } from "./relay/pagePcDeps.ts";
import { getTransport, setTransport, type EventSourceLike, type Transport, type WebSocketLike } from "../../../../next/bridge/lib/transport.ts";

const before = getTransport();
let pcs = 0;
let id: string;
let asked: { method: string; path: string; body: unknown }[];
let answer: (body: { muted_panes?: string[]; expected_revision?: number } | null) => Response | Promise<Response>;
const row = (over: Partial<Machine> = {}): Machine =>
  ({ id, name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: { panes: [{ pane_id: "w1:p1" }, { pane_id: "w1:p2" }] }, ...over }) as unknown as Machine;
const key = (pane: string): string => `remote:${id}:${encodeURIComponent(pane)}`;

beforeEach(() => {
  id = otherPcId(`pc${++pcs}`);
  asked = [];
  answer = (body) => Response.json({ revision: (body?.expected_revision ?? 0) + 1, settings: {}, muted_panes: body?.muted_panes ?? [] });
  setPaneMutes(["w1:p1"]);
  setTransport({ ...before, fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = init?.body === undefined ? null : JSON.parse(init.body as string) as Parameters<typeof answer>[0];
    asked.push({ method: init?.method ?? "GET", path: input as string, body });
    return await answer(body);
  } } as Transport);
});
afterEach(() => { otherPcMutesTold(id, { revision: 0 }); setPaneMutes(null); setTransport(before); });

it("saves the mute of another PC's pane on that PC, and leaves this PC's list alone", async () => {
  otherPcMutesTold(id, { revision: 4, muted_panes: ["w1:p2", "w9:p9", "remote:nas:w1%3Ap1"] });
  await togglePaneAlerts(id, "w1:p1", [row()]);
  // that PC keeps its list in step with its panes: this page's roster can be older than the list
  expect(asked).toEqual([{ method: "PUT", path: `/api/machines/${id}/preferences`, body: { settings: {}, muted_panes: ["w1:p2", "w9:p9", "remote:nas:w1%3Ap1", "w1:p1"], expected_revision: 4 } }]);
  expect(currentPaneMutes()).toEqual(["w1:p1"]);
  expect(shownPaneMutes().filter((muted) => muted.startsWith(`remote:${id}`))).toEqual([key("w1:p2"), key("w9:p9"), key("w1:p1")]);
  await togglePaneAlerts(id, "w1:p1", [row()]);
  expect(shownPaneMutes()).not.toContain(key("w1:p1"));
});

it("lays the change over what another browser saved there meanwhile", async () => {
  otherPcMutesTold(id, { revision: 1, muted_panes: [] });
  answer = (body) => body?.expected_revision === 1
    ? Response.json({ error: { code: "revision_conflict", message: "changed" }, current: { revision: 7, settings: {}, muted_panes: ["w1:p2"] } }, { status: 409 })
    : Response.json({ revision: 8, settings: {}, muted_panes: body?.muted_panes });
  await togglePaneAlerts(id, "w1:p1", [row()]);
  expect(asked.map(({ body }) => body)).toEqual([
    { settings: {}, muted_panes: ["w1:p1"], expected_revision: 1 }, { settings: {}, muted_panes: ["w1:p2", "w1:p1"], expected_revision: 7 },
  ]);
  expect(shownPaneMutes()).toContain(key("w1:p1"));
});

it("keeps the mute of a pane that moved there while another was muted here", async () => {
  otherPcMutesTold(id, { revision: 1, muted_panes: ["w1:p1"] });
  answer = (body) => body?.expected_revision === 1
    ? Response.json({ error: { code: "revision_conflict", message: "changed" }, current: { revision: 2, settings: {}, muted_panes: ["w3:p1"] } }, { status: 409 })
    : Response.json({ revision: 3, settings: {}, muted_panes: body?.muted_panes });
  await togglePaneAlerts(id, "w1:p2", [row()]);
  expect(asked.at(-1)?.body).toEqual({ settings: {}, muted_panes: ["w3:p1", "w1:p2"], expected_revision: 2 });
});

it("offers no mute for a PC that keeps no list, and a grey one where that PC takes no change now", async () => {
  expect(muteOffered(row(), false)).toBeNull();
  otherPcMutesTold(id, { revision: 3 });
  expect(muteOffered(row(), false)).toBeNull();
  await togglePaneAlerts(id, "w1:p1", [row()]);
  expect(asked).toEqual([]);
  otherPcMutesTold(id, { revision: 3, muted_panes: [] });
  expect(muteOffered(row(), true)).toBe(true);
  expect(muteOffered(row({ view_only: true }), false)).toBe(false);
  expect(muteOffered(row({ state: "reconnecting" }), false)).toBe(false);
  expect([muteOffered(row({ id: "local" }), false), muteOffered(row({ id: "local" }), true), muteOffered(row({ id: "nas", kind: "address" }), false)]).toEqual([true, false, true]);
  setPaneMutes(null);
  expect(muteOffered(row({ id: "local" }), false)).toBeNull();
});

it("shows what that PC holds when it does not save the change", async () => {
  otherPcMutesTold(id, { revision: 2, muted_panes: [] });
  answer = () => Response.json({ error: { code: "preferences_unwritable", message: "disk" } }, { status: 500 });
  const warned = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await togglePaneAlerts(id, "w1:p1", [row()]);
    expect(warned).toHaveBeenCalledTimes(1);
  } finally { warned.mockRestore(); }
  expect(shownPaneMutes()).toEqual(["w1:p1"]);
});

it("does not show a mute an earlier page saved on the wrong PC, and drops it with the next change here", async () => {
  setPaneMutes(["w1:p1", key("w1:p1")]);
  expect(shownPaneMutes()).toEqual(["w1:p1"]);
  await togglePaneAlerts("local", "w1:p2", []);
  expect(currentPaneMutes()).toEqual(["w1:p1", "w1:p2"]);
});

it("reads the list of a PC whose events do not come", async () => {
  answer = () => Response.json({ revision: 5, settings: {}, muted_panes: ["w1:p2"] });
  await readOtherPcMutes(id);
  expect(shownPaneMutes()).toContain(key("w1:p2"));
});

it("drops a read of the list that a newer change overtook, and tells nobody of one that found nothing new", async () => {
  otherPcMutesTold(id, { revision: 2, muted_panes: [] });
  const old = Promise.withResolvers<Response>();
  answer = () => old.promise;
  const reading = readOtherPcMutes(id);
  otherPcMutesTold(id, { revision: 3, muted_panes: ["w1:p1"] });
  old.resolve(Response.json({ revision: 2, settings: {}, muted_panes: [] }));
  await reading;
  expect(shownPaneMutes()).toContain(key("w1:p1"));
  let told = 0;
  const stop = subscribeShownPaneMutes(() => { told += 1; });
  answer = () => Response.json({ revision: 3, settings: {}, muted_panes: ["w1:p1"] });
  await readOtherPcMutes(id);
  stop();
  expect(told).toBe(0);
});

it("reads the list again with each roster read, also after a read of it failed", async () => {
  const page = openPage();
  jest.useFakeTimers();
  const stream: EventSourceLike & { readyState: number } = { readyState: 0, onopen: null, onmessage: null, onerror: null, addEventListener: () => {}, close: () => {} };
  const silent = { readyState: 0, bufferedAmount: 0, binaryType: "arraybuffer", send: () => {}, close: () => {}, addEventListener: () => {}, removeEventListener: () => {} } as unknown as WebSocketLike;
  const lists = [new Response(null, { status: 502 }), ...[["w1:p1"], ["w1:p2"]].map((muted_panes, index) => Response.json({ revision: index + 1, settings: {}, muted_panes }))];
  const transport = { ...getTransport(), openSocket: () => silent, openEventSource: () => stream, fetch: async () => Response.json({ machines: [{ ...row(), id: "local", snapshot: null }] }) } as unknown as OtherPcTransport;
  setTransport({ ...transport, fetch: async (input) => (input === `/api/machines/${id}/preferences` ? lists.shift() : undefined) ?? new Response(null, { status: 502 }) } as Transport);
  let rostered = Promise.withResolvers<void>();
  const stop = pagePcDeps().events(id, transport, { live: () => {}, machines: () => { rostered.resolve(); }, message: () => {}, polling: () => {} });
  try {
    jest.advanceTimersByTime(5_000);
    stream.readyState = 2;
    stream.onerror?.(new Event("error"));
    await rostered.promise;
    for (const pane of ["w1:p1", "w1:p2"]) {
      const { promise, resolve } = Promise.withResolvers<void>();
      const off = subscribeShownPaneMutes(resolve);
      rostered = Promise.withResolvers<void>();
      jest.advanceTimersByTime(5_000);
      await rostered.promise;
      await promise;
      off();
      expect(shownPaneMutes()).toContain(key(pane));
    }
  } finally { stop(); jest.useRealTimers(); await page.close(); }
});
