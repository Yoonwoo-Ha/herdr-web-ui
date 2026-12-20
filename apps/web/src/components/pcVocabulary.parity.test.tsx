import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { readFileSync } from "node:fs";
import { act, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AppActions } from "../lib/actions.ts";
import { ACCOUNT_PCS_CHANGED_EVENT, OFFLINE_AFTER_MS, type MyPc } from "../lib/account/myPcs.ts";
import { signedInAccount, type AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { AccountService } from "../../../../packages/account/service.ts";
import { ACCOUNT_SESSION_EVENT, memoryAccountStore, newKey } from "../../../../packages/account/store.ts";
import { requestedSettingsPage } from "../lib/paletteSettings.ts";
import { takeAddConnection } from "../lib/addConnectionRequest.ts";
import { within } from "../../../../packages/mux/relay-carrier.test-helpers.ts";
import { sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { pcRow } from "../lib/relay/pcRow.ts";
import { accountOtherRows } from "../lib/relay/pcPick.ts";
import { pcSession } from "../lib/relay/pcSession.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import type { PcFinding, PcStatus } from "../lib/relay/pcStatus.ts";
import * as shellState from "../lib/relay/shellState.ts";
import type { RelayFailure } from "../lib/relay/shellState.ts";
import { SettingsProvider } from "../lib/settings.ts";
import * as Manage from "./AccountManage.tsx";
import { AccountPcList, AccountPcRows } from "./AccountPcs.tsx";
import { MyPcRow, MyPcRows } from "./SettingsDevicesPage.tsx";
import { HeaderPcSwitch } from "./HeaderPcSwitch.tsx";
import { buildOrbitModel } from "../lib/relayOrbitLayout.ts";
import { translate } from "../lib/i18n.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { OtherPcs, installOtherPcs, otherPcId, type AccountOtherPc, type OtherPcsDeps } from "../lib/relay/otherPcs.ts";
import { dropKeptPcFacts, forgetOpenFailure, keepFinding, keepOpenFailure, keptFinding, keptOpenFailure } from "../lib/relay/keptPcFacts.ts";
import { readRemovals } from "../lib/relay/removedPcs.ts";
import { NO_ROSTER_MS } from "../lib/relay/pcHub.ts";
import { MyPcs, relayTabPcs } from "./ConnectStart.tsx";
import { RelayShell } from "./RelayShell.tsx";
import { MachineSidebar } from "./MachineSidebar.tsx";
import { RelayShellCardContent } from "./RelayShellScreens.tsx";
import { PagePcs, useMachineRow, usePagePcRow, usePagePcWorking, usePagePcs } from "./PagePcs.tsx";
import { RelayAdmissionTimeoutError } from "../../../../packages/mux/relay-channel.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";
import { ShellPcs } from "./ShellPcs.tsx";
import { createDeviceListStore, RelayOrbitMap, RelayOrbitStage, useOrbitSelection } from "./RelayOrbitMap.tsx";
import * as Sidebar from "./SidebarAccountPcs.tsx";

const noop = () => {};
const id = "aaaa".repeat(8);
const seen = "2026-12-06T12:00:00Z";
const desk: MyPc = { server_id: id, name: "Desk", paired: false, linked: false, listed: true, joined: true,
  offline: false, outdated: false, last_seen_at: seen, added_at: null, join: { server_public_key: "key", relay: "wss://relay.example" } };
const answered = { kind: "answered", route: "lan", rttMs: 3 } as const;
const off = { kind: "offline", reason: "pc", at: 1 } as const;
const phone = { pcs: [], recent: [], current: null, sshPort: null, read: true, reread: noop };
let page: Page;
let locks: ReturnType<typeof sweepLocks>;
beforeEach(() => {
  page = openPage();
  locks = sweepLocks();
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: locks });
});
afterEach(async () => {
  try { await page.close(); } finally {
    installOtherPcs(null);
    dropKeptPcFacts();
    readRemovals();
  }
});

const realKeyIdOf = shellState.keyIdOf;
const accountLink = (pc: Pick<MyPc, "server_id" | "name"> & Partial<Pick<MyPc, "offline" | "last_seen_at">>, extra: Partial<AccountOtherPc> = {}): AccountOtherPc => ({
  server_id: pc.server_id, server_public_key: `fixture:${pc.server_id}`, name: pc.name, relay: "wss://relay.example",
  open: false, off: pc.offline === true, ...(pc.last_seen_at !== undefined ? { lastSeenAt: pc.last_seen_at } : {}), ...extra,
});

const flushUntil = async (done: () => boolean, limit = 60) => {
  for (let i = 0; i < limit && !done(); i++) await act(async () => {});
  expect(done()).toBe(true);
};

async function hostedPage(options: {
  readonly here?: string;
  readonly rows?: readonly AccountOtherPc[];
  readonly probe?: ((target: { server_id: string }) => Promise<PcFinding>) | PcFinding | "pending";
  readonly failures?: ReadonlyMap<string, RelayFailure>;
  readonly onRetry?: (serverId: string) => void;
  readonly holdSaved?: boolean;
} = {}) {
  const here = options.here ?? "c".repeat(32);
  const rows = options.rows ?? [];
  page.window.history.replaceState({}, "", `/s/${here}/`);
  page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const saved = spyOn(indexedDeviceStore, "list").mockImplementation(() => options.holdSaved ? new Promise(() => {}) : Promise.resolve([]));
  const lookup = spyOn(indexedDeviceStore, "get").mockResolvedValue(undefined);
  const keyId = spyOn(shellState, "keyIdOf").mockImplementation((key) =>
    key.startsWith("fixture:") ? key.slice("fixture:".length) : realKeyIdOf(key));
  const probeOption = options.probe;
  const probeFn: (target: { server_id: string }) => Promise<PcFinding> = typeof probeOption === "function" ? probeOption
    : probeOption === "pending" ? () => new Promise<PcFinding>(() => {})
    : async () => probeOption ?? answered;
  const checked = spyOn(probes, "checkPc").mockImplementation(probeFn as typeof probes.checkPc);
  const failing = new Map(options.failures);
  let recording = false;
  const others = new OtherPcs({
    hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: (serverId, _signal, fatal) => {
      if (recording) options.onRetry?.(serverId);
      const failure = failing.get(serverId);
      if (failure !== undefined) fatal(new RelayAdmissionTimeoutError("welcome"));
      return new Promise(() => {});
    },
    events: () => noop,
    account: { read: async () => true, rows: () => rows },
  });
  await others.readAccount();
  if (failing.size > 0) {
    const candidates = [...failing.keys()].map(server_id => {
      const listed = rows.find(row => row.server_id === server_id);
      return { server_id, name: listed?.name ?? "Desk", relay: listed?.relay ?? "wss://relay.example" };
    });
    for (const candidate of candidates) others.setFolded(otherPcId(candidate.server_id), false);
    others.setCandidates(candidates);
  }
  recording = true;
  installOtherPcs(others);
  return {
    others,
    failing,
    checked,
    async cleanup() {
      await page.render(null);
      installOtherPcs(null);
      dropKeptPcFacts();
      checked.mockRestore();
      keyId.mockRestore();
      lookup.mockRestore();
      saved.mockRestore();
    },
  };
}

const machine: Machine = { id, server_id: id, kind: "relay", name: "Desk", state: "connected", enabled: true, error: null, snapshot: null };
// the same machine without its server id: what a relay tree starts from
const { server_id: _desk, ...keyless } = machine;
const actions = new Proxy({}, { get: () => noop }) as AppActions;
const tree = (machines: Machine[], watching = false) => <MachineSidebar watching={watching} machines={machines} actions={actions} selectedMachineId={id} selectedPaneId={null}
  activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} />;
const view = (node: ReactNode) => page.render(<SettingsProvider>{node}</SettingsProvider>);
function markup(node: ReactNode) {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(<SettingsProvider>{node}</SettingsProvider>);
  return host;
}

// Feed the row components the same page facts as their owner, including a desktop's failed open and retry.
function SettingsAccountRow({ pc }: { pc: MyPc }) {
  const row = usePagePcRow()(pc.server_id, { pc });
  return <AccountPcRows rows={[{ pc, row }]} onChanged={noop} />;
}
function SidebarRow({ pc: patch, probe, unread }: { pc?: Partial<MyPc>; probe?: PcStatus; unread?: boolean }) {
  const pc: MyPc = { ...desk, ...patch };
  const row = usePagePcRow()(pc.server_id, { pc, ...(probe === undefined ? {} : { probe }), ...(unread ? { unread } : {}) });
  return <Sidebar.AccountPcRow pc={pc} row={row} tail={undefined} hidden={false} failedWith={undefined} />;
}

// Read only the rendered status and real controls. A list-wide refresh or a manual pairing flow is not a row recheck/add.
function renders(node: ReactNode, selector: string, word: string, actions: ("Check again" | "Add to this PC")[] = []) {
  const host = markup(node);
  const status = host.querySelector(selector);
  expect(status?.textContent?.split(" · ")[0]).toBe(word);
  expect([...host.querySelectorAll("button")].map((button) => button.textContent).filter((text) => text === "Check again" || text === "Add to this PC")).toEqual(actions);
}
const cases: { word: string; pc: MyPc; probe?: PcStatus }[] = [
  { word: "On", pc: desk, probe: answered }, { word: "Off", pc: { ...desk, offline: true }, probe: off },
  { word: "Seen recently", pc: desk },
  { word: "Update needed", pc: { ...desk, outdated: true }, probe: answered },
];
it.each(cases)("My PCs and account rows: $word from account and check facts", ({ word, pc, probe }) => {
  const status = new Map<string, PcStatus>(probe ? [[id, probe]] : []);
  renders(<MyPcs devices={[]} accountPcs={[pc]} checked={status} phone={phone} />, ".my-pc-state", word);
  renders(<AccountPcList pcs={[pc]} status={status} />, ".connection-text, .account-pc-state", word);
  if (!probe || pc.offline || pc.outdated) renders(<SettingsAccountRow pc={pc} />, ".settings-description", word);
});

it("link rows: a failed session and a missing account key outrank the probe without inventing missing facts", () => {
  const props = { pcs: [desk], status: new Map([[id, answered]]), accountOff: new Set<string>(), recheck: noop };
  const selector = ".shell-pc-off > span:first-child";
  renders(<ShellPcs {...props} />, selector, "On");
  renders(<ShellPcs {...props} status={new Map([[id, off]])} />, selector, "Off", ["Check again"]);
  const failures = new Map<string, RelayFailure>([[id, "pc-unresponsive"]]);
  renders(<ShellPcs {...props} failures={failures} />, selector, "Could not reach this machine", ["Check again"]);
  renders(<ShellPcs {...props} failures={failures} reasons={new Map([[id, "no_key"]])} />, selector, "On");
});

it("the My PCs list and drawer say Checking for a newly joined PC, with or without a sweep under way", () => {
  const pc = { ...desk, last_seen_at: null, accountOpen: true } satisfies MyPc;
  const pcs = accountOtherRows([pc], { devices: [], keyed: true });
  const checking = new Map<string, PcStatus>([[id, { kind: "checking" }]]);
  // no check under way offers one; a running check offers none
  for (const [status, actions] of [[new Map<string, PcStatus>(), ["Check again"]], [checking, []]] as const) {
    renders(<MyPcs devices={[]} accountPcs={[pc]} checked={status} phone={phone} />, ".my-pc-state", "Checking…");
    renders(<ShellPcs pcs={pcs} status={status} accountOff={new Set()} recheck={noop} />, ".shell-pc-off > span:first-child", "Checking…", [...actions]);
  }
});

it("the hosted link row, PC switch and Settings say one word before the first check, for a PC seen lately and one never checked in", async () => {
  const fresh = "b".repeat(32);
  const pcs: MyPc[] = [
    { ...desk, accountOpen: true, join: { server_public_key: `fixture:${id}`, relay: "wss://relay.example" } },
    { ...desk, server_id: fresh, name: "Fresh", last_seen_at: null, accountOpen: true, join: { server_public_key: `fixture:${fresh}`, relay: "wss://relay.example" } },
  ];
  const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local", server_id: "c".repeat(32) } as Machine];
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const hosted = await hostedPage({ rows: accountOtherRows(pcs, { devices: [], keyed: true }), probe: "pending" });
  try {
    await view(<PagePcs shown>
      <HeaderPcSwitch name="Local" className="test" machines={roster} selectedMachineId="here" onPick={noop} />
      {tree(roster)}
      <ul>{pcs.map((pc) => <SettingsAccountRow key={pc.server_id} pc={pc} />)}</ul>
    </PagePcs>);
    await flushUntil(() => hosted.checked.mock.calls.length > 0);
    const link = (serverId: string) => page.one(`a[href="/s/${serverId}/"]`).closest("li")!.querySelector(".shell-pc-off > span")?.textContent?.split(" · ")[0];
    const settingsWords = [...page.container.querySelectorAll("li.devices-row .settings-description")].map((el) => el.textContent?.split(" · ")[0]);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    const switchWord = (serverId: string) => document.querySelector(`[data-item="link:${serverId}"] .row-sheet-hint`)?.textContent;
    expect({ link: [link(id), link(fresh)], switch: [switchWord(id), switchWord(fresh)], settings: settingsWords })
      .toEqual({ link: ["Seen recently", "Checking…"], switch: ["Seen recently", "Checking…"], settings: ["Seen recently", "Checking…"] });
  } finally { await hosted.cleanup(); }
});

