import { beforeEach, expect, it, mock, onTestFinished, spyOn } from "bun:test";
import { act, useLayoutEffect } from "react";
import { bytesToHex } from "@noble/hashes/utils.js";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { pcLinksDeviceKey, type PcLinks } from "../../../../packages/protocol/pc-links.ts";
import { getTransport, setTransport } from "../lib/transport.ts";
import * as api from "../lib/api.ts";
import { memoryAccountStore } from "../../../../packages/account/store.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { signedInAccount, type AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, type MyPc } from "../lib/account/myPcs.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { dropKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs, type AccountOtherPc } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding } from "../lib/relay/pcStatus.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs, usePagePcs, useLinkPcs } from "./PagePcs.tsx";
import { SidebarAccountPcs } from "./SidebarAccountPcs.tsx";
import { ShellPcs } from "./ShellPcs.tsx";
import { pcLinks } from "../../../../packages/protocol/pc-links.ts";
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import { MyPcRows } from "./SettingsDevicesPage.tsx";
import { DirectoryPcRow } from "./AccountManage.tsx";
import { createDeviceListStore, RelayOrbitMap, RelayOrbitStage } from "./RelayOrbitMap.tsx";
import { HeaderPcSwitch } from "./HeaderPcSwitch.tsx";

const machines: Machine[] = [{ id: "local", kind: "local", name: "Home", server_id: "a".repeat(32), enabled: true, state: "connected", error: null, snapshot: null }];
// the home machine without its server id: what a relay tree or a keyless SSH registration starts from
const { server_id: _home, ...keyless } = machines[0]!;
const pcs: MyPc[] = ["Desk", "Lab"].map((name) => {
  const { publicKey } = generateKeyPair();
  return {
    name, server_id: deriveServerId(publicKey),
    offline: false, outdated: false, paired: false, linked: false, listed: true, joined: true as const,
    last_seen_at: null, added_at: null, join: { server_public_key: exportPublicKey(publicKey), relay: "wss://relay.example" },
  };
});
const noop = () => {};
const readRoster = mock(async () => machines);
let relayPhase: "online" | "off" = "online";
beforeEach(() => {
  const roster = spyOn(api, "fetchMachines").mockImplementation(readRoster);
  const relay = spyOn(api, "fetchRelay").mockImplementation(async () => ({
    phase: relayPhase, relay: "wss://relay.example", app: "https://app.example", sessions: 0, blocked: null, error: null,
  }));
  onTestFinished(() => { roster.mockRestore(); relay.mockRestore(); });
});

function bareOtherPcs() {
  const others = new OtherPcs({
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("not opened here"); }, events: () => noop,
  });
  installOtherPcs(others);
  return () => { installOtherPcs(null); };
}

async function hostedAccountPage(page: Page, hereId: string, rows: readonly AccountOtherPc[], probe: (target: { server_id: string }) => Promise<PcFinding>) {
  page.window.history.replaceState({}, "", `/s/${hereId}/`);
  page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const lookup = spyOn(indexedDeviceStore, "get").mockResolvedValue(undefined);
  const checked = spyOn(probes, "checkPc").mockImplementation(probe as typeof probes.checkPc);
  const others = new OtherPcs({
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("not opened here"); }, events: () => noop,
    account: { read: async () => true, rows: () => rows },
  });
  await others.readAccount();
  installOtherPcs(others);
  return async () => {
    await page.render(null);
    installOtherPcs(null);
    dropKeptPcFacts();
    checked.mockRestore();
    lookup.mockRestore();
    saved.mockRestore();
  };
}

function words(page: Page) {
  const rows = (selector: string, name: string, state: string) => [...page.container.querySelectorAll(selector)].map(el => [
    el.querySelector(name)?.firstChild?.textContent, el.querySelector(state)?.textContent?.split(" · ")[0],
  ]).sort();
  return {
    sidebar: rows(".account-pc-group", ".machine-name", ".machine-state"),
    settings: rows(".my-pcs [data-account-pc]", ".settings-label", ".settings-description"),
    map: [...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("aria-label")?.split(", ", 2)).sort(),
  };
}

