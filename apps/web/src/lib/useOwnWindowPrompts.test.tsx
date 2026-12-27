import { afterEach, beforeEach, expect, it, jest } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";

import { TAILNET_NODE_ROUTES } from "../../../../packages/protocol/tailnet-nodes.ts";
import type { PromptPairing } from "../components/RelayPairingPrompt.tsx";
import { nativeTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import { useOwnWindowPrompts } from "./useOwnWindowPrompts.ts";

const TAILNET = { pending: { id: "nPhone1CNTRL", hostname: "pixel", login: "owner@example.com", asked_at: "2026-11-21T00:00:00.000Z" }, nodes: [] };
let tailnet: () => Response | Promise<Response> = () => Response.json(TAILNET);
let tailnetReads = 0;

beforeEach(() => {
  tailnetReads = 0;
  tailnet = () => Response.json(TAILNET);
  page = openPage();
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: false });
  setTransport({ ...nativeTransport, fetch: (async (input: string | URL | Request) => {
    const path = new URL(String(input), "http://127.0.0.1:7317").pathname;
    if (path === TAILNET_NODE_ROUTES.list) { tailnetReads++; return tailnet(); }
    return Response.json({ error: { code: "not_found", message: "no" } }, { status: 404 });
  }) as typeof nativeTransport.fetch });
});
const settle = (): Promise<void> => act(async () => { for (let turn = 0; turn < 10; turn++) await Promise.resolve(); });

let page: Page;
let prompts: readonly PromptPairing[] = [];
function Probe({ ownWindow = true, unlocked = true, machineSessions }: { ownWindow?: boolean; unlocked?: boolean; machineSessions?: MachineSessionRegistry }) {
  ({ prompts } = useOwnWindowPrompts({ ownWindow, unlocked, ...(machineSessions === undefined ? {} : { machineSessions }) }));
  return null;
}

/** The local link's "opened again" signal (WsClient.onBeforeReplay), told by the test. */
const replays = new Set<() => void>();
const sessionIds: string[] = [];
const sessions = { get: (id: string) => (sessionIds.push(id), { socket: { onBeforeReplay: (handler: () => void) => { replays.add(handler); return () => { replays.delete(handler); }; } } }) } as unknown as MachineSessionRegistry;
const show = (): Promise<void> => act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
  setTransport(nativeTransport);
});

it("puts a removed Tailscale device on this PC's own window alone, with its node id and login", async () => {
  await page.render(createElement(Probe, {}));
  await settle();
  expect(prompts.find((prompt) => prompt.own_window === "tailnet")).toMatchObject({ id: `nPhone1CNTRL-${TAILNET.pending.asked_at}`, label: "pixel", digits: "nPhone1CNTRL", login: "owner@example.com" });
  await page.render(createElement(Probe, { ownWindow: false }));
  expect(prompts.filter((prompt) => prompt.own_window === "tailnet")).toEqual([]);
});

it("reads the removed Tailscale device skipped while hidden at once when the page shows again", async () => {
  jest.useFakeTimers();
  await page.render(createElement(Probe, {}));
  await settle();
  expect(tailnetReads).toBe(1);
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: true });
  await act(async () => { jest.advanceTimersByTime(3_000); });
  await settle();
  expect(tailnetReads).toBe(1);
  Object.defineProperty(page.window.document, "hidden", { configurable: true, value: false });
  await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  await settle();
  expect(tailnetReads).toBe(2);
});

it("reads the removed Tailscale device again when this PC's local link opens again", async () => {
  jest.useFakeTimers();
  sessionIds.length = 0;
  await page.render(createElement(Probe, { machineSessions: sessions }));
  await settle();
  expect(tailnetReads).toBe(1);
  await act(async () => { for (const replay of replays) replay(); });
  await settle();
  expect(tailnetReads).toBe(2);
  expect(new Set(sessionIds)).toEqual(new Set(["local"]));
  await page.render(null);
  expect(replays.size).toBe(0);
});

it("listens to the local link a lock replaced, once the window is unlocked again", async () => {
  jest.useFakeTimers();
  await page.render(createElement(Probe, { machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(1);
  // a lock closes every socket (useCloseSessionsWhenLocked): nothing listens to the closed one
  await page.render(createElement(Probe, { unlocked: false, machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(0);
  await page.render(createElement(Probe, { machineSessions: sessions }));
  await settle();
  expect(replays.size).toBe(1);
  const before = tailnetReads;
  await act(async () => { for (const replay of replays) replay(); });
  await settle();
  expect(tailnetReads).toBe(before + 1);
  await page.render(null);
});

it("never brings back a removed Tailscale device with an older answer once a newer read found it decided", async () => {
  const late = Promise.withResolvers<Response>();
  tailnet = () => tailnetReads === 1 ? late.promise : Response.json({ pending: null, nodes: [] });
  jest.useFakeTimers();
  await page.render(createElement(Probe, {}));
  await settle();
  await show();
  await settle();
  expect(tailnetReads).toBe(2);
  await act(async () => { late.resolve(Response.json(TAILNET)); });
  await settle();
  expect(prompts.filter((prompt) => prompt.own_window === "tailnet")).toEqual([]);
});