it("the tree reads its actual relay session, not the directory or a synthetic check", async () => {
  const draw = async (patch: Partial<Machine>, word: string) => {
    await view(tree([{ ...machine, ...patch }]));
    expect(page.one(".machine-group .machine-state").textContent).toBe(word);
    expect(page.container.querySelector(".machine-recheck, .account-pc-add")).toBeNull();
  };
  await draw({}, "On"); await draw({ state: "disconnected" }, "Disconnected"); await draw({ state: "reconnecting" }, "Reconnecting…");

});

it("an open tree of a PC the page's check found off reads Off with Check again, over the session still trying", async () => {
  const calls: string[] = [];
  for (const state of ["reconnecting", "connecting"] as const) {
    calls.length = 0;
    const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], probe: async ({ server_id }) => { calls.push(server_id); return off; } });
    try {
      // a group of its own on every run: Check again holds a pressed group for a few seconds by its id (MachineOffLine's
      // module hold), which a repeat of this test in the same process (its module evaluated anew) would still find held
      await view(<PagePcs shown>{tree([{ ...machine, id: `open-tree-${state}-${crypto.randomUUID()}`, relay: { server_id: id, relay: "wss://relay.example" }, state }])}</PagePcs>);
      await flushUntil(() => page.container.querySelector(".machine-offline-toggle") !== null);
      const group = page.one(".machine-group");
      expect(group.querySelector(".machine-state-word")?.textContent).toBe("Off");
      expect(group.querySelector(".machine-state-detail")?.textContent).toStartWith(" · The relay answered, but the PC did not. Checked ");
      expect(page.one(".machine-offline-toggle").textContent).toBe("1 PC off");
      calls.length = 0;
      await act(async () => page.one<HTMLButtonElement>(".machine-recheck").click());
      await flushUntil(() => calls.length > 0);
      expect(calls).toEqual([id]);
    } finally { await hosted.cleanup(); }
  }
});

it("a folded tree of a PC the page's check found on reads On, as the same PC's link row does", async () => {
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, relay: { server_id: id, relay: "wss://relay.example" }, state: "disconnected" };
  const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], probe: answered });
  try {
    await view(<PagePcs shown>{tree([folded])}</PagePcs>);
    await flushUntil(() => page.one(".machine-group .machine-state").textContent === "On");
    expect(page.one(".machine-group .machine-state").textContent).toBe("On");
    expect(page.container.querySelector(".machine-offline-toggle, .machine-recheck")).toBeNull();
  } finally { await hosted.cleanup(); }
});

it("the page heading for an offline or unresponsive PC matches the corresponding link row", () => {
  // and its button is the one every list offers for that PC: Check again, not a word of its own
  for (const [failure, word] of [["pc-offline", "Off"], ["pc-unresponsive", "Could not reach this machine"], ["relay-unreachable", "Could not reach this machine"]] as const) {
    renders(<RelayShellCardContent props={{ state: { kind: "failed", failure, name: "Desk", detail: null }, scoped: true, iosTab: false,
      onPair: noop, onRetry: noop, onCancel: noop, onBack: noop, onForget: noop, onUpdate: noop }} />, "h1", word, ["Check again"]);
  }
  // a failure that is not the PC's reach (a pairing nobody allowed, an account busy) is an action tried again, not a check
  for (const failure of ["pair-unanswered", "account-busy", "admission-failed", "not-added-yet"] as const) {
    const host = markup(<RelayShellCardContent props={{ state: { kind: "failed", failure, name: "Desk", detail: null }, scoped: true, iosTab: false,
      onPair: noop, onRetry: noop, onCancel: noop, onBack: noop, onForget: noop, onUpdate: noop }} />);
    expect([...host.querySelectorAll("button")].map((button) => button.textContent).filter((text) => text === "Check again" || text === "Try again")).toEqual(["Try again"]);
  }
});

it("Manage uses a directory heartbeat, not a live session and ignores a legacy window", () => {
  const pc = { server_id: id, label: "Desk", added_at: seen, last_seen_at: seen, public_key: null, relay: null, admitted_at: null, new_until: null };
  const now = Date.parse(seen);
  renders(<Manage.DirectoryPcRow pc={pc} now={now} prompt={null} />, ".visually-hidden", "Seen recently");
  renders(<Manage.DirectoryPcRow pc={pc} now={now + 3_600_000} prompt={null} />, ".visually-hidden", "Off");
  const fromOldService = { ...pc, new_until: seen };
  renders(<Manage.DirectoryPcRow pc={fromOldService} now={now} prompt={null} />, ".visually-hidden", "Seen recently");
});

it("the account sidebar words each PC state without offering a host auto-link Add button", () => {
  renders(<SidebarRow probe={answered} />, ".machine-state", "On", []);
  renders(<SidebarRow pc={{ offline: true }} />, ".machine-state", "Off", []);
  renders(<SidebarRow pc={{ outdated: true }} />, ".machine-state", "Update needed", []);
});

it("My PCs and the account list identify both twins with the same relay ID tails", () => {
  const pcs = [desk, { ...desk, server_id: "bbbb".repeat(8) }];
  for (const [node, selector] of [[<MyPcs devices={[]} accountPcs={pcs} phone={phone} />, ".relay-add-saved-name"],
    [<AccountPcList pcs={pcs} />, ".relay-shell-pc-name"]] as const) {
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(<SettingsProvider>{node}</SettingsProvider>);
    expect([...host.querySelectorAll(selector)].map((el) => el.textContent)).toEqual(["Desk · aaaa", "Desk · bbbb"]);
  }
});

it("never signals ready for a paired PC that My PCs could not check", () => {
  const pc = { ...desk, paired: true };
  const devices = [{ server_id: id, name: "Desk", outdated: false }];
  const row = relayTabPcs(devices, [pc], {}, new Map(), { unread: true })[0]!;
  const host = markup(<MyPcs devices={devices} accountPcs={[pc]} accountUnread phone={phone} />);
  expect([row.display.word, row.display.dot, host.querySelector(".my-pc .status-dot")]).toEqual(["unknown", undefined, null]);
});

it("shows the failed path, not a pairing dot, after a relay check fails", () => {
  const status = new Map<string, PcStatus>([[id, { kind: "offline", reason: "relay", at: 1 }]]);
  for (const last_seen_at of [null, seen]) {
    const host = markup(<AccountPcList pcs={[{ ...desk, paired: true, last_seen_at }]} status={status} />);
    expect([host.querySelector(".connection-text")?.textContent, host.querySelector(".status-dot")?.getAttribute("data-state")])
      .toEqual(["Could not reach this machine", "failed"]);
  }
});

it("keeps the quiet relay failure reason beside the word in the tooltip and accessible status", async () => {
  const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], probe: answered, failures: new Map([[id, "pc-unresponsive"]]) });
  try {
    await view(<PagePcs shown>{tree([{ ...machine, relay: { server_id: id, relay: "wss://relay.example" }, state: "reconnecting" }])}</PagePcs>);
    expect(page.one(".machine-group .machine-dot").classList.contains("is-error")).toBe(true);
    const wordAndReason = "Could not reach this machine · Desk answered but did not finish connecting in time. It may be busy or restarting. Check again in a moment; if it keeps happening, restart Ovis on Desk.";
    expect([page.one(".machine-group .machine-dot").title, page.one(".machine-group .machine-state").textContent]).toEqual([wordAndReason, wordAndReason]);
  } finally { await hosted.cleanup(); }
});

it("does not claim a resting session or a manually disconnected SSH PC is off", async () => {
  const resting: Machine = { ...machine, id: `shell-pc-${id}`, state: "disconnected" };
  const manual: Machine = { ...machine, kind: "ssh", state: "disconnected", enabled: false };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  await view(tree([resting, manual]));
  // a folded tree the page has no fact of yet reads what a link row with no check reads; a session ended by hand reads Disconnected
  expect([...page.container.querySelectorAll(".machine-group .machine-state")].map(el => el.textContent)).toEqual(["Unknown", "Disconnected"]);
  expect(page.container.querySelector(".machine-group")!.querySelector(".machine-dot")).toBeNull();
});

it("a folded tree reads the word its link row reads before any check answers, never a session word, and offers no line", async () => {
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, relay: { server_id: id, relay: "wss://relay.example" }, state: "disconnected" };
  const link = (status: Map<string, PcStatus>) => markup(<ShellPcs pcs={[desk]} status={status} accountOff={new Set()} recheck={noop} />).querySelector(".shell-pc-off > span:first-child")?.textContent;
  for (const [status, holdSaved] of [[new Map<string, PcStatus>(), true], [new Map<string, PcStatus>([[id, { kind: "checking" }]]), false]] as const) {
    const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], probe: "pending", holdSaved });
    try {
      await view(<PagePcs shown>{tree([folded])}</PagePcs>);
      if (!holdSaved) await flushUntil(() => hosted.checked.mock.calls.length > 0);
      const word = page.one(".machine-group .machine-state").textContent;
      const linkWord = link(status);
      expect(linkWord).toBeString();
      expect(word).toBe(linkWord!);
      expect(word).not.toBe("Disconnected");
      expect(page.container.querySelector(".machine-group .machine-off, .machine-recheck")).toBeNull();
    } finally { await hosted.cleanup(); }
  }
});

it("puts the update word in the tree dot without repeating the notice below it", async () => {
  const pc: Machine = { ...machine, state: "reconnecting", action_required: "update_bridge" };
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  await view(tree([pc]));
  expect(page.one(".machine-group .machine-dot").title).toBe("Update needed");
  expect(page.one(".machine-group .machine-state").classList.contains("visually-hidden")).toBe(true);
  expect(page.one(".machine-group .machine-state-word").textContent).toBe("");
});

it("keeps the directory heartbeat dot in both account lists", () => {
  const pc = { server_id: id, label: "Desk", added_at: seen, last_seen_at: seen, public_key: null, relay: null, admitted_at: null, new_until: null };
  for (const node of [<Manage.DirectoryPcRow pc={pc} now={Date.parse(seen)} prompt={null} />, <AccountPcList pcs={[{ ...desk, paired: true }]} />]) {
    const host = markup(node);
    expect(host.textContent).toContain("Seen recently");
    expect(host.querySelector(".status-dot")?.getAttribute("data-state")).toBe("ready");
  }
});

it("gives Settings, the header switch and the map the same non-reach word for manual disconnect", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const remote: Machine = { ...machine, kind: "ssh", state: "disconnected", enabled: false };
  const machines = [{ ...machine, id: "here", name: "Local" }, remote];
  await view(<><MyPcRow machine={remote} outside={false} items={[]} /><HeaderPcSwitch machines={machines} name="Local" className="test" selectedMachineId="here" onPick={noop} /></>);
  const anchor = page.one<HTMLButtonElement>(".pc-switch");
  anchor.getBoundingClientRect = () => new page.window.DOMRect(10, 10, 120, 40);
  await act(async () => anchor.click());
  const map = buildOrbitModel({ machines, devices: [], relayStatus: null, watching: false, guest: false, t: (key, vars) => translate("en", key, vars), rowOf: (pc) => pcRow({ session: pcSession(pc) }), links: [] });
  expect([page.one(".settings-description").textContent, document.querySelector(`[data-item="pc:${id}"] .menu-item-hint, [data-item="pc:${id}"] .row-sheet-hint`)?.textContent,
    map.nodes.find(node => node.targetId === id)?.state]).toEqual(["Disconnected", "Disconnected", "Disconnected"]);
});

it("the map draws a newly joined PC no check of runs as Checking…, never as an off PC", () => {
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, relay: { server_id: id, relay: "wss://relay.example" }, state: "disconnected" };
  const machines = [{ ...machine, id: "here", name: "Local" }, folded];
  const idle = (pc: Machine) => pcRow({ session: pcSession(pc), pc: { listed: true, joined: true, last_seen_at: null }, canRecheck: true });
  const node = buildOrbitModel({ machines, devices: [], relayStatus: null, watching: false, guest: false, t: (key, vars) => translate("en", key, vars), rowOf: idle, links: [] })
    .nodes.find((n) => n.targetId === folded.id);
  expect([node?.state, node?.offline, node?.route]).toEqual(["Checking…", false, "unknown"]);
});