it("draws the same directory PC from two centers and deduplicates a registered SSH route without offering Add", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const peer: MyPc = { ...pcs[0]!, last_seen_at: "2026-12-08T00:00:00Z" };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [peer] }) };
  const list = createDeviceListStore();
  list.set([]);
  try {
    await RelayOrbitStage.preload();
    const results = [];
    for (const registered of [false, true]) {
      const host = { ...machines[0]!, server_id: (registered ? "a" : "c").repeat(32) };
      const roster: Machine[] = registered ? [host, { ...host, id: "alias", kind: "ssh", name: "Alias", server_id: peer.server_id }] : [host];
      await page.render(<SettingsProvider><PagePcs key={host.server_id} shown machines={roster} accountSource={source}>
        <SidebarAccountPcs />
        <RelayOrbitMap machines={roster} devices={list} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
      </PagePcs></SettingsProvider>);
      const node = page.one(`[data-orbit-node="account:${peer.server_id}"]`);
      results.push([node.getAttribute("aria-label"), node.querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null,
        page.one(".relay-orbit-summary").textContent, page.container.querySelectorAll(".relay-orbit-edge.is-ssh").length, page.container.querySelector(".account-pc-add") !== null]);
    }
    expect(results).toEqual([["Desk, Seen recently", null, "0 of 1 PC on · 0 devices", 0, false], ["Desk, On", "ready", "1 of 1 PC on · 0 devices", 1, false]]);
  } finally { await page.close(); globalThis.fetch = saved; }
});

it("uses a live registration over an offline directory entry, but a retry contributes no presence", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const directory = pcs.map(pc => ({ ...pc, offline: true }));
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const devices = createDeviceListStore();
  devices.set([]);
  try {
    await RelayOrbitStage.preload();
    for (const state of ["connected", "reconnecting"] as const) {
      const roster: Machine[] = [
        ...machines,
        { ...machines[0]!, kind: "ssh" as const, id: "ssh-Desk", server_id: pcs[0]!.server_id, state: "connected" },
        { ...machines[0]!, kind: "ssh" as const, id: "ssh-Lab", server_id: pcs[1]!.server_id, state },
      ];
      await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
        <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
      </PagePcs></SettingsProvider>);
      expect(words(page).map).toEqual([["Desk", "On"], ["Lab", state === "connected" ? "On" : "Off"]]);
      expect(page.one(".relay-orbit-summary").textContent).toBe(`${state === "connected" ? 2 : 1} of 2 PCs on · 0 devices`);
      expect(page.container.querySelectorAll(".relay-orbit-edge.is-ssh")).toHaveLength(state === "connected" ? 2 : 1);
    }
  } finally { await page.close(); globalThis.fetch = saved; }
});

it("reads each On PC's links over its own session: a PC another reaches live is On everywhere, a device's dot is any PC's live answer", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const directory = [pcs[0]!, { ...pcs[1]!, offline: true }];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const stopOthers = bareOtherPcs();
  // Desk is open in this window; the directory says Lab is off, but Desk holds an SSH session to Lab and a phone of the account
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "ssh", state: "connected", server_id: lab }],
    devices: [{ account_device_key: pcLinksDeviceKey("phone-key"), connected: true, route: "relay" }] };
  const paths: string[] = [];
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return Response.json(answer); } });
  const accountDevices = [{ key: "phone-key", no: 1, label: "Phone", os: null, lastUse: "2026-12-08", current: false },
    { key: "viewer-key", no: 2, label: "Viewer", os: null, lastUse: null, current: true }, { key: "tablet-key", no: 3, label: "Tablet", os: null, lastUse: null, current: false }];
  const devices = createDeviceListStore();
  devices.set([]);
  const settled = async (done: () => boolean) => {
    for (let i = 0; i < 50 && !done(); i++) await act(async () => {});
    expect(done()).toBe(true);
  };
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <MyPcRows machines={roster} accountPcs={directory} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={accountDevices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settled(() => page.window.localStorage.getItem(`ovis:pc-links:${desk}`) !== null);
    await settled(() => page.container.querySelector("[data-orbit-tie]") !== null);
    // the window's own session to Desk, never this PC's own read or a new one for Lab
    expect(paths.filter(path => path.endsWith("pc-links"))).toEqual([`/api/machines/${otherPcId(desk)}/pc-links`]);
    expect(words(page).settings).toEqual([["Lab", "On"]]);
    expect(page.one(`[data-orbit-node="account:${lab}"]`).getAttribute("aria-label")).toBe("Lab, On");
    expect(page.container.querySelectorAll("[data-orbit-tie]")).toHaveLength(1);
    expect(["phone", "viewer", "tablet"].map(key => page.one(`[data-orbit-node="account-device:${key}-key"]`).querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null))
      .toEqual(["ready", "ready", null]);
    expect(page.one(".relay-orbit-summary").textContent).toBe("2 of 2 PCs on · 2 of 3 devices on");
  } finally { await page.render(null); stopOthers(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});

