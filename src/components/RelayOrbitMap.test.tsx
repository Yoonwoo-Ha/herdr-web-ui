import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, jest, mock, spyOn } from "bun:test";
import { act, Profiler, useState } from "react";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import type { HerdrPane, RelayStatus } from "../../shared/protocol.ts";
import { SEOUL_RELAY } from "../../shared/relay-regions.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { createDeviceListStore, RelayOrbitDialog, RelayOrbitMap, useOrbitSelection, type RelayOrbitMapProps } from "./RelayOrbitMap.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";
import { MyPcRow } from "./SettingsDevicesPage.tsx";

const pane = (agent: string, status: HerdrPane["agent_status"]): HerdrPane => ({
  pane_id: `${agent}-${status}`,
  workspace_id: "ws-1",
  tab_id: "tab-1",
  terminal_id: "term-1",
  focused: false,
  revision: 1,
  agent,
  display_agent: agent,
  agent_status: status,
});

const localPc = { id: "local", kind: "local", name: "home-server", enabled: true, state: "connected", snapshot: null, error: null } as unknown as Machine;
const gpuPc = {
  id: "gpu-box",
  kind: "relay",
  name: "gpu-box",
  enabled: true,
  state: "connected",
  route: "relay",
  relay: { server_id: "a".repeat(32), relay: SEOUL_RELAY },
  snapshot: { workspaces: [], panes: [pane("Claude", "working")] },
  error: null,
} as unknown as Machine;

const iphone: PairedDevice = {
  id: "dev-iphone",
  label: "iPhone 16",
  role: "drive",
  created_at: "2026-12-01T00:00:00Z",
  last_seen_at: "2026-12-06T00:00:00Z",
  current: true,
  via_relay: true,
  connection: { route: "relay", relay: SEOUL_RELAY, rtt_ms: 22, since: "2026-12-06T00:00:00Z" },
};

const lanPhone: PairedDevice = {
  id: "dev-lan",
  label: "iPhone · Safari",
  role: "drive",
  created_at: "2026-12-01T00:00:00Z",
  last_seen_at: "2026-12-06T00:59:30Z",
  current: true,
  via_relay: true,
  connection: { route: "lan", rtt_ms: 4, since: "2026-12-06T00:00:00Z" },
};

const relayStatus: RelayStatus = {
  phase: "online",
  relay: SEOUL_RELAY,
  app: "https://app.ovis.sh",
  sessions: 2,
  blocked: null,
  error: null,
};

const STYLES_CSS = readFileSync(join(import.meta.dir, "..", "styles.css"), "utf8");
const SETTINGS_DIALOG_CSS = readFileSync(join(import.meta.dir, "SettingsDialog.css"), "utf8");
const ORBIT_MAP_CSS = readFileSync(join(import.meta.dir, "RelayOrbitDialog.css"), "utf8");

function resolveCssInt(value: string): number {
  const plain = Number(value);
  if (Number.isFinite(plain)) return plain;
  // happy-dom resolves var(--z-modal) inside calc(...) without folding the arithmetic.
  const sum = /^calc\(\s*(-?\d+)\s*\+\s*(-?\d+)\s*\)$/.exec(value.trim());
  if (sum) return Number(sum[1]) + Number(sum[2]);
  return Number.NaN;
}

const DOM_GLOBALS = ["Element", "HTMLElement", "SVGElement", "requestAnimationFrame"] as const;
let page: Page;
let savedGlobals: Map<string, PropertyDescriptor | undefined>;

