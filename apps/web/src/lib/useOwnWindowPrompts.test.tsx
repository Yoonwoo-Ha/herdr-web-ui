import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";

import type { RelayPairingRequest } from "../../../../packages/protocol/machines.ts";
import { TAILNET_NODE_ROUTES } from "../../../../packages/protocol/tailnet-nodes.ts";
import { ADDED_POLL_MS } from "./useRelay.ts";
import { useOwnJoins } from "../components/OwnJoins.tsx";
import type { PromptPairing } from "../components/RelayPairingPrompt.tsx";
import { nativeTransport, setTransport } from "./transport.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { useOwnWindowPrompts } from "./useOwnWindowPrompts.ts";

const JOINS = [{ id: "join-1", label: "Phone", digits: "123456", left_ms: 60_000 }, { id: "join-2", label: "Galaxy", left_ms: 60_000 }];
const TAILNET = { pending: { id: "nPhone1CNTRL", hostname: "pixel", login: "owner@example.com", asked_at: "2026-11-21T00:00:00.000Z" }, nodes: [] };
// the real useOwnJoins and useTailnetNodes read these through the app's transport: no module of theirs is replaced, so
// other files in the same process still get the real ones.
let joinReads = 0;
let joinStatus = 200;
/** What GET of the Tailscale devices answers: TAILNET unless a test says otherwise. */
let tailnet: () => Response | Promise<Response> = () => Response.json(TAILNET);
let tailnetReads = 0;
beforeEach(() => {
  joinReads = 0;
  joinStatus = 200;
  tailnetReads = 0;
  tailnet = () => Response.json(TAILNET);
  page = openPage();
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: false });
  setTransport({ ...nativeTransport, fetch: (async (input: string | URL | Request) => {
    const path = new URL(String(input), "http://127.0.0.1:7317").pathname;
    if (path === "/api/relay/joins") {
      joinReads++;
      return joinStatus === 200 ? Response.json({ joins: JOINS })
        : Response.json({ error: { code: "unavailable", message: "Local pairing requests are unavailable" } }, { status: joinStatus });
    }
    if (path === TAILNET_NODE_ROUTES.list) { tailnetReads++; return tailnet(); }
    return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
  }) as typeof nativeTransport.fetch });
});
const settle = (): Promise<void> => act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); });

let page: Page;
let prompts: readonly PromptPairing[] = [];
function Probe({ pairings, ownWindow = true, unlocked = true, machineSessions }: { pairings: readonly RelayPairingRequest[]; ownWindow?: boolean; unlocked?: boolean; machineSessions?: MachineSessionRegistry }) {
  ({ prompts } = useOwnWindowPrompts(pairings, [], { ownWindow, unlocked, ...(machineSessions === undefined ? {} : { machineSessions }) }));
  return null;
}

/** The local link's "opened again" signal (WsClient.onBeforeReplay), told by the test. */
const replays = new Set<() => void>();
const sessionIds: string[] = [];
const sessions = { get: (id: string) => (sessionIds.push(id), { socket: { onBeforeReplay: (handler: () => void) => { replays.add(handler); return () => { replays.delete(handler); }; } } }) } as unknown as MachineSessionRegistry;
const reads = (): readonly number[] => [joinReads, tailnetReads];
const show = (): Promise<void> => act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
  setTransport(nativeTransport);
});

it("keeps a first join's deadline when an unrelated update rebuilds the prompts", async () => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-11-21T00:00:00Z"));
  await page.render(createElement(Probe, { pairings: [] }));
  await settle();
  const first = prompts.find((prompt) => prompt.id === "join-1")?.expires_at;
  expect(first).toBe("2026-11-21T00:01:00.000Z");
  jest.setSystemTime(new Date("2026-11-21T00:00:02Z"));
  await page.render(createElement(Probe, { pairings: [] }));
  expect(prompts.find((prompt) => prompt.id === "join-1")?.expires_at).toBe(first);
});

