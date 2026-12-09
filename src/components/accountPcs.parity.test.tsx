import { expect, it, mock, spyOn } from "bun:test";
import { act, useLayoutEffect } from "react";
import { bytesToHex } from "@noble/hashes/utils.js";
import { generateKeyPair } from "../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../shared/relay-server-proof.ts";
import type { Machine } from "../../shared/machines.ts";
import type { DesktopKeyPcs } from "../lib/account/desktopPcs.ts";
import * as api from "../lib/api.ts";
import { memoryAccountStore } from "../lib/account/store.ts";
import { AccountService } from "../lib/account/service.ts";
import { signedInAccount } from "../lib/account/useAccountPcs.ts";
import { ACCOUNT_PCS_CHANGED_EVENT } from "../lib/account/myPcs.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs, usePagePcs } from "./PagePcs.tsx";
import { SidebarAccountPcs } from "./SidebarAccountPcs.tsx";
import { MyPcRows } from "./SettingsDevicesPage.tsx";
import { createDeviceListStore, RelayOrbitMap, RelayOrbitStage } from "./RelayOrbitMap.tsx";

const machines: Machine[] = [{ id: "local", kind: "local", name: "Home", server_id: "a".repeat(32), enabled: true, state: "connected", error: null, snapshot: null }];
const pcs = ["Desk", "Lab"].map((name, i) => ({
  name, server_id: (i ? "c" : "b").repeat(32), server_public_key: "key", relay: "wss://relay.example",
  offline: false, outdated: false, paired: false, linked: false, listed: true, joined: true as const,
  last_seen_at: null, added_at: null,
}));
const noop = () => {};
const readRoster = mock(async () => machines);
let relayPhase = "online";
const check = mock(async (targets: readonly { server_id: string }[]) => ({
  pcs: targets.map(({ server_id }) => ({ server_id, state: server_id === pcs[0]?.server_id ? "ready" : "offline" })),
}));
await mock.module("../lib/api.ts", () => ({
  ...api, fetchMachines: readRoster, fetchRelay: async () => ({ phase: relayPhase, blocked: null }),
  checkAccountPcs: check,
}));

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

it("checks the same directory PC from two centers without granting Add for a registered PC", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const peer = { ...pcs[0]!, last_seen_at: "2026-12-08T00:00:00Z" };
  const source = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [peer] }), admit: async () => {} };
  const list = createDeviceListStore();
  list.set([]);
  function AddAllowed() { return <output>{String(usePagePcs().directoryRows.get(peer.server_id)?.row.actions.add)}</output>; }
  try {
    await RelayOrbitStage.preload();
    const results = [];
    for (const registered of [false, true]) {
      const host = { ...machines[0]!, server_id: (registered ? "a" : "c").repeat(32) };
      const roster: Machine[] = registered ? [host, { ...host, id: "alias", kind: "ssh", name: "Alias", server_id: peer.server_id }] : [host];
      await page.render(<SettingsProvider><PagePcs key={host.server_id} shown machines={roster} accountSource={source}>
        <RelayOrbitMap machines={roster} devices={list} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
        <AddAllowed />
      </PagePcs></SettingsProvider>);
      const node = page.one(`[data-orbit-node="account:${peer.server_id}"]`);
      results.push([node.getAttribute("aria-label"), node.querySelector(".relay-orbit-status")?.getAttribute("data-state"),
        page.one(".relay-orbit-summary").textContent, page.container.querySelectorAll(".relay-orbit-edge.is-ssh").length, page.one("output").textContent]);
    }
    expect(results).toEqual([["Desk, On", "ready", "1 of 1 PC on · 0 devices", 0, "true"], ["Desk, On", "ready", "1 of 1 PC on · 0 devices", 1, "false"]]);
  } finally { await page.close(); globalThis.fetch = saved; }
});

it("uses a live registration over an offline probe, but a retry contributes no presence", async () => {
  const page = openPage();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  const source = { account: async () => "acct", list: async () => ({ account: "acct", pcs }), admit: async () => {} };
  const devices = createDeviceListStore();
  devices.set([]);
  try {
    await RelayOrbitStage.preload();
    for (const state of ["connected", "reconnecting"] as const) {
      const roster: Machine[] = [...machines, ...pcs.map(pc => ({ ...machines[0]!, kind: "ssh" as const, id: `ssh-${pc.name}`, server_id: pc.server_id, state }))];
      await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
        <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
      </PagePcs></SettingsProvider>);
      expect(words(page).map).toEqual([["Desk", "On"], ["Lab", state === "connected" ? "On" : "Off"]]);
      expect(page.one(".relay-orbit-summary").textContent).toBe(`${state === "connected" ? 2 : 1} of 2 PCs on · 0 devices`);
      expect(page.container.querySelectorAll(".relay-orbit-edge.is-ssh")).toHaveLength(state === "connected" ? 2 : 0);
    }
  } finally { await page.close(); globalThis.fetch = saved; }
});

