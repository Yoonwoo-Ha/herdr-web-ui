import { afterEach, beforeEach, expect, it, jest, mock, spyOn } from "bun:test";
import { act, createElement, useState } from "react";
import { Trash2 } from "lucide-react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import * as Api from "../lib/api.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { DEVICES_CHANGED_EVENT } from "../lib/useRelay.ts";
import { DevicesPanel } from "./DevicesPanel.tsx";
import { memoryAccountStore } from "../../../../packages/account/store.ts";
import type { AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { installOtherPcs, otherPcId, OtherPcs } from "../lib/relay/otherPcs.ts";
import { indexedDeviceStore, SAVED_PCS_CHANGED_EVENT } from "../lib/relay/device.ts";
import { MemoryDeviceStore, testOffer } from "../lib/relay/device.fixture.ts";
import { readRemovals } from "../lib/relay/removedPcs.ts";
import { PagePcs } from "./PagePcs.tsx";
import { MyPcRow, MyPcRows } from "./SettingsDevicesPage.tsx";

const ssh = { id: "box", kind: "ssh", name: "Box", enabled: true, state: "connected", snapshot: null, error: null, action_required: null, server_id: "c".repeat(32) } as unknown as Machine;

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(page.window, "innerHeight", { configurable: true, value: 800 });
  // a row menu follows its anchor every frame and closes once it has no room in view: happy-dom lays nothing out
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
  for (const [key, value] of Object.entries({ clientWidth: 1280, clientHeight: 800, offsetWidth: 200, offsetHeight: 24 })) Object.defineProperty(page.window.HTMLElement.prototype, key, { configurable: true, value });
  Object.defineProperty(page.window.HTMLElement.prototype, "getBoundingClientRect", {
    configurable: true, value: () => new page.window.DOMRect(0, 0, 200, 24),
  });
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

const draw = async (props: { outside?: boolean; removable?: boolean; onRemove?: () => void } = {}) => {
  await page.render(createElement(SettingsProvider, null, createElement("ul", null, createElement(MyPcRow, { machine: ssh, outside: props.outside ?? false, items: props.removable === false ? [] : [{ id: "remove", label: "Remove PC…", icon: Trash2, run: props.onRemove ?? (() => {}) }] }))));
  return page.one<HTMLLIElement>("li.devices-row");
};
const items = () => [...document.querySelectorAll<HTMLElement>("[data-item]")];
const pointer = (type: string, target: Element) => act(async () => {
  target.dispatchEvent(new page.window.PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", clientX: 20, clientY: 10 }) as unknown as Event);
});

it("names an SSH PC's way, and marks one the account does not list with a tag that says how to bring it in", async () => {
  const row = await draw({ outside: true });
  expect(row.querySelector(".devices-kind")!.textContent).toBe("SSH");
  const tag = row.querySelector<HTMLButtonElement>(".devices-kind.is-outside")!;
  expect(row.querySelector(".devices-outside-why")).toBeNull();
  await act(async () => { tag.click(); });
  expect([tag.getAttribute("aria-expanded"), row.querySelector(".devices-outside-why") !== null]).toEqual(["true", true]);
  await page.render(null);
  expect((await draw({ outside: false })).querySelector(".is-outside")).toBeNull();
});

it("offers Remove PC from the row's menu button, which the keyboard and a screen reader reach, and runs it", async () => {
  const removed = mock(() => {});
  const row = await draw({ onRemove: removed });
  expect(row.getAttribute("tabindex")).toBeNull();
  const button = row.querySelector<HTMLButtonElement>(".devices-row-menu")!;
  expect([button.textContent, button.getAttribute("aria-haspopup")]).toEqual(["Manage Box", "menu"]);
  await act(async () => { button.click(); });
  expect(items().map((item) => item.dataset["item"])).toEqual(["remove"]);
  await act(async () => { items()[0]!.click(); });
  expect(removed).toHaveBeenCalledTimes(1);
});

it("keeps a pairing replaced in another window while Remove PC was awaiting confirmation", async () => {
  const store = new MemoryDeviceStore();
  const offer = testOffer();
  const id = offer.server_id;
  const machine = { ...ssh, id: otherPcId(id), kind: "relay" as const, server_id: id };
  const first = { ...offer, device_id: "device", public_spki: "first", private_key: {} as CryptoKey, label: "Box" };
  store.devices.set(id, first);
  const list = spyOn(indexedDeviceStore, "list").mockImplementation(() => store.list());
  const remove = spyOn(indexedDeviceStore, "remove").mockImplementation((server) => store.remove(server));
  const removeRow = spyOn(indexedDeviceStore, "removeRow").mockImplementation((...args) => store.removeRow(...args));
  const request = async () => {
    await act(async () => { page.one<HTMLButtonElement>(".devices-row-menu").click(); });
    await act(async () => { items().find(item => item.dataset["item"] === "remove")!.click(); });
  };
  const confirm = () => act(async () => {
    [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')].find(button => button.textContent === "Remove PC")!.click();
  });
  try {
    await page.render(<SettingsProvider><MyPcRows machines={[machine]} accountPcs={null} accountReachable={false} onAccountChanged={() => {}} relayKey="" watching={false} onSetup={() => {}} /></SettingsProvider>);
    await request();
    const replacement = { ...first, public_spki: "second" };
    store.devices.set(id, replacement);
    await act(async () => { page.window.dispatchEvent(new page.window.Event(SAVED_PCS_CHANGED_EVENT)); });
    await confirm();
    expect(await store.get(id)).toBe(replacement);
    await request();
    await confirm();
    expect(await store.get(id)).toBeUndefined();
  } finally {
    removeRow.mockRestore();
    remove.mockRestore();
    list.mockRestore();
  }
});

it("opens the menu on a held touch, keeps the lift's click, and runs an item that is itself held", async () => {
  jest.useFakeTimers();
  const removed = mock(() => {});
  const row = await draw({ onRemove: removed });
  const name = row.querySelector(".settings-label")!;
  await pointer("pointerdown", name);
  await act(async () => { jest.advanceTimersByTime(500); });
  expect(items()).toHaveLength(1);
  await pointer("pointerup", name);
  const clicked = mock(() => {});
  row.addEventListener("click", clicked);
  await act(async () => { (name as HTMLElement).click(); });
  expect(clicked).not.toHaveBeenCalled();
  const remove = items()[0]!;
  await pointer("pointerdown", remove);
  await act(async () => { jest.advanceTimersByTime(500); });
  await pointer("pointerup", remove);
  await act(async () => { remove.click(); });
  expect(removed).toHaveBeenCalledTimes(1);
});

it("tells this PC, a PC it reaches and the account's PCs of one name apart by the start of their relay IDs", async () => {
  const machines = spyOn(Api, "fetchMachines").mockResolvedValue([]);
  const here = { ...ssh, id: "local", kind: "local", name: "Desk", server_id: `0105${"a".repeat(28)}` } as Machine;
  const reached = { ...ssh, name: "Desk", server_id: `29c6${"b".repeat(28)}` } as Machine;
  const listed = (server_id: string, name: string): MyPc => ({ server_id, name, offline: false, outdated: false, last_seen_at: null, added_at: null, listed: true, joined: true, paired: false, linked: false });
  const pcs = [listed(`77ab${"c".repeat(28)}`, "desk"), listed("d".repeat(32), "Laptop")];
  const source: AccountPcsSource = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct", phase: "online", blocked: null, pcs: [] }), { preconnect: savedFetch.preconnect });
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={[here, reached]} accountSource={source}>
      <MyPcRows machines={[here, reached]} accountPcs={pcs} accountReachable={false} onAccountChanged={() => {}} relayKey="" watching={false} onSetup={() => {}} />
    </PagePcs></SettingsProvider>);
  } finally { globalThis.fetch = savedFetch; }
  expect([...document.querySelectorAll(".settings-label")].map((label) => label.textContent)).toEqual(["Desk · 0105This PC", "Desk · 29c6SSH", "desk · 77abPC", "LaptopPC"]);
  // Remove PC's confirm names the row's PC with its tail too
  await act(async () => { document.querySelector<HTMLButtonElement>(".devices-row-menu")!.click(); });
  await act(async () => { items().find((item) => item.dataset["item"] === "remove")!.click(); });
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toStartWith("Remove PC Desk · 29c6?");
  machines.mockRestore();
});

it("keeps the remaining twin's name tail when the other twin is removed here", async () => {
  const twins = ["ecf4", "e3ec"].map(tail => ({ ...ssh, id: `account-${tail.padEnd(32, "a")}`, kind: "relay" as const, name: "Twin", server_id: tail.padEnd(32, "a") }));
  const [first, second] = twins;
  if (!first || !second) throw new Error("Missing fixture twins");
  const current = [first];
  const fetched = spyOn(Api, "fetchMachines").mockResolvedValue(current);
  const noop = () => {};
  const directory: MyPc[] = twins.map((twin) => ({
    server_id: twin.server_id, name: twin.name, offline: false, outdated: false, last_seen_at: null, added_at: null,
    listed: true, joined: true, paired: false, linked: false, accountOpen: true, join: { server_public_key: "key", relay: "wss://relay.example" },
  }));
  const source: AccountPcsSource = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs: directory, browserSignInId: "signin-1" }) };
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: (key) => key, open: async () => { throw Error("not opened"); }, events: () => noop });
  Object.assign(page.window, { ovisAccount: { service: "https://account.test", start: noop, open: noop } });
  installOtherPcs(others);
  try {
    page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: second.server_id, why: "here", account: "acct", at: 1 }]));
    await page.render(<SettingsProvider><PagePcs shown browserDrive machines={current} accountSource={source}>
      <MyPcRows machines={current} accountPcs={null} accountReachable={false} onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
    </PagePcs></SettingsProvider>);
    const rows = [...page.container.querySelectorAll(".my-pcs .devices-row")];
    expect(rows.map(row => [row.querySelector(".settings-label")?.firstChild?.textContent,
      row.querySelector(".relay-shell-pc-tail")?.textContent])).toEqual([["Twin", " · ecf4"], ["Twin", " · e3ec"]]);
    expect(page.one(".my-pcs [data-pc-state='removed'] .relay-shell-pc-tail").textContent).toBe(" · e3ec");
  } finally {
    await page.render(null);
    installOtherPcs(null);
    Reflect.deleteProperty(page.window, "ovisAccount");
    fetched.mockRestore();
    page.window.localStorage.removeItem("ovis:removed-pcs");
    readRemovals();
  }
});

