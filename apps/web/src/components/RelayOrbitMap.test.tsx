import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, jest, mock, spyOn } from "bun:test";
import { act, useState } from "react";

import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { SEOUL_RELAY } from "../../../../packages/protocol/relay-regions.ts";
import { openPage, reactProps, type Page } from "../lib/page.fixture.ts";
import { INLINE_ORBIT_NODES } from "../lib/relayOrbitLayout.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { createDeviceListStore, RelayOrbitDialog, RelayOrbitMap, RelayOrbitStage, useOrbitSelection, type RelayOrbitMapProps } from "./RelayOrbitMap.tsx";
import { SettingsQuery } from "./SettingsControls.tsx";
import { PagePcs } from "./PagePcs.tsx";
import { reportRead } from "../lib/relay/pcLinksReach.ts";
import { pcLinksDeviceKey } from "../../../../packages/protocol/pc-links.ts";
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

let page: Page;

beforeEach(() => {
  page = openPage();
});

afterEach(async () => {
  await page.close();
});

// the drawing's chunk is in before any test draws the map, as it is on a page drawn a second time: each test then sees
// the map whole in the commit that mounts it
beforeAll(async () => { await RelayOrbitStage.preload(); });

type MapProps = Partial<Omit<RelayOrbitMapProps, "devices">>;
const select = (): void => {};
/** The map over the given devices, held outside the page's state as the page holds them; `null`: not read yet. */
const map = ({ devices = [iphone], ...props }: MapProps & { readonly devices?: readonly PairedDevice[] | null } = {}) => {
  const list = createDeviceListStore();
  if (devices !== null) list.set(devices);
  return <RelayOrbitMap machines={[localPc, gpuPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} {...props} />;
};
const signedIn = (props: Parameters<typeof map>[0]) => <SettingsProvider><PagePcs shown watching
  accountSource={{ account: async () => "viewer", list: async () => ({ account: "viewer", pcs: [] }) }}>
  {map({ ...props, machines: [localPc] })}</PagePcs></SettingsProvider>;
const registered = { key: "viewer-key", no: 1, label: "Account phone", current: true, lastUse: null, os: null };

it("draws the current device's own sidebar route and removes the line when its carrier goes away", async () => {
  const server = "b".repeat(32);
  const peer: Machine = { ...gpuPc, id: `shell-pc-${server}`, kind: "relay", state: "connected", server_id: server,
    relay: { server_id: server, relay: SEOUL_RELAY }, route: "relay" };
  const show = (machine: Machine) => page.render(<SettingsProvider>{map({ machines: [localPc, machine], devices: [], relayStatus: { ...relayStatus, sessions: 0 } })}</SettingsProvider>);
  await show(peer);
  expect(node("viewer").textContent).toContain("This device");
  expect(summary()).toBe("1 of 1 PC on · 1 of 1 device on");
  expect(node(`machine:${peer.id}`).textContent).toContain("Relay");
  expect(page.one(`[data-from="viewer"][data-to="machine:${peer.id}"] .is-relay`)).toBeDefined();
  expect(page.container.querySelector("[data-orbit-relay-hub]")).toBeNull();
  await show({ ...peer, route: "direct", direct_via: "tailscale" });
  expect(page.one('[data-from="viewer"] .is-direct')).toBeDefined();
  expect(node(`machine:${peer.id}`).textContent).toContain("Tailscale");
  await show({ ...peer, state: "reconnecting" });
  expect(page.container.querySelector('[data-from="viewer"]')).toBeNull();
});

it("retains the host device row when the signed-in account directory is unavailable or has no match", async () => {
  const paired = { ...lanPhone, current: false, through_account: true as const, account_device_key: "foreign" };
  for (const accountDevices of [undefined, [], [registered]]) {
    await page.render(signedIn({ accountDevices, devices: [paired] }));
    const ids = nodes().map(el => el.getAttribute("data-orbit-node"));
    expect(ids).toContain(`device:${paired.id}`);
    expect(page.one(".relay-orbit-edge.is-direct")).toBeDefined();
    // devices have dots now (lead, 2026-12-09), so the head counts the green ones among them
    expect(summary()).toBe(accountDevices?.length ? "0 of 0 PCs on · 2 of 2 devices on" : "0 of 0 PCs on · 1 of 1 device on");
  }
});

it("offers no list selection on tapping an account device until this host has its row", async () => {
  const picked = mock((_target: Parameters<RelayOrbitMapProps["onSelectTarget"]>[0]) => {});
  const draw = (devices: readonly PairedDevice[]) => page.render(signedIn({ devices, accountDevices: [registered], onSelectTarget: picked }));
  const id = `account-device:${registered.key}`;
  await draw([]);
  await pick(id);
  expect(picked).not.toHaveBeenCalled();
  expect(node(id).getAttribute("role")).not.toBe("button");
  await draw([{ ...lanPhone, through_account: true, account_device_key: registered.key }]);
  await pick(id);
  expect(picked.mock.calls).toEqual([[{ kind: "device", id: lanPhone.id }]]);
});

it("draws the code-paired viewer once, on its host route, without merging another device of the same name", async () => {
  const picked = mock((_target: Parameters<RelayOrbitMapProps["onSelectTarget"]>[0]) => {});
  const twin: PairedDevice = { ...iphone, id: "twin", label: registered.label, current: false };
  await page.render(signedIn({ accountDevices: [registered], devices: [lanPhone, twin], onSelectTarget: picked }));
  const id = `account-device:${registered.key}`;
  // a code-paired browser of this PC is its satellite on an account's map, never merged into an account device's node
  expect(nodes().map(el => el.getAttribute("data-orbit-node")).sort()).toEqual([id]);
  expect(page.one('[data-orbit-satellite$=":browser:twin"]').getAttribute("aria-label")).toBe("Account phone, Connected");
  expect(node(id).getAttribute("aria-label")).toBe("Account phone, In use now");
  expect(node(id).querySelector(".relay-orbit-sub")?.textContent).toBe("In use now");
  // this device is always on for itself (lead, 2026-12-09)
  expect(node(id).querySelector(".relay-orbit-status")?.getAttribute("data-state")).toBe("ready");
  expect(page.container.querySelectorAll(".relay-orbit-edge.is-direct")).toHaveLength(1);
  await pick(id);
  expect(picked.mock.calls).toEqual([[{ kind: "device", id: lanPhone.id }]]);
});

it("counts in its head exactly the green dots it draws, this PC's own satellites included", async () => {
  const ssh = (id: string): Machine => ({ ...localPc, id, kind: "ssh", name: id, target: { destination: `me@${id}.lan` } } as Machine);
  const list = createDeviceListStore();
  list.set([]);
  await page.render(<SettingsProvider><PagePcs shown watching accountSource={{ account: async () => "viewer", list: async () => ({ account: "viewer", pcs: [] }) }}>
    <RelayOrbitMap machines={[localPc, ssh("build"), ssh("lab"), ssh("nas")]} devices={list} accountDevices={[registered]} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} />
  </PagePcs></SettingsProvider>);
  const green = card()!.querySelectorAll('svg .relay-orbit-status[data-state="ready"]').length;
  const numbers = [...summary()!.matchAll(/(\d+) of/g)].map(([, n]) => Number(n));
  expect(summary()).toBe("3 of 3 PCs on · 1 of 1 device on");
  expect(numbers.reduce((sum, n) => sum + n, 0)).toBe(green);
});