const settle = async (done: () => boolean) => {
  for (let i = 0; i < 50 && !done(); i++) await act(async () => {});
  expect(done()).toBe(true);
};

it("says On for a link-row PC another PC reaches live in the sidebar, Settings and the map alike, and counts it", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  // Desk is open as a tree; Lab is a hosted link row whose own check finds it off
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => ({ kind: "offline", reason: "pc", at: 1 }));
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "ssh", state: "connected", server_id: lab }] };
  setTransport({ ...before, fetch: async () => Response.json(answer) });
  const devices = createDeviceListStore();
  devices.set([]);
  function Sidebar() {
    const { rowOf: _rowOf, ...links } = useLinkPcs(roster);
    return <div className="sidebar-links"><ShellPcs {...links} /></div>;
  }
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => page.container.querySelector("[data-orbit-tie]") !== null);
    const said = {
      sidebar: page.one(`.sidebar-links li.shell-pc .shell-pc-off`).textContent,
      settings: page.one(`.my-pcs [data-pc-link="${lab}"] .settings-description`).textContent,
      map: page.one(`[data-orbit-node="account:${lab}"]`).getAttribute("aria-label")?.split(", ")[1],
    };
    expect(said).toEqual({ sidebar: "On", settings: "On", map: "On" });
    expect(page.one(".relay-orbit-summary").textContent).toBe("2 of 2 PCs on · 0 devices");
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});


it("says On for a PC another PC reaches live on the list and the sidebar while the map is closed, and the same word once it opens", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => ({ kind: "offline", reason: "pc", at: 1 }));
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "ssh", state: "connected", server_id: lab }] };
  setTransport({ ...before, fetch: async () => Response.json(answer) });
  const devices = createDeviceListStore();
  devices.set([]);
  function Sidebar() {
    const { rowOf: _rowOf, ...links } = useLinkPcs(roster);
    return <div className="sidebar-links"><ShellPcs {...links} /></div>;
  }
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
    </PagePcs></SettingsProvider>);
    const lists = () => [page.container.querySelector(`.sidebar-links li.shell-pc .shell-pc-off > span:first-child`)?.textContent,
      page.container.querySelector(`.my-pcs [data-pc-link="${lab}"] .settings-description`)?.textContent];
    await settle(() => lists()[0] === "On");
    expect(page.container.querySelector("[data-orbit-node]")).toBeNull();
    expect(lists()).toEqual(["On", "On"]);
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => page.container.querySelector(`[data-orbit-node="account:${lab}"]`) !== null);
    expect(lists()).toEqual(["On", "On"]);
    expect(page.one(`[data-orbit-node="account:${lab}"]`).getAttribute("aria-label")?.split(", ")[1]).toBe("On");
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});

it("says On for a PC another PC reaches live in the header's PC switch while the sidebar and Settings are closed, and reads nothing once it closes", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => ({ kind: "offline", reason: "pc", at: 1 }));
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "ssh", state: "connected", server_id: lab }] };
  const paths: string[] = [];
  setTransport({ ...before, fetch: async path => { paths.push(String(path)); return Response.json(answer); } });
  let reached: ReadonlySet<string> = new Set();
  function Probe() { reached = usePagePcs().reached; return null; }
  const hint = () => document.querySelector(`[data-item="link:${lab}"] .row-sheet-hint`)?.textContent ?? null;
  // a phone: the switch opens as a sheet, as on the PC page this happens on
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  try {
    // the sidebar is collapsed and Settings closed (App's `shown`); only the header's PC switch asks for the PCs' state
    await page.render(<SettingsProvider><PagePcs shown={false} machines={roster} accountSource={source}>
      <HeaderPcSwitch name="Home" className="test" machines={roster} selectedMachineId="local" onPick={noop} /><Probe />
    </PagePcs></SettingsProvider>);
    const reads = () => paths.filter(path => path.endsWith("pc-links"));
    expect(reads()).toEqual([]);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    await settle(() => document.querySelector(`[data-item="link:${lab}"]`) !== null && hint() === null);
    expect(reads()).toEqual([`/api/machines/${otherPcId(desk)}/pc-links`]);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    await settle(() => reached.size === 0);
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});

