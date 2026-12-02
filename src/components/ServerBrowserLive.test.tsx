import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { getTransport, setTransport, type Transport, type WebSocketLike } from "../lib/transport.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { MachineSessionsProvider } from "../lib/machineSessionContext.tsx";
import type { MachineSessionRegistry } from "../lib/machineSession.ts";
import { MAX_UPLOAD_BYTES, UPLOAD_CHUNK_BYTES } from "../../shared/browser-input.ts";
import { LIMITS_V1 } from "../../shared/relay-mux.ts";
import type { ServerMessage } from "../../shared/protocol.ts";
import { ServerBrowserLive } from "./ServerBrowserLive.tsx";

let page: Page;
let before: Transport;
let sockets: FakeSocket[];

/** the PC's live socket as the page sees it: what it was sent, and a way to speak for the PC */
class FakeSocket {
  readonly CONNECTING = 0 as const; readonly OPEN = 1 as const; readonly CLOSING = 2 as const; readonly CLOSED = 3 as const;
  readyState = 1;
  bufferedAmount = 0;
  binaryType: BinaryType = "blob";
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly sent: string[] = [];
  constructor(readonly url: string) {}
  send(data: unknown) { this.sent.push(String(data)); }
  close() { this.readyState = 3; }
  addEventListener() {}
  removeEventListener() {}
  dispatchEvent() { return true; }
  async tell(data: string | ArrayBuffer) { await act(async () => { this.onmessage?.(new MessageEvent("message", { data })); }); }
}

const tab = { id: "T1", title: "Ovis test shop", address: "http://shop.localhost:47812/", owner: "p1", agent: "claude" };
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer;
const render = () => page.render(createElement(SettingsProvider, { children: createElement(ServerBrowserLive, { machineId: "p620", pcName: "P620", tab, onClose: () => {} }) }));

beforeEach(() => {
  page = openPage();
  sockets = [];
  before = getTransport();
  setTransport({ ...before, openSocket: (url: string) => { const socket = new FakeSocket(url); sockets.push(socket); return socket as unknown as WebSocketLike; } });
});

afterEach(async () => {
  setTransport(before);
  await page.close();
});

test("watches another PC's tab through this server, acking each picture drawn where the PC asks for acks", async () => {
  await render();
  const [socket] = sockets;
  expect(new URL(socket!.url).pathname + new URL(socket!.url).search).toBe("/api/machines/p620/browser/live?tab=T1");
  expect(page.one(".browser-panel-holder").textContent).toContain("Claude Code is using it · P620");
  await socket!.tell(JSON.stringify({ type: "hello", ack: true }));
  await socket!.tell(jpeg());
  const picture = page.one<HTMLImageElement>(".browser-panel-live");
  expect(picture.src).toStartWith("blob:");
  await act(async () => { picture.dispatchEvent(new page.window.Event("load") as unknown as Event); });
  expect(socket!.sent).toEqual([JSON.stringify({ type: "ack" })]);
});

test("says nothing per picture through the relay, goes on after a pause with Keep watching, and says why a watch ended", async () => {
  await render();
  const [socket] = sockets;
  await socket!.tell(JSON.stringify({ type: "hello", ack: false }));
  await socket!.tell(jpeg());
  await act(async () => { page.one(".browser-panel-live").dispatchEvent(new page.window.Event("load") as unknown as Event); });
  expect(socket!.sent).toEqual([]);
  await socket!.tell(JSON.stringify({ type: "paused", reason: "idle" }));
  // a picture still on its way when the PC paused leaves Keep watching where it is
  await socket!.tell(jpeg());
  await act(async () => { page.one<HTMLButtonElement>(".browser-panel-holder button").click(); });
  expect(socket!.sent).toEqual([JSON.stringify({ type: "resume" })]);
  expect(page.container.querySelector(".browser-panel-holder button")).toBeNull();
  await socket!.tell(JSON.stringify({ type: "ended", reason: "time" }));
  expect(page.one('[role="status"]').textContent).toBe("Watching stopped after 30 minutes.");
});

test("closes the watch while the page is hidden, and opens a new one when it shows again", async () => {
  await render();
  const visibility = Object.getOwnPropertyDescriptor(page.window.document, "visibilityState");
  const setShown = async (state: "hidden" | "visible") => {
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => state });
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
  };
  try {
    await setShown("hidden");
    expect(sockets.map((socket) => socket.readyState)).toEqual([3]);
    await setShown("visible");
    expect(sockets.map((socket) => socket.readyState)).toEqual([3, 1]);
  } finally {
    if (visibility) Object.defineProperty(page.window.document, "visibilityState", visibility);
  }
});