/** The PC `machine` in Settings' list, in the sidebar's tree and on the map, drawn from the same page facts: each one's word and dot. */
async function listTreeAndMap(pc: Machine, options: { status?: PcFinding; failure?: RelayFailure; reason?: AccountOtherPc["reason"] } = {}) {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const machines = [{ ...machine, id: "here", kind: "local", name: "Local" } as Machine, pc];
  const hosted = options.status !== undefined || options.failure !== undefined || options.reason !== undefined
    ? await hostedPage({
        rows: [accountLink({ server_id: id, name: pc.name }, options.reason ? { reason: options.reason } : {})],
        ...(options.status !== undefined ? { probe: options.status } : { holdSaved: true }),
        ...(options.failure !== undefined ? { failures: new Map([[id, options.failure]]) } : {}),
      })
    : null;
  try {
    await view(<PagePcs shown>
      <ul><MyPcRow machine={pc} outside={false} items={[]} /></ul>
      {tree([pc])}
      <RelayOrbitMap machines={machines} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    if (hosted && options.status !== undefined) await flushUntil(() => hosted.checked.mock.calls.length > 0);
    const row = page.one(`li.devices-row[data-machine="${pc.id}"]`), node = page.one(`[data-orbit-node="machine:${pc.id}"]`);
    return {
      list: [row.querySelector(".settings-description")?.textContent, row.querySelector(".status-dot")?.getAttribute("data-state"), row.querySelector(".devices-kind")?.textContent],
      tree: page.one(".machine-group .machine-state").textContent?.split(" · ")[0],
      treeFull: page.one(".machine-group .machine-state").textContent,
      descriptions: [...page.container.querySelectorAll(`li.devices-row[data-machine="${pc.id}"] .settings-description`)].map((el) => el.textContent),
      // an agent of a PC that is not open says the PC's state last in its tip
      agentTip: page.container.querySelector(".agent-row")?.getAttribute("title")?.split("\n").at(-1),
      // the map's head counts the PC connected as its row in the list draws it open
      counted: [page.one(".relay-orbit-summary").textContent, row.classList.contains("is-away") ? "0 of 1 connected" : "1 of 1 connected"],
      // the words in full, as the node reads them out: the drawing shortens a long one
      map: [node.getAttribute("aria-label"), node.querySelector(".relay-orbit-status")?.getAttribute("data-state"),
        node.querySelector(".relay-orbit-status > title")?.textContent],
    };
  } finally { await hosted?.cleanup(); }
}

const pairingRecovery = "That PC removed this PC's access. Add it again with a new pairing link.";
const mapCases: { name: string; patch: Partial<Machine>; status?: PcFinding; failure?: RelayFailure; word: string; tree?: string; detail?: string }[] = [
  { name: "on", patch: { runtime: "herdr", herdr: { protocol: 1, version: "0.9.5" } }, status: answered, word: "On" },
  { name: "off with its reason, over a session still trying", patch: { state: "reconnecting", snapshot: { workspaces: [{ workspace_id: "w1", label: "main", number: 1, focused: false, pane_count: 1, tab_count: 1, active_tab_id: "t1" }], tabs: [], layouts: [], agents: [], protocol: 1, version: "test", panes: [{ pane_id: "p1", workspace_id: "w1", tab_id: "t1", terminal_id: "term-1", focused: false, revision: 1, agent: "claude", display_agent: "Claude", agent_status: "working" }] } as unknown as Machine["snapshot"] }, status: off, word: "Off" },
  // another PC this page opens itself, folded: no session, and the page's check found it on
  { name: "a folded tree a check found on", patch: { id: `shell-pc-${id}`, state: "disconnected" }, status: answered, word: "On" },
  { name: "failed to open", patch: { runtime: "herdr", herdr: { protocol: 1, version: "0.9.5" } }, status: answered, failure: "pc-unresponsive", word: "Could not reach this machine" },
  { name: "off after a failed open", patch: {}, status: off, failure: "pc-unresponsive", word: "Off" },
  { name: "not checked yet, its session ended by hand", patch: { state: "disconnected" }, word: "Disconnected" },
  { name: "its session failing", patch: { state: "error", error: "The relay could not be reached" }, word: "Could not reach this machine", detail: "The relay could not be reached" },
  { name: "the PC refused its saved pairing", patch: { state: "error", pairing_refused: true, error: pairingRecovery }, word: "Pairing refused", detail: pairingRecovery },
  // the tree says it in its update notice, not as the state word
  { name: "an update needed", patch: { action_required: "update_bridge" }, status: answered, word: "Update needed", tree: "" },
  // an SSH login Tailscale holds for the person's approval: no failure, no Reconnecting…; the tree says it in its notice
  { name: "an SSH login waiting on its Tailscale approval", patch: { kind: "ssh", state: "reconnecting", action_required: "tailscale_check", failing_ms: 60_000, error: "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/check1" }, word: "Waiting for your approval", tree: "" },
];
it.each(mapCases)("the map words and dots a PC as its row in the list and its tree do: $name", async ({ patch, status, failure, word, tree = word, detail }) => {
  const pc: Machine = { ...machine, relay: { server_id: id, relay: "wss://relay.example" }, ...patch };
  const drawn = await listTreeAndMap(pc, { ...(status !== undefined ? { status } : {}), ...(failure !== undefined ? { failure } : {}) });
  const [listWord, listDot, way] = drawn.list;
  expect([listWord, drawn.tree]).toEqual([word, tree]);
  if (detail !== undefined) expect(drawn.treeFull).toBe(`${tree} · ${detail}`);
  expect(drawn.map).toEqual([[pc.name, listWord, listWord === "On" ? way : null].filter(Boolean).join(", "), listDot, listWord]);
  expect(drawn.counted[0]).toBe(drawn.counted[1]);
  // the list recedes exactly the rows whose dot is not green, which are the ones the map's head does not count
  expect(drawn.counted[1]).toBe(listDot === "ready" ? "1 of 1 connected" : "0 of 1 connected");
  // a session's runtime is said only while it is up and its row says nothing against it
  if (patch.runtime) expect(drawn.descriptions).toEqual(word === "On" ? [word, "herdr TUI 0.9.5"] : [word]);
  if (patch.snapshot) expect(drawn.agentTip).toBe(word);
});

async function matchedRoster(pc: Machine, directory: MyPc, otherRegistrations: readonly Machine[] = []) {
  const local: Machine = { ...machine, id: "local", kind: "local", name: "Center", server_id: "c".repeat(32) };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [directory] }) };
  const list = createDeviceListStore();
  list.set([]);
  await RelayOrbitStage.preload();
  const roster = [local, pc, ...otherRegistrations];
  await view(<PagePcs shown machines={roster} accountSource={source}>
    {tree([pc])}<MyPcRow machine={pc} outside={false} items={[]} />
    <RelayOrbitMap machines={roster} devices={list} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
  </PagePcs>);
}

it.each(["ssh", "phone tree"])("keeps the live matched roster session out of the offline fold: %s", async kind => {
  const pc: Machine = { ...machine, ...(kind === "ssh" ? { kind: "ssh" as const } : { id: `shell-pc-${id}` }), runtime: "herdr-core" };
  await matchedRoster(pc, { ...desk, offline: true });
  const node = page.one(`[data-orbit-node="account:${id}"]`);
  expect(node.getAttribute("aria-label")).toBe("Desk, On");
  expect(node.classList.contains("is-away")).toBe(false);
  expect(node.querySelector(".relay-orbit-status")?.getAttribute("data-state")).toBe("ready");
  expect(page.one(".relay-orbit-summary").textContent).toBe("1 of 1 PC on · 0 devices");
  expect(page.one(".machine-group").hidden).toBe(false);
  expect([...page.container.querySelectorAll("[data-machine] .settings-description")].map(el => el.textContent)).toEqual(["On", "herdr-core"]);
});

it("keeps a connected bridge update visible in the account map and the roster row", async () => {
  const ssh: Machine = { ...machine, kind: "ssh", id: "ssh-desk", action_required: "update_bridge" };
  for (const other of [[], [machine]]) {
    await matchedRoster(ssh, desk, other);
    const word = page.one("[data-machine] .settings-description").textContent;
    expect(word).toBe("Update needed");
    const node = page.one(`[data-orbit-node="account:${id}"]`);
    expect(node.getAttribute("aria-label")).toBe(`Desk, ${word}`);
    expect(node.querySelector(".relay-orbit-status")?.getAttribute("data-state")).toBe("needs-you");
    expect(page.one(".relay-orbit-summary").textContent).toBe("0 of 1 PC on · 0 devices");
    expect(page.container.querySelectorAll(".relay-orbit-edge.is-ssh")).toHaveLength(1);
  }
});

it("keeps the matched roster retry and does not apply a viewer removal to the host's SSH registration", async () => {
  window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: id, account: null, why: "revoked", at: 1 }]));
  await matchedRoster({ ...machine, kind: "ssh", state: "reconnecting", error: "ssh: connect to host desk port 22: Connection refused" }, desk);
  // the map reads the row the list reads for a machine the roster registers (lead, 2026-12-09): the host's SSH route's word
  expect(page.one(`[data-orbit-node="account:${id}"]`).getAttribute("aria-label")).toBe("Desk, Could not reach this machine");
  expect(page.one("[data-machine] .settings-description").textContent).toBe("Could not reach this machine");
  expect(page.one(".machine-group .machine-recheck").textContent).toBe("Check again");
});

it("draws no offline dot for an unchecked matched PC when its SSH session is disconnected", async () => {
  await matchedRoster({ ...machine, kind: "ssh", enabled: false, state: "disconnected" }, desk);
  const node = page.one(`[data-orbit-node="account:${id}"]`);
  expect(node.getAttribute("aria-label")).toBe("Desk, Seen recently");
  expect([page.one(".machine-header").querySelectorAll(".machine-dot").length, page.one("[data-machine]").querySelectorAll(".status-dot").length,
    node.querySelectorAll(".relay-orbit-status").length]).toEqual([0, 0, 0]);
  // one machine, one word (lead, close-qa 2026-12-09): the account's word, the closed SSH session a detail of that route
  expect([...page.container.querySelectorAll("[data-machine] .settings-description")].map(el => el.textContent)).toEqual(["Seen recently", "SSH: Disconnected"]);
});

it("counts the checked matched PC once with both host routes and selects its live list row", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const ssh: Machine = { ...machine, id: "ssh-desk", kind: "ssh", name: "Registration" };
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "Here", server_id: "c".repeat(32) }, ssh, { ...machine, id: "relay-desk", route: "relay" }];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [desk] }) };
  function Surface() {
    const [picked, select] = useOrbitSelection();
    return <div className="settings-dialog">
      <MyPcRow machine={ssh} outside={false} items={[]} selected={picked?.kind === "machine" && picked.id === ssh.id} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={picked} onSelectTarget={select} />
    </div>;
  }
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.endsWith("/api/relay")) return Response.json({ phase: "online", blocked: null });
    if (path.endsWith("/api/account/status")) return Response.json({ account: "acct" });
    return new Response(null, { status: 404 });
  }, { preconnect: saved.preconnect });
  try { await view(<PagePcs shown machines={roster} accountSource={source}><Surface /></PagePcs>); }
  finally { globalThis.fetch = saved; }
  const word = page.one("[data-machine] .settings-description").textContent;
  expect(word).toBe("On");
  const nodes = page.container.querySelectorAll("[data-orbit-node]");
  expect(nodes).toHaveLength(1);
  expect(nodes[0]?.getAttribute("aria-label")).toBe(`Desk, ${word}`);
  expect(nodes[0]?.getAttribute("data-orbit-node")).toBe(`account:${id}`);
  expect(nodes[0]?.querySelector(".relay-orbit-status")?.getAttribute("data-state")).toBe("ready");
  expect(page.container.querySelectorAll(".relay-orbit-edge.is-ssh")).toHaveLength(1);
  expect(page.container.querySelectorAll(".relay-orbit-edge-sleeve.is-ssh")).toHaveLength(1);
  expect(page.container.querySelectorAll(".relay-orbit-edge.is-relay")).toHaveLength(2);
  expect(page.one(".relay-orbit-summary").textContent).toBe("1 of 1 PC on · 0 devices");
  const row = page.one<HTMLElement>("[data-machine]");
  const scrolled: string[] = [];
  row.scrollIntoView = () => { scrolled.push(row.className); };
  await act(async () => { page.one("[data-orbit-node]").dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
  expect(scrolled).toHaveLength(1);
  expect(scrolled[0]).toContain("is-orbit-selected");
  expect(page.one("[data-orbit-node]").getAttribute("aria-pressed")).toBe("true");
});

/** This host's SSH registration of a PC, worded in the sidebar's tree, Settings' list and the map, with the page's check of that PC. */
async function sshOfAccountPc(state: "ready" | "offline", serverId = id, relayRoute = false, { sshUp = false, failedOpen = false, carrierLost = false } = {}) {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const ssh: Machine = { ...machine, id: "ssh-p3", kind: "ssh", name: "cqa-p3@127.0.0.1", server_id: serverId, target: { destination: "cqa-p3@127.0.0.1", port: 1 },
    ...(sshUp ? { state: "connected", error: null } : { state: "reconnecting", error: "ssh: connect to host 127.0.0.1 port 1: Connection refused" }) };
  // with `relayRoute`, this host also reaches the PC through the relay right now
  const relay: Machine = { ...keyless, id: "relay-p3", name: "P3 relay", route: "relay", relay: { server_id: serverId, relay: "wss://relay.example" } };
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "P1", server_id: "c".repeat(32) }, ssh, ...(relayRoute ? [relay] : [])];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [{ ...desk, name: "P3", offline: state === "offline" }] }) };
  const hosted = await hostedPage({
    here: "c".repeat(32),
    rows: [accountLink({ server_id: id, name: "P3", offline: state === "offline" })],
    ...(state === "offline" ? { holdSaved: true } : { probe: answered }),
    ...(failedOpen ? { failures: new Map([[serverId, "pc-unresponsive" as const]]) } : {}),
  });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source} carrierLost={carrierLost}>
      {tree([ssh])}<ul className="my-pcs"><MyPcRow machine={ssh} outside={false} items={[]} /></ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    if (state === "ready") await flushUntil(() => hosted.checked.mock.calls.length > 0);
    const list = [...page.container.querySelectorAll("[data-machine] .settings-description")].map(el => el.textContent);
    const sidebar = [...page.container.querySelectorAll(".machine-group .machine-state-word")].map(el => el.textContent);
    return {
      sidebar: sidebar[0], sidebars: sidebar.length,
      sidebarDetail: [...page.container.querySelectorAll(".machine-group .machine-state")].map(el => el.textContent).join(" | "),
      list: list[0], listDetail: list.slice(1),
      map: [...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("aria-label")),
      rows: page.container.querySelectorAll(".my-pcs li.devices-row").length,
      check: page.container.querySelectorAll(".machine-group .machine-recheck").length,
      edges: [...page.container.querySelectorAll(".relay-orbit-edge")].map(el => el.getAttribute("class") ?? "").sort(),
    };
  } finally { await hosted.cleanup(); }
}

