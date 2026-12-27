import { beforeEach, expect, it, mock, onTestFinished, spyOn } from "bun:test";
import { act, useLayoutEffect } from "react";
import { bytesToHex } from "@noble/hashes/utils.js";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { PcLinks } from "../../../../packages/protocol/pc-links.ts";
import { getTransport, setTransport } from "../../../../next/bridge/lib/transport.ts";
import * as api from "../lib/api.ts";
import { memoryAccountStore } from "../../../../packages/account/store.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { signedInAccount, type AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, type MyPc } from "../../../../next/bridge/lib/account/myPcs.ts";
import { indexedDeviceStore } from "../../../../next/bridge/lib/relay/device.ts";
import { dropKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs, type AccountOtherPc } from "../lib/relay/otherPcs.ts";
import * as probes from "../../../../next/bridge/lib/relay/pcStatus.ts";
import type { PcFinding } from "../../../../next/bridge/lib/relay/pcStatus.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { actUntil, openPage, type Page } from "../lib/page.fixture.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { PagePcs, usePagePcs, useLinkPcs } from "./PagePcs.tsx";
import { SidebarAccountPcs } from "./SidebarAccountPcs.tsx";
import { ShellPcs } from "./ShellPcs.tsx";
import { MyPcRows } from "./SettingsDevicesPage.tsx";
import { DirectoryPcRow } from "./AccountManage.tsx";
import { HeaderPcSwitch } from "./HeaderPcSwitch.tsx";

const machines: Machine[] = [{ id: "local", kind: "local", name: "Home", server_id: "a".repeat(32), enabled: true, state: "connected", error: null, snapshot: null }];
// the home machine without its server id: what a relay tree starts from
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

function accountPage() {
  const page = openPage();
  const before = getTransport();
  page.setGlobals({ fetch: Object.assign(async () => Response.json({ account: "acct" }), { preconnect: globalThis.fetch.preconnect }) });
  return Object.assign(page, {
    async [Symbol.asyncDispose]() {
      try { await page.close(); } finally { setTransport(before); }
    },
  });
}

function directorySource(rows: MyPc[]): AccountPcsSource {
  return { account: async () => "acct", list: async () => ({ account: "acct", pcs: rows }) };
}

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
  };
}

it("lists a directory PC by its account row, and by its registered address alone where there is one, without offering Add", async () => {
  await using page = accountPage();
  const peer: MyPc = { ...pcs[0]!, last_seen_at: "2026-12-08T00:00:00Z" };
  const source = directorySource([peer]);
  const results = [];
  for (const registered of [false, true]) {
    const host = { ...machines[0]!, server_id: (registered ? "a" : "c").repeat(32) };
    const roster: Machine[] = registered ? [host, { ...host, id: "alias", kind: "address", address: "https://desk.example:7317", name: "Alias", server_id: peer.server_id }] : [host];
    await page.render(<SettingsProvider><PagePcs key={host.server_id} shown machines={roster} accountSource={source}>
      <SidebarAccountPcs />
      <MyPcRows machines={roster} accountPcs={[peer]} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    results.push([words(page).settings, page.container.querySelector('[data-machine="alias"] .settings-description')?.textContent ?? null, page.container.querySelector(".account-pc-add") !== null]);
  }
  expect(results).toEqual([[[["Desk", "Seen recently"]], null, false], [[], "On", false]]);
});

it("uses a live registration over an offline directory entry, but a retry contributes no presence", async () => {
  await using page = accountPage();
  const directory = pcs.map(pc => ({ ...pc, offline: true }));
  const source = directorySource(directory);
  for (const state of ["connected", "reconnecting"] as const) {
    const roster: Machine[] = [
      ...machines,
      { ...machines[0]!, kind: "address" as const, address: "https://desk.example:7317", id: "address-Desk", server_id: pcs[0]!.server_id, state: "connected" },
      { ...machines[0]!, kind: "address" as const, address: "https://lab.example:7317", id: "address-Lab", server_id: pcs[1]!.server_id, state },
    ];
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <MyPcRows machines={roster} accountPcs={directory} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    expect(["address-Desk", "address-Lab"].map(id => [...page.container.querySelectorAll(`[data-machine="${id}"] .settings-description`)].map(el => el.textContent)))
      .toEqual([["On"], state === "connected" ? ["On"] : ["Off", "Address: Reconnecting…"]]);
  }
});

it("reads each On PC's links over its own session: a PC another reaches live is On", async () => {
  await using page = accountPage();
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const directory = [pcs[0]!, { ...pcs[1]!, offline: true }];
  const source = directorySource(directory);
  const stopOthers = bareOtherPcs();
  // Desk is open in this window; the directory says Lab is off, but Desk holds a session to Lab
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [],
    devices: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "address", state: "connected", server_id: lab }] };
  const paths: string[] = [];
  setTransport({ ...getTransport(), fetch: async path => { paths.push(String(path)); return Response.json(answer); } });
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <MyPcRows machines={roster} accountPcs={directory} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    await actUntil(() => words(page).settings[0]?.[1] === "On");
    // the window's own session to Desk, never this PC's own read or a new one for Lab
    expect(paths.filter(path => path.endsWith("pc-links"))).toEqual([`/api/machines/${otherPcId(desk)}/pc-links`]);
    expect(words(page).settings).toEqual([["Lab", "On"]]);
  } finally { await page.render(null); stopOthers(); }
});