it("puts a removed Tailscale device on this PC's own window alone, with its node id and login", async () => {
  await page.render(createElement(Probe, { pairings: [] }));
  await settle();
  expect(prompts.find((prompt) => prompt.own_window === "tailnet")).toMatchObject({ id: "nPhone1CNTRL", label: "pixel", digits: "nPhone1CNTRL", login: "owner@example.com" });
  await page.render(createElement(Probe, { pairings: [], ownWindow: false }));
  expect(prompts.filter((prompt) => prompt.own_window === "tailnet")).toEqual([]);
});

it("ignores a legacy member approval without digits and reads local requests only while unlocked", async () => {
  await page.render(createElement(Probe, { pairings: [] }));
  await settle();
  expect(prompts.filter((prompt) => prompt.own_window !== "tailnet").map((prompt) => prompt.id)).toEqual(["join-1"]);
  const reads = joinReads;
  await page.render(createElement(Probe, { pairings: [], unlocked: false }));
  await settle();
  expect(joinReads).toBe(reads);
  expect(prompts.filter((prompt) => prompt.own_window === "join")).toEqual([]);
});

it.each([403, 404, 405])("silently stops reading local pairing requests after HTTP %i", async (status) => {
  jest.useFakeTimers();
  joinStatus = status;
  let joins: ReturnType<typeof useOwnJoins> | undefined;
  function JoinProbe() {
    joins = useOwnJoins(true, 0, sessions);
    return null;
  }
  const warn = spyOn(console, "warn");
  try {
    await page.render(createElement(JoinProbe));
    await settle();
    expect(joinReads).toBe(1);
    await act(async () => { jest.advanceTimersByTime(ADDED_POLL_MS * 2); });
    await show();
    await act(async () => { for (const replay of replays) replay(); });
    await settle();
    expect(joinReads).toBe(1);
    expect(joins).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

it("reads the joins and the removed Tailscale device skipped while hidden at once when the page shows again", async () => {
  jest.useFakeTimers();
  await page.render(createElement(Probe, { pairings: [] }));
  await settle();
  expect(reads()).toEqual([1, 1]);
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: true });
  await act(async () => { jest.advanceTimersByTime(3_000); });
  await settle();
  expect(reads()).toEqual([1, 1]);
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: false });
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  await settle();
  expect(reads()).toEqual([2, 2]);
});

it("reads the joins and the removed Tailscale device again when this PC's local link opens again", async () => {
  jest.useFakeTimers();
  sessionIds.length = 0;
  await page.render(createElement(Probe, { pairings: [], machineSessions: sessions }));
  await settle();
  expect(reads()).toEqual([1, 1]);
  await act(async () => { for (const replay of replays) replay(); });
  await settle();
  expect(reads()).toEqual([2, 2]);
  expect(new Set(sessionIds)).toEqual(new Set(["local"]));
  await page.render(null);
  expect(replays.size).toBe(0);
});

it("listens to the local link a lock replaced, once the window is unlocked again", async () => {
  jest.useFakeTimers();
  await page.render(createElement(Probe, { pairings: [], machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(2);
  // a lock closes every socket (useCloseSessionsWhenLocked): nothing listens to the closed one
  await page.render(createElement(Probe, { pairings: [], unlocked: false, machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(0);
  await page.render(createElement(Probe, { pairings: [], machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(2);
  const before = reads();
  await act(async () => { for (const replay of replays) replay(); });
  await settle();
  expect(reads()).toEqual(before.map((count) => count + 1));
  await page.render(null);
});

it("never brings back a removed Tailscale device with an older answer once a newer read found it decided", async () => {
  const late = Promise.withResolvers<Response>();
  tailnet = () => tailnetReads === 1 ? late.promise : Response.json({ pending: null, nodes: [] });
  jest.useFakeTimers();
  await page.render(createElement(Probe, { pairings: [] }));
  await settle();
  await show();
  await settle();
  expect(tailnetReads).toBe(2);
  await act(async () => { late.resolve(Response.json(TAILNET)); });
  await settle();
  expect(prompts.filter((prompt) => prompt.own_window === "tailnet")).toEqual([]);
});