it("words an account PC its SSH route cannot reach by the account's fact everywhere, the SSH failure a detail of that route", async () => {
  const drawn = await sshOfAccountPc("ready");
  expect([drawn.sidebar, drawn.sidebars, drawn.list, drawn.map]).toEqual(["On", 1, "On", ["P3, On"]]);
  expect(drawn.listDetail).toEqual(["SSH: could not connect"]);
  expect(drawn.sidebarDetail).toContain("SSH: could not connect");
  expect([drawn.rows, drawn.check]).toEqual([1, 1]);
  // an unreachable route draws no line
  expect(drawn.edges.filter(edge => edge.includes("is-ssh"))).toEqual([]);
});

it("words an account PC On while this host's live SSH session to it is up, though the window's relay open of it failed, that failure a detail of the relay route", async () => {
  const control = await sshOfAccountPc("ready", id, false, { sshUp: true });
  expect([control.sidebar ?? "On", control.list, control.map]).toEqual(["On", "On", ["P3, On"]]);
  const drawn = await sshOfAccountPc("ready", id, false, { sshUp: true, failedOpen: true });
  expect([drawn.list, drawn.map]).toEqual(["On", ["P3, On"]]);
  expect(drawn.sidebar === undefined || drawn.sidebar === "On").toBe(true);
  expect(drawn.sidebarDetail).not.toContain("Could not reach this machine");
  expect(drawn.sidebarDetail).toContain("Relay: could not connect");
  expect(drawn.listDetail).toEqual(["Relay: could not connect"]);
});

it("keeps the window's failed relay open of an account PC once this host's carrier is lost, its last roster's SSH session no live route", async () => {
  const drawn = await sshOfAccountPc("ready", id, false, { sshUp: true, failedOpen: true, carrierLost: true });
  expect([drawn.list, drawn.map]).toEqual(["Could not reach this machine", ["P3, Could not reach this machine"]]);
  expect(drawn.sidebarDetail).not.toContain("Relay: could not connect");
});

it("words an account PC On through its live relay route while its SSH route is down, drawing the relay line and no SSH line", async () => {
  const drawn = await sshOfAccountPc("ready", id, true);
  expect([drawn.sidebar, drawn.list, drawn.map]).toEqual(["On", "On", ["P3, On"]]);
  expect(drawn.listDetail).toEqual(["SSH: could not connect"]);
  expect(drawn.sidebarDetail).toContain("SSH: could not connect");
  expect(drawn.sidebarDetail).not.toMatch(/^Could not reach/);
  expect(drawn.edges.filter(edge => edge.includes("is-ssh"))).toEqual([]);
  expect(drawn.edges.filter(edge => edge.includes("is-relay"))).toHaveLength(2);
});

it("words an account PC the account finds off Off everywhere while its SSH route fails too", async () => {
  const drawn = await sshOfAccountPc("offline");
  expect([drawn.sidebar, drawn.list, drawn.map]).toEqual(["Off", "Off", ["P3, Off"]]);
  expect(drawn.listDetail).toEqual(["SSH: could not connect"]);
});

it("words an SSH PC that is no account PC by its own session, as before", async () => {
  const drawn = await sshOfAccountPc("ready", "d".repeat(32));
  expect([drawn.sidebar, drawn.sidebars, drawn.list, drawn.listDetail]).toEqual(["Could not reach this machine", 1, "Could not reach this machine", []]);
});

it("draws the account PCs whose roster trees an older PC forwards with the word and dot its sidebar trees and list rows say, one node a machine", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const lab = "b".repeat(32);
  // a 0.5.15 PC's page: its roster forwards its relay trees to the account's PCs, and it answers no pc-links
  const forwarded = (key: string, name: string, server: string, state: Machine["state"]): Machine =>
    ({ ...keyless, id: key, kind: "relay", name, relay: { server_id: server, relay: "wss://relay.example" }, state });
  const trees = [forwarded("desk-tree", "Desk", id, "connecting"), forwarded("lab-tree", "Lab", lab, "connected")];
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "Old", server_id: "c".repeat(32) }, ...trees];
  const directory: MyPc[] = [desk, { ...desk, server_id: lab, name: "Lab" }];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const hosted = await hostedPage({
    here: "c".repeat(32),
    rows: [accountLink({ server_id: id, name: "Desk" }), accountLink({ server_id: lab, name: "Lab" })],
    probe: async ({ server_id }) => server_id === id ? answered : off,
  });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source}>
      {tree(trees)}<ul className="my-pcs">{trees.map(pc => <MyPcRow key={pc.id} machine={pc} outside={false} items={[]} />)}</ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => page.container.querySelector(`.my-pcs [data-machine="desk-tree"] .settings-description`)?.textContent === "On");
    const firstWord = (text: string | null | undefined) => text?.split(" · ")[0] ?? null;
    const sidebar = Object.fromEntries([...page.container.querySelectorAll(".machine-list [aria-label^='PC ']")]
      .map(group => [group.getAttribute("aria-label")!.slice("PC ".length), firstWord(group.querySelector(".machine-state")?.textContent)]));
    const list = Object.fromEntries(trees.map(pc => [pc.name, page.container.querySelector(`.my-pcs [data-machine="${pc.id}"] .settings-description`)?.textContent]));
    const map = Object.fromEntries([...page.container.querySelectorAll("[data-orbit-node]")].map(node => node.getAttribute("aria-label")!.split(", ", 2)));
    expect({ sidebar, list, map }).toEqual({ sidebar: { Desk: "On", Lab: "On" }, list: { Desk: "On", Lab: "On" }, map: { Desk: "On", Lab: "On" } });
    const listDots = trees.map(pc => page.one(`.my-pcs [data-machine="${pc.id}"]`).querySelector(".status-dot")?.getAttribute("data-state") ?? null);
    const mapDots = [id, lab].map(server => page.one(`[data-orbit-node="account:${server}"]`).querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null);
    expect(mapDots).toEqual(listDots);
    expect(page.container.querySelectorAll("[data-orbit-node]")).toHaveLength(2);
  } finally { await hosted.cleanup(); }
});

it("draws an account PC with two registrations here, before the account's first answer, with the row and pick of the one the list goes to, whatever their order", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const ssh: Machine = { ...machine, id: "ssh-p3", kind: "ssh", name: "p3-ssh", server_id: id, state: "reconnecting",
    error: "ssh: connect to host p3.lan port 22: Connection refused", target: { destination: "me@p3.lan" } };
  const tree: Machine = { ...keyless, id: "tree-p3", kind: "relay", name: "P3", route: "relay", relay: { server_id: id, relay: "wss://relay.example" } };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [{ ...desk, name: "P3" }] }) };
  const picks: unknown[] = [];
  const seen = [];
  for (const order of [[ssh, tree], [tree, ssh]]) {
    const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "P1", server_id: "c".repeat(32) }, ...order];
    await view(<PagePcs key={order[0]!.id} shown machines={roster} accountSource={source}>
      <ul className="my-pcs">{order.map(pc => <MyPcRow key={pc.id} machine={pc} outside={false} items={[]} />)}</ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={target => picks.push(target)} />
    </PagePcs>);
    const node = page.one(`[data-orbit-node="account:${id}"]`);
    const listed = (pc: Machine) => [page.one(`.my-pcs [data-machine="${pc.id}"] .settings-description`).textContent,
      page.one(`.my-pcs [data-machine="${pc.id}"]`).querySelector(".status-dot")?.getAttribute("data-state") ?? null];
    await act(async () => { node.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true }) as unknown as Event); });
    seen.push({ node: [node.getAttribute("aria-label")?.split(", ")[1], node.querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null], tree: listed(tree), pick: picks.at(-1) });
  }
  expect(seen[0]).toEqual(seen[1]);
  expect(seen[0]?.node).toEqual(seen[0]?.tree);
  expect(seen[0]?.pick).toEqual({ kind: "machine", id: tree.id });
});

// B1: what a hosted PC page says of the others is what its own check found; checked before its own check answers, while
// it runs, and once it found each on or off
const oldPageChecks: { name: string; status: PcFinding | "pending" | null; word: string; head: string }[] = [
  // the word a folded tree no check has answered says on any PC's page
  { name: "its own check not answered yet", status: null, word: "Unknown", head: "0 of 3 PCs on" },
  { name: "its own check running", status: "pending", word: "Checking…", head: "0 of 3 PCs on" },
  { name: "its own check found them on", status: answered, word: "On", head: "3 of 3 PCs on" },
  { name: "its own check found them off", status: off, word: "Off", head: "0 of 3 PCs on" },
];
it.each(oldPageChecks)("words the account PCs a hosted page lists by its own check on the sidebar, the list and the map: $name", async ({ status, word, head }) => {
  const own = "c".repeat(32);
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const others = [["N3", "d"], ["N4", "e"], ["O4", "f"]].map(([name, c]) => ({ name: name!, server_id: c!.repeat(32) }));
  // the PCs this page lists as trees, folded, and its own check of each through the relay as the case has it
  const trees: Machine[] = others.map(pc => ({ ...keyless, id: `shell-pc-${pc.server_id}`, kind: "relay", name: pc.name, state: "disconnected",
    relay: { server_id: pc.server_id, relay: "wss://relay.example" } }));
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "O3", server_id: own }, ...trees];
  const { joined: _joined, ...unjoinedDesk } = desk;
  const directory: MyPc[] = [
    { ...unjoinedDesk, server_id: own, name: "O3", last_seen_at: null },
    ...others.map(pc => ({ ...unjoinedDesk, ...pc, last_seen_at: null })),
  ];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: directory }) };
  const hosted = await hostedPage({
    here: own,
    rows: others.map(pc => accountLink(pc)),
    ...(status === null ? { holdSaved: true } : { probe: status }),
  });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source}>
      {tree(trees)}<ul className="my-pcs">{trees.map(pc => <MyPcRow key={pc.id} machine={pc} outside={false} items={[]} />)}</ul>
      <RelayOrbitMap machines={roster} devices={devices} accountDevices={[]} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    if (status !== null) {
      await flushUntil(() => hosted.checked.mock.calls.length >= (status === "pending" ? 1 : 3));
      if (status !== "pending") await act(async () => { await locks.released(); });
    }
    const sidebar = trees.map(pc => page.container.querySelector(`.machine-list [aria-label="PC ${pc.name}"] .machine-state`)?.textContent?.split(" · ")[0] ?? "");
    const list = trees.map(pc => page.container.querySelector(`.my-pcs [data-machine="${pc.id}"] .settings-description`)?.textContent?.split(" · ")[0]);
    const map = others.map(pc => page.container.querySelector(`[data-orbit-node="account:${pc.server_id}"]`)?.getAttribute("aria-label")?.split(", ")[1]);
    const all = Array(3).fill(word);
    expect({ sidebar, list, map }).toEqual({ sidebar: all, list: all, map: all });
    expect(page.one(".relay-orbit-summary").textContent).toStartWith(head);
  } finally { await hosted.cleanup(); }
});

/** An account PC whose saved relay pairing here was refused, with or without a live SSH session to it, as all three say it. */
async function refusedPairing(sshUp: boolean) {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const refused: Machine = { ...keyless, id: "relay-p3", name: "P3", relay: { server_id: id, relay: "wss://relay.example" },
    state: "error", pairing_refused: true, error: pairingRecovery };
  const ssh: Machine = { ...machine, id: "ssh-p3", kind: "ssh", name: "p3-ssh", server_id: id, state: "connected", error: null, target: { destination: "me@p3.lan" } };
  const regs = sshUp ? [refused, ssh] : [refused];
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "P1", server_id: "c".repeat(32) }, ...regs];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [{ ...desk, name: "P3" }] }) };
  await view(<PagePcs key={String(sshUp)} shown machines={roster} accountSource={source}>
    {tree([refused])}<ul className="my-pcs"><MyPcRow machine={refused} outside={false} items={[]} /></ul>
    <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
  </PagePcs>);
  const list = [...page.container.querySelectorAll(`.my-pcs [data-machine="${refused.id}"] .settings-description`)].map(el => el.textContent);
  return {
    sidebar: page.one(".machine-group .machine-state").textContent,
    list,
    map: page.one(`[data-orbit-node="account:${id}"]`).getAttribute("aria-label")?.split(", ")[1],
  };
}

it("words an account PC On with its refused saved pairing a detail of the relay route while another route reaches it live", async () => {
  const drawn = await refusedPairing(true);
  expect([drawn.list[0], drawn.map]).toEqual(["On", "On"]);
  expect(drawn.list.slice(1)).toEqual(["Relay: Pairing refused"]);
  expect(drawn.sidebar).toStartWith("On · Relay: Pairing refused");
});

it("words an account PC Pairing refused on all three while nothing live reaches it", async () => {
  const drawn = await refusedPairing(false);
  expect([drawn.list[0], drawn.map, drawn.sidebar?.split(" · ")[0]]).toEqual(["Pairing refused", "Pairing refused", "Pairing refused"]);
  expect(drawn.list).toHaveLength(1);
});