it("says in each card's head exactly the green dots that card draws, on the phone's card and on the map over the app", async () => {
  const tree = (id: string, state: "on" | "off" | "failed"): Machine => ({ ...localPc, id, kind: "relay", name: id, route: "relay",
    relay: { server_id: id.padEnd(32, "0"), relay: SEOUL_RELAY },
    ...(state === "on" ? {} : state === "off" ? { state: "reconnecting", error: "The PC did not answer through the relay" } : { state: "error", error: "boom" }) } as Machine);
  const ssh = (id: string, up: boolean): Machine => ({ ...localPc, id, kind: "ssh", name: id, target: { destination: `me@${id}.lan` },
    ...(up ? {} : { state: "reconnecting", error: `ssh: connect to host ${id}.lan port 22: Connection refused` }) } as Machine);
  // ten nodes around this PC, as close-qa K4 had them: seven PCs on, off or failed, and three devices of the account, two
  // green (this one, and one only by the union): more green nodes than a phone's card has places for
  const roster = [localPc, tree("on-1", "on"), tree("off-1", "off"), tree("on-2", "on"), tree("on-3", "on"), tree("on-4", "on"),
    tree("on-5", "on"), tree("failed-1", "failed"), ssh("lab", true), ssh("nas", false)];
  const accountDevices = [{ key: "viewer-key", no: 1, label: "Viewer", os: null, lastUse: null, current: true },
    { key: "phone-key", no: 2, label: "Phone", os: null, lastUse: "2026-12-08", current: false }, { key: "tablet-key", no: 3, label: "Tablet", os: null, lastUse: "2026-12-08", current: false }];
  const list = createDeviceListStore();
  list.set([]);
  let box = { width: 358, height: 320 };
  const size = spyOn(page.window.HTMLElement.prototype, "getBoundingClientRect").mockImplementation(() =>
    ({ ...box, x: 0, y: 0, top: 0, left: 0, right: box.width, bottom: box.height, toJSON: () => ({}) }) as unknown as ReturnType<typeof page.window.HTMLElement.prototype.getBoundingClientRect>);
  try {
    await page.render(<SettingsProvider><PagePcs shown watching accountSource={{ account: async () => "viewer", list: async () => ({ account: "viewer", pcs: [] }) }}>
      <RelayOrbitMap machines={roster} devices={list} accountDevices={accountDevices} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} />
    </PagePcs></SettingsProvider>);
    // a PC of the account has the phone connected now: its dot is green by the union
    await act(async () => reportRead({ byPc: new Map(), connectedDevices: new Set([pcLinksDeviceKey("phone-key")]), deviceDays: new Map() }));
    const said = (where: Element) => {
      const head = where.querySelector(".relay-orbit-summary")!.textContent!;
      const [pcsOn, pcs, devicesOn, devices] = /^(\d+) of (\d+) PCs on · (\d+) of (\d+) devices? on$/.exec(head)!.slice(1).map(Number);
      const dot = (el: Element) => el.querySelector(".relay-orbit-status")?.getAttribute("data-state");
      const nodes = [...where.querySelectorAll("svg [data-orbit-node]")], moons = [...where.querySelectorAll("svg [data-orbit-satellite]")];
      const deviceNodes = nodes.filter(n => n.getAttribute("data-orbit-node")!.startsWith("account-device:"));
      const pcMarks = [...nodes.filter(n => !deviceNodes.includes(n)), ...moons];
      return { head: [pcsOn, pcs, devicesOn, devices], drawn: [pcMarks.filter(n => dot(n) === "ready").length, pcMarks.length,
        deviceNodes.filter(n => dot(n) === "ready").length, deviceNodes.length], shown: where.querySelector(".relay-orbit-folded")?.textContent ?? null };
    };
    const phone = said(card()!);
    expect(phone.head).toEqual(phone.drawn);
    // the phone's card folds some nodes: they are said by "N of M shown", never as green dots
    expect(phone.drawn[1]! + phone.drawn[3]!).toBeLessThan(12);
    box = { width: 1440, height: 800 };
    await openMap();
    const full = said(dialog()!);
    expect(full.head).toEqual(full.drawn);
    expect(full.drawn).toEqual([6, 9, 2, 3]);
  } finally { size.mockRestore(); reportRead(null); }
});