test("hears nothing more from a watch it left: a late word of the closed one changes nothing", async () => {
  await render();
  const visibility = Object.getOwnPropertyDescriptor(page.window.document, "visibilityState");
  try {
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => "visible" });
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    const [left] = sockets;
    await left!.tell(JSON.stringify({ type: "ended", reason: "busy" }));
    expect(page.container.querySelector('[role="status"]')).toBeNull();
  } finally {
    if (visibility) Object.defineProperty(page.window.document, "visibilityState", visibility);
  }
});

/** the PC's /ws socket as taking its browser's tab speaks to it: what it was sent, and a way to speak for the PC */
function pcSocket() {
  const handlers = new Set<(message: ServerMessage) => void>();
  const sent: unknown[] = [];
  let heard: ((input: unknown) => void) | null = null;
  /** the next input sent, once it is */
  const next = () => new Promise<unknown>((told) => { heard = told; });
  const socket = {
    controlsBrowser: () => true,
    on: (handler: (message: ServerMessage) => void) => { handlers.add(handler); return () => handlers.delete(handler); },
    browserControl: (tab: string, action: string) => sent.push({ [action]: tab }),
    browserInput: (_tab: string, input: unknown) => { sent.push(input); heard?.(input); heard = null; },
  };
  const tell = (message: ServerMessage) => act(async () => { for (const handler of handlers) handler(message); });
  return { socket, sent, tell, next };
}

async function renderControlled(pc: ReturnType<typeof pcSocket>) {
  const sessions = { peek: (id: string) => id === "p620" ? { socket: pc.socket } : undefined, retainMachines: () => {}, closeAll: () => {} } as unknown as MachineSessionRegistry;
  await page.render(createElement(MachineSessionsProvider, { machineIds: [], sessions, children: createElement(SettingsProvider, { children: createElement(ServerBrowserLive, { machineId: "p620", pcName: "P620", tab, onClose: () => {} }) }) }));
}

const holderButton = () => [...page.container.querySelectorAll<HTMLButtonElement>(".browser-panel-holder .btn")].at(-1)!;

test("takes the tab with Take control, sends a press at its place on the picture and Korean composed here, and gives it back with Stop", async () => {
  const pc = pcSocket();
  await renderControlled(pc);
  await sockets[0]!.tell(jpeg());
  // a 1280 by 800 page drawn whole in a 640 by 600 panel: 640 by 400, from the top
  const picture = page.one<HTMLImageElement>(".browser-panel-live");
  Object.defineProperties(picture, { naturalWidth: { value: 1280 }, naturalHeight: { value: 800 } });
  picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 600, right: 640, bottom: 600, x: 0, y: 0, toJSON: () => ({}) });
  expect(holderButton().textContent).toBe("Take control");
  await act(async () => { holderButton().click(); });
  expect(pc.sent).toEqual([{ take: "T1" }]);
  await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
  expect(page.one(".browser-panel-holder").textContent).toContain("You have control · the agent waits");

  const layer = page.one(".browser-panel-input");
  layer.setPointerCapture = () => {};
  const keys = page.one<HTMLTextAreaElement>(".browser-panel-keys");
  await act(async () => {
    for (const type of ["pointerdown", "pointerup"]) layer.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, clientX: 320, clientY: 100, button: 0, pointerId: 1 }) as unknown as Event);
    // happy-dom's composition events keep no `data` of their own, which a browser's input method always gives
    const composed = (type: string, data: string) => Object.defineProperty(new page.window.CompositionEvent(type, { bubbles: true }), "data", { value: data }) as unknown as Event;
    keys.dispatchEvent(composed("compositionupdate", "하"));
    keys.dispatchEvent(composed("compositionend", "한"));
    for (const type of ["keydown", "keyup"]) keys.dispatchEvent(new page.window.KeyboardEvent(type, { bubbles: true, key: "Enter", code: "Enter" }) as unknown as Event);
  });
  const press = { x: 0.5, y: 0.25, button: "left", clicks: 1, modifiers: 0 };
  expect(pc.sent.slice(1)).toEqual([
    { kind: "mouse", type: "pressed", ...press }, { kind: "mouse", type: "released", ...press },
    { kind: "compose", text: "하", start: 1, end: 1 }, { kind: "insert", text: "한" },
    { kind: "key", type: "down", key: "Enter", code: "Enter", text: "", modifiers: 0 }, { kind: "key", type: "up", key: "Enter", code: "Enter", text: "", modifiers: 0 },
  ]);
  await act(async () => { holderButton().click(); });
  expect(pc.sent.at(-1)).toEqual({ give: "T1" });
});