it("words a PC no check has answered yet Checking… with the same checking dot in the sidebar and on the map, and counts it not On", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const fresh = "f".repeat(32);
  const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local" } as Machine];
  const hosted = await hostedPage({ rows: [accountLink({ server_id: fresh, name: "New" })], probe: "pending" });
  try {
    await view(<PagePcs shown>
      {tree(roster)}
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => hosted.checked.mock.calls.length > 0);
    const link = page.one("li.shell-pc"), node = page.one(`[data-orbit-node="link:${fresh}"]`);
    expect([link.querySelector(".shell-pc-off > span")?.textContent, node.getAttribute("aria-label")?.split(", ")[1]]).toEqual(["Checking…", "Checking…"]);
    expect([link.querySelector(".status-dot")?.getAttribute("data-state"), node.querySelector(".relay-orbit-status")?.getAttribute("data-state")]).toEqual(["checking", "checking"]);
    expect(page.one(".relay-orbit-summary").textContent).toBe("0 of 1 connected");
  } finally { await hosted.cleanup(); }
});


it("a newly joined PC whose first check answered reads On in its tree, its link row, the PC switch, My PCs and the map, until that answer lapses", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const fresh = "b".repeat(32);
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, state: "disconnected", relay: { server_id: id, relay: desk.join!.relay } };
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "Here", server_id: "c".repeat(32) }, folded];
  const newPcs: MyPc[] = [{ ...desk, last_seen_at: null, accountOpen: true }, { ...desk, server_id: fresh, name: "Fresh", last_seen_at: null, accountOpen: true }];
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: newPcs }) };
  // the PC switch opens as its sheet at a phone's width
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const words = async () => {
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    const hint = (item: string) => document.querySelector(`[data-item="${item}"] .row-sheet-hint`)?.textContent;
    const seen = {
      map: page.one(`[data-orbit-node="account:${id}"]`).getAttribute("aria-label"),
      myPcs: page.one(`[data-machine="${folded.id}"] .settings-description`).textContent,
      tree: page.one(".machine-group .machine-state").textContent,
      link: page.one(`a[href="/s/${fresh}/"]`).closest("li")!.querySelector(".shell-pc-off > span")?.textContent?.split(" · ")[0],
      switch: [hint(`pc:${folded.id}`), hint(`link:${fresh}`)],
    };
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    return seen;
  };
  jest.useFakeTimers();
  const answeredOnce = new Set<string>();
  const hosted = await hostedPage({
    here: "c".repeat(32),
    rows: newPcs.map(pc => accountLink(pc)),
    probe: ({ server_id }) => answeredOnce.has(server_id) ? new Promise(() => {}) : (answeredOnce.add(server_id), Promise.resolve(answered)),
  });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source}>
      <HeaderPcSwitch name="Here" className="test" machines={roster} selectedMachineId="local" onPick={noop} />
      {tree([folded])}<MyPcRow machine={folded} outside={false} items={[]} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => page.one(".machine-group .machine-state").textContent === "On"
      && page.one(`a[href="/s/${fresh}/"]`).closest("li")?.querySelector(".shell-pc-off > span")?.textContent?.split(" · ")[0] === "On");
    // the PC switch words only a PC that is not On (HeaderPcSwitch): no hint is its On
    expect(await words()).toEqual({ map: "Desk, On", myPcs: "On", tree: "On", link: "On", switch: [undefined, undefined] });
    // the answer settled it: nothing spins and nothing asks for another check
    expect(page.container.querySelector(".machine-group .machine-recheck")).toBeNull();
    // an answer is live evidence for as long as this page's own would be: past that, each row says what it said before it
    await act(async () => { jest.advanceTimersByTime(OFFLINE_AFTER_MS); });
    const lapsed = await words();
    // one machine, one word (#5732): the tree and My PCs say the account row's word of Desk, which says what it said before
    // the answer (Checking… for a PC that joined and never checked in), as the link row of Fresh does
    expect({ myPcs: lapsed.myPcs, tree: lapsed.tree, link: lapsed.link, switch: lapsed.switch }).toEqual({ myPcs: "Checking…", tree: "Checking…", link: "Checking…", switch: ["Checking…", "Checking…"] });
    expect(lapsed.map).toBe("Desk, Checking…");
  } finally { await hosted.cleanup(); jest.useRealTimers(); }
});

it("says the same word for a PC that never checked in on the sidebar, the list and the map once the check's answer of it is 15 minutes old", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, state: "disconnected", relay: { server_id: id, relay: desk.join!.relay } };
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "Here", server_id: "c".repeat(32) }, folded];
  const fresh: MyPc = { ...desk, last_seen_at: null, accountOpen: true };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [fresh] }) };
  const words = () => {
    const node = page.one(`[data-orbit-node="account:${id}"]`);
    return {
      sidebar: page.one(".machine-group .machine-state").textContent?.split(" · ")[0],
      list: page.one(`[data-machine="${folded.id}"] .settings-description`).textContent,
      map: node.getAttribute("aria-label")?.split(", ")[1],
      mapDot: node.querySelector(".relay-orbit-status")?.getAttribute("data-state") ?? null,
      head: page.one(".relay-orbit-summary").textContent,
    };
  };
  jest.useFakeTimers();
  const answeredOnce = new Set<string>();
  const hosted = await hostedPage({
    here: "c".repeat(32),
    rows: [accountLink(fresh)],
    probe: ({ server_id }) => answeredOnce.has(server_id) ? new Promise(() => {}) : (answeredOnce.add(server_id), Promise.resolve(answered)),
  });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source}>
      {tree([folded])}<ul><MyPcRow machine={folded} outside={false} items={[]} /></ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => words().sidebar === "On");
    expect(words()).toMatchObject({ sidebar: "On", list: "On", map: "On", mapDot: "ready" });
    await act(async () => { jest.advanceTimersByTime(OFFLINE_AFTER_MS); });
    // 15 minutes on, the answer is no longer evidence: the three say one word, none of them On, and the head counts no On
    const lapsed = words();
    expect([lapsed.sidebar, lapsed.list, lapsed.map]).toEqual([lapsed.list, lapsed.list, lapsed.list]);
    expect(lapsed.list).not.toBe("On");
    expect(lapsed.mapDot).not.toBe("ready");
    expect(lapsed.head).toStartWith("0 of 1");
  } finally { await hosted.cleanup(); jest.useRealTimers(); }
});

it("keeps a newly joined PC's checking dot, with no Check again, on the list, its tree and the map while the check of it is still asking", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const folded: Machine = { ...machine, id: `shell-pc-${id}`, state: "disconnected", relay: { server_id: id, relay: desk.join!.relay } };
  const roster: Machine[] = [{ ...machine, id: "local", kind: "local", name: "Here", server_id: "c".repeat(32) }, folded];
  const fresh: MyPc = { ...desk, last_seen_at: null, accountOpen: true };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [fresh] }) };
  let asked!: () => void;
  const asking = new Promise<void>((resolve) => { asked = resolve; });
  const hosted = await hostedPage({ here: "c".repeat(32), rows: [accountLink(fresh)], probe: () => { asked(); return new Promise(() => {}); } });
  try {
    await view(<PagePcs shown machines={roster} accountSource={source}>
      {tree([folded])}<ul><MyPcRow machine={folded} outside={false} items={[]} /></ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await act(async () => { await asking; });
    const row = page.one(`[data-machine="${folded.id}"]`);
    const node = page.one(`[data-orbit-node="account:${id}"]`);
    expect({
      list: [row.querySelector(".settings-description")?.textContent, row.querySelector(".status-dot")?.getAttribute("data-state")],
      sidebar: page.one(".machine-group .machine-state").textContent?.split(" · ")[0],
      map: [node.getAttribute("aria-label"), node.querySelector(".relay-orbit-status")?.getAttribute("data-state")],
      recheck: [...page.window.document.querySelectorAll("button")].filter((button) => button.textContent === "Check again").length,
    }).toEqual({ list: ["Checking…", "checking"], sidebar: "Checking…", map: ["Desk, Checking…", "checking"], recheck: 0 });
  } finally { await hosted.cleanup(); }
});

/** Every other PC the sidebar lists, by name: its word (a tree's state word, a link row's first word), and the same on the map. */
function sidebarAndMapPcs() {
  const firstWord = (text: string | null | undefined) => text?.split(" · ")[0] ?? null;
  const sidebar = Object.fromEntries([
    ...[...page.container.querySelectorAll(".machine-list [aria-label^='PC ']")].map((group) => [group.getAttribute("aria-label")!.slice("PC ".length), firstWord(group.querySelector(".machine-state")?.textContent)]),
    ...[...page.container.querySelectorAll("li.shell-pc")].map((link) => [link.querySelector(".shell-pc-name")!.textContent, firstWord(link.querySelector(".shell-pc-off > span")?.textContent)]),
  ].filter(([name]) => name !== "Local"));
  const map = Object.fromEntries([...page.container.querySelectorAll("[data-orbit-node]")].map((node) => node.getAttribute("aria-label")!.split(", ", 2)));
  return { sidebar, map, head: page.one(".relay-orbit-summary").textContent };
}

it("names PCs of one name on the map by the tails the sidebar tells them apart with", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const [first, second, linked] = ["81e6", "6008", "9abc"].map((start) => start + "0".repeat(28));
  const twin = (key: string, server: string) => ({ ...machine, id: key, server_id: server, name: "Twin", relay: { server_id: server, relay: "wss://relay.example" } });
  const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local" } as Machine, twin("twin-1", first!), twin("twin-2", second!)];
  const hosted = await hostedPage({ rows: [accountLink({ server_id: linked!, name: "Twin" })], probe: answered });
  try {
    await view(<PagePcs shown>
      {tree(roster)}
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => page.container.querySelector("li.shell-pc") !== null);
    const tailed = (name: string, row: Element) => `${name} ${row.querySelector(".machine-kind:not([data-way])")?.textContent ?? ""}`.trim();
    const sidebar = [
      ...[...page.container.querySelectorAll(".machine-list [aria-label^='PC ']")].filter((group) => group.getAttribute("aria-label") !== "PC Local")
        .map((group) => tailed(group.getAttribute("aria-label")!.slice("PC ".length), group)),
      ...[...page.container.querySelectorAll("li.shell-pc")].map((link) => tailed(link.querySelector(".shell-pc-name")!.textContent!, link)),
    ].sort();
    const map = [...page.container.querySelectorAll("[data-orbit-node]")].map((node) => node.getAttribute("aria-label")!.split(", ")[0]).sort();
    expect(sidebar).toEqual(["Twin · 6008", "Twin · 81e6", "Twin · 9abc"]);
    expect(map).toEqual(sidebar);
  } finally { await hosted.cleanup(); }
});

it("draws on the map every other PC the sidebar lists, its trees and its link rows, each with the sidebar's word", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  const [lab, office, hung, folded] = ["b", "d", "e", "f"].map((c) => c.repeat(32));
  const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local" } as Machine, { ...machine, relay: { server_id: id, relay: "wss://relay.example" } },
    { ...machine, id: `shell-pc-${folded!}`, server_id: folded!, name: "Den", relay: { server_id: folded!, relay: "wss://relay.example" }, state: "disconnected" }];
  const keyed = [accountLink({ server_id: id, name: "Desk" }), accountLink({ server_id: lab!, name: "Lab" }), accountLink({ server_id: office!, name: "Office" }), accountLink({ server_id: hung!, name: "Hung" })];
  const hosted = await hostedPage({
    rows: keyed,
    failures: new Map([[hung!, "pc-unresponsive"]]),
    probe: async ({ server_id }) => server_id === office ? off : answered,
  });
  try {
    await view(<PagePcs shown>
      {tree(roster)}
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => sidebarAndMapPcs().sidebar.Lab === "On" && sidebarAndMapPcs().sidebar.Office === "Off");
    const { sidebar, map, head } = sidebarAndMapPcs();
    expect(sidebar).toEqual({ Desk: "On", Den: "Unknown", Lab: "On", Office: "Off", Hung: "Could not reach this machine" });
    expect(map).toEqual(sidebar);
    for (const [pc, name] of [[lab, "Lab"], [office, "Office"], [hung, "Hung"]] as const) {
      const dotTitle = page.one(`[data-orbit-node="link:${pc}"] .relay-orbit-status > title`);
      expect(dotTitle.textContent).toBe(sidebar[name] ?? null);
    }
    expect(head).toBe("2 of 5 connected");
  } finally { await hosted.cleanup(); }
});