beforeEach(() => {
  page = openPage();
  savedGlobals = new Map(DOM_GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  for (const name of DOM_GLOBALS) {
    const value = name === "requestAnimationFrame" ? page.window.requestAnimationFrame.bind(page.window) : page.window[name];
    Object.defineProperty(globalThis, name, { configurable: true, value });
  }
});

afterEach(async () => {
  await page.close();
  for (const [name, descriptor] of savedGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});

type RowProps = Partial<Omit<RelayOrbitMapProps, "devices">>;
/** The row over the given devices, held outside the page's state as the page holds them. */
const map = ({ devices = [iphone], ...props }: RowProps & { readonly devices?: readonly PairedDevice[] } = {}) => {
  const list = createDeviceListStore();
  list.set(devices);
  return <RelayOrbitMap machines={[localPc, gpuPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={() => {}} {...props} />;
};
const opener = () => document.querySelector<HTMLButtonElement>('[data-testid="relay-orbit-open"]');
const dialog = () => document.querySelector<HTMLElement>('[data-testid="relay-orbit-fullscreen"]');
/** Presses the row's button and waits, as the row does, for the map's own chunk. */
const openMap = () => act(async () => { opener()!.click(); await RelayOrbitDialog.preload(); });
const closeMap = () => act(async () => { window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event); });
const node = (id: string) => document.querySelector<SVGGElement>(`[data-orbit-node="${id}"]`)!;
const pick = (id: string) => act(async () => { node(id).dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event); });

/** The device list and the map's row as the page wires them: the map draws what the list read. */
function ListAndMap(props: RowProps) {
  const [list] = useState(createDeviceListStore);
  const [selected, select] = useOrbitSelection();
  return (
    <div className="settings-dialog">
      <DevicesPanel auth={null} onDevices={list.set} selectedDeviceId={selected?.kind === "device" ? selected.id : null} />
      <RelayOrbitMap machines={[localPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={selected} onSelectTarget={select} {...props} />
    </div>
  );
}
const agentsSwitch = () => dialog()!.querySelector<HTMLButtonElement>('[role="switch"]')!;
const pulsing = () => document.querySelectorAll(".is-pulsing").length;

/** GET /api/devices answered by the test, one read at a time. */
function heldDeviceReads() {
  const reads: { answer(devices: PairedDevice[]): void; fail(): void }[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation(Object.assign(async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
    if (!url.pathname.endsWith("/api/devices")) return new Response(null, { status: 404 });
    return new Promise<Response>((resolve, reject) => {
      reads.push({ answer: (devices) => resolve(Response.json({ devices })), fail: () => reject(new Error("network down")) });
    });
  }, { preconnect: globalThis.fetch.preconnect }));
  return { reads, restore: () => spy.mockRestore() };
}

it("draws no row while only this PC exists", async () => {
  await page.render(<SettingsProvider>{map({ machines: [localPc], devices: [] })}</SettingsProvider>);
  expect(opener()).toBeNull();
});

it("draws one row and nothing of the map until its button is pressed, with agents and motion off until switched on", async () => {
  await page.render(<SettingsProvider>{map()}</SettingsProvider>);
  expect(opener()).not.toBeNull();
  expect(document.querySelector(".relay-orbit-svg")).toBeNull();

  await openMap();
  expect(document.querySelectorAll("[data-orbit-node]")).toHaveLength(2);
  expect(document.querySelectorAll(".relay-orbit-agent-circle")).toHaveLength(0);
  expect(agentsSwitch().getAttribute("aria-checked")).toBe("false");
  expect(pulsing()).toBe(0);

  await act(async () => { agentsSwitch().click(); });
  expect(agentsSwitch().getAttribute("aria-checked")).toBe("true");
  expect(document.querySelectorAll(".relay-orbit-agent-circle")).toHaveLength(1);
  expect(pulsing()).toBe(1);
});

it("shows the agents without any pulse under reduced motion, and stops the pulse while the page is hidden", async () => {
  const realMatchMedia = window.matchMedia;
  let reduced = true;
  window.matchMedia = ((query: string) => ({
    matches: reduced && query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    await page.render(<SettingsProvider>{map()}</SettingsProvider>);
    await openMap();
    await act(async () => { agentsSwitch().click(); });
    expect(document.querySelectorAll(".relay-orbit-agent-circle")).toHaveLength(1);
    expect(pulsing()).toBe(0);

    reduced = false;
    await page.render(null);
    await page.render(<SettingsProvider>{map()}</SettingsProvider>);
    await openMap();
    await act(async () => { agentsSwitch().click(); });
    expect(pulsing()).toBe(1);

    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { document.dispatchEvent(new page.window.Event("visibilitychange") as unknown as Event); });
    expect(pulsing()).toBe(0);
    expect(document.querySelectorAll(".relay-orbit-agent-circle")).toHaveLength(1);
  } finally {
    window.matchMedia = realMatchMedia;
    if (visibility) Object.defineProperty(document, "visibilityState", visibility);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

it("activates nodes via standalone click, pointer tap, or keyboard, and suppresses post-drag click", async () => {
  const selected = mock(() => {});
  await page.render(<SettingsProvider>{map({ onSelectTarget: selected })}</SettingsProvider>);
  await openMap();

  const node = document.querySelector<SVGGElement>('[data-orbit-node="machine:gpu-box"]')!;

  // Standalone click (e.g., assistive tech invoking click() directly without pointer events).
  await act(async () => {
    node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
  expect(selected).toHaveBeenCalledTimes(1);
  expect(selected).toHaveBeenLastCalledWith({ kind: "machine", id: "gpu-box" });

  // Pointer tap (pointerdown -> pointerup -> browser click): selects once, not twice.
  selected.mockClear();
  await act(async () => {
    node.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 1, clientX: 100, clientY: 100, bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 1, clientX: 101, clientY: 101, bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
  expect(selected).toHaveBeenCalledTimes(1);

  // Pointer drag past slop followed by synthetic click: suppresses selection.
  selected.mockClear();
  await act(async () => {
    node.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 2, clientX: 100, clientY: 100, bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.PointerEvent("pointermove", { button: 0, pointerId: 2, clientX: 140, clientY: 100, bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 2, clientX: 140, clientY: 100, bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
  expect(selected).toHaveBeenCalledTimes(0);

  // A subsequent standalone click still selects once (drag suppression never leaks).
  await act(async () => {
    node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
  });
  expect(selected).toHaveBeenCalledTimes(1);

  // Keyboard Enter and Space each activate once.
  selected.mockClear();
  await act(async () => {
    node.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }) as unknown as Event);
    node.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: " ", bubbles: true }) as unknown as Event);
  });
  expect(selected).toHaveBeenCalledTimes(2);
});

it("shows the picked node in the open map only, above Settings over a preview, and Escape gives the keyboard back to its button", async () => {
  const style = document.createElement("style");
  style.textContent = [STYLES_CSS, SETTINGS_DIALOG_CSS, ORBIT_MAP_CSS].join("\n");
  document.head.appendChild(style);
  await page.render(
    <SettingsProvider>
      <div className="modal-scrim settings-over-preview" data-testid="settings-scrim">
        {map({ selectedTarget: { kind: "device", id: "dev-iphone" } })}
      </div>
    </SettingsProvider>,
  );
  expect(document.querySelector('[data-testid="orbit-inspector"]')).toBeNull();

  await openMap();
  const inspector = document.querySelector('[data-testid="orbit-inspector"]');
  expect(inspector?.textContent).toContain("iPhone 16");
  expect(inspector?.textContent).toContain("22 ms");

  // The map must sit above .settings-over-preview so Settings never traps its close button.
  const scrimZ = resolveCssInt(window.getComputedStyle(document.querySelector<HTMLElement>('[data-testid="settings-scrim"]')!).zIndex);
  const mapZ = resolveCssInt(window.getComputedStyle(dialog()!).zIndex);
  expect(Number.isFinite(scrimZ)).toBe(true);
  expect(mapZ).toBeGreaterThan(scrimZ);

  await act(async () => {
    window.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }) as unknown as Event);
  });
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(opener());
});

it("does not draw direct edges or ready dots for unverified devices and reconnecting PCs", async () => {
  const reconnectingPc = { id: "ssh-1", kind: "ssh", name: "build-box", enabled: true, state: "reconnecting", snapshot: null, error: null } as unknown as Machine;
  const oldBrowser: PairedDevice = { id: "dev-chrome", label: "Chrome", role: "drive", created_at: "2026-10-01T00:00:00Z", last_seen_at: "2026-11-01T00:00:00Z", current: false };
  const withheldPhone: PairedDevice = { id: "dev-watch-phone", label: "iPhone · Safari", role: "drive", created_at: "2026-12-01T00:00:00Z", last_seen_at: "2026-12-05T00:00:00Z", current: false, via_relay: true };
  await page.render(
    <SettingsProvider>
      {map({ machines: [localPc, reconnectingPc], devices: [oldBrowser, withheldPhone], watching: true, selectedTarget: { kind: "device", id: "dev-chrome" } })}
    </SettingsProvider>,
  );
  await openMap();

  expect(document.querySelector(".relay-orbit-summary")?.textContent).toBe("0 of 3 connected");
  expect(document.querySelectorAll(".relay-orbit-edge.is-direct")).toHaveLength(0);
  expect(document.querySelectorAll(".relay-orbit-edge.is-unknown")).toHaveLength(2);
  expect(document.querySelectorAll(".relay-orbit-edge.is-checking")).toHaveLength(1);
  expect(document.querySelectorAll('.relay-orbit-status[data-state="ready"]')).toHaveLength(0);
  const inspector = document.querySelector('[data-testid="orbit-inspector"]')!;
  expect(inspector.textContent).toContain("Last seen");
  expect(inspector.querySelector(".status-dot")).toBeNull();
});

it("resumes returning a dragged node to its orbit if tapped mid-animation, while still selecting it once", async () => {
  const selected = mock(() => {});
  await page.render(<SettingsProvider>{map({ onSelectTarget: selected })}</SettingsProvider>);
  await openMap();

  const frames: FrameRequestCallback[] = [];
  const origRaf = window.requestAnimationFrame;
  const origCaf = window.cancelAnimationFrame;
  let rafId = 0;
  window.requestAnimationFrame = ((cb: FrameRequestCallback) => {
    frames.push(cb);
    return ++rafId;
  }) as typeof window.requestAnimationFrame;
  window.cancelAnimationFrame = (() => {}) as typeof window.cancelAnimationFrame;

  try {
    const node = document.querySelector<SVGGElement>('[data-orbit-node="machine:gpu-box"]')!;
    const restTransform = node.getAttribute("transform")!;

    // Drag the node off its orbit and release to start the spring return.
    await act(async () => {
      node.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 10, clientX: 100, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.PointerEvent("pointermove", { button: 0, pointerId: 10, clientX: 160, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 10, clientX: 160, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
    });
    expect(selected).toHaveBeenCalledTimes(0);
    expect(node.getAttribute("transform")).not.toBe(restTransform);

    // Run one animation frame so it is mid-return, then tap without moving.
    let now = 16;
    await act(async () => { frames.shift()?.(now); });
    expect(node.getAttribute("transform")).not.toBe(restTransform);

    await act(async () => {
      node.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 11, clientX: 140, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 11, clientX: 140, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event);
    });
    expect(selected).toHaveBeenCalledTimes(1);

    // Advance frames until the resumed spring settles completely back at rest.
    for (let i = 0; i < 200 && frames.length > 0; i++) {
      now += 16;
      const next = frames.shift()!;
      await act(async () => { next(now); });
    }
    expect(node.getAttribute("transform")).toBe(restTransform);

    // Overlapping second touch on another node while dragging the first must NOT strand the first node.
    const secondNode = document.querySelector<SVGGElement>('[data-orbit-node="device:dev-iphone"]')!;
    const secondRest = secondNode.getAttribute("transform")!;
    await act(async () => {
      node.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 20, clientX: 100, clientY: 100, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.PointerEvent("pointermove", { button: 0, pointerId: 20, clientX: 160, clientY: 100, bubbles: true }) as unknown as Event);
      secondNode.dispatchEvent(new page.window.PointerEvent("pointerdown", { button: 0, pointerId: 21, clientX: 50, clientY: 50, bubbles: true }) as unknown as Event);
      secondNode.dispatchEvent(new page.window.PointerEvent("pointermove", { button: 0, pointerId: 21, clientX: 90, clientY: 50, bubbles: true }) as unknown as Event);
      node.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 20, clientX: 160, clientY: 100, bubbles: true }) as unknown as Event);
      secondNode.dispatchEvent(new page.window.PointerEvent("pointerup", { button: 0, pointerId: 21, clientX: 90, clientY: 50, bubbles: true }) as unknown as Event);
    });
    expect(secondNode.getAttribute("transform")).toBe(secondRest);
    for (let i = 0; i < 200 && frames.length > 0; i++) {
      now += 16;
      const next = frames.shift()!;
      await act(async () => { next(now); });
    }
    expect(node.getAttribute("transform")).toBe(restTransform);
  } finally {
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCaf;
  }
});

it("closes with its row when the roster empties, and stays closed when a node comes back", async () => {
  const draw = (machines: readonly Machine[]) => page.render(<SettingsProvider>{map({ machines, devices: [] })}</SettingsProvider>);

  await draw([localPc, gpuPc]);
  await openMap();
  expect(dialog()).not.toBeNull();

  await draw([localPc]);
  expect([opener(), dialog()]).toEqual([null, null]);

  await draw([localPc, gpuPc]);
  expect(opener()).not.toBeNull();
  expect(dialog()).toBeNull();
});

it("is found by Settings search through its row, by its name and its words", async () => {
  const search = (words: readonly string[]) => page.render(<SettingsProvider><SettingsQuery.Provider value={words}>{map()}</SettingsQuery.Provider></SettingsProvider>);

  await search(["font", "size"]);
  expect(opener()).toBeNull();
  for (const words of [["topology"], ["connection", "map"]] as const) {
    await search(words);
    expect(opener()).not.toBeNull();
  }
});

it("draws only the nodes that fit and says how many it shows, with nothing in the drawing that is not a button", async () => {
  const many = Array.from({ length: 45 }, (_, index) => ({ id: `pc-${index}`, kind: "ssh", name: `pc-${index}`, enabled: true, state: "disconnected", snapshot: null, error: null }) as unknown as Machine);
  await page.render(<SettingsProvider>{map({ machines: [localPc, ...many], devices: [] })}</SettingsProvider>);
  await openMap();
  expect(document.querySelectorAll(".relay-orbit-node")).toHaveLength(40);
  expect(document.querySelectorAll('.relay-orbit-node:not([role="button"])')).toHaveLength(0);
  expect(document.querySelector(".relay-orbit-folded")?.textContent).toBe("40 of 45 shown");
});

it("draws each PC in the state its row of the list shows", async () => {
  const pcs = [
    { id: "ok", state: "connected" },
    { id: "starting", state: "connecting" },
    { id: "retry", state: "reconnecting" },
    { id: "refused", state: "reconnecting", error: "ssh: connect to host 10.0.0.9 port 22: Connection refused" },
    { id: "broken", state: "error" },
    { id: "old-bridge", state: "disconnected", action_required: "update_bridge" },
    { id: "signin", state: "reconnecting", action_required: "windows_login" },
    { id: "setup", state: "disconnected", action_required: "setup" },
  ].map((pc) => ({ kind: "ssh", name: pc.id, enabled: true, snapshot: null, error: null, ...pc }) as unknown as Machine);
  await page.render(
    <SettingsProvider>
      <ul>{pcs.map((machine) => <MyPcRow key={machine.id} machine={machine} outside={false} items={[]} />)}</ul>
      {map({ machines: [localPc, ...pcs], devices: [] })}
    </SettingsProvider>,
  );
  await openMap();
  const inList = Object.fromEntries(pcs.map((pc) => [pc.id, document.querySelector(`li[data-machine="${pc.id}"] .status-dot`)?.getAttribute("data-state")]));
  const inMap = Object.fromEntries(pcs.map((pc) => [pc.id, document.querySelector(`[data-orbit-node="machine:${pc.id}"] .relay-orbit-status`)?.getAttribute("data-state")]));
  expect(inMap).toEqual(inList);
  // the rows are not all in one state, so the comparison above covers each dot the list draws
  expect(new Set(Object.values(inList))).toEqual(new Set(["ready", "checking", "failed", "offline", "needs-you"]));
});

it("brings the picked node's row into view after the row is drawn as picked", async () => {
  const devices = heldDeviceReads();
  const scrolled: { device: string | null; picked: boolean; options: unknown }[] = [];
  page.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) {
    scrolled.push({ device: this.getAttribute("data-device"), picked: this.classList.contains("is-orbit-selected"), options });
  };
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    await openMap();
    expect(scrolled).toEqual([]);

    await pick("device:dev-lan");
    expect(scrolled).toEqual([{ device: "dev-lan", picked: true, options: { block: "nearest" } }]);
  } finally {
    devices.restore();
  }
});

it("keeps the list and the map as they were when a background read of the devices fails", async () => {
  const devices = heldDeviceReads();
  const row = () => document.querySelector<HTMLLIElement>('[data-device="dev-lan"]');
  const summary = () => document.querySelector(".relay-orbit-summary")?.textContent ?? "";
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    await openMap();
    const drawn = () => [summary(), row()?.textContent?.includes("Same Wi-Fi, direct"), document.querySelectorAll(".relay-orbit-edge.is-direct").length, document.querySelectorAll('.relay-orbit-status[data-state="ready"]').length];
    expect(drawn()).toEqual(["1 of 1 connected", true, 1, 1]);

    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { devices.reads.shift()!.fail(); });
    expect(drawn()).toEqual(["1 of 1 connected", true, 1, 1]);
    expect(row()!.textContent).toContain("4 ms");

    // the next good read is drawn, so the list was not simply frozen
    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { devices.reads.shift()!.answer([{ ...lanPhone, connection: { route: "lan", rtt_ms: 9, since: "2026-12-06T00:00:00Z" } }]); });
    expect(drawn()).toEqual(["1 of 1 connected", true, 1, 1]);
    expect(row()!.textContent).toContain("9 ms");
  } finally {
    devices.restore();
  }
});