it("puts the device list's Check now at the end of this PC's own row, on the line of its name, and on no line of its own", async () => {
  const machines = spyOn(Api, "fetchMachines").mockResolvedValue([]);
  const reads: { check: boolean; answer(devices: PairedDevice[]): void }[] = [];
  const devices = spyOn(Api, "fetchDevices").mockImplementation((check = false) => new Promise<PairedDevice[]>((answer) => { reads.push({ check, answer }); }));
  const here = { ...ssh, id: "local", kind: "local", name: "Desk" } as Machine;
  const browser: PairedDevice = { id: "browser", label: "Chrome (Windows)", role: "drive", created_at: "2026-12-01T00:00:00Z", last_seen_at: null, current: false };
  const phone: PairedDevice = { ...browser, id: "phone", label: "Pixel 9", via_relay: true };
  // as the page wires them (DevicesPage): this PC's row hands over its end, and the list under it puts Check now there
  function Page() {
    const [slot, setSlot] = useState<HTMLDivElement | null>(null);
    return createElement(MyPcRows, { machines: [here], accountPcs: null, accountReachable: true, onAccountChanged: () => {}, relayKey: "", watching: false, onSetup: () => {}, selfAction: setSlot },
      createElement(DevicesPanel, { auth: null, checkSlot: slot }));
  }
  /** every Check now on the page, by the row it is in */
  const checks = () => [...document.querySelectorAll("button")].filter((button) => button.textContent === "Check now" || button.textContent === "Checking…")
    .map((button) => button.closest(".devices-row")?.getAttribute("data-testid") ?? null);
  try {
    await page.render(createElement(SettingsProvider, null, createElement(Page)));
    const row = page.one<HTMLLIElement>('[data-testid="this-pc"]');
    const slot = page.one<HTMLDivElement>('[data-testid="this-pc"] > .my-device-check');
    expect([...row.children].map((part) => part.className)).toEqual(["devices-name", "devices-actions my-device-check"]);

    // no device paired through the relay: nothing to check, and the place holds nothing at all (its :empty rule takes its room away)
    await act(async () => { reads.shift()!.answer([browser]); });
    expect([slot.childNodes.length, checks()]).toEqual([0, []]);

    await act(async () => { window.dispatchEvent(new page.window.Event(DEVICES_CHANGED_EVENT) as unknown as Event); });
    await act(async () => { reads.shift()!.answer([browser, phone]); });
    const check = page.one<HTMLButtonElement>('[data-testid="this-pc"] > .my-device-check > button');
    expect([check.textContent, check.disabled]).toEqual(["Check now", false]);
    // the one on the page, and the list keeps no line for it
    expect(checks()).toEqual(["this-pc"]);
    expect(document.querySelector(".devices-check")).toBeNull();

    await act(async () => { check.click(); });
    expect(reads.map((read) => read.check)).toEqual([true]);
    expect([check.textContent, check.disabled]).toEqual(["Checking…", true]);
    await act(async () => { reads.shift()!.answer([browser, phone]); });
    expect([check.textContent, check.disabled, check.isConnected, checks()]).toEqual(["Check now", false, true, ["this-pc"]]);
  } finally {
    devices.mockRestore();
    machines.mockRestore();
  }
});

it("draws no menu for a PC this device may not remove", async () => {
  const row = await draw({ removable: false });
  expect(row.querySelector(".devices-row-menu")).toBeNull();
  await act(async () => { row.dispatchEvent(new page.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }) as unknown as Event); });
  expect(items()).toHaveLength(0);
});

it("gives the focus back to the row's menu button when the menu it opened with Shift+F10 closes", async () => {
  const row = await draw();
  const button = row.querySelector<HTMLButtonElement>(".devices-row-menu")!;
  button.focus();
  await act(async () => { button.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }) as unknown as Event); });
  expect(items()).toHaveLength(1);
  // a browser moves the focus into the menu on its next frame, which this page does not run
  items()[0]!.focus();
  await act(async () => { document.activeElement!.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }) as unknown as Event); });
  expect(items()).toHaveLength(0);
  expect(document.activeElement).toBe(button);
});