it("a sign-in the account service says was removed drops account PCs, shows the Sign in again notice, and keeps a code pairing On", async () => {
  const store = memoryAccountStore();
  const session = {
    service: "https://account.fixture.test", account: "acct", provider: "github" as const,
    access_token: "a", refresh_token: "r", expires_at: Date.now() + 3_600_000, sign_in_id: "removed-si",
  };
  await store.set("session", session);
  await store.set("signin_key", { account: session.account, sign_in_id: session.sign_in_id, key: await newKey(), no: 1 });
  const pair = generateKeyPair();
  const deskId = deriveServerId(pair.publicKey);
  const listed = { server_id: deskId, label: "Desk", added_at: seen, last_seen_at: new Date().toISOString(), completed_at: seen, public_key: Buffer.from(pair.publicKey).toString("hex"),
    relay: "wss://relay.example", new_until: null, admitted_at: seen, admitted_before_you: true };
  let removed = false;
  const ended = Promise.withResolvers<void>();
  const watched: typeof store = { ...store, updateMany: async (names, change) => {
    await store.updateMany(names, change);
    if (await store.get("session") === undefined) ended.resolve();
  } };
  const service = new AccountService({ store: watched, fetch: async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/pcs") return removed ? Response.json({ error: { code: "unauthorized", reason: "device_removed" } }, { status: 401 }) : Response.json({ pcs: [listed] });
    throw new Error(`Unexpected account request: ${path}`);
  } });
  const source = signedInAccount(service, watched);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("folded"); }, events: () => noop });
  installOtherPcs(others);
  Object.assign(page.window, { ovisAccount: { service: session.service, start: noop, open: noop } });
  const paired = { ...machine, id: "independent", server_id: "b".repeat(32), name: "Paired" };
  const roster: Machine[] = [{ ...machine, id: "local", name: "Local", kind: "local", server_id: "c".repeat(32) }, paired];
  const devices = createDeviceListStore();
  devices.set([]);
  await RelayOrbitStage.preload();
  let settingsOpened = 0;
  const sidebarActions = new Proxy({}, { get: (_target, name) => name === "openSettings" ? () => { settingsOpened++; } : noop }) as AppActions;
  function Surface() {
    return <PagePcs shown browserDrive machines={roster} accountSource={source}>
      <MachineSidebar machines={roster} actions={sidebarActions} selectedMachineId="local" selectedPaneId={null}
        activity={{ seqs: () => new Map(), status: () => undefined }} onSelect={noop} onNew={noop} onSetup={noop} onUsageLogin={noop} />
      <MyPcRows machines={roster} accountPcs={null} accountReachable onAccountChanged={noop} relayKey="" watching={false} onSetup={noop} />
      <HeaderPcSwitch name="Local" className="test" machines={roster} selectedMachineId="local" onPick={noop} />
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>;
  }
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  try {
    await view(<Surface />);
    await flushUntil(() => page.container.querySelector(`[data-orbit-node="account:${deskId}"]`) !== null);
    expect(sidebarAndMapPcs().map.Desk).toBe("Seen recently");
    removed = true;
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_PCS_CHANGED_EVENT)); });
    await within(ended.promise, "the sign-in ended", 4_000);
    await act(async () => { page.window.dispatchEvent(new page.window.Event(ACCOUNT_SESSION_EVENT)); });
    await flushUntil(() => page.container.querySelector(".update-notice") !== null);
    const reason = "This device was removed from your account. Sign in again to connect to your other PCs.";
    const { map, head } = sidebarAndMapPcs();
    expect({ desk: map.Desk, paired: map.Paired }).toEqual({ desk: undefined, paired: "On" });
    expect(head).toContain("1 of 1 connected");
    expect(others.rows()).toEqual([]);
    const notice = page.one(".update-notice");
    expect(notice.querySelector("span")?.textContent).toBe(reason);
    const ownEvent = globalThis.Event;
    globalThis.Event = page.window.Event as unknown as typeof Event;
    try {
      await act(async () => [...notice.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === "Sign in again")!.click());
    } finally { globalThis.Event = ownEvent; }
    // the sign-in a signed-out desktop has: Add a connection's relay tab, on PCs & devices
    expect({ asked: requestedSettingsPage(), tab: takeAddConnection(), settingsOpened }).toEqual({ asked: { page: "environments" }, tab: "relay", settingsOpened: 1 });
  } finally {
    await page.render(null);
    Reflect.deleteProperty(page.window, "ovisAccount");
    installOtherPcs(null);
  }
});

it("a PC removed here reads Removed with one Add back on the sidebar, Settings and the map, and Add back ends the removal", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  // what "Remove PC…" kept on this device (removedPcs): the account still lists the PC, the window no longer opens it
  page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: id, account: "acct", why: "here", at: 1 }]));
  const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local", server_id: "c".repeat(32) } as Machine];
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("a removed PC must not open"); }, events: () => noop });
  installOtherPcs(others);
  Object.assign(page.window, { ovisAccount: { service: "https://account.fixture.test", start: noop, open: noop } });
  const source: AccountPcsSource = {
    store: memoryAccountStore(), account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [{ ...desk, accountOpen: true }], browserSignInId: "si-1" }),
  };
  try {
    await view(<PagePcs shown browserDrive machines={roster} accountSource={source}>
      {tree(roster)}
      <ul><SettingsAccountRow pc={desk} /></ul>
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
    </PagePcs>);
    await flushUntil(() => page.container.querySelector(".account-pc-group[data-pc-state='removed']") !== null);
    const { sidebar, map } = sidebarAndMapPcs();
    const settings = page.one("li.devices-row");
    expect({ sidebar: sidebar.Desk, map: map.Desk, settings: settings.getAttribute("data-pc-state") }).toEqual({ sidebar: "Removed", map: "Removed", settings: "removed" });
    // one way back, the same wherever an action is drawn: the sidebar's row and Settings' row (the map draws no actions)
    const row = page.one(".account-pc-group");
    const actionsOf = (el: Element) => [...el.querySelectorAll("button")].map((button) => button.textContent);
    expect({ sidebar: actionsOf(row), settings: actionsOf(settings) }).toEqual({ sidebar: ["Add back"], settings: ["Add back"] });
    await act(async () => row.querySelector<HTMLButtonElement>("button")!.click());
    expect(readRemovals()).toEqual([]);
    expect(page.one("li.devices-row").getAttribute("data-pc-state")).not.toBe("removed");
  } finally {
    await page.render(null);
    Reflect.deleteProperty(page.window, "ovisAccount");
    installOtherPcs(null);
  }
});

it("a PC that removed this phone, its pairing forgotten on its first open, still reads Removed after a restart on Your PCs, the drawer, the switch and the map, each with one Add back that asks to join it again", async () => {
  await RelayOrbitStage.preload();
  const devices = createDeviceListStore();
  devices.set([]);
  // the phone app on another PC's page after a restart: the first open of Rm forgot the pairing with it (its keys are
  // gone), and kept only the removal that open was told (shell.tsx)
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  page.window.localStorage.setItem("ovis:removed-pcs", JSON.stringify([{ server_id: id, account: null, why: "revoked", at: 1, name: "Rm" }]));
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const probe = spyOn(probes, "checkPc").mockResolvedValue(answered);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("a removed PC must not open by itself"); }, events: () => noop });
  installOtherPcs(others);
  const asked: string[] = [];
  Object.defineProperty(page.window.location, "assign", { configurable: true, value: (url: string) => { asked.push(url); } });
  try {
    const roster: Machine[] = [{ ...machine, id: "here", kind: "local", name: "Local", server_id: "c".repeat(32) } as Machine];
    page.window.happyDOM.setViewport({ width: 390, height: 844 });
    await view(<PagePcs shown>
      <HeaderPcSwitch name="Local" className="test" machines={roster} selectedMachineId="here" onPick={() => { throw Error("Add back must not switch PC"); }} />
      {tree(roster)}
      <RelayOrbitMap machines={roster} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} />
      <MyPcs devices={[]} phone={phone} />
    </PagePcs>);
    const yourPc = [...page.container.querySelectorAll("li.my-pc")].find((row) => row.querySelector(".relay-add-saved-name")?.textContent === "Rm");
    expect(yourPc?.querySelector(".my-pc-state")?.textContent).toBe("Removed");
    const { sidebar, map } = sidebarAndMapPcs();
    expect({ yourPcs: yourPc?.querySelector(".my-pc-state")?.textContent, sidebar: sidebar.Rm, map: map.Rm }).toEqual({ yourPcs: "Removed", sidebar: "Removed", map: "Removed" });
    // one way back on each surface that draws actions (the map draws none): it asks to join the PC again on its page
    const link = page.one("li.shell-pc");
    const actionsOf = (row: Element) => [...row.querySelectorAll("button")].map((button) => button.textContent);
    expect({ yourPcs: actionsOf(yourPc!), sidebar: actionsOf(link) }).toEqual({ yourPcs: ["Add back"], sidebar: ["Add back"] });
    await act(async () => yourPc!.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () => link.querySelector<HTMLButtonElement>("button")!.click());
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    expect(document.querySelector(`[data-item="link:${id}"] .row-sheet-hint`)?.textContent).toBe("Removed");
    const switchRow = document.querySelector(`[data-item="link:${id}"]`)!.parentElement!;
    expect([...switchRow.querySelectorAll("button[aria-label]")].map((button) => button.getAttribute("aria-label"))).toEqual(["Add back"]);
    await act(async () => document.querySelector<HTMLButtonElement>('button[aria-label="Add back"]')!.click());
    expect(asked).toEqual([`/s/${id}/`, `/s/${id}/`, `/s/${id}/`]);
    // asking again is not being let in: the row stays Removed until the PC admits this phone (shell.tsx clearPcRemoved)
    expect(sidebarAndMapPcs().sidebar.Rm).toBe("Removed");
  } finally { await page.render(null); others.dispose(); installOtherPcs(null); probe.mockRestore(); saved.mockRestore(); }
});

it("shows the same reachability on the map and list for a PC with no registered key", async () => {
  const pc: Machine = { ...machine, relay: { server_id: id, relay: "wss://relay.example" } };
  const drawn = await listTreeAndMap(pc, { status: answered, failure: "pc-unresponsive", reason: "no_key" });
  const [word, dot] = drawn.list;
  expect([word, dot]).toEqual(["On", "ready"]);
  expect(drawn.map).toEqual([`${pc.name}, ${word}, Relay`, dot, word]);
});

// Before any check: what the account says of the PC (never checked in, heard from lately, not heard from for hours) is
// the one word its folded tree, its link row and My PCs all say
it.each([
  { account: "a PC that has never checked in", off: false, lastSeenAt: null, word: "Checking…" },
  { account: "a PC heard from lately", off: false, lastSeenAt: seen, word: "Seen recently" },
  { account: "a PC not heard from for hours", off: true, lastSeenAt: "2026-12-06T09:00:00Z", word: "Off" },
])("a folded tree, the link row and My PCs say one word before any check for $account", async ({ off, lastSeenAt, word }) => {
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  // no check settles while the rows are read: each stays before its first check
  const probe = spyOn(probes, "checkPc").mockReturnValue(new Promise(() => {}));
  const row = { server_id: id, name: "NewPC", relay: "wss://relay.example", server_public_key: "key", open: true, off, lastSeenAt };
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: () => new Promise(() => {}), events: () => noop, account: { read: async () => true, rows: () => [row] } });
  await others.readAccount();
  installOtherPcs(others);
  try {
    renders(<ShellPcs pcs={[row]} status={new Map()} accountOff={new Set(off ? [id] : [])} recheck={noop} />, ".shell-pc-off > span:first-child", word, off || lastSeenAt === null ? ["Check again"] : []);
    renders(<MyPcs devices={[]} accountPcs={[{ ...desk, offline: off, last_seen_at: lastSeenAt }]} checked={new Map()} phone={phone} />, ".my-pc-state", word);
    const folded: Machine = { ...machine, id: `shell-pc-${id}`, name: "NewPC", relay: { server_id: id, relay: "wss://relay.example" }, state: "disconnected" };
    for (const shown of [false, true]) {
      await view(<PagePcs shown={shown}>{tree([folded])}</PagePcs>);
      expect(page.one('[aria-label="PC NewPC"] .machine-state').textContent?.split(" · ")[0]).toBe(word);
    }
  } finally { await page.render(null); others.dispose(); installOtherPcs(null); probe.mockRestore(); saved.mockRestore(); }
});

it("keeps an account twin without a trusted route as a link next to its namesake tree", async () => {
  const twin = "bbbb".repeat(8);
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const probe = spyOn(probes, "checkPc").mockResolvedValue(answered);
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("a PC with no trusted route must not open a session"); }, events: () => noop,
    account: { read: async () => true, rows: () => [{ server_id: twin, name: "Desk", relay: "wss://relay.example", server_public_key: "key", open: false, off: false, reason: "not_trusted" }] } });
  await others.readAccount();
  installOtherPcs(others);
  try {
    await view(<PagePcs shown>{tree([machine])}</PagePcs>);
    expect(page.one(".machine-group .machine-kind:not([data-way])").textContent).toContain("aaaa");
    const link = page.one(`a[href="/s/${twin}/"]`).closest("li")!;
    expect(link.textContent).toContain("bbbb");
    expect(link.querySelector(".shell-pc-reason")?.textContent).toBe("Not approved for this device");
    expect(link.querySelector("button.shell-pc-check")?.textContent).toBe("Check again");
  } finally { await page.render(null); installOtherPcs(null); probe.mockRestore(); saved.mockRestore(); }
});

it("all PC-page lists show a failed open over an answer and retry the same PC", async () => {
  const calls: string[] = [];
  let currentProbe: PcFinding = answered;
  const hosted = await hostedPage({
    rows: [accountLink({ server_id: id, name: "Desk" }, { open: true })],
    probe: async () => currentProbe,
    failures: new Map([[id, "pc-unresponsive"]]),
    onRetry: (key) => calls.push(key),
  });
  let recheckNow: (() => void) | undefined;
  function Rechecker() {
    const { recheck } = usePagePcs();
    recheckNow = () => recheck(id);
    return null;
  }
  const words = () => [...page.container.querySelectorAll(".settings-description,.connection-text,.account-pc-group .machine-state")].map(el => el.textContent);
  try {
    await view(<PagePcs shown>
      <Rechecker />
      <ul><MyPcRow machine={machine} outside={false} items={[]} /><SettingsAccountRow pc={desk} /></ul>
      <AccountPcList pcs={[desk]} status={new Map([[id, answered]])} />
      <SidebarRow />
    </PagePcs>);
    await flushUntil(() => hosted.checked.mock.calls.length > 0);
    expect(words()).toEqual(Array(4).fill("Could not reach this machine"));
    const retries = [...page.container.querySelectorAll<HTMLButtonElement>("button")].filter(button => button.textContent === "Check again");
    expect(retries).toHaveLength(4);
    for (const button of retries) await act(async () => button.click());
    expect(calls).toEqual([id, id, id, id]);
    // A later definitive off probe supersedes the stored failure in every list, even with an older connected roster.
    currentProbe = off;
    await act(async () => { recheckNow?.(); });
    await flushUntil(() => words().every(text => text?.startsWith("Off")));
    expect(words().map(text => text?.split(" · ")[0])).toEqual(["Off", "Off", "Off", "Off"]);
    expect([...page.container.querySelectorAll("button")].filter(button => button.textContent === "Check again")).toHaveLength(4);
    hosted.failing.clear();
    forgetOpenFailure(id);
    currentProbe = answered;
    await act(async () => { recheckNow?.(); });
    await flushUntil(() => words()[0] === "On");
    // the page's own check of its PC is the same fact in every list: none says only "Seen recently" beside an On
    expect(words()).toEqual(["On", "On", "On · Same Wi-Fi, direct · 3 ms", "On"]);
    expect(page.container.textContent).not.toContain("Check again");
  } finally { await hosted.cleanup(); }
});