it("keeps the PCs that are on among more satellites than it draws, folds the failed ones first, and counts only what it draws", async () => {
  const ssh = (id: string, up = true): Machine => ({ ...localPc, id, kind: "ssh", name: id, target: { destination: `me@${id}.lan` },
    ...(up ? {} : { state: "reconnecting", error: `ssh: connect to host ${id}.lan port 22: Connection refused` }) } as Machine);
  const list = createDeviceListStore();
  list.set([]);
  // listed failed first: an order that would draw them if the fold went by the list
  const roster = [localPc, ssh("a-down", false), ssh("b-down", false), ssh("c-on"), ssh("d-on"), ssh("e-on"), ssh("f-on")];
  await page.render(<SettingsProvider><PagePcs shown watching accountSource={{ account: async () => "viewer", list: async () => ({ account: "viewer", pcs: [] }) }}>
    <RelayOrbitMap machines={roster} devices={list} accountDevices={[registered]} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} />
  </PagePcs></SettingsProvider>);
  const drawn = [...card()!.querySelectorAll("[data-orbit-satellite]")];
  expect(drawn.map(el => el.querySelector(".relay-orbit-status")?.getAttribute("data-state"))).toEqual(["ready", "ready", "ready"]);
  expect(card()!.querySelector("[data-orbit-chip]")?.getAttribute("aria-label")).toBe("3 more");
  const green = card()!.querySelectorAll('svg .relay-orbit-status[data-state="ready"]').length;
  const numbers = [...summary()!.matchAll(/(\d+) of/g)].map(([, n]) => Number(n));
  expect(summary()).toBe("3 of 3 PCs on · 1 of 1 device on");
  expect(numbers.reduce((sum, n) => sum + n, 0)).toBe(green);
});