test("pastes this device's text into the tab, and says so instead of sending a paste whose message is past what the relay carries", async () => {
  const pc = pcSocket();
  await renderControlled(pc);
  await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
  const keys = page.one<HTMLTextAreaElement>(".browser-panel-keys");
  const paste = (text: string) => act(async () => {
    keys.dispatchEvent(Object.defineProperty(new page.window.Event("paste", { bubbles: true, cancelable: true }), "clipboardData", { value: { getData: () => text } }) as unknown as Event);
  });
  const fits = "x".repeat(LIMITS_V1.max_ws_message_bytes - 100);
  await paste(fits);
  expect(pc.sent.at(-1)).toEqual({ kind: "insert", text: fits });
  expect(page.container.querySelector('[role="alert"]')).toBeNull();
  const sent = pc.sent.length;
  // well under the limit as text, over it as the message: each quote mark is escaped
  await paste('"'.repeat(LIMITS_V1.max_ws_message_bytes * 0.6));
  expect(pc.sent.length).toBe(sent);
  expect(page.container.querySelector('[role="alert"]')).not.toBeNull();
  // the next paste that goes takes the notice away
  await paste("short");
  expect(pc.sent.at(-1)).toEqual({ kind: "insert", text: "short" });
  expect(page.container.querySelector('[role="alert"]')).toBeNull();
});

test("lets go where the pointer left the picture, and scrolls the page for a finger that swipes while a tap still clicks", async () => {
  const pc = pcSocket();
  await renderControlled(pc);
  await sockets[0]!.tell(jpeg());
  const picture = page.one<HTMLImageElement>(".browser-panel-live");
  Object.defineProperties(picture, { naturalWidth: { value: 1280 }, naturalHeight: { value: 800 } });
  picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 600, right: 640, bottom: 600, x: 0, y: 0, toJSON: () => ({}) });
  await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
  const layer = page.one(".browser-panel-input");
  layer.setPointerCapture = () => {};
  const pointer = (type: string, clientX: number, clientY: number, pointerType = "mouse") =>
    layer.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, clientX, clientY, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, pointerType }) as unknown as Event);
  await act(async () => {
    pointer("pointerdown", 320, 100);
    // let go below the drawn page (400 tall): the press is let go of at its bottom edge
    pointer("pointerup", 320, 500);
  });
  expect(pc.sent.slice(-2)).toEqual([
    { kind: "mouse", type: "pressed", x: 0.5, y: 0.25, button: "left", clicks: 1, modifiers: 0 },
    { kind: "mouse", type: "released", x: 0.5, y: 1, button: "left", clicks: 1, modifiers: 0 },
  ]);
  const before = pc.sent.length;
  await act(async () => {
    pointer("pointerdown", 320, 300, "touch");
    pointer("pointermove", 320, 250, "touch");
    pointer("pointerup", 320, 250, "touch");
  });
  // a finger drawn 50 px up on a page drawn at half its size: the page scrolls 100 px down, and nothing is pressed
  expect(pc.sent.slice(before)).toEqual([{ kind: "wheel", x: 0.5, y: 0.625, dx: 0, dy: 100, modifiers: 0 }]);
  const tapped = pc.sent.length;
  await act(async () => {
    pointer("pointerdown", 160, 100, "touch");
    pointer("pointerup", 160, 100, "touch");
  });
  expect(pc.sent.slice(tapped).map((input) => (input as { type: string }).type)).toEqual(["pressed", "released"]);
});

test("moves the mouse over the page with no button down, a while apart, so a hover menu opens; off the picture it sends nothing", async () => {
  const pc = pcSocket();
  await renderControlled(pc);
  await sockets[0]!.tell(jpeg());
  const picture = page.one<HTMLImageElement>(".browser-panel-live");
  Object.defineProperties(picture, { naturalWidth: { value: 1280 }, naturalHeight: { value: 800 } });
  picture.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 600, right: 640, bottom: 600, x: 0, y: 0, toJSON: () => ({}) });
  await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
  const layer = page.one(".browser-panel-input");
  const hover = (clientX: number, clientY: number) => layer.dispatchEvent(new page.window.PointerEvent("pointermove", { bubbles: true, clientX, clientY, button: -1, buttons: 0, pointerId: 1, pointerType: "mouse" }) as unknown as Event);
  const before = pc.sent.length;
  const moved = pc.next();
  await act(async () => {
    // below the drawn page (400 tall): nothing
    hover(320, 500);
    hover(160, 100);
    hover(320, 200);
  });
  // the last place of the moves made within one wait goes, once
  expect(await moved).toEqual({ kind: "mouse", type: "moved", x: 0.5, y: 0.5, button: "none", clicks: 0, modifiers: 0 });
  expect(pc.sent.length).toBe(before + 1);
  layer.setPointerCapture = () => {};
  // a move still waiting when a button goes down is sent before the press, as a move with no button
  const pressed = pc.sent.length;
  await act(async () => {
    hover(160, 100);
    layer.dispatchEvent(new page.window.PointerEvent("pointerdown", { bubbles: true, clientX: 320, clientY: 100, button: 0, buttons: 1, pointerId: 1, pointerType: "mouse" }) as unknown as Event);
  });
  expect(pc.sent.slice(pressed)).toEqual([
    { kind: "mouse", type: "moved", x: 0.25, y: 0.25, button: "none", clicks: 0, modifiers: 0 },
    { kind: "mouse", type: "pressed", x: 0.5, y: 0.25, button: "left", clicks: 1, modifiers: 0 },
  ]);
  // a move left behind when the mouse goes off the picture is never sent
  const up = (type: string) => layer.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, clientX: 320, clientY: 100, button: 0, buttons: type === "pointerup" ? 0 : 1, pointerId: 1, pointerType: "mouse" }) as unknown as Event);
  await act(async () => { up("pointerup"); });
  const left = pc.sent.length;
  await act(async () => {
    hover(160, 100);
    hover(320, 500);
    up("pointerdown");
  });
  expect(pc.sent.slice(left).map((input) => (input as { type: string }).type)).toEqual(["pressed"]);
});