it("the hosted account row subscribes to the open failure and reoffers its session on Check again", async () => {
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const lookup = spyOn(indexedDeviceStore, "get").mockResolvedValue(undefined);
  const attempts: string[] = [];
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: (key, _signal, fatal) => { attempts.push(key); if (attempts.length === 1) fatal(new RelayAdmissionTimeoutError("welcome")); return new Promise(() => {}); }, events: () => noop });
  installOtherPcs(others);
  try {
    await view(<PagePcs shown={false}><AccountPcList pcs={[desk]} status={new Map([[id, answered]])} /></PagePcs>);
    expect(page.one(".connection-text").textContent).toStartWith("On ·");
    await act(async () => { others.setCandidates([{ server_id: id, name: "Desk", relay: "wss://relay.example", check: answered }]); others.setInUse(`shell-pc-${id}`); });
    expect(page.one(".connection-text").textContent).toBe("Could not reach this machine");
    await act(async () => page.one<HTMLButtonElement>("li button").click());
    expect(attempts).toEqual([id, id]);
    expect(page.one(".connection-text").textContent).toStartWith("On ·");
  } finally { await page.render(null); installOtherPcs(null); lookup.mockRestore(); saved.mockRestore(); }
});

it("after a reload, a folded tree whose open failed on the page before reads Could not reach this machine with Check again in the tree, the PC switch and My PCs, and Check again opens it", async () => {
  page.window.history.replaceState({}, "", `/s/${"c".repeat(32)}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const lookup = spyOn(indexedDeviceStore, "get").mockResolvedValue(undefined);
  // the account lists the PC and opens it by its key, as the page's lists (and so its trees) have it
  const listed = [{ server_id: id, name: "Desk", relay: "wss://relay.example", server_public_key: "key", open: true, off: false }];
  const deps = (open: OtherPcsDeps["open"]): OtherPcsDeps => ({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key, open, events: () => noop,
    account: { rows: () => listed, read: async () => true } });
  const candidate = { server_id: id, name: "Desk", relay: "wss://relay.example", check: answered };
  try {
    // the page before: the tree in use failed to open, its PC answering all the same
    const before = new OtherPcs(deps((_key, _signal, fatal) => { fatal(new RelayAdmissionTimeoutError("welcome")); return new Promise(() => {}); }));
    before.setCandidates([candidate]);
    before.setInUse(`shell-pc-${id}`);
    expect(before.failure(id)).toBe("pc-unresponsive");
    before.dispose();
    // reloaded: its tree is folded, so this page opens nothing for it, and its own check found the PC answering
    const opened: string[] = [];
    const others = new OtherPcs(deps((key) => { opened.push(key); return new Promise(() => {}); }));
    installOtherPcs(others);
    others.setCandidates([candidate]);
    const folded = others.rows()[0]!;
    expect(pcSession(folded).resting).toBe(true);
    await view(<PagePcs shown={false}>{tree([folded])}</PagePcs>);
    expect(page.one(".machine-group .machine-state").textContent?.split(" · ")[0]).toBe("Could not reach this machine");
    await view(<PagePcs shown={false}><HeaderPcSwitch name="Here" className="test" machines={[{ ...machine, id: "here", name: "Here" }, folded]} selectedMachineId="here" onPick={noop} /></PagePcs>);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    expect(document.querySelector(`[data-item="pc:${folded.id}"] .row-sheet-hint`)?.textContent).toBe("Could not reach this machine");
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    renders(<MyPcs devices={[]} accountPcs={[desk]} checked={new Map([[id, answered]])} phone={phone} />, ".my-pc-state", "Could not reach this machine");
    await view(<PagePcs shown={false}>{tree([folded])}</PagePcs>);
    expect(opened).toEqual([]);
    await act(async () => page.one<HTMLButtonElement>(".machine-recheck").click());
    expect(opened).toEqual([id]);
  } finally { await page.render(null); installOtherPcs(null); dropKeptPcFacts(); lookup.mockRestore(); saved.mockRestore(); }
});

it("clears a failed open another page kept once the PC works on its own page, and a press that opens nothing here leaves it said", async () => {
  page.window.history.replaceState({}, "", `/s/${id}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  try {
    keepOpenFailure(id, "pc-unresponsive");
    const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key, open: () => new Promise(() => {}), events: () => noop });
    // not one of this page's trees (no candidate here): Check again has nothing to open, and the failure stays said
    others.retry(id);
    expect(keptOpenFailure(id)).toBe("pc-unresponsive");
    others.dispose();
    function Page({ state }: { state: Machine["state"] }) { usePagePcWorking([{ id: "local", state }]); return null; }
    await view(<Page state="error" />);
    expect(keptOpenFailure(id)).toBe("pc-unresponsive");
    await view(<Page state="connected" />);
    expect(keptOpenFailure(id)).toBeUndefined();
    // the page's own herdr failing (its roster's own entry in error) as long as an open waits for a roster: a failed open
    // every other list of this browser says; one that comes back first says nothing
    const deadline = new Map<number, () => void>();
    const original = globalThis.setTimeout, clear = globalThis.clearTimeout;
    let ids = 0;
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) => {
      if (ms !== NO_ROSTER_MS) return original(run, ms, ...rest);
      deadline.set(--ids, run);
      return ids;
    }) as unknown as typeof setTimeout);
    const clears = spyOn(globalThis, "clearTimeout").mockImplementation(((timer?: number) => { if (!deadline.delete(timer as number)) clear(timer); }) as typeof clearTimeout);
    try {
      await view(<Page state="error" />);
      await view(<Page state="connected" />);
      expect([deadline.size, keptOpenFailure(id)]).toEqual([0, undefined]);
      await view(<Page state="error" />);
      expect(deadline.size).toBe(1);
      await act(async () => { for (const run of deadline.values()) run(); });
      expect(keptOpenFailure(id)).toBe("pc-unresponsive");
    } finally { timers.mockRestore(); clears.mockRestore(); }
    // the page's own connection to its PC lost: what was kept of it answering is withdrawn (it may have died), an Off stays
    function LostPage({ lost }: { lost: boolean }) { usePagePcWorking([{ id: "local", state: "connected" }], lost); return null; }
    keepFinding(id, { kind: "answered", route: "relay", rttMs: 0 }, null);
    await view(<LostPage lost={false} />);
    expect(keptFinding(id, null)?.kind).toBe("answered");
    await view(<LostPage lost />);
    expect(keptFinding(id, null)).toBeUndefined();
    keepFinding(id, { kind: "offline", reason: "pc", at: Date.now() }, null);
    await view(<LostPage lost={false} />);
    await view(<LostPage lost />);
    expect(keptFinding(id, null)?.kind).toBe("offline");
  } finally { await page.render(null); dropKeptPcFacts(); }
});

it("Your PCs remembers a snapshot error already shown before leaving the PC without an account", async () => {
  page.window.history.replaceState({}, "", `/s/${id}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const local: Machine = { ...machine, kind: "local", id: "local", state: "error", error: "herdr session.snapshot timed out after 10000ms" };
  function OwnPage() { usePagePcWorking([local]); return tree([local]); }
  try {
    await view(<OwnPage />);
    expect(page.one(".machine-state-word").textContent).toBe("Could not reach this machine");
    await page.render(null);
    page.window.history.replaceState({}, "", "/#my-pcs");
    await view(<MyPcs devices={[{ server_id: id, name: "Desk", outdated: false }]} checked={new Map([[id, answered]])} phone={phone} onCheckPc={noop} />);
    expect(page.one(".my-pc-state").textContent).toBe("Could not reach this machine");
    expect(page.one(".my-pc-check").textContent).toBe("Check again");
  } finally { await page.render(null); dropKeptPcFacts(); }
});

it("the PC page shows and keeps a persistent roster failure at the same deadline, never during the grace", async () => {
  page.window.history.replaceState({}, "", `/s/${id}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  const local: Machine = { ...machine, kind: "local", id: "local", state: "error", error: "cannot reach herdr: connection refused" };
  function OwnRow() { return <output>{useMachineRow()(local).word}</output>; }
  const ownPage = <PagePcs shown={false} machines={[local]}><OwnRow /></PagePcs>;
  jest.useFakeTimers();
  try {
    await view(ownPage);
    await act(async () => { jest.advanceTimersByTime(NO_ROSTER_MS - 1); });
    expect([page.one("output").textContent, keptOpenFailure(id)]).toEqual(["reconnecting", undefined]);
    await view(<MyPcs devices={[{ server_id: id, name: "Desk", outdated: false }]} checked={new Map([[id, answered]])} phone={phone} />);
    expect(page.one(".my-pc-state").textContent).toBe("On");
    await view(ownPage);
    await act(async () => { jest.advanceTimersByTime(NO_ROSTER_MS); });
    expect([page.one("output").textContent, keptOpenFailure(id)]).toEqual(["failed", "pc-unresponsive"]);
  } finally { await page.render(null); jest.useRealTimers(); dropKeptPcFacts(); }
});

it("Your PCs after an upgrade lists a forgotten pairing from the old removal mark without admitting it", async () => {
  const storage = page.window.localStorage;
  storage.setItem("ovis-removed-pcs", JSON.stringify({ [id]: "removed", ["b".repeat(32)]: "hidden" }));
  await view(<RelayShell state={{ kind: "empty", account: { kind: "signed-out", error: null } }} scoped={false} iosTab={false}
    onSignIn={noop} onPair={noop} onRetry={noop} onCancel={noop} onBack={noop} onForget={noop} onUpdate={noop} />);
  const rows = page.container.querySelectorAll(".my-pc");
  expect([...rows].map(row => row.querySelector(".my-pc-state")?.textContent)).toEqual(["Removed"]);
  expect(rows[0]?.querySelector(".my-pc-back")?.textContent).toBe("Add back");
  expect(JSON.parse(storage.getItem("ovis:removed-pcs") ?? "[]")).toMatchObject([{ server_id: id, account: null, why: "revoked" }]);
  expect(JSON.parse(storage.getItem("ovis-removed-pcs") ?? "{}")["b".repeat(32)]).toBe("hidden");
});

it("the unanswered pairing card names its retry button in the instruction", () => {
  const host = markup(<RelayShellCardContent props={{ state: { kind: "failed", failure: "pair-unanswered", name: "Desk", detail: null },
    scoped: true, iosTab: false, onPair: noop, onRetry: noop, onCancel: noop, onBack: noop, onForget: noop, onUpdate: noop }} />);
  const retry = host.querySelector(".btn-primary")?.textContent;
  expect(retry).toBe("Try again");
  expect(host.querySelector(".relay-shell-copy")?.textContent).toContain(`${retry}, then press [Approve] on Desk.`);
});

it("the closed off fold contains Office but leaves the failed Lab tree and its retry visible", async () => {
  const labId = "1111".repeat(8);
  const officeId = "bbbb".repeat(8);
  const lab: Machine = { ...machine, id: otherPcId(labId), server_id: labId, name: "Lab", relay: { server_id: labId, relay: "wss://relay.example" }, state: "reconnecting" };
  const office: Machine = { ...machine, id: otherPcId(officeId), server_id: officeId, name: "Office", relay: { server_id: officeId, relay: "wss://relay.example" }, state: "reconnecting" };
  const hosted = await hostedPage({
    rows: [accountLink({ server_id: labId, name: "Lab" }), accountLink({ server_id: officeId, name: "Office" })],
    failures: new Map([[labId, "pc-unresponsive"]]),
    probe: async ({ server_id }) => server_id === officeId ? off : answered,
  });
  try {
    await view(<PagePcs shown>{tree([lab, office])}</PagePcs>);
    await flushUntil(() => page.container.querySelector(".machine-offline-toggle") !== null);
    expect(page.one(".machine-offline-toggle").textContent).toBe("1 PC off");
    expect(page.one('[aria-label="PC Office"]').hidden).toBe(true);
    const group = page.one('[aria-label="PC Lab"]');
    expect(group.hidden).toBe(false);
    expect(group.textContent).toContain("Lab answered but did not finish connecting");
    expect([...group.querySelectorAll("button")].some(button => button.textContent === "Check again")).toBe(true);
  } finally { await hosted.cleanup(); }
});

it("a failed link does not enter the off fold on an account off hint", async () => {
  const office = "bbbb".repeat(8);
  const checked: string[] = [];
  let recording = false;
  const hosted = await hostedPage({
    rows: [accountLink({ server_id: id, name: "Lab", offline: true }, { open: true }), accountLink({ server_id: office, name: "Office", offline: true })],
    probe: async ({ server_id }) => {
      if (recording) { checked.push(server_id); return new Promise(() => {}); }
      return { kind: "offline", reason: "relay", at: 1 };
    },
    failures: new Map([[id, "pc-unresponsive"]]),
  });
  try {
    await view(<PagePcs shown>{tree([])}</PagePcs>);
    await flushUntil(() => hosted.checked.mock.calls.length >= 2);
    await flushUntil(() => page.container.querySelector(".machine-offline-toggle") !== null);
    expect(page.one(".machine-offline-toggle").textContent).toBe("1 PC off");
    const lab = page.one(`a[href="/s/${id}/"]`).closest("li")!;
    expect(lab.closest("[hidden]")).toBeNull();
    expect(lab.querySelector(".shell-pc-reason")?.textContent).toBe("Could not reach this machine");
    recording = true;
    await act(async () => lab.querySelector("button")!.click());
    await flushUntil(() => checked.length > 0);
    expect(checked).toEqual([id]);
    expect(page.one(`a[href="/s/${office}/"]`).closest("[hidden]")).not.toBeNull();
  } finally { await hosted.cleanup(); }
});

it("Your PCs shows this phone’s own answered pairing before its first list check", () => {
  const own = { ...desk, paired: true };
  keepFinding(id, { kind: "answered", route: "relay", rttMs: 0 }, null);
  try {
    const row = markup(<MyPcs devices={[{ server_id: id, name: "Small", outdated: false }]} accountPcs={[own]} phone={phone} />);
    expect(row.querySelector(".my-pc-state")?.textContent).toBe("On");
  } finally { dropKeptPcFacts(); }
});

it.each(["switch", "map", "drawer"] as const)("showing the %s checks its rows, not while the drawer is closed", async surface => {
  page.window.history.replaceState({}, "", `/s/${id}/`);
  document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const pair = generateKeyPair();
  const pc = { server_id: deriveServerId(pair.publicKey), server_public_key: exportPublicKey(pair.publicKey), name: "Twin", relay: "wss://relay.example", open: false, off: false };
  const others = new OtherPcs({ hidden: () => false, onVisibility: () => noop, setTimeout: () => noop, storage: null, foldKey: key => key,
    open: async () => { throw Error("listing is not opening"); }, events: () => noop, account: { rows: () => [pc], read: async () => true } });
  const saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  const probe = spyOn(probes, "checkPc").mockResolvedValue(answered);
  installOtherPcs(others);
  try {
    await others.readAccount();
    await view(<PagePcs shown={false}><HeaderPcSwitch name="Here" className="test" machines={[machine]} selectedMachineId={id} onPick={noop} /></PagePcs>);
    expect(probe).not.toHaveBeenCalled();
    if (surface === "switch") {
      await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
      expect(document.querySelector(`[data-item="link:${pc.server_id}"]`)?.textContent).toContain("Twin");
    } else if (surface === "map") {
      const devices = createDeviceListStore();
      devices.set([]);
      await view(<PagePcs shown={false}><RelayOrbitMap machines={[machine]} devices={devices} relayStatus={null} watching={false} guest={false} selectedTarget={null} onSelectTarget={noop} /></PagePcs>);
    } else {
      await view(<PagePcs shown>{tree([machine])}</PagePcs>);
    }
    expect(probe.mock.calls.map(([target]) => target.server_id)).toEqual([pc.server_id]);
  } finally { await page.render(null); installOtherPcs(null); others.dispose(); probe.mockRestore(); saved.mockRestore(); }
});

it("the header switch shows Connecting for an opening browser PC tree", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const here = { ...machine, id: "here", server_id: "c".repeat(32), name: "Here" };
  const opening: Machine = { ...machine, id: otherPcId(id), state: "connecting", relay: { server_id: id, relay: "wss://relay.example" } };
  await view(<PagePcs shown>
    <HeaderPcSwitch name="Here" className="test" machines={[here, opening]} selectedMachineId="here" onPick={noop} />
  </PagePcs>);
  await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
  const item = document.querySelector(`[data-item="pc:${opening.id}"]`);
  expect(item?.querySelector(".row-sheet-label")?.textContent).toBe("Desk");
  expect(item?.querySelector(".row-sheet-hint")?.textContent).toBe("Connecting…");
});