it("says On for an SSH PC of this host's that no account row lists while another PC reaches it live, this host's failing SSH a detail of its route, as the map says", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, nas] = [pcs[0]!.server_id, "e".repeat(32)];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  const stopOthers = bareOtherPcs();
  // this host's SSH session to the NAS, an Ovis PC of no account here, keeps failing; Desk holds a live SSH link to it
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } },
    { ...machines[0]!, id: "nas", kind: "ssh", name: "Nas", server_id: nas, target: { destination: "me@nas.lan" }, state: "reconnecting",
      error: "ssh: connect to host nas.lan port 22: Connection refused" }];
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-nas", name: "Nas", kind: "ssh", state: "connected", server_id: nas }] };
  setTransport({ ...before, fetch: async () => Response.json(answer) });
  const devices = createDeviceListStore();
  devices.set([]);
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => page.window.localStorage.getItem(`ovis:pc-links:${desk}`) !== null);
    await settle(() => page.container.querySelector(`[data-orbit-satellite="server:${nas}"]`) !== null);
    expect(page.one(`[data-orbit-satellite="server:${nas}"]`).getAttribute("aria-label")).toBe("Nas, On");
    expect([...page.container.querySelectorAll(`[data-machine="nas"] .settings-description`)].map(el => el.textContent)).toEqual(["On", "SSH: could not connect"]);
  } finally { await page.render(null); stopOthers(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});

it("gives each PC one word on the sidebar, the list and the map before the first check answers, and after it", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const directory: MyPc[] = [{ ...pcs[0]!, last_seen_at: new Date().toISOString() }, pcs[1]!];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false, lastSeenAt: null };
  const answer = Promise.withResolvers<PcFinding>();
  let asked = 0;
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], () => { asked++; return answer.promise; });
  const devices = createDeviceListStore();
  devices.set([]);
  function Sidebar() {
    const { rowOf: _rowOf, ...links } = useLinkPcs(machines);
    return <div className="sidebar-links"><SidebarAccountPcs /><ShellPcs {...links} /></div>;
  }
  const mapWord = (id: string) => page.container.querySelector(`[data-orbit-node="account:${id}"]`)?.getAttribute("aria-label")?.split(", ")[1];
  const said = () => {
    const first = (text: string | null | undefined) => text?.split(" · ")[0];
    return {
      sidebar: { Desk: first(page.container.querySelector(".account-pc-group .machine-state")?.textContent), Lab: first(page.container.querySelector(".sidebar-links li.shell-pc .shell-pc-off > span:first-child")?.textContent) },
      list: { Desk: first(page.container.querySelector(`[data-account-pc="${desk}"] .settings-description`)?.textContent), Lab: first(page.container.querySelector(`[data-pc-link="${lab}"] .settings-description`)?.textContent) },
      map: { Desk: mapWord(desk), Lab: mapWord(lab) },
    };
  };
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={machines} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={machines} accountPcs={directory} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={machines} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => asked > 0);
    const before = said();
    expect(before.sidebar).toEqual(before.map);
    expect(before.list).toEqual(before.map);
    expect(Object.values(before.map)).not.toContain("On");
    await act(async () => answer.resolve({ kind: "offline", reason: "pc", at: 1 }));
    await settle(() => said().map.Lab === "Off");
    const after = said();
    expect(after).toEqual({
      sidebar: { Desk: "Seen recently", Lab: "Off" },
      list: { Desk: "Seen recently", Lab: "Off" },
      map: { Desk: "Seen recently", Lab: "Off" },
    });
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; }
});

