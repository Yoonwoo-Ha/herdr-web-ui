import { afterEach, expect, it, jest, spyOn } from "bun:test";
import { act } from "react";
import type { OwnJoinRequest, PendingKey, RemotePairingRequest } from "../shared/machines.ts";
import type { DeviceRole } from "../shared/access.ts";
import { App } from "./App.tsx";
import { DEVICE_NOTICE_FEATURE, DeviceNoticeWire, NOTICE_SNAPSHOT } from "./lib/deviceNoticeWire.fixture.ts";
import { GhosttyTerminal } from "./lib/ghostty/terminal.ts";
import { MachineSessionRegistry } from "./lib/machineSession.ts";
import { openPage, type Page } from "./lib/page.fixture.ts";
import { SettingsProvider } from "./lib/settings.ts";
import { storeSelection } from "./lib/useSplitView.ts";
import { backoffDelay } from "./lib/ws.ts";

let closeFixture: (() => Promise<void>) | undefined;
afterEach(async () => {
  jest.useRealTimers();
  await closeFixture?.();
  closeFixture = undefined;
});

async function withPendingDevices(
  options: { readonly decline?: () => Promise<Response>; readonly role?: () => DeviceRole; readonly ownJoins?: () => Response | Promise<Response>; readonly remoteDecision?: (body: unknown) => Response },
  check: (fixture: { readonly page: Page; readonly laptop: DeviceNoticeWire }) => void | Promise<void>,
) {
  const originals = new Map<string, PropertyDescriptor | undefined>();
  const install = (key: string, value: unknown): void => {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  };
  const location = new URL("http://localhost:4880/");
  const page = openPage(location.href);
  const matchMedia = () => Object.assign(new EventTarget(), { matches: false });
  const localWires: DeviceNoticeWire[] = [];
  class Wire extends DeviceNoticeWire {
    constructor(url: string) {
      super(url);
      const id = new URL(url, location).searchParams.get("machine_id") ?? "local";
      if (id === "local") localWires.push(this);
    }
  }
  Object.defineProperty(page.window, "matchMedia", { configurable: true, value: matchMedia });
  page.window.happyDOM.setViewport({ width: 1440, height: 900 });
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, value: "visible" });
  Object.defineProperty(page.window.document, "hasFocus", { configurable: true, value: () => true });
  Object.defineProperty(page.window.navigator, "languages", { configurable: true, value: ["en-US"] });
  Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "Test" });
  Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
  Object.defineProperty(page.window.navigator, "onLine", { configurable: true, value: true });
  install("localStorage", page.window.localStorage);
  install("sessionStorage", page.window.sessionStorage);
  install("location", page.window.location);
  install("history", page.window.history);
  install("matchMedia", matchMedia);
  install("HTMLElement", page.window.HTMLElement);
  install("Node", page.window.Node);
  install("requestAnimationFrame", page.window.requestAnimationFrame.bind(page.window));
  install("cancelAnimationFrame", page.window.cancelAnimationFrame.bind(page.window));
  install("MutationObserver", class { observe() {} disconnect() {} });
  install("ResizeObserver", class { observe() {} disconnect() {} });
  install("__HERDR_TEST_HOOKS__", false);
  install("WebSocket", Wire);
  install("EventSource", class extends EventTarget { close() {} });
  install("fetch", async (input: string | URL, init?: RequestInit) => {
    const { pathname } = new URL(input, location);
    if (pathname === "/api/devices/pending/decline" && options.decline !== undefined) return options.decline();
    if (pathname === "/api/relay/joins" && options.ownJoins !== undefined) return options.ownJoins();
    if (pathname === "/api/relay/pairing" && options.remoteDecision !== undefined) return options.remoteDecision(JSON.parse(String(init?.body)));
    if (pathname === "/api/health") return Response.json({
      auth: { required: false, authenticated: true, role: options.role?.() ?? "drive", ...(options.ownJoins === undefined ? {} : { via: "local" }) },
      web_ui: { boot_id: null, revision: null },
    });
    if (pathname === "/api/machines") return Response.json({ machines: [
      { id: "local", name: "Laptop", kind: "local", enabled: true, state: "connected", error: null, snapshot: NOTICE_SNAPSHOT },
    ] });
    return new Response(null, { status: 404 });
  });
  // The fixture has no panes; do not start the placeholder terminal's WASM engine.
  const terminal = spyOn(GhosttyTerminal.prototype, "open").mockImplementation(() => {});
  const sessions = spyOn(MachineSessionRegistry.prototype, "peek").mockImplementation(function (this: MachineSessionRegistry, id) {
    const session = this.get(id);
    session.connect();
    return session;
  });
  closeFixture = async () => {
    await page.close();
    terminal.mockRestore();
    sessions.mockRestore();
    for (const [key, previous] of originals) {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    }
  };
  storeSelection("local", null);
  await page.render(<SettingsProvider><App /></SettingsProvider>);
  const laptop = localWires.at(-1);
  if (laptop === undefined) throw new Error("Local App socket not connected");
  await act(async () => { laptop.open(); laptop.snapshot(); });
  await check({ page, get laptop() { return localWires.at(-1) ?? laptop; } });
}