/** The map's place at the top of the page. */
const card = () => document.querySelector<HTMLElement>('[data-testid="relay-orbit-map"]');
const summary = () => card()?.querySelector(".relay-orbit-summary")?.textContent ?? null;
/** This PC in the middle of the drawing, by the name drawn under it. */
const centre = (within: ParentNode | null = card()) => within?.querySelector(".relay-orbit-center-core")?.parentElement?.querySelector(".relay-orbit-label")?.textContent ?? null;
/** What the drawing says at its foot while nothing is around this PC. */
const nothing = (within: ParentNode | null = card()) => within?.querySelector(".relay-orbit-empty")?.textContent ?? null;
/** What the list says of its devices while it has none to draw. */
const noDevices = () => document.querySelector(".devices-panel > .settings-hint:not([role])")?.textContent ?? null;
const opener = () => document.querySelector<HTMLButtonElement>('[data-testid="relay-orbit-open"]');
const dialog = () => document.querySelector<HTMLElement>('[data-testid="relay-orbit-fullscreen"]');
/** Presses the map's button and waits, as the map does, for the drawing's chunk. */
const openMap = () => act(async () => { opener()!.click(); await RelayOrbitDialog.preload(); });
const closeMap = () => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event); });
const nodes = (within: ParentNode | null = card()) => [...(within?.querySelectorAll<SVGGElement>("[data-orbit-node]") ?? [])];
const node = (id: string) => document.querySelector<SVGGElement>(`[data-orbit-node="${id}"]`)!;
const pick = (id: string) => act(async () => { node(id).dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event); });

/** The map and the device list as the page wires them: the map, above the list, draws what the list read. */
function ListAndMap(props: MapProps) {
  const [list] = useState(createDeviceListStore);
  const [selected, select] = useOrbitSelection();
  return (
    <div className="settings-dialog">
      <RelayOrbitMap machines={[localPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={selected} onSelectTarget={select} {...props} />
      <DevicesPanel auth={null} onDevices={list.set} selectedDeviceId={selected?.kind === "device" ? selected.id : null} />
    </div>
  );
}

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

it("draws the map in its place on the page", async () => {
  await page.render(<SettingsProvider>{map()}</SettingsProvider>);
  expect(nodes()).toHaveLength(2);
  expect(dialog()).toBeNull();
  expect(summary()).toBe("2 of 2 connected");
});

it("activates nodes via standalone click, pointer tap, or keyboard, and suppresses post-drag click", async () => {
  const selected = mock(() => {});
  await page.render(<SettingsProvider>{map({ onSelectTarget: selected })}</SettingsProvider>);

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

it("keeps its place from before the devices are read until they are drawn in it", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    // nothing is known to draw yet: the place is taken all the same, with the box the drawing will fill
    const kept = card();
    expect(kept?.querySelector(".relay-orbit-stage")).not.toBeNull();
    expect([summary(), nodes().length]).toEqual(["Loading…", 0]);

    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(card()).toBe(kept);
    expect([summary(), nodes().length]).toEqual(["1 of 1 connected", 1]);
  } finally {
    devices.restore();
  }
});

it("draws no PC before the devices are read, so nothing in it moves when they are", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap machines={[localPc, gpuPc]} /></SettingsProvider>);
    expect([summary(), nodes().length]).toEqual(["Loading…", 0]);

    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect([summary(), nodes().length]).toEqual(["2 of 2 connected", 2]);
  } finally {
    devices.restore();
  }
});

it("keeps its place when the first read finds nothing to draw: this PC alone, saying what the list says of no devices", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    const kept = card();
    expect(kept).not.toBeNull();

    await act(async () => { devices.reads.shift()!.answer([]); });
    // the same element, compared by identity: a failure then says so in a line, not in a print of the element
    expect(card() === kept).toBe(true);
    // the list says it of its devices in a line of its own, and the drawing says it under this PC in the same words;
    // the head has nothing to count
    expect(noDevices()).not.toBeNull();
    expect([nothing(), summary(), nodes().length, centre(), opener() !== null]).toEqual([noDevices(), "", 0, localPc.name, true]);
  } finally {
    devices.restore();
  }
});

it("keeps its place on every visit, the one after a read that found nothing to draw too", async () => {
  const devices = heldDeviceReads();
  const visit = async (): Promise<void> => {
    await page.render(null);
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
  };
  try {
    await visit();
    await act(async () => { devices.reads.shift()!.answer([]); });

    await visit();
    // nothing is known to draw, and the visit before found nothing: the place is taken all the same
    expect([summary(), nothing(), nodes().length, centre()]).toEqual(["Loading…", null, 0, localPc.name]);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect([nothing(), nodes().length]).toEqual([null, 1]);
  } finally {
    devices.restore();
  }
});