async function reachedLab(page: Page) {
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source = directorySource(pcs);
  // Desk has a live link to Lab, even though the page's own check finds Lab offline.
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => ({ kind: "offline", reason: "pc", at: 1 }));
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-lab", name: "Lab link", kind: "address", state: "connected", server_id: lab }] };
  const paths: string[] = [];
  setTransport({ ...getTransport(), fetch: async path => { paths.push(String(path)); return Response.json(answer); } });
  return { desk, lab, source, roster, paths, [Symbol.asyncDispose]: cleanup };
}

it("says On of the linked PC in the sidebar and Settings", async () => {
  await using page = accountPage();
  await using linked = await reachedLab(page);
  const { roster, source, lab } = linked;
  function Sidebar() {
    const { rowOf: _rowOf, ...links } = useLinkPcs(roster);
    return <div className="sidebar-links"><ShellPcs {...links} /></div>;
  }
  await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
    <Sidebar />
    <MyPcRows machines={roster} accountPcs={pcs} onAccountChanged={noop} watching={false} relayKey="" />
  </PagePcs></SettingsProvider>);
  const sidebar = ".sidebar-links li.shell-pc .shell-pc-off";
  const setting = `.my-pcs [data-pc-link="${lab}"] .settings-description`;
  await actUntil(() => page.container.querySelector(`${sidebar} > span:first-child`)?.textContent === "On");
  expect(page.one(sidebar).textContent).toBe("On");
  expect(page.one(setting).textContent).toBe("On");
});

it("reads Desk's link to Lab only while the header switch is open on a phone with the sidebar and Settings closed", async () => {
  await using page = accountPage();
  await using linked = await reachedLab(page);
  const { roster, source, lab, desk, paths } = linked;
  let reached: ReadonlySet<string> = new Set();
  function Probe() { reached = usePagePcs().reached; return null; }
  const hint = () => document.querySelector(`[data-item="link:${lab}"] .row-sheet-hint`)?.textContent ?? null;
  // a phone: the switch opens as a sheet, as on the PC page this happens on
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  // the sidebar is collapsed and Settings closed (App's `shown`); only the header's PC switch asks for the PCs' state
  await page.render(<SettingsProvider><PagePcs shown={false} machines={roster} accountSource={source}>
    <HeaderPcSwitch name="Home" className="test" machines={roster} selectedMachineId="local" onPick={noop} /><Probe />
  </PagePcs></SettingsProvider>);
  const reads = () => paths.filter(path => path.endsWith("pc-links"));
  expect(reads()).toEqual([]);
  await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
  await actUntil(() => document.querySelector(`[data-item="link:${lab}"]`) !== null && hint() === null);
  expect(reads()).toEqual([`/api/machines/${otherPcId(desk)}/pc-links`]);
  await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
  await actUntil(() => reached.size === 0);
  expect(reads()).toEqual([`/api/machines/${otherPcId(desk)}/pc-links`]);
});

