import { describe, expect, it } from "bun:test";
import type { BrowserInput } from "../../shared/browser-input.ts";
import type { DeviceStore } from "../devices.ts";
import type { PendingInputs } from "../pending-input.ts";
import { TabHolds } from "../browser-host/control.ts";
import type { ServerBrowser } from "../browser-host/host.ts";
import { createBrowserControl } from "./browser-control.ts";
import { type Client, connectionData, createConnections } from "./connections.ts";

/** the PC's own browser as the frames reach it: its holds are the real ones, its one tab T1 copies "picked" */
function browser(): ServerBrowser {
  const listeners = new Set<(tab: string, holder: object | null) => void>();
  const holds = new TabHolds((tab, holder) => { for (const listener of listeners) listener(tab, holder); });
  return {
    onHeld: (listener: (tab: string, holder: object | null) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    onChooser: () => () => {},
    take: async (tab: string, holder: object) => tab === "T1" ? holds.take(tab, holder) : null,
    give: async (tab: string, holder: object) => holds.give(tab, holder),
    leave: async (holder: object) => holds.leave(holder),
    input: async (tab: string, holder: object, input: BrowserInput) => holds.touch(tab, holder) ? input.kind === "copy" ? { copied: "picked" } : {} : false,
  } as unknown as ServerBrowser;
}

function connection(data: Parameters<typeof connectionData>[0]) {
  const frames: Record<string, unknown>[] = [];
  const client: Client = { data: connectionData(data), readyState: WebSocket.OPEN, close() {}, getBufferedAmount: () => 0, send: (raw: string) => frames.push(JSON.parse(raw)) };
  return { client, frames };
}

const take = { type: "browser-control", tab: "T1", action: "take" } as const;
const copy = { type: "browser-input", tab: "T1", input: { kind: "copy" } } as const;

describe("the /ws frames of taking a tab of the PC's own browser", () => {
  it("refuses a device that only watches, one watching through another PC's bridge, the open LAN's and Portal's", async () => {
    const watcher = connection({ deviceId: undefined, readOnly: true });
    const bridged = connection({ deviceId: undefined, readOnly: false, bridge: true });
    const lan = connection({ deviceId: undefined, readOnly: false, open: true });
    const portal = connection({ deviceId: undefined, readOnly: false, recheckMs: 60_000 });
    const clients = new Set([watcher.client, bridged.client, lan.client, portal.client]);
    // another PC's bridge carries a watching device's frames in observe mode (machine-relay.ts)
    createConnections({ clients, present: new Set(), pending: { close() {} } as unknown as PendingInputs<Client, never>, devices: {} as DeviceStore, detachClaimed() {}, dropClaims() {} }).setRole(bridged.client, "observe");
    const control = createBrowserControl(browser(), clients);
    for (const refused of [watcher, bridged, lan, portal]) {
      await control.frames["browser-control"](refused.client, take);
      await control.frames["browser-input"](refused.client, copy);
      expect(refused.frames.map((frame) => frame["code"])).toEqual(["browser_refused", "browser_refused"]);
    }
  });

  it("lets one connection hold a tab, tells every other who holds it, and answers its copy", async () => {
    const person = connection({ deviceId: undefined, readOnly: false });
    const other = connection({ deviceId: undefined, readOnly: false });
    const relayed = connection({ deviceId: undefined, readOnly: false });
    relayed.client.data.relay = {} as never;
    const control = createBrowserControl(browser(), new Set([person.client, other.client, relayed.client]));
    await control.frames["browser-input"](person.client, copy);
    expect(person.frames.at(-1)).toMatchObject({ code: "browser_not_held" });
    await control.frames["browser-control"](person.client, { ...take, tab: "T9" });
    expect(person.frames.at(-1)).toMatchObject({ code: "browser_tab_gone" });
    await control.frames["browser-control"](person.client, take);
    expect(person.frames.at(-1)).toEqual({ type: "browser-control", tab: "T1", holder: "you" });
    expect(other.frames.at(-1)).toEqual({ type: "browser-control", tab: "T1", holder: "other" });
    // a connection to another PC hears that PC's browser, not this one's
    expect(relayed.frames).toEqual([]);
    await control.frames["browser-control"](other.client, take);
    expect(other.frames.at(-1)).toMatchObject({ code: "browser_busy" });
    await control.frames["browser-input"](person.client, { type: "browser-input", tab: "T1", input: { kind: "mouse", x: 2 } as never });
    expect(person.frames.at(-1)).toMatchObject({ code: "invalid_browser_input" });
    await control.frames["browser-input"](person.client, copy);
    expect(person.frames.at(-1)).toEqual({ type: "browser-copied", tab: "T1", text: "picked" });
    // gone to observe mode since, it may still let go of what it holds
    createConnections({ clients: new Set([person.client]), present: new Set(), pending: { close() {} } as unknown as PendingInputs<Client, never>, devices: {} as DeviceStore, detachClaimed() {}, dropClaims() {} }).setRole(person.client, "observe");
    await control.frames["browser-control"](person.client, { ...take, action: "give" });
    expect(other.frames.at(-1)).toEqual({ type: "browser-control", tab: "T1", holder: null });
    await control.frames["browser-control"](other.client, take);
    control.leave(other.client);
    expect(person.frames.at(-1)).toEqual({ type: "browser-control", tab: "T1", holder: null });
  });
});