it("stops waiting for the devices when their first read fails, and draws the PCs it knows", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap machines={[localPc, gpuPc]} /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.fail(); });
    expect([summary(), nodes().map((drawn) => drawn.getAttribute("data-orbit-node"))]).toEqual(["1 of 1 connected", ["machine:gpu-box"]]);
  } finally {
    devices.restore();
  }
});

it("says of the picked node under the map, opens over the app above Settings over a preview, and Escape gives the keyboard back to its button", async () => {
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
  const inspector = card()!.querySelector('[data-testid="orbit-inspector"]');
  expect(inspector?.textContent).toContain("iPhone 16");
  expect(inspector?.textContent).toContain("22 ms");

  await openMap();
  // one drawing at a time: under the open map the place on the page is kept, empty
  expect(document.querySelectorAll('[data-orbit-node="device:dev-iphone"]')).toHaveLength(1);
  expect(nodes()).toHaveLength(0);
  expect(card()!.querySelector(".relay-orbit-stage")).not.toBeNull();
  expect(dialog()!.querySelector('[data-testid="orbit-inspector"]')?.textContent).toContain("iPhone 16");

  // The map must sit above .settings-over-preview so Settings never traps its close button.
  const scrimZ = resolveCssInt(window.getComputedStyle(document.querySelector<HTMLElement>('[data-testid="settings-scrim"]')!).zIndex);
  const mapZ = resolveCssInt(window.getComputedStyle(dialog()!).zIndex);
  expect(Number.isFinite(scrimZ)).toBe(true);
  expect(mapZ).toBeGreaterThan(scrimZ);

  await closeMap();
  expect(dialog()).toBeNull();
  expect(document.activeElement).toBe(opener());
  expect(nodes()).toHaveLength(2);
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

  expect(summary()).toBe("0 of 3 connected");
  // a line is how this PC reaches a node now: none to a device not seen connected or a PC still reconnecting
  expect(document.querySelectorAll(".relay-orbit-edge")).toHaveLength(0);
  expect(document.querySelectorAll('.relay-orbit-status[data-state="ready"]')).toHaveLength(0);
  const inspector = document.querySelector('[data-testid="orbit-inspector"]')!;
  expect(inspector.textContent).toContain("Last seen");
  expect(inspector.querySelector(".status-dot")).toBeNull();
});