it("says Off on the sidebar, the list and the map, and counts it no more, once a PC that answered On is found off", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs }) };
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  let labFinding: PcFinding = { kind: "answered", route: "relay", rttMs: 9 };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => labFinding);
  const devices = createDeviceListStore();
  devices.set([]);
  let recheckLab: (() => void) | undefined;
  function Sidebar() {
    const { recheck } = usePagePcs();
    recheckLab = () => recheck(lab);
    const { rowOf: _rowOf, ...links } = useLinkPcs(roster);
    return <div className="sidebar-links"><ShellPcs {...links} /></div>;
  }
  const lab3 = () => ({
    sidebar: [page.container.querySelector(".sidebar-links li.shell-pc .shell-pc-off > span:first-child")?.textContent, page.container.querySelector(".sidebar-links li.shell-pc .status-dot")?.getAttribute("data-state") ?? null],
    list: page.container.querySelector(`[data-pc-link="${lab}"] .settings-description`)?.textContent,
    map: [page.container.querySelector(`[data-orbit-node="account:${lab}"]`)?.getAttribute("aria-label")?.split(", ")[1],
      page.container.querySelector(`[data-orbit-node="account:${lab}"] .relay-orbit-status`)?.getAttribute("data-state") ?? null],
    head: page.one(".relay-orbit-summary").textContent,
  });
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => lab3().map[0] === "On");
    expect(lab3()).toEqual({ sidebar: ["On", "ready"], list: "On", map: ["On", "ready"], head: "2 of 2 PCs on · 0 devices" });
    labFinding = { kind: "offline", reason: "pc", at: Date.now() };
    await act(async () => { recheckLab?.(); });
    await settle(() => lab3().map[0] === "Off");
    expect(lab3()).toEqual({ sidebar: ["Off", "offline"], list: "Off", map: ["Off", "offline"], head: "1 of 2 PCs on · 0 devices" });
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; }
});

it("words each PC in Manage account with the word the list says of it and the dot the map draws for it", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const recent = new Date(Date.now() - 60_000).toISOString();
  const listedPcs = pcs.map(pc => ({ ...pc, last_seen_at: recent }));
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: listedPcs }) };
  const hostedLinks: AccountOtherPc[] = pcs.map(pc => ({ server_id: pc.server_id, server_public_key: pc.join!.server_public_key, name: pc.name, relay: "wss://relay.example", open: false, off: false, lastSeenAt: recent }));
  // heard from a minute ago: the directory alone would call both Seen recently, the page's check says Desk on, Lab off
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, hostedLinks, async ({ server_id }) =>
    server_id === pcs[0]!.server_id ? { kind: "answered", route: "relay", rttMs: 5 } : { kind: "offline", reason: "pc", at: Date.now() });
  const devices = createDeviceListStore();
  devices.set([]);
  const directory = pcs.map(pc => ({ server_id: pc.server_id, label: pc.name, added_at: recent, last_seen_at: recent, public_key: null, relay: null, admitted_at: null }));
  try {
    await RelayOrbitStage.preload();
    await page.render(<SettingsProvider><PagePcs shown machines={machines} accountSource={source}>
      <MyPcRows machines={machines} accountPcs={listedPcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <ul className="manage">{directory.map(pc => <DirectoryPcRow key={pc.server_id} pc={pc} now={Date.now()} prompt={null} />)}</ul>
      <RelayOrbitMap machines={machines} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await settle(() => page.container.querySelector(`.my-pcs [data-pc-link="${pcs[0]!.server_id}"] .settings-description`)?.textContent === "On"
      && page.container.querySelector(`.my-pcs [data-pc-link="${pcs[1]!.server_id}"] .settings-description`)?.textContent === "Off");
    const said = (pc: MyPc) => ({
      list: [page.container.querySelector(`.my-pcs [data-pc-link="${pc.server_id}"] .settings-description`)?.textContent?.split(" · ")[0],
        page.container.querySelector(`[data-orbit-node="account:${pc.server_id}"] .relay-orbit-status`)?.getAttribute("data-state") ?? null],
      manage: [page.container.querySelector(`.manage [data-pc-id="${pc.server_id}"] .visually-hidden`)?.textContent,
        page.container.querySelector(`.manage [data-pc-id="${pc.server_id}"] .status-dot`)?.getAttribute("data-state") ?? null],
    });
    const [desk, lab] = pcs.map(said);
    expect(desk).toEqual({ list: ["On", "ready"], manage: ["On", "ready"] });
    expect(lab).toEqual({ list: ["Off", "offline"], manage: ["Off", "offline"] });
  } finally { await cleanup(); await page.close(); globalThis.fetch = saved; }
});

