import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "./page.fixture.ts";
import type { MachineSessionRegistry } from "./machineSession.ts";
import {
  SERVER_BROWSER_DISABLED_POLL_MS,
  SERVER_BROWSER_POLL_MS,
  serverBrowserName,
  serverBrowserPicture,
  serverBrowserTabs,
  useServerBrowserTabs,
} from "./serverBrowser.ts";
import { SettingsProvider, useSettings } from "./settings.ts";
import { getTransport, setTransport } from "./transport.ts";

let page: Page;
let savedTransport: ReturnType<typeof getTransport>;

beforeEach(() => {
  page = openPage();
  savedTransport = getTransport();
  jest.useFakeTimers();
});

afterEach(async () => {
  jest.useRealTimers();
  setTransport(savedTransport);
  await page.close();
  jest.restoreAllMocks();
});

function hostingSessions(machineId: string): MachineSessionRegistry {
  const socket = {
    hostsBrowser: () => true,
    offersBrowserDownload: () => false,
    on: () => () => {},
  };
  return {
    peek: (id: string) => id === machineId ? { socket } : undefined,
    retainMachines: () => {},
    closeAll: () => {},
  } as unknown as MachineSessionRegistry;
}

let turnOn: (() => void) | null = null;

function Harness({ machineId, sessions }: { machineId: string; sessions: MachineSessionRegistry }) {
  const state = useServerBrowserTabs(machineId, sessions);
  const { update } = useSettings();
  turnOn = () => update({ builtInBrowser: true });
  return createElement("output", null, state === null ? "none" : String(state.tabs.length));
}

const render = () => page.render(createElement(SettingsProvider, null, createElement(Harness, { machineId: "p620", sessions: hostingSessions("p620") })));

async function flushMicrotasks(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number): Promise<void> {
  await act(async () => { jest.advanceTimersByTime(ms); });
  await flushMicrotasks();
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const turnedOff = () => json(404, { error: { code: "no_server_browser", message: "This PC runs no browser of its own" } });
const answer = (path: string) => path.endsWith("browser/tabs")
  ? json(200, { tabs: [{ id: "t1", title: "Docs", address: "https://example.com/" }] })
  : json(200, { results: [] });

test("drains 404 no_server_browser bodies and backs off polling to SERVER_BROWSER_DISABLED_POLL_MS", async () => {
  const responses: Response[] = [];
  const requested: string[] = [];
  setTransport({
    ...savedTransport,
    fetch: async (input) => {
      requested.push(String(input));
      const response = turnedOff();
      responses.push(response);
      return response;
    },
  });

  await render();
  await flushMicrotasks();

  expect(requested).toHaveLength(2);
  expect(responses.every((response) => response.bodyUsed)).toBe(true);
  expect(page.one("output").textContent).toBe("none");

  await advance(SERVER_BROWSER_DISABLED_POLL_MS - 1);
  expect(requested).toHaveLength(2);

  await advance(1);
  expect(requested).toHaveLength(4);
  expect(responses.every((response) => response.bodyUsed)).toBe(true);
});

test("drains non-JSON error response bodies and keeps polling at SERVER_BROWSER_POLL_MS", async () => {
  const responses: Response[] = [];
  let calls = 0;
  setTransport({
    ...savedTransport,
    fetch: async () => {
      calls += 1;
      const response = new Response("Bad Gateway", { status: 502, headers: { "content-type": "text/plain" } });
      responses.push(response);
      return response;
    },
  });

  await render();
  await flushMicrotasks();
  expect(calls).toBe(2);
  expect(responses.every((response) => response.bodyUsed)).toBe(true);

  await advance(SERVER_BROWSER_POLL_MS);
  expect(calls).toBe(4);
  expect(responses.every((response) => response.bodyUsed)).toBe(true);
});

test("a read that never settles does not stop the next ones", async () => {
  let calls = 0;
  setTransport({ ...savedTransport, fetch: () => { calls += 1; return new Promise<Response>(() => {}); } });

  await render();
  await flushMicrotasks();
  expect(calls).toBe(2);

  await advance(SERVER_BROWSER_POLL_MS);
  expect(calls).toBe(4);
});

test("a read slower than the poll is still shown", async () => {
  setTransport({
    ...savedTransport,
    fetch: (input) => new Promise<Response>((resolve) => { setTimeout(() => resolve(answer(String(input))), SERVER_BROWSER_POLL_MS * 1.5); }),
  });

  await render();
  await advance(SERVER_BROWSER_POLL_MS * 1.5);
  expect(page.one("output").textContent).toBe("1");
});

test("an older read answering last does not replace the newer one's tabs", async () => {
  const pending: ((response: Response) => void)[] = [];
  let on = false;
  setTransport({
    ...savedTransport,
    fetch: (input) => on ? Promise.resolve(answer(String(input))) : new Promise<Response>((resolve) => { pending.push(resolve); }),
  });

  await render();
  await flushMicrotasks();
  expect(pending).toHaveLength(2);

  // the browser was turned on meanwhile: the next read lists its tab
  on = true;
  await advance(SERVER_BROWSER_POLL_MS);
  expect(page.one("output").textContent).toBe("1");

  for (const resolve of pending) resolve(turnedOff());
  await flushMicrotasks();
  expect(page.one("output").textContent).toBe("1");
});

test("turning the browser on in Settings reads its tabs at once instead of after the slower wait", async () => {
  let on = false;
  let calls = 0;
  setTransport({
    ...savedTransport,
    fetch: async (input) => { calls += 1; return on ? answer(String(input)) : turnedOff(); },
  });

  await render();
  await flushMicrotasks();
  expect(calls).toBe(2);
  expect(page.one("output").textContent).toBe("none");

  on = true;
  await act(async () => { turnOn?.(); });
  await flushMicrotasks();
  expect(calls).toBe(4);
  expect(page.one("output").textContent).toBe("1");

  // and is read every few seconds again from then on
  await advance(SERVER_BROWSER_POLL_MS);
  expect(calls).toBe(6);
});

test("serverBrowserPicture cancels unread bodies on non-OK and non-JPEG responses", async () => {
  let cancelled = 0;
  const makeResponse = (status: number, contentType: string) => new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("not a jpeg"));
        controller.close();
      },
      cancel() {
        cancelled += 1;
      },
    }),
    { status, headers: { "content-type": contentType } },
  );

  let mode = 0;
  setTransport({
    ...savedTransport,
    fetch: async () => mode === 0 ? makeResponse(404, "application/json") : makeResponse(200, "text/plain"),
  });

  expect(await serverBrowserPicture("p620", "t1")).toBeNull();
  mode = 1;
  expect(await serverBrowserPicture("p620", "t1")).toBeNull();
  await Promise.resolve();
  expect(cancelled).toBe(2);
});

test("reads the person's own browser a PC names beside its agents' tabs, and none from a server that names none", () => {
  const tabs = [{ id: "T1", title: "Shop", address: "https://shop.example/", owner: null, agent: "claude" }];
  expect(serverBrowserName({ tabs, browser: "ego lite" })).toBe("ego lite");
  // the Ovis browser, an older server that does not say, and what is no name
  for (const answer of [{ tabs, browser: null }, { tabs }, { tabs, browser: "" }, { tabs, browser: 7 }, { tabs, browser: { name: "Chrome" } }, null, "ego lite"]) expect(serverBrowserName(answer)).toBeNull();
  // the tabs are read the same with or without it
  expect(serverBrowserTabs({ tabs, browser: "ego lite" })).toEqual(serverBrowserTabs({ tabs }));
});