it("shows the three numbers sent by the connected PC and answers only with the chosen number", async () => {
  const sent: unknown[] = [];
  await withPendingDevices({ remoteDecision: (body) => { sent.push(body); return Response.json({ ok: true }); } }, async ({ page, laptop }) => {
    const request: RemotePairingRequest = { id: "waiting", label: "New browser", intent: "pc", choices: ["012345", "222222", "333333"], expires_at: new Date(Date.now() + 90_000).toISOString(), key: "new-key" };
    const find = () => page.window.document.querySelector('[role="alertdialog"]');
    const tell = (pairings: RemotePairingRequest[]) => laptop.read({ type: "machine-event", event: { type: "remote-pairings", pairings } });
    expect(find()).toBeNull();
    await act(async () => {
      laptop.snapshot([DEVICE_NOTICE_FEATURE, "machine-events"]);
      tell([request]);
    });
    const dialog = find();
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("New browser");
    const choices = [...dialog!.querySelectorAll("button")].filter((button) => button.hasAttribute("aria-pressed"));
    expect(choices.map((button) => button.textContent?.replace(/\s/g, ""))).toEqual(request.choices);
    const approve = [...dialog!.querySelectorAll("button")].find((button) => button.textContent === "Approve")!;
    expect(approve.disabled).toBe(true);
    await act(async () => { choices[0]!.click(); });
    expect(approve.disabled).toBe(false);
    await act(async () => { approve.click(); });
    expect(sent).toEqual([{ id: request.id, decision: "approve", digits: "012345" }]);
    await act(async () => { tell([]); });
    expect(find()).toBeNull();
  });
});

/**
 * What the PC answers a pick it does not take, with the read of that answer's body told: what the page makes of the
 * answer follows in the same turn, so a test waits for the read and for no time.
 */
function refusal(status: number, code: string): { readonly answer: () => Response; readonly read: Promise<void> } {
  const read = Promise.withResolvers<void>();
  const answer = (): Response => {
    const response = Response.json({ error: { code, message: `The PC said ${code}.` } }, { status });
    const json = response.json.bind(response);
    response.json = () => json().finally(read.resolve);
    return response;
  };
  return { answer, read: read.promise };
}

/** The card of a device waiting at the connected PC, on a page that may approve it: what is told, drawn, picked and pressed. */
const remoteRequest = (page: Page, laptop: DeviceNoticeWire) => {
  const card = () => page.window.document.querySelector('[role="alertdialog"]');
  const tell = (ids: string[], key = "new-key") => laptop.read({ type: "machine-event", event: { type: "remote-pairings", pairings: ids.map((id): RemotePairingRequest => ({
    id, label: "New browser", intent: "pc", choices: ["012345", "222222", "333333"], expires_at: new Date(Date.now() + 90_000).toISOString(), key,
  })) } });
  return {
    card,
    refused: () => [...page.window.document.querySelectorAll('[data-testid="remote-pairing-refused"]')],
    /** `key`: the asking device's key; another device may carry the same browser name */
    ask: (id: string, key?: string) => act(async () => { tell([id], key); }),
    gone: () => act(async () => { tell([]); }),
    /** Picks the first number and presses Approve; `read` is the PC's answer being read, when the page reads it. */
    approve: async (read?: Promise<void>) => {
      const buttons = [...card()!.querySelectorAll("button")];
      await act(async () => { buttons.find((button) => button.hasAttribute("aria-pressed"))!.click(); });
      await act(async () => { buttons.find((button) => button.textContent === "Approve")!.click(); await read; });
    },
  };
};