it("draws the same satellites, device dots and head from either PC, one shared machine as one node", async () => {
  const page = openPage();
  const saved = globalThis.fetch, before = getTransport();
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const [a, b, nas] = [pcs[0]!.server_id, pcs[1]!.server_id, "e".repeat(32)];
  const directory = pcs.map(pc => ({ ...pc }));
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const stopOthers = bareOtherPcs();
  const ssh = (id: string, name: string, server_id?: string): Machine => ({ ...keyless, id, kind: "ssh", name, target: { destination: `me@${id}.lan` },
    ...(server_id === undefined ? {} : { server_id }) });
  const phone: PairedDevice = { id: "phone-row", label: "Phone", role: "drive", created_at: "2026-12-01T00:00:00Z", last_seen_at: null, current: false,
    through_account: true, account_device_key: "phone-key", connection: { route: "relay", rtt_ms: 5, since: "2026-12-09T00:00:00Z" } };
  const chrome: PairedDevice = { id: "chrome", label: "Chrome", role: "drive", created_at: "2026-12-01T00:00:00Z", last_seen_at: new Date().toISOString(), current: false };
  // each PC's own: A has Build and the NAS, B the NAS too; A has a browser and the account's phone connected
  const own = {
    [a]: { roster: [ssh("build", "Build"), ssh("nas-a", "Nas", nas)], devices: [phone, chrome] },
    [b]: { roster: [ssh("nas-b", "Nas", nas)], devices: [] as PairedDevice[] },
  };
  const accountDevices = [{ key: "phone-key", no: 1, label: "Phone", os: null, lastUse: "2026-12-08", current: false },
    { key: "viewer-key", no: 2, label: "Viewer", os: null, lastUse: null, current: true }];
  const drawn = [];
  try {
    await RelayOrbitStage.preload();
    for (const [centre, other] of [[a, b], [b, a]] as const) {
      const local: Machine = { ...machines[0]!, server_id: centre };
      const roster: Machine[] = [local, ...own[centre]!.roster,
        { ...keyless, id: otherPcId(other), kind: "relay", name: "Other", relay: { server_id: other, relay: "wss://relay.example" } }];
      const answer = pcLinks([{ ...machines[0]!, server_id: other }, ...own[other]!.roster], own[other]!.devices);
      setTransport({ ...before, fetch: async () => Response.json(answer) });
      const devices = createDeviceListStore();
      devices.set(own[centre]!.devices);
      await page.render(<SettingsProvider><PagePcs key={centre} shown machines={roster} accountSource={source}>
        <RelayOrbitMap machines={roster} devices={devices} accountDevices={accountDevices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
      </PagePcs></SettingsProvider>);
      await settle(() => page.window.localStorage.getItem(`ovis:pc-links:${other}`) !== null);
      await settle(() => page.container.querySelectorAll("[data-orbit-satellite]").length >= 3);
      drawn.push({
        satellites: [...page.container.querySelectorAll("[data-orbit-satellite]")].map(el => [el.getAttribute("data-orbit-satellite"), el.getAttribute("aria-label"),
          el.querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null]).sort(),
        devices: [...page.container.querySelectorAll('[data-orbit-node^="account-device:"]')].map(el => [el.getAttribute("data-orbit-node"),
          el.querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null]).sort(),
        head: page.one(".relay-orbit-summary").textContent,
      });
    }
    expect(drawn[0]).toEqual(drawn[1]);
    expect(drawn[0]?.satellites.filter(([, label]) => label?.startsWith("Nas,"))).toHaveLength(1);
    expect(drawn[0]?.devices).toEqual([["account-device:phone-key", "ready"], ["account-device:viewer-key", "ready"]]);
  } finally { await page.render(null); stopOthers(); await page.close(); globalThis.fetch = saved; setTransport(before); }
});

it("reads the page's account rows when Settings finds a sign-in after page load", async () => {
  const page = openPage();
  let account: string | null = null;
  const list = mock(async () => ({ account: "acct", pcs }));
  const source: AccountPcsSource = { account: async () => account, list };
  const panelRows = pcs.map(pc => ({ ...pc, name: "Account panel copy" }));
  const draw = (settingsOpen: boolean) => page.render(<SettingsProvider><PagePcs shown watching machines={machines} accountSource={source}>
    {settingsOpen && <MyPcRows machines={machines} accountPcs={panelRows} accountReachable onAccountChanged={noop} watching relayKey="" onSetup={noop} />}
  </PagePcs></SettingsProvider>);
  try {
    await draw(false);
    expect(list).not.toHaveBeenCalled();
    account = "acct"; // The sign-in was stored without a focus or session event on this page.
    await draw(true);
    expect(words(page).settings).toEqual([["Desk", "Checking…"], ["Lab", "Checking…"]]);
    await draw(true);
    expect(list).toHaveBeenCalledTimes(1);
  } finally {
    await page.close();
  }
});

it("lists the same account-only PCs with their directory words in the sidebar, My PCs and the map", async () => {
  const page = openPage();
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const directory: MyPc[] = [{ ...pcs[0]!, last_seen_at: new Date().toISOString() }, { ...pcs[1]!, offline: true }];
  const source: AccountPcsSource = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: directory }), account: async () => "acct" };
  const devices = createDeviceListStore();
  devices.set([]);
  try {
    await RelayOrbitStage.preload();
    const commits: { word: string | null | undefined; add: boolean }[] = [];
    function Sidebar() {
      usePagePcs();
      useLayoutEffect(() => {
        const desk = page.container.querySelector(".account-pc-group");
        commits.push({ word: desk?.querySelector(".machine-state")?.textContent, add: !!desk?.querySelector("button.account-pc-add") });
      });
      return <SidebarAccountPcs />;
    }
    const draw = (roster: Machine[]) => page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={directory} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} guest={false} watching={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await draw(machines);
    const expected = [["Desk", "Seen recently"], ["Lab", "Off"]];
    expect(words(page)).toEqual({ sidebar: expected, settings: expected, map: expected });
    expect(page.one(`[data-orbit-node="account:${pcs[1]!.server_id}"] .relay-orbit-status > title`).textContent).toBe("Off");
    expect(page.one(".relay-orbit-summary").textContent).toBe("0 of 2 PCs on · 0 devices");
    commits.length = 0;
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.filter(row => row.word !== "Seen recently" || row.add)).toEqual([]);

    // Once both PCs are in the roster (as a host row and a browser tree), neither needs an account row anywhere.
    const desk: Machine = { id: "desk", name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: null,
      relay: { server_id: pcs[0]!.server_id, relay: "wss://relay.example" } };
    const lab: Machine = { id: otherPcId(pcs[1]!.server_id), name: "Lab", kind: "relay", enabled: true, state: "disconnected", error: null, snapshot: null,
      relay: { server_id: pcs[1]!.server_id, relay: "wss://relay.example" } };
    await draw([...machines, desk, lab]);
    expect(page.container.querySelectorAll(".account-pc-group, .my-pcs [data-account-pc]")).toHaveLength(0);
    expect([...page.container.querySelectorAll(".my-pcs .settings-label")].map(label => label.firstChild?.textContent)).toEqual(["Desk", "Lab"]);
    expect([...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("data-orbit-node")).sort()).toEqual([`account:${pcs[0]?.server_id}`, `account:${pcs[1]?.server_id}`].sort());
  } finally {
    await page.close();
    globalThis.fetch = savedFetch;
  }
});