it("resumes returning a dragged node to its orbit if tapped mid-animation, while still selecting it once", async () => {
  const selected = mock(() => {});
  await page.render(<SettingsProvider>{map({ onSelectTarget: selected })}</SettingsProvider>);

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

it("stays open over the app when the roster empties, drawing this PC alone, and draws a PC that comes back", async () => {
  const draw = (machines: readonly Machine[]) => page.render(<SettingsProvider>{map({ machines, devices: [] })}</SettingsProvider>);

  await draw([localPc, gpuPc]);
  await openMap();
  expect(nodes(dialog())).toHaveLength(1);

  await draw([localPc]);
  expect([card() !== null, nodes(dialog()).length, centre(dialog()), nothing(dialog()) !== null]).toEqual([true, 0, localPc.name, true]);

  await draw([localPc, gpuPc]);
  expect([nodes(dialog()).length, nothing(dialog())]).toEqual([1, null]);
});

it("is found by Settings search as one row, by its name and its words, with no drawing among the results", async () => {
  const search = (words: readonly string[], props?: Parameters<typeof map>[0]) => page.render(<SettingsProvider><SettingsQuery.Provider value={words}>{map(props)}</SettingsQuery.Provider></SettingsProvider>);

  await search(["font", "size"]);
  expect(opener()).toBeNull();
  for (const words of [["topology"], ["connection", "map"]] as const) {
    await search(words);
    expect(opener()?.textContent).toBe("Open map");
    expect(card()).toBeNull();
  }
  // found with nothing around this PC too, and its button opens the map of this PC alone
  await search(["connection", "map"], { machines: [localPc], devices: [] });
  expect(opener()?.textContent).toBe("Open map");
  await openMap();
  expect([nodes(dialog()).length, centre(dialog()), nothing(dialog()) !== null]).toEqual([0, localPc.name, true]);
});

it("draws one ring on the card and all nodes that fit in the dialog, with a plain count when there is no list action", async () => {
  const many = Array.from({ length: 45 }, (_, index) => ({ id: `pc-${index}`, kind: "ssh", name: `pc-${index}`, enabled: true, state: "disconnected", snapshot: null, error: null }) as unknown as Machine);
  await page.render(<SettingsProvider>{map({ machines: [localPc, ...many], devices: [] })}</SettingsProvider>);
  expect(nodes()).toHaveLength(INLINE_ORBIT_NODES);
  expect(card()!.querySelector("p.relay-orbit-folded")?.textContent).toBe(`${INLINE_ORBIT_NODES} of 45 shown`);
  // the card's head counts the dots the card draws; the rest are said by "8 of 45 shown" (owner, close-qa K4)
  expect(summary()).toBe(`0 of ${INLINE_ORBIT_NODES} connected`);

  await openMap();
  expect(nodes(dialog())).toHaveLength(40);
  expect(document.querySelectorAll('.relay-orbit-node:not([role="button"])')).toHaveLength(0);
  expect(dialog()!.querySelector("p.relay-orbit-folded")?.textContent).toBe("40 of 45 shown");
});

it("draws each PC in the state its row of the list shows", async () => {
  const pcs = [
    { id: "ok", state: "connected" },
    { id: "starting", state: "connecting" },
    { id: "retry", state: "reconnecting" },
    { id: "refused", state: "reconnecting", error: "ssh: connect to host 10.0.0.9 port 22: Connection refused" },
    { id: "off", state: "disconnected" },
    { id: "manual", state: "disconnected", enabled: false },
    { id: "broken", state: "error" },
    { id: "old-bridge", state: "disconnected", action_required: "update_bridge" },
    { id: "signin", state: "reconnecting", action_required: "windows_login" },
    { id: "setup", state: "disconnected", action_required: "setup" },
  ].map((pc) => ({ kind: "ssh", name: pc.id, enabled: true, snapshot: null, error: null, ...pc }) as unknown as Machine);
  await page.render(
    <SettingsProvider>
      {map({ machines: [localPc, ...pcs], devices: [] })}
      <ul>{pcs.map((machine) => <MyPcRow key={machine.id} machine={machine} outside={false} items={[]} />)}</ul>
    </SettingsProvider>,
  );
  await openMap(); // the inline map stops at eight nodes
  const inList = Object.fromEntries(pcs.map((pc) => [pc.id, document.querySelector(`li[data-machine="${pc.id}"] .status-dot`)?.getAttribute("data-state")]));
  const inMap = Object.fromEntries(pcs.map((pc) => [pc.id, dialog()?.querySelector(`[data-orbit-node="machine:${pc.id}"] .relay-orbit-status`)?.getAttribute("data-state")]));
  expect(inMap).toEqual(inList);
  expect(inMap).toMatchObject({ refused: "failed", off: "offline" });
  // The dot and the accessible name say the list's state. The connected PC keeps its route beside the dot.
  for (const pc of pcs) {
    const row = page.one(`li[data-machine="${pc.id}"]`);
    const listWord = row.querySelector(".settings-description")?.textContent;
    const way = pc.id === "ok" ? row.querySelector(".devices-kind")?.textContent : null;
    const drawn = dialog()?.querySelector(`[data-orbit-node="machine:${pc.id}"]`);
    expect(drawn?.getAttribute("aria-label")).toBe([pc.id, listWord, way].filter(Boolean).join(", "));
    expect(drawn?.querySelector(".relay-orbit-status > title")?.textContent).toBe(listWord);
  }
  expect(dialog()?.querySelector('[data-orbit-node="machine:ok"] .relay-orbit-sub')?.textContent).toBe("SSH");
  // a session that merely ended is not a PC found off
  for (const [id, word] of [["refused", "Could not reach this machine"], ["old-bridge", "Update needed"], ["off", "Disconnected"], ["manual", "Disconnected"]]) {
    expect(dialog()?.querySelector(`[data-orbit-node="machine:${id}"]`)?.getAttribute("aria-label")).toBe(`${id}, ${word}`);
  }
  // the rows are not all in one state, so the comparison above covers each dot the list draws
  expect(new Set(Object.values(inList))).toEqual(new Set(["ready", "checking", "failed", "offline", "needs-you"]));
});

it("brings the picked node's row into view once the row is drawn as picked and the bar under the map is drawn", async () => {
  const devices = heldDeviceReads();
  const scrolled: { device: string | null; picked: boolean; bar: boolean; options: unknown }[] = [];
  page.window.HTMLElement.prototype.scrollIntoView = function (this: HTMLElement, options?: unknown) {
    // what the list is pushed down by is on the page before the row is looked for, so the scroll ends at the row
    scrolled.push({ device: this.getAttribute("data-device"), picked: this.classList.contains("is-orbit-selected"), bar: card()!.querySelector('[data-testid="orbit-inspector"]') !== null, options });
  };
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(scrolled).toEqual([]);

    await pick("device:dev-lan");
    expect(scrolled).toEqual([{ device: "dev-lan", picked: true, bar: true, options: { block: "nearest" } }]);
  } finally {
    devices.restore();
  }
});

it("keeps the list and the map as they were when a background read of the devices fails", async () => {
  const devices = heldDeviceReads();
  const row = () => document.querySelector<HTMLLIElement>('[data-device="dev-lan"]');
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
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
    for (const device of list) {
      const inRow = document.querySelector(`[data-device="${device.id}"] .connection-text`)!.textContent!;
      const inMap = node(`device:${device.id}`).getAttribute("aria-label")!.slice(`${device.label}, `.length);
      expect([device.id, inRow.endsWith(inMap)]).toEqual([device.id, true]);
    }
    // everything the map holds, its names read out and its tips too, on the page and over the app
    const shown = [card()!.outerHTML];
    for (const id of ["device:own", "machine:far-box"]) {
      await pick(id);
      shown.push(card()!.outerHTML);
    }
    await openMap();
    shown.push(dialog()!.outerHTML);
    expect(shown.filter((text) => /relay\.example\.org|wss:/.test(text))).toEqual([]);
  } finally {
    devices.restore();
  }
});