it("says On for a PC this host added by its address that no account row lists while another PC reaches it live, this host's failure a detail of its route", async () => {
  await using page = accountPage();
  const [desk, nas] = [pcs[0]!.server_id, "e".repeat(32)];
  const source = directorySource(pcs);
  const stopOthers = bareOtherPcs();
  // this host's session to the NAS, an Ovis PC of no account here, keeps failing; Desk holds a live link to it
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } },
    { ...machines[0]!, id: "nas", kind: "address", address: "https://nas.example:7317", name: "Nas", server_id: nas, state: "error",
      error: "The PC did not answer at its address" }];
  const answer: PcLinks = { v: 1, checked_at: new Date().toISOString(), browsers: [], devices: [],
    links: [{ id: "to-nas", name: "Nas", kind: "address", state: "connected", server_id: nas }] };
  setTransport({ ...getTransport(), fetch: async () => Response.json(answer) });
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <MyPcRows machines={roster} accountPcs={pcs} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    await actUntil(() => page.container.querySelector(`[data-machine="nas"] .settings-description`)?.textContent === "On");
    expect([...page.container.querySelectorAll(`[data-machine="nas"] .settings-description`)].map(el => el.textContent)).toEqual(["On", "Address: could not connect"]);
  } finally { await page.render(null); stopOthers(); }
});

it("gives each PC one word on the sidebar and the list before the first check answers, and after it", async () => {
  await using page = accountPage();
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const directory: MyPc[] = [{ ...pcs[0]!, last_seen_at: new Date().toISOString() }, pcs[1]!];
  const source = directorySource(directory);
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false, lastSeenAt: null };
  const answer = Promise.withResolvers<PcFinding>();
  let asked = 0;
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], () => { asked++; return answer.promise; });
  function Sidebar() {
    const { rowOf: _rowOf, ...links } = useLinkPcs(machines);
    return <div className="sidebar-links"><SidebarAccountPcs /><ShellPcs {...links} /></div>;
  }
  const said = () => {
    const first = (text: string | null | undefined) => text?.split(" · ")[0];
    return {
      sidebar: { Desk: first(page.container.querySelector(".account-pc-group .machine-state")?.textContent), Lab: first(page.container.querySelector(".sidebar-links li.shell-pc .shell-pc-off > span:first-child")?.textContent) },
      list: { Desk: first(page.container.querySelector(`[data-account-pc="${desk}"] .settings-description`)?.textContent), Lab: first(page.container.querySelector(`[data-pc-link="${lab}"] .settings-description`)?.textContent) },
    };
  };
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={machines} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={machines} accountPcs={directory} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    await actUntil(() => asked > 0);
    const before = said();
    expect(before.sidebar).toEqual(before.list);
    expect(Object.values(before.list)).not.toContain("On");
    await act(async () => answer.resolve({ kind: "offline", reason: "pc", at: 1 }));
    await actUntil(() => said().list.Lab === "Off");
    const after = said();
    expect(after).toEqual({
      sidebar: { Desk: "Seen recently", Lab: "Off" },
      list: { Desk: "Seen recently", Lab: "Off" },
    });
  } finally { await cleanup(); }
});