it("lists account PCs even before this PC's own identity is known, and excludes hosted, roster and freshly reset identities everywhere", async () => {
  const hosted = "d".repeat(32);
  const page = openPage(`http://localhost/s/${hosted}/`);
  page.window.document.head.innerHTML = '<meta name="ovis-shell" content="relay">';
  const directory = [...pcs, { ...pcs[0]!, server_id: "a".repeat(32), name: "Home" }, { ...pcs[0]!, server_id: hosted, name: "Hosted" }];
  const source: AccountPcsSource = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: directory }), account: async () => "acct" };
  const devices = createDeviceListStore();
  devices.set([]);
  const savedLinks = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  // Deliver the same notification as Settings after the server has reset its identity.
  function ResetCompleted() {
    const { refreshOwnId } = usePagePcs();
    return <button data-reset-completed onClick={() => refreshOwnId(true)}>Reset completed</button>;
  }
  try {
    await RelayOrbitStage.preload();
    const draw = (roster: Machine[]) => page.render(<SettingsProvider><PagePcs shown={false} watching machines={roster} accountSource={source}>
      <ResetCompleted />
      <SidebarAccountPcs />
      <MyPcRows machines={roster} accountPcs={null} accountReachable onAccountChanged={noop} watching relayKey="off" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} guest={false} watching selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    const expectRows = (names: readonly string[]) => {
      const rows = names.map(name => [name, "Checking…"]);
      expect(words(page)).toEqual({ sidebar: rows, settings: rows, map: rows });
    };
    readRoster.mockResolvedValueOnce([]);
    await draw([]);
    expectRows(["Desk", "Home", "Lab"]);
    await draw(machines);
    expectRows(["Desk", "Lab"]);
    const resetRead = Promise.withResolvers<Machine[]>();
    readRoster.mockImplementationOnce(() => resetRead.promise);
    await act(async () => { page.one<HTMLButtonElement>("[data-reset-completed]").click(); });
    expectRows(["Desk", "Lab"]);
    await act(async () => { resetRead.resolve([{ ...machines[0]!, server_id: pcs[0]!.server_id }]); });
    expectRows(["Lab"]);
  } finally {
    savedLinks.mockRestore();
    await page.close();
  }
});