it("reads the page's account rows when Settings finds a sign-in after page load", async () => {
  const page = openPage();
  let account: string | null = null;
  const list = mock(async () => ({ account: "acct", pcs }));
  const source = { account: async () => account, list, admit: async () => {} };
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

it("lists the same account-only PCs with their checked words in the sidebar, My PCs and the map", async () => {
  const page = openPage();
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: pcs.map(pc => ({ ...pc })) }), account: async () => "acct", admit: async () => {} };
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
    const draw = (roster: Machine[], desktop?: DesktopKeyPcs) => page.render(<SettingsProvider><PagePcs shown machines={roster} onAdded={noop} desktop={desktop} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} accountReachable onAccountChanged={noop} watching={false} relayKey="" onSetup={noop} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} guest={false} watching={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs></SettingsProvider>);
    await draw(machines);
    const expected = [["Desk", "On"], ["Lab", "Off"]];
    expect(words(page)).toEqual({ sidebar: expected, settings: expected, map: expected });
    for (const pc of pcs) {
      const row = page.one(`[data-account-pc="${pc.server_id}"] .settings-description`);
      const state = row.textContent?.split(" · ")[0];
      if (!state) throw new Error(`Missing list state for ${pc.name}`);
      expect(page.one(`[data-orbit-node="account:${pc.server_id}"] .relay-orbit-status > title`).textContent).toBe(state);
    }
    expect(page.one(".relay-orbit-summary").textContent).toBe("1 of 2 PCs on · 0 devices");
    commits.length = 0;
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
    expect(commits.length).toBeGreaterThan(0);
    expect(commits.filter(row => row.word !== "On" || !row.add)).toEqual([]);

    // Once one PC is in the roster and the other has its own link, neither needs an account row anywhere.
    const desk: Machine = { id: "desk", name: "Desk", kind: "relay", enabled: true, state: "connected", error: null, snapshot: null,
      relay: { server_id: "b".repeat(32), relay: "wss://relay.example" } };
    const lab = { server_id: "c".repeat(32), name: "Lab" };
    await draw([...machines, desk], { fallbackFor: () => false, pcs: [lab], status: new Map(), failures: new Map(), accountOff: new Set(), account: "acct", signInAgain: null, recheck: noop, remove: noop, restore: noop });
    expect(page.container.querySelectorAll(".account-pc-group, .my-pcs [data-account-pc]")).toHaveLength(0);
    expect([...page.container.querySelectorAll(".my-pcs .settings-label")].map(label => label.firstChild?.textContent)).toEqual(["Desk", "Lab"]);
    expect([...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("data-orbit-node")).sort()).toEqual([`account:${pcs[0]?.server_id}`, `account:${lab.server_id}`]);
  } finally {
    await page.close();
    globalThis.fetch = savedFetch;
  }
});

it("waits for this PC's identity and excludes the hosted, roster and freshly reset identities everywhere", async () => {
  const hosted = "d".repeat(32);
  const page = openPage(`http://localhost/s/${hosted}/`);
  page.window.document.head.innerHTML = '<meta name="ovis-shell" content="relay">';
  const directory = [...pcs, { ...pcs[0]!, server_id: "a".repeat(32), name: "Home" }, { ...pcs[0]!, server_id: hosted, name: "Hosted" }];
  const source = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: directory }), account: async () => "acct", admit: async () => {} };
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
    const draw = (roster: Machine[]) => page.render(<SettingsProvider><PagePcs shown={false} watching machines={roster} onAdded={noop} accountSource={source}>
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
    expectRows([]);
    await draw(machines);
    expectRows(["Desk", "Lab"]);
    const resetRead = Promise.withResolvers<Machine[]>();
    readRoster.mockImplementationOnce(() => resetRead.promise);
    await act(async () => { page.one<HTMLButtonElement>("[data-reset-completed]").click(); });
    expectRows([]);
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
    check.mockClear();
    const store = memoryAccountStore();
    await store.set("session", { service: "https://account.example", account: "acct", provider: "github", access_token: "access", refresh_token: "refresh", expires_at: Date.now() + 3_600_000 });
    const key = generateKeyPair().publicKey, at = new Date().toISOString();
    const directory = [
      { server_id: deriveServerId(key), public_key: bytesToHex(key), relay: "wss://relay.example", label: "Desk", added_at: at, last_seen_at: at },
      { server_id: "c".repeat(32), public_key: null, relay: null, label: "Lab", added_at: at, last_seen_at: null },
    ];
    const fetchDirectory = mock(async () => Response.json({ pcs: directory }));
    const source = { ...signedInAccount(new AccountService({ store, fetch: fetchDirectory })), store };
    const devices = createDeviceListStore();
    devices.set([]);
    try {
      await RelayOrbitStage.preload();
      const draw = (sidebar: boolean) => page.render(<SettingsProvider><PagePcs shown machines={machines} onAdded={noop} watching={watching} accountSource={source}>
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
      expect(check).not.toHaveBeenCalled();
      expect(fetchDirectory).toHaveBeenCalledTimes(1);
    } finally {
      await page.close();
      relayPhase = "online";
      globalThis.fetch = savedFetch;
    }
  });
}