it("says Off on the sidebar and the list once a PC that answered On is found off", async () => {
  await using page = accountPage();
  const [desk, lab] = [pcs[0]!.server_id, pcs[1]!.server_id];
  const source = directorySource(pcs);
  const roster: Machine[] = [...machines, { ...keyless, id: otherPcId(desk), kind: "relay", name: "Desk", relay: { server_id: desk, relay: "wss://relay.example" } }];
  const labLink: AccountOtherPc = { server_id: lab, server_public_key: pcs[1]!.join!.server_public_key, name: "Lab", relay: "wss://relay.example", open: false, off: false };
  let labFinding: PcFinding = { kind: "answered", route: "relay", rttMs: 9 };
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, [labLink], async () => labFinding);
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
  });
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={roster} accountSource={source}>
      <Sidebar />
      <MyPcRows machines={roster} accountPcs={pcs} onAccountChanged={noop} watching={false} relayKey="" />
    </PagePcs></SettingsProvider>);
    await actUntil(() => lab3().list === "On");
    expect(lab3()).toEqual({ sidebar: ["On", "ready"], list: "On" });
    labFinding = { kind: "offline", reason: "pc", at: Date.now() };
    await act(async () => { recheckLab?.(); });
    await actUntil(() => lab3().list === "Off");
    expect(lab3()).toEqual({ sidebar: ["Off", "offline"], list: "Off" });
  } finally { await cleanup(); }
});

it("words each PC in Manage account with the word the list says of it", async () => {
  await using page = accountPage();
  const recent = new Date(Date.now() - 60_000).toISOString();
  const listedPcs = pcs.map(pc => ({ ...pc, last_seen_at: recent }));
  const source = directorySource(listedPcs);
  const hostedLinks: AccountOtherPc[] = pcs.map(pc => ({ server_id: pc.server_id, server_public_key: pc.join!.server_public_key, name: pc.name, relay: "wss://relay.example", open: false, off: false, lastSeenAt: recent }));
  // heard from a minute ago: the directory alone would call both Seen recently, the page's check says Desk on, Lab off
  const cleanup = await hostedAccountPage(page, machines[0]!.server_id!, hostedLinks, async ({ server_id }) =>
    server_id === pcs[0]!.server_id ? { kind: "answered", route: "relay", rttMs: 5 } : { kind: "offline", reason: "pc", at: Date.now() });
  const directory = pcs.map(pc => ({ server_id: pc.server_id, label: pc.name, added_at: recent, last_seen_at: recent, public_key: null, relay: null, admitted_at: null }));
  try {
    await page.render(<SettingsProvider><PagePcs shown machines={machines} accountSource={source}>
      <MyPcRows machines={machines} accountPcs={listedPcs} onAccountChanged={noop} watching={false} relayKey="" />
      <ul className="manage">{directory.map(pc => <DirectoryPcRow key={pc.server_id} pc={pc} now={Date.now()} prompt={null} />)}</ul>
    </PagePcs></SettingsProvider>);
    await actUntil(() => page.container.querySelector(`.my-pcs [data-pc-link="${pcs[0]!.server_id}"] .settings-description`)?.textContent === "On"
      && page.container.querySelector(`.my-pcs [data-pc-link="${pcs[1]!.server_id}"] .settings-description`)?.textContent === "Off");
    const said = (pc: MyPc) => ({
      list: page.container.querySelector(`.my-pcs [data-pc-link="${pc.server_id}"] .settings-description`)?.textContent?.split(" · ")[0],
      manage: [page.container.querySelector(`.manage [data-pc-id="${pc.server_id}"] .visually-hidden`)?.textContent,
        page.container.querySelector(`.manage [data-pc-id="${pc.server_id}"] .status-dot`)?.getAttribute("data-state") ?? null],
    });
    const [desk, lab] = pcs.map(said);
    expect(desk).toEqual({ list: "On", manage: ["On", "ready"] });
    expect(lab).toEqual({ list: "Off", manage: ["Off", "offline"] });
  } finally { await cleanup(); }
});