const ownRelay = "wss://relay.example.org:8443";
const relayPhone = (id: string, relay: string, rtt_ms: number): PairedDevice => ({ ...iphone, id, label: id, current: false, connection: { route: "relay", relay, rtt_ms, since: "2026-12-06T00:00:00Z" } });

it("says of each device what its row of the list says, and shows no relay's address", async () => {
  const devices = heldDeviceReads();
  const farPc = { ...gpuPc, id: "far-box", name: "far-box", relay: { server_id: "c".repeat(32), relay: ownRelay } } as unknown as Machine;
  const list = [relayPhone("seoul", SEOUL_RELAY, 22), relayPhone("own", ownRelay, 31), lanPhone];
  try {
    await page.render(<SettingsProvider><ListAndMap machines={[localPc, farPc]} relayStatus={{ ...relayStatus, relay: ownRelay }} /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer(list); });
    await openMap();
    for (const device of list) {
      const inRow = document.querySelector(`[data-device="${device.id}"] .connection-text`)!.textContent!;
      const inMap = node(`device:${device.id}`).getAttribute("aria-label")!.slice(`${device.label}, `.length);
      expect([device.id, inRow.endsWith(inMap)]).toEqual([device.id, true]);
    }
    const shown = [dialog()!.textContent];
    for (const id of ["device:own", "machine:far-box"]) {
      await pick(id);
      shown.push(dialog()!.textContent);
    }
    expect(shown.filter((text) => /relay\.example\.org|wss:/.test(text ?? ""))).toEqual([]);
  } finally {
    devices.restore();
  }
});