async function withRemoteRequest(answers: (() => Response)[], check: (fixture: ReturnType<typeof remoteRequest>) => Promise<void>) {
  await withPendingDevices({ remoteDecision: () => answers.shift()!() }, async ({ page, laptop }) => {
    await act(async () => { laptop.snapshot([DEVICE_NOTICE_FEATURE, "machine-events"]); });
    await check(remoteRequest(page, laptop));
  });
}

it("closes the card on a wrong pick and leaves a line that names the device it turned away", async () => {
  const wrong = refusal(409, "wrong_digits");
  await withRemoteRequest([wrong.answer], async ({ card, refused, ask, gone, approve }) => {
    await ask("waiting");
    expect(refused()).toHaveLength(0);
    await approve(wrong.read);
    // the refusal alone closes the card: the PC's list without the request need not have come yet
    expect(card()).toBeNull();
    expect(refused().map((line) => line.textContent?.includes("New browser"))).toEqual([true]);
    await gone();
    expect(card()).toBeNull();
    expect(refused()).toHaveLength(1);
    await act(async () => { refused()[0]!.querySelector("button")!.click(); });
    expect(refused()).toHaveLength(0);
  });
});

it("keeps the card up, with its own error and no such line, when the PC refuses for another reason", async () => {
  const failed = refusal(404, "relay_pairing_gone");
  await withRemoteRequest([failed.answer], async ({ card, refused, ask, approve }) => {
    await ask("waiting");
    await approve(failed.read);
    expect(card()).not.toBeNull();
    expect(card()!.querySelector('[role="alert"]')).not.toBeNull();
    expect(refused()).toHaveLength(0);
  });
});

it("takes that line away once the same device is approved on its next try", async () => {
  const wrong = refusal(409, "wrong_digits");
  await withRemoteRequest([wrong.answer, () => Response.json({ ok: true, device_id: "new-device" })], async ({ card, refused, ask, approve }) => {
    await ask("waiting");
    await approve(wrong.read);
    expect(refused()).toHaveLength(1);
    await ask("again");
    expect(card()).not.toBeNull();
    await approve();
    expect(refused()).toHaveLength(0);
  });
});

it("takes that line away when the same browser tries again with a new key and is approved", async () => {
  const wrong = refusal(409, "wrong_digits");
  await withRemoteRequest([wrong.answer, () => Response.json({ ok: true, device_id: "new-device" })], async ({ refused, ask, approve }) => {
    await ask("waiting");
    await approve(wrong.read);
    expect(refused()).toHaveLength(1);
    // Try again on the new device makes a new key: what stays the same is the name it shows
    await ask("again", "retry-key");
    await approve();
    expect(refused()).toHaveLength(0);
  });
});

it.each(["local link reconnects", "page becomes visible"])("#4457: shows a waiting local pairing without the next poll when the %s", async (trigger) => {
  jest.useFakeTimers();
  let waiting: readonly OwnJoinRequest[] = [];
  await withPendingDevices({ ownJoins: () => Response.json({ joins: waiting }) }, async (fixture) => {
    const { page, laptop } = fixture;
    const cards = () => page.container.querySelectorAll('[data-testid="relay-pairing-prompt"][data-own-window="join"]');
    expect(cards()).toHaveLength(0);
    if (trigger === "local link reconnects") {
      await act(async () => { laptop.close(); jest.advanceTimersByTime(backoffDelay(0)); });
      expect(fixture.laptop).not.toBe(laptop);
    } else {
      Object.defineProperty(page.window.document, "hidden", { configurable: true, value: true });
      await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    }
    waiting = [{ id: "waiting-join", label: "Phone", digits: "123456", asked_at: new Date().toISOString(), left_ms: 60_000 }];
    await act(async () => {
      if (trigger === "local link reconnects") fixture.laptop.open();
      else {
        Object.defineProperty(page.window.document, "hidden", { configurable: true, value: false });
        page.window.document.dispatchEvent(new page.window.Event("visibilitychange"));
      }
    });
    expect([...cards()].map((card) => card.querySelector(".relay-pairing-digits")?.textContent?.replace(/\s/g, ""))).toEqual(["123456"]);
  });
});