it("draws nothing again when the roster ticks with nothing the map shows changed", async () => {
  const list = createDeviceListStore();
  list.set([iphone]);
  const draw = (machines: readonly Machine[]) => page.render(
    <SettingsProvider><RelayOrbitMap machines={machines} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} /></SettingsProvider>,
  );
  // the props React last drew the drawing with: the same object for as long as the drawing was not drawn again
  const drawing = () => reactProps(card()!.querySelector(".relay-orbit-svg")!);
  await draw([localPc, gpuPc]);
  const first = drawing();

  // a tick of the roster changes a pane, but no PC or device connection
  await draw([{ ...localPc }, { ...gpuPc, snapshot: { workspaces: [], panes: [pane("Claude", "blocked")] } } as unknown as Machine]);
  expect(drawing()).toBe(first);

  // a tick the map does show is drawn: the check above is not of a map that stopped listening
  await draw([localPc, { ...gpuPc, state: "reconnecting" } as unknown as Machine]);
  expect(drawing()).not.toBe(first);
  expect(node("machine:gpu-box").querySelector(".relay-orbit-status")?.getAttribute("data-state")).toBe("checking");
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

it("hears that there are no devices when the list's first read fails, and of the devices a later read finds", async () => {
  const devices = heldDeviceReads();
  const told = mock((_list: readonly PairedDevice[]) => {});
  try {
    await page.render(<SettingsProvider><DevicesPanel auth={null} onDevices={told} /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.fail(); });
    expect(told.mock.calls.map(([list]) => list.length)).toEqual([0]);

    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(told.mock.calls.map(([list]) => list.length)).toEqual([0, 1]);
  } finally {
    devices.restore();
  }
});

it("draws the page no more than once when the list reads its devices again, and in the map what the read changed", async () => {
  const devices = heldDeviceReads();
  let drawn = 0;
  function Page() {
    const [list] = useState(createDeviceListStore);
    drawn += 1;
    return (
      <>
        <RelayOrbitMap machines={[localPc]} devices={list} relayStatus={relayStatus} watching={false} guest={false} selectedTarget={null} onSelectTarget={select} />
        <DevicesPanel auth={null} onDevices={list.set} />
      </>
    );
  }
  try {
    await page.render(<SettingsProvider><Page /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    expect(node("device:dev-lan").getAttribute("aria-label")).toContain("4 ms");
    const before = drawn;

    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { devices.reads.shift()!.answer([{ ...lanPhone, connection: { route: "lan", rtt_ms: 9, since: "2026-12-06T00:00:00Z" } }]); });
    // the list and the map drew what was read; the page around them did not
    expect(document.querySelector('[data-device="dev-lan"]')!.textContent).toContain("9 ms");
    expect(node("device:dev-lan").getAttribute("aria-label")).toContain("9 ms");
    expect(drawn).toBe(before);
  } finally {
    devices.restore();
  }
});

it("keeps what it last drew when a check of the devices fails", async () => {
  const devices = heldDeviceReads();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([iphone]); });
    await act(async () => { document.querySelector<HTMLButtonElement>(".devices-check button")!.click(); });
    await act(async () => { devices.reads.shift()!.fail(); });
    // the list is left empty, as before; the map goes on showing what was last read
    expect(document.querySelector("[data-device]")).toBeNull();
    expect([summary(), nodes().map((drawn) => drawn.getAttribute("data-orbit-node"))]).toEqual(["1 of 1 connected", ["device:dev-iphone"]]);
  } finally {
    devices.restore();
  }
});