it("looks at no PC's agents until the map is open", async () => {
  let looked = 0;
  // not enumerable: React's development build walks the props of a component it drew again to log what changed
  const watched = (): Machine => Object.defineProperty({ ...gpuPc }, "snapshot", { enumerable: false, get: () => { looked += 1; return gpuPc.snapshot; } });
  // no device: the row is there for the PC alone, so the roster is what it asks
  const draw = () => page.render(<SettingsProvider>{map({ machines: [localPc, watched()], devices: [] })}</SettingsProvider>);
  await draw();
  // a tick of the roster: the same PCs in a new list
  await draw();
  expect(opener()).not.toBeNull();
  expect(looked).toBe(0);

  await openMap();
  expect(looked).toBeGreaterThan(0);
});

it("hears of the devices from the list only when a read finds them changed", async () => {
  const devices = heldDeviceReads();
  const told = mock((_list: readonly PairedDevice[]) => {});
  const readAgain = () => act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
  try {
    await page.render(<SettingsProvider><DevicesPanel auth={null} onDevices={told} /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(told).toHaveBeenCalledTimes(1);

    await readAgain();
    await act(async () => { devices.reads.shift()!.answer([{ ...lanPhone }]); });
    await readAgain();
    await act(async () => { devices.reads.shift()!.fail(); });
    expect(told).toHaveBeenCalledTimes(1);

    await readAgain();
    await act(async () => { devices.reads.shift()!.answer([{ ...lanPhone, connection: { route: "lan", rtt_ms: 9, since: "2026-12-06T00:00:00Z" } }]); });
    expect(told).toHaveBeenCalledTimes(2);
    expect(told.mock.calls[1]![0][0]!.connection?.rtt_ms).toBe(9);
  } finally {
    devices.restore();
  }
});

it("draws neither the page nor the row again when the list reads its devices once more", async () => {
  const devices = heldDeviceReads();
  const drawn = { page: 0, row: 0 };
  function Page() {
    const [list] = useState(createDeviceListStore);
    drawn.page += 1;
    return (
      <>
        <DevicesPanel auth={null} onDevices={list.set} />
        <Profiler id="row" onRender={() => { drawn.row += 1; }}>
          <RelayOrbitMap machines={[localPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={() => {}} />
        </Profiler>
      </>
    );
  }
  try {
    await page.render(<SettingsProvider><Page /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(opener()).not.toBeNull();
    const before = { ...drawn };

    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { devices.reads.shift()!.answer([{ ...lanPhone, connection: { route: "lan", rtt_ms: 9, since: "2026-12-06T00:00:00Z" } }]); });
    // the list did draw what it read; nothing else did
    expect(document.querySelector('[data-device="dev-lan"]')!.textContent).toContain("9 ms");
    expect(drawn).toEqual(before);
  } finally {
    devices.restore();
  }
});

it("keeps its row, and the map if it is open, when a check of the devices fails", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([iphone]); });
    await act(async () => { document.querySelector<HTMLButtonElement>(".devices-check button")!.click(); });
    await openMap();
    await act(async () => { devices.reads.shift()!.fail(); });
    // the list is left empty, as before; the map goes on showing what was last read
    expect(document.querySelector("[data-device]")).toBeNull();
    expect([opener() !== null, dialog() !== null, document.querySelectorAll("[data-orbit-node]").length]).toEqual([true, true, 1]);
  } finally {
    devices.restore();
  }
});

it("leaves the picked node's row marked for a moment after the map closes, and no longer", async () => {
  const devices = heldDeviceReads();
  const marked = () => document.querySelectorAll(".is-orbit-selected").length;
  const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
  jest.useFakeTimers();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    await openMap();
    await pick("device:dev-lan");
    // while the map is open the pick stays, however long
    await pass(10_000);
    expect(marked()).toBe(1);

    await closeMap();
    await pass(1_000);
    expect(marked()).toBe(1);
    await pass(9_000);
    expect(marked()).toBe(0);
  } finally {
    jest.useRealTimers();
    devices.restore();
  }
});