it.each([
  ["locked before reconnect", "locked", true],
  ["locked while reconnect read is pending", "locked", false],
  ["own window refusal while reconnect read is pending", "own_window_required", false],
] as const)("#4457: a waiting local pairing still appears after %s", async (_scenario, code, answerBeforeReconnect) => {
  jest.useFakeTimers();
  let readJoins: () => Response | Promise<Response> = () => Response.json({ joins: [] });
  await withPendingDevices({ ownJoins: () => readJoins() }, async (fixture) => {
    const { page, laptop } = fixture;
    await act(async () => { laptop.close(); jest.advanceTimersByTime(backoffDelay(0)); });
    expect(fixture.laptop).not.toBe(laptop);
    const visibility = Promise.withResolvers<Response>();
    const reconnect = Promise.withResolvers<Response>();
    let reconnectReads = 0;
    readJoins = () => visibility.promise;
    const show = () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); };
    const refuse = () => { visibility.resolve(Response.json({ error: { code } }, { status: 403 })); };
    await act(async () => { show(); });
    if (answerBeforeReconnect) await act(async () => { refuse(); });
    readJoins = () => { reconnectReads++; return reconnect.promise; };
    await act(async () => { fixture.laptop.open(); });
    if (!answerBeforeReconnect) await act(async () => { refuse(); });
    await act(async () => {
      reconnect.resolve(Response.json({ joins: [{ id: "waiting-join", label: "Phone", digits: "123456", asked_at: new Date().toISOString(), left_ms: 60_000 }] }));
    });
    const card = '[data-testid="relay-pairing-prompt"][data-own-window="join"]';
    expect(reconnectReads).toBe(1);
    expect([...page.container.querySelectorAll(card)].map((node) => node.querySelector(".relay-pairing-digits")?.textContent?.replace(/\s/g, ""))).toEqual(["123456"]);
    readJoins = () => Response.json({ joins: [] });
    await act(async () => { show(); });
    expect(page.container.querySelectorAll(card)).toHaveLength(0);
  });
});

it("T71, T72: a delayed decline reply cannot restore a key removed by a newer PC event", async () => {
  const reply = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  await withPendingDevices({ decline: () => { started.resolve(); return reply.promise; } }, async ({ page, laptop }) => {
    const first: PendingKey = { id: "first", label: "Phone", fingerprint: "AB12-CD34", via: "relay", redeemed_at: "2026-11-20T04:00:00.000Z", slots: { used: 1, of: 5 } };
    const second: PendingKey = { ...first, id: "second", label: "Tablet" };
    const declines = () => [...page.container.querySelectorAll("button")].filter((button) => button.textContent === "Decline");
    await act(async () => {
      laptop.snapshot([DEVICE_NOTICE_FEATURE, "machine-events"]);
      laptop.read({ type: "machine-event", event: { type: "pending-redemptions", pending: [first, second] } });
    });
    const [decline] = declines();
    expect(declines()).toHaveLength(2);
    if (decline === undefined) throw new TypeError("Missing Decline button");
    await act(async () => { decline.click(); await started.promise; });

    await act(async () => { laptop.read({ type: "machine-event", event: { type: "pending-redemptions", pending: [] } }); });
    expect(declines()).toHaveLength(0);
    await act(async () => { reply.resolve(Response.json({ pending: [second] })); });
    expect(declines()).toHaveLength(0);
  });
});

it("T71, T72: losing drive clears the waiting keys without needing another PC event", async () => {
  let role: DeviceRole = "drive";
  await withPendingDevices({ role: () => role }, async ({ page, laptop }) => {
    const pending: PendingKey = { id: "waiting", label: "Phone", fingerprint: "AB12-CD34", via: "relay", redeemed_at: "2026-11-20T04:00:00.000Z", slots: { used: 1, of: 5 } };
    const declines = () => [...page.container.querySelectorAll("button")].filter((button) => button.textContent === "Decline");
    await act(async () => {
      laptop.snapshot([DEVICE_NOTICE_FEATURE, "machine-events"]);
      laptop.read({ type: "machine-event", event: { type: "pending-redemptions", pending: [pending] } });
    });
    expect(declines()).toHaveLength(1);

    await act(async () => { role = "watch"; page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    expect(declines()).toHaveLength(0);
    await act(async () => { laptop.read({ type: "machine-event", event: { type: "pending-redemptions", pending: [pending] } }); });
    await act(async () => { role = "drive"; page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    expect(declines()).toHaveLength(0);
  });
});