it("reads the page's account rows when Settings finds a sign-in after page load", async () => {
  const page = openPage();
  let account: string | null = null;
  const list = mock(async () => ({ account: "acct", pcs }));
  const source: AccountPcsSource = { account: async () => account, list };
  const panelRows = pcs.map(pc => ({ ...pc, name: "Account panel copy" }));
  const draw = (settingsOpen: boolean) => page.render(<SettingsProvider><PagePcs shown watching machines={machines} accountSource={source}>
    {settingsOpen && <MyPcRows machines={machines} accountPcs={panelRows} onAccountChanged={noop} watching relayKey="" />}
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

it("lists the same account-only PCs with their directory words in the sidebar and My PCs", async () => {
  await using page = accountPage();
  const directory: MyPc[] = [{ ...pcs[0]!, last_seen_at: new Date().toISOString() }, { ...pcs[1]!, offline: true }];
  const source: AccountPcsSource = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: directory }), account: async () => "acct" };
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
    <MyPcRows machines={roster} accountPcs={directory} onAccountChanged={noop} watching={false} relayKey="" />
  </PagePcs></SettingsProvider>);
  await draw(machines);
  const expected = [["Desk", "Seen recently"], ["Lab", "Off"]];
  expect(words(page)).toEqual({ sidebar: expected, settings: expected });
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
});

it("lists account PCs even before this PC's own identity is known, and excludes hosted, roster and freshly reset identities everywhere", async () => {
  const hosted = "d".repeat(32);
  const page = openPage(`http://localhost/s/${hosted}/`);
  page.window.document.head.innerHTML = '<meta name="ovis-shell" content="relay">';
  const directory = [...pcs, { ...pcs[0]!, server_id: "a".repeat(32), name: "Home" }, { ...pcs[0]!, server_id: hosted, name: "Hosted" }];
  const source: AccountPcsSource = { store: memoryAccountStore(), list: async () => ({ account: "acct", pcs: directory }), account: async () => "acct" };
  const savedLinks = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  // Deliver the same notification as Settings after the server has reset its identity.
  function ResetCompleted() {
    const { refreshOwnId } = usePagePcs();
    return <button data-reset-completed onClick={() => refreshOwnId(true)}>Reset completed</button>;
  }
  try {
    const draw = (roster: Machine[]) => page.render(<SettingsProvider><PagePcs shown={false} watching machines={roster} accountSource={source}>
      <ResetCompleted />
      <SidebarAccountPcs />
      <MyPcRows machines={roster} accountPcs={null} onAccountChanged={noop} watching relayKey="off" />
    </PagePcs></SettingsProvider>);
    const expectRows = (names: readonly string[]) => {
      const rows = names.map(name => [name, "Checking…"]);
      expect(words(page)).toEqual({ sidebar: rows, settings: rows });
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
    await using page = accountPage();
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
    try {
      const draw = (sidebar: boolean) => page.render(<SettingsProvider><PagePcs shown machines={machines} watching={watching} accountSource={source}>
        {sidebar && <SidebarAccountPcs />}
        <MyPcRows machines={machines} accountPcs={null} onAccountChanged={noop} watching={watching} relayKey="" />
      </PagePcs></SettingsProvider>);
      const expected = [["Desk", "Seen recently"], ["Lab", "Unknown"]];
      await draw(false);
      expect(words(page)).toEqual({ sidebar: [], settings: expected });
      await draw(true);
      expect(words(page)).toEqual({ sidebar: expected, settings: expected });
      expect(page.one(`[data-account-pc="${directory[1]!.server_id}"] .settings-description`).textContent).toBe("Unknown · Waiting to be added");
      expect(page.container.querySelector(".account-pc-add")).toBeNull();
      expect(fetchDirectory).toHaveBeenCalledTimes(1);
    } finally {
      relayPhase = "online";
    }
  });
}