it("keeps the picked node's row marked until the pick is cleared in the map", async () => {
  const devices = heldDeviceReads();
  const marked = () => document.querySelectorAll(".is-orbit-selected").length;
  jest.useFakeTimers();
  try {
    await page.render(<SettingsProvider><ListAndMap /></SettingsProvider>);
    await act(async () => { devices.reads.shift()!.answer([lanPhone]); });
    await pick("device:dev-lan");
    await act(async () => { jest.advanceTimersByTime(60_000); });
    expect(marked()).toBe(1);

    await act(async () => { card()!.querySelector<HTMLButtonElement>('[data-testid="orbit-inspector"] button')!.click(); });
    expect(marked()).toBe(0);
  } finally {
    jest.useRealTimers();
    devices.restore();
  }
});

it("leaves the row picked in a map a search opened marked for a moment after that map closes, and no longer", async () => {
  const devices = heldDeviceReads();
  const marked = () => document.querySelectorAll(".is-orbit-selected").length;
  const pass = (ms: number) => act(async () => { jest.advanceTimersByTime(ms); });
  jest.useFakeTimers();
  try {
    await page.render(<SettingsProvider><SettingsQuery.Provider value={["connection", "map"]}><ListAndMap /></SettingsQuery.Provider></SettingsProvider>);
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

it("distinguishes Direct, 1-hop Relay and SSH tunnel edges, omits decorative rings and offline wires, and respects reduced motion", async () => {
  const tsPc = { id: "ts-pc", kind: "relay", name: "macbook", enabled: true, state: "connected", route: "direct", direct_via: "tailscale", snapshot: null, error: null } as unknown as Machine;
  const sshPc = { id: "ssh-pc", kind: "ssh", name: "gpu-ssh", enabled: true, state: "connected", snapshot: null, error: null } as unknown as Machine;
  const offPc = { id: "off-pc", kind: "ssh", name: "old-box", enabled: true, state: "disconnected", snapshot: null, error: null } as unknown as Machine;
  const realMatchMedia = window.matchMedia;
  let reduced = false;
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
    await page.render(<SettingsProvider>{map({ machines: [localPc, gpuPc, tsPc, sshPc, offPc], devices: [] })}</SettingsProvider>);

    // No decorative orbit rings or center halo; no edge drawn to confirmed-offline PC.
    expect(document.querySelectorAll(".relay-orbit-ring, .relay-orbit-center-ring")).toHaveLength(0);
    expect(document.querySelectorAll(".relay-orbit-edge.is-offline")).toHaveLength(0);

    // Distinct transport styles: 1 Direct (Tailscale), 1 Relay (trunk + leg via shared hub), 1 SSH (core + tunnel sleeve).
    expect(document.querySelectorAll(".relay-orbit-edge.is-direct")).toHaveLength(1);
    expect(document.querySelectorAll(".relay-orbit-edge.is-relay")).toHaveLength(2);
    expect(document.querySelectorAll("[data-orbit-relay-hub]")).toHaveLength(1);
    expect(document.querySelector("[data-orbit-relay-hub]")!.textContent).toBe("Seoul relay");
    expect(document.querySelectorAll(".relay-orbit-edge.is-ssh")).toHaveLength(1);
    expect(document.querySelectorAll(".relay-orbit-edge-sleeve.is-ssh")).toHaveLength(1);
    expect(card()!.querySelector(".relay-orbit-legend-line.is-ssh")).not.toBeNull();

    // Packet flow runs for all three live transports while visible and motion is allowed.
    expect(document.querySelectorAll('[data-orbit-flow="direct"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-orbit-flow="relay-trunk"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-orbit-flow="relay-leg"]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-orbit-flow="ssh"]')).toHaveLength(1);

    // Hidden tab stops all packet flow and hub beat.
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await act(async () => { document.dispatchEvent(new page.window.Event("visibilitychange") as unknown as Event); });
    expect(document.querySelectorAll("[data-orbit-flow]")).toHaveLength(0);
    expect(document.querySelectorAll(".relay-orbit-relay-hub-box.is-live")).toHaveLength(0);

    // Reduced motion also renders zero packet flow even when visible.
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    reduced = true;
    await page.render(null);
    await page.render(<SettingsProvider>{map({ machines: [localPc, gpuPc, tsPc, sshPc, offPc], devices: [] })}</SettingsProvider>);
    expect(document.querySelectorAll("[data-orbit-flow]")).toHaveLength(0);
    expect(document.querySelectorAll(".relay-orbit-relay-hub-box.is-live")).toHaveLength(0);
  } finally {
    window.matchMedia = realMatchMedia;
    if (visibility) Object.defineProperty(document, "visibilityState", visibility);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});