it("the PC switch retries the held failure instead of selecting the stale connected roster entry", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const checked: string[] = [];
  const hosted = await hostedPage({
    rows: [accountLink({ server_id: id, name: "Desk" }, { open: true })],
    probe: answered,
    failures: new Map([[id, "pc-unresponsive"]]),
    onRetry: (key) => checked.push(key),
  });
  try {
    await view(<PagePcs shown>
      <HeaderPcSwitch name="Here" className="test" machines={[{ ...machine, id: "here", name: "Here" }, machine]} selectedMachineId="here" onPick={() => { throw Error("Check again must not switch PC"); }} />
    </PagePcs>);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    expect(document.querySelector(`[data-item="pc:${id}"] .row-sheet-hint`)?.textContent).toBe("Could not reach this machine");
    const retry = document.querySelector<HTMLButtonElement>('button[aria-label="Check again"]');
    expect(retry).not.toBeNull();
    await act(async () => retry!.click());
    expect(checked).toEqual([id]);
  } finally { await hosted.cleanup(); }
});

it("keeps a disconnected SSH session visible and folds only the PC the relay found off", async () => {
  const officeId = "bbbb".repeat(8);
  const build: Machine = { ...machine, kind: "ssh", name: "Build", state: "disconnected" };
  const office: Machine = { ...machine, id: otherPcId(officeId), server_id: officeId, name: "Office", relay: { server_id: officeId, relay: "wss://relay.example" }, state: "reconnecting" };
  const hosted = await hostedPage({ rows: [accountLink({ server_id: officeId, name: "Office" })], probe: off });
  try {
    await view(<PagePcs shown>{tree([build, office])}</PagePcs>);
    await flushUntil(() => page.container.querySelector(".machine-offline-toggle") !== null);
    expect(page.one(".machine-offline-toggle").textContent).toBe("1 PC off");
    await act(async () => { await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve())); });
    const group = page.one('[aria-label="PC Build"]');
    expect(group.closest("[hidden]")).toBeNull();
    expect(group.querySelector(".machine-state:not(.visually-hidden) .machine-state-word")?.textContent).toBe("Disconnected");
    expect(page.one('[aria-label="PC Office"]').closest("[hidden]")).not.toBeNull();
  } finally { await hosted.cleanup(); }
});

it("keeps the account retry above its own row separator, outside the link", async () => {
  const style = document.createElement("style");
  style.textContent = readFileSync(new URL("./RelayShell.css", import.meta.url), "utf8") + readFileSync(new URL("./AccountPcs.css", import.meta.url), "utf8");
  document.head.append(style);
  page.container.style.setProperty("--hairline", "1px");
  page.container.style.setProperty("--border", "black");
  const pc = { ...desk, paired: true };
  const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], holdSaved: true, failures: new Map([[id, "pc-unresponsive"]]) });
  try {
    await view(<PagePcs shown>
      <AccountPcList pcs={[pc]} />
    </PagePcs>);
    const retry = page.one("button.shell-pc-check");
    const li = page.one("li");
    const link = page.one("a");
    expect(li.contains(retry) && !link.contains(retry)).toBe(true);
    expect(getComputedStyle(li).borderBottomStyle).toBe("solid");
    expect(getComputedStyle(link).borderBottomStyle).not.toBe("solid");
  } finally { await hosted.cleanup(); }
});

it("draws distinct account sidebar glyphs for off and on PCs, and none for an unread directory entry", () => {
  const glyph = (props: Parameters<typeof SidebarRow>[0]) => markup(<SidebarRow {...props} />)
    .querySelector(".machine-title .status-dot")?.getAttribute("data-state");
  expect([glyph({ pc: { outdated: true } }), glyph({ pc: { offline: true } }), glyph({ unread: true }), glyph({ probe: answered })]).toEqual(["needs-you", "offline", undefined, "ready"]);
});

it("keeps a failed tree readable without offering a watching viewer Check again", async () => {
  const labId = "2222".repeat(8);
  const lab: Machine = { ...machine, id: otherPcId(labId), server_id: labId, relay: { server_id: labId, relay: "wss://relay.example" }, state: "reconnecting" };
  const hosted = await hostedPage({ rows: [accountLink({ server_id: labId, name: "Desk" })], holdSaved: true, failures: new Map([[labId, "pc-unresponsive"]]) });
  const draw = (watching: boolean) => view(<PagePcs shown watching={watching}>{tree([lab], watching)}</PagePcs>);
  try {
    await draw(false);
    expect(page.one(".machine-recheck").textContent).toBe("Check again");
    await draw(true);
    expect(page.one(".machine-state-word").textContent).toBe("Could not reach this machine");
    expect(page.container.querySelector(".machine-recheck") === null).toBe(true);
  } finally { await hosted.cleanup(); }
});

it("offers a watching viewer no retry of a failed open in Settings or the PC switch, and still says why", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const lab: Machine = { ...machine, name: "Lab" };
  const hosted = await hostedPage({ rows: [accountLink({ server_id: id, name: "Desk" })], holdSaved: true, failures: new Map([[id, "pc-unresponsive"]]) });
  const draw = (watching: boolean) => view(<PagePcs shown watching={watching}>
    <ul><MyPcRow machine={lab} outside={false} items={[]} /></ul>
    <HeaderPcSwitch name="Here" className="test" machines={[{ ...machine, id: "here", name: "Here" }, lab]} selectedMachineId="here" onPick={noop} />
  </PagePcs>);
  try {
    for (const watching of [false, true]) {
      await draw(watching);
      expect(page.one(".devices-row .settings-description").textContent).toBe("Could not reach this machine");
      expect(page.container.querySelector(".devices-row .shell-pc-check") !== null).toBe(!watching);
      await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
      expect(document.querySelector(`[data-item="pc:${id}"] .row-sheet-hint`)?.textContent).toBe("Could not reach this machine");
      expect(document.querySelector('button[aria-label="Check again"]') !== null).toBe(!watching);
      await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    }
  } finally { await hosted.cleanup(); }
});

it("says a connected Settings PC's state word as every list does, its runtime and version on a line of their own", () => {
  const describe = (pc: Machine) => {
    const host = markup(<MyPcRow machine={pc} outside={false} items={[]} />);
    return [host.querySelector(".devices-row")?.classList.contains("is-away"), ...[...host.querySelectorAll(".settings-description")].map((el) => el.textContent)];
  };
  expect(describe({ ...machine, runtime: "herdr", herdr: { protocol: 1, version: "0.9.5" } })).toEqual([false, "On", "herdr TUI 0.9.5"]);
  // an update needed recedes as its amber dot is not On, as a link or account row needing one does; its session still says its runtime
  expect(describe({ ...machine, action_required: "update_bridge", runtime: "herdr-core", herdr: { protocol: 1, version: "1.2.3" } })).toEqual([true, "Update needed", "herdr-core 1.2.3"]);
  // a PC that is not up says only its word: no runtime it last said is shown for it
  expect(describe({ ...machine, state: "reconnecting", runtime: "herdr", herdr: { protocol: 1, version: "0.9.5" } })).toEqual([true, "Reconnecting…"]);
});

it("the PC switch lists the sidebar's link PCs too, with their words and the tails that tell twins apart", async () => {
  page.window.happyDOM.setViewport({ width: 390, height: 844 });
  const twin = "bbbb".repeat(8);
  const opened: string[] = [];
  const hosted = await hostedPage({
    rows: [accountLink({ server_id: id, name: "Desk" }), accountLink({ server_id: twin, name: "Desk" })],
    probe: async ({ server_id }) => server_id === twin ? off : answered,
  });
  try {
    await view(<PagePcs shown>
      <HeaderPcSwitch name="Here" className="test" machines={[{ ...machine, id: "here", name: "Here", server_id: "c".repeat(32) }, machine]} selectedMachineId="here" onPick={(machineId) => opened.push(machineId)} />
    </PagePcs>);
    await flushUntil(() => hosted.checked.mock.calls.some(([target]) => target.server_id === twin));
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    const label = (item: string) => document.querySelector(`[data-item="${item}"] .row-sheet-label`)?.textContent;
    const hint = (item: string) => document.querySelector(`[data-item="${item}"] .row-sheet-hint`)?.textContent ?? null;
    expect([label(`pc:${id}`), label(`link:${twin}`)]).toEqual(["Desk · aaaa", "Desk · bbbb"]);
    expect([hint(`pc:${id}`), hint(`link:${twin}`)]).toEqual([null, "Off"]);
    expect(document.querySelector('button[aria-label="Check again"]')).not.toBeNull();
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    // a PC this device hid is out of the switch's trees, and is not offered as a link either: the sidebar shows neither
    await view(<PagePcs shown>
      <HeaderPcSwitch name="Here" className="test" machines={[{ ...machine, id: "here", name: "Here", server_id: "c".repeat(32) }]} listed={[{ ...machine, id: "here", server_id: "c".repeat(32) }, machine]} selectedMachineId="here" onPick={noop} />
    </PagePcs>);
    await act(async () => page.one<HTMLButtonElement>(".pc-switch").click());
    expect([label(`link:${id}`), label(`link:${twin}`)]).toEqual([undefined, "Desk"]);
  } finally { await hosted.cleanup(); }
});