for (const watching of [false, true]) {
  it(`lists directory words without Add ${watching ? "on a watching device" : "when this PC's relay is off"}`, async () => {
    const page = openPage();
    const savedFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
    relayPhase = watching ? "online" : "off";
    const store = memoryAccountStore();
    await store.set("session", { service: "https://account.example", account: "acct", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    const key = generateKeyPair().publicKey, at = new Date().toISOString();
    const directory = [
      { server_id: deriveServerId(key), public_key: bytesToHex(key), relay: "wss://relay.example", label: "Desk", added_at: at, last_seen_at: at },
      { server_id: "c".repeat(32), public_key: null, relay: null, label: "Lab", added_at: at, last_seen_at: null },
    ];
    const fetchDirectory = mock(async () => Response.json({ pcs: directory }));
    const source: AccountPcsSource = { ...signedInAccount(new AccountService({ store, fetch: fetchDirectory }), store), store };
    const devices = createDeviceListStore();
    devices.set([]);
    try {
      await RelayOrbitStage.preload();
      const draw = (sidebar: boolean) => page.render(<SettingsProvider><PagePcs shown machines={machines} watching={watching} accountSource={source}>
        {sidebar && <SidebarAccountPcs />}
        <MyPcRows machines={machines} accountPcs={null} accountReachable onAccountChanged={noop} watching={watching} relayKey="" onSetup={noop} />
        <RelayOrbitMap machines={machines} devices={devices} relayStatus={null} guest={false} watching={watching} selectedTarget={null} onSelectTarget={noop} />
      </PagePcs></SettingsProvider>);
      const expected = [["Desk", "Seen recently"], ["Lab", "Unknown"]];
      await draw(false);
      expect(words(page)).toEqual({ sidebar: [], settings: expected, map: expected });
      await draw(true);
      expect(words(page)).toEqual({ sidebar: expected, settings: expected, map: expected });
      expect(page.one(`[data-account-pc="${directory[1]!.server_id}"] .settings-description`).textContent).toBe("Unknown · Waiting to be added");
      expect(page.container.querySelector(".account-pc-add")).toBeNull();
      expect(fetchDirectory).toHaveBeenCalledTimes(1);
    } finally {
      await page.close();
      relayPhase = "online";
      globalThis.fetch = savedFetch;
    }
  });
}