test("gives the tab back when its view closes while Take control is still unanswered, so the agent does not wait for nobody", async () => {
  const pc = pcSocket();
  await renderControlled(pc);
  await act(async () => { holderButton().click(); });
  expect(pc.sent).toEqual([{ take: "T1" }]);
  await page.render(createElement("div"));
  expect(pc.sent).toEqual([{ take: "T1" }, { give: "T1" }]);
});

test("opens this device's picker once for a page's chooser: drawing the tab again or hiding the page for the picker opens no second one", async () => {
  const pc = pcSocket();
  const opened = spyOn(page.window.HTMLInputElement.prototype, "click");
  const visibility = Object.getOwnPropertyDescriptor(page.window.document, "visibilityState");
  try {
    await renderControlled(pc);
    await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
    await pc.tell({ type: "browser-file-chooser", tab: "T1", ticket: "K", multiple: false });
    expect(opened).toHaveBeenCalledTimes(1);
    // a second open of the same input cuts off the picker on screen, whose files then reach nothing (Chrome on Android)
    await sockets[0]!.tell(jpeg());
    await sockets[0]!.tell(jpeg());
    Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { page.window.document.dispatchEvent(new page.window.Event("visibilitychange")); });
    expect(opened).toHaveBeenCalledTimes(1);
    // a new chooser of the page opens the picker again
    await pc.tell({ type: "browser-file-chooser", tab: "T1", ticket: "L", multiple: false });
    expect(opened).toHaveBeenCalledTimes(2);
  } finally {
    opened.mockRestore();
    if (visibility) Object.defineProperty(page.window.document, "visibilityState", visibility);
  }
});

test("sends the files a page's chooser asks for in chunks under its ticket, and refuses more than 200 MB before sending any", async () => {
  const pc = pcSocket();
  const asked: string[] = [];
  const fetch = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
    const body = init?.body;
    asked.push(`${init?.method} ${String(input)} ${typeof body === "string" ? body : (body as Blob).size}`);
    return new Response(null, { status: 204 });
  }, { preconnect: globalThis.fetch.preconnect }));
  try {
    await renderControlled(pc);
    await pc.tell({ type: "browser-control", tab: "T1", holder: "you" });
    await pc.tell({ type: "browser-file-chooser", tab: "T1", ticket: "K", multiple: true });
    expect(page.container.textContent).toContain("The page asks for files.");
    const picker = page.one<HTMLInputElement>('input[type="file"]');
    const pick = async (files: File[]) => {
      Object.defineProperty(picker, "files", { configurable: true, value: files });
      await act(async () => { picker.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event); });
    };
    const huge = new page.window.File(["x"], "huge.bin") as unknown as File;
    Object.defineProperty(huge, "size", { value: MAX_UPLOAD_BYTES + 1 });
    await pick([huge]);
    expect(asked).toEqual([]);
    expect(page.one('[role="alert"]').textContent).toBe("At most 200 MB of files can be sent.");

    await pick([new page.window.File([new Uint8Array(UPLOAD_CHUNK_BYTES + 1)], "big.bin") as unknown as File, new page.window.File([], "empty.txt") as unknown as File]);
    const files = "/api/machines/p620/browser/tabs/T1/files";
    expect(asked).toEqual([
      `PUT ${files}/0?ticket=K&name=big.bin&offset=0 ${UPLOAD_CHUNK_BYTES}`,
      `PUT ${files}/0?ticket=K&name=big.bin&offset=${UPLOAD_CHUNK_BYTES} 1`,
      `PUT ${files}/1?ticket=K&name=empty.txt&offset=0 0`,
      `POST ${files}?ticket=K ${JSON.stringify({ sizes: [UPLOAD_CHUNK_BYTES + 1, 0] })}`,
    ]);
    expect(page.container.textContent).not.toContain("The page asks for files.");
  } finally {
    fetch.mockRestore();
  }
});
