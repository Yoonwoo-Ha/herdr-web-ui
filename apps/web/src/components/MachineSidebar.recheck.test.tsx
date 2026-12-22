import { afterEach, beforeEach, expect, it, jest, spyOn } from "bun:test";
import { act, createElement } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";

import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { AppActions } from "../lib/actions.ts";
import { SettingsProvider } from "../lib/settings.ts";
import { usePressMenu } from "../lib/usePressMenu.ts";
import { ExternalLink } from "../lib/externalLink.ts";
import { PagePcs } from "./PagePcs.tsx";
import { MachineActionBanner, MachineSidebar } from "./MachineSidebar.tsx";
import { MachineOffLine, RECHECK_HOLD_MS } from "./MachineOffLine.tsx";
import { getTransport, setTransport } from "../lib/transport.ts";
import type { MyPc } from "../lib/account/myPcs.ts";
import type { AccountPcsSource } from "../lib/account/useAccountPcs.ts";
import { indexedDeviceStore } from "../lib/relay/device.ts";
import { dropKeptPcFacts } from "../lib/relay/keptPcFacts.ts";
import { installOtherPcs, otherPcId, OtherPcs, type OtherPcsDeps } from "../lib/relay/otherPcs.ts";
import * as probes from "../lib/relay/pcStatus.ts";
import { within } from "../../../../packages/mux/relay-carrier.test-helpers.ts";
import { heldPcCheck, sweepLocks } from "../lib/relay/pcSweepLocks.fixture.ts";
import { RelayAdmissionTimeoutError } from "../../../../packages/mux/relay-channel.ts";
import { exportPublicKey, generateKeyPair } from "../../../../packages/mux/relay-e2ee.ts";
import { deriveServerId } from "../../../../packages/crypto/relay-server-proof.ts";

const actions = new Proxy({}, { get: () => () => {} }) as AppActions;
const activity = { seqs: () => new Map<string, number>(), status: () => undefined };
const local = { id: "local", kind: "local", name: "Desk", enabled: true, state: "connected", snapshot: null, error: null, action_required: null, remote_ovis: null } as unknown as Machine;
const relayPc = (patch: Partial<Machine>): Machine =>
  ({ id: "hh", kind: "relay", name: "HostHatch", enabled: true, state: "reconnecting", snapshot: null, error: "The PC did not answer through the relay", action_required: null, remote_ovis: null, ...patch }) as unknown as Machine;

// a PC this server reaches over SSH that refused: Check again asks it now; a relay PC is retried by the server alone
const sshPc = (patch: Partial<Machine>): Machine =>
  ({ id: "hh", kind: "ssh", name: "HostHatch", enabled: true, state: "reconnecting", snapshot: null, error: "ssh: connect to host hh.example port 22: Connection refused", action_required: null, remote_ovis: null, ...patch }) as unknown as Machine;

let page: Page;

beforeEach(() => {
  page = openPage();
  Object.defineProperty(page.window.navigator, "platform", { configurable: true, value: "Linux" });
  Object.defineProperty(page.window.navigator, "userAgent", { configurable: true, value: "test" });
  Object.defineProperty(page.window, "innerWidth", { configurable: true, value: 1280 });
  Object.defineProperty(page.window, "innerHeight", { configurable: true, value: 800 });
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: (run: FrameRequestCallback) => { run(0); return 1; } });
  Object.defineProperty(page.window, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperties(page.window.HTMLElement.prototype, {
    offsetWidth: { configurable: true, value: 200 }, offsetHeight: { configurable: true, value: 100 },
  });
});

afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

const sidebar = (machines: Machine[], watching = false) => createElement(MachineSidebar, {
  machines, selectedMachineId: "local", selectedPaneId: null, activity, actions, watching,
  onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
});
const showOffline = async () => {
  const offline = page.container.querySelector<HTMLButtonElement>('.machine-offline-toggle[aria-expanded="false"]');
  if (offline) await act(async () => { offline.click(); });
};
const mount = async (machines: Machine[], watching = false) => {
  await page.render(<SettingsProvider>{sidebar(machines, watching)}</SettingsProvider>);
  await showOffline();
};
const recheckButtons = () => [...page.container.querySelectorAll<HTMLButtonElement>("button.machine-recheck")];
// a PC's menu follows its row and closes once the row has no room in view: happy-dom lays nothing out, so every box gets one
const laidOut = () => {
  // The page restores these descriptors on close. A spy on the inherited method can outlive it.
  Object.defineProperties(page.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, value: 200 }, clientHeight: { configurable: true, value: 800 },
    getBoundingClientRect: { configurable: true, value: () => new page.window.DOMRect(0, 0, 200, 24) },
  });
  // Running every animation frame immediately would sample the menu forever.
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
};

it("asks the server to try an off PC now on Check again, once per hold however often it is pressed or drawn again", async () => {
  jest.useFakeTimers();
  const asked: { url: string; method: string | undefined }[] = [];
  using _fetched = spyOn(globalThis, "fetch").mockImplementation((async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push({ url: String(input), method: init?.method });
    return new Response(JSON.stringify({ error: { code: "machine_offline", message: "This PC is disconnected" } }), { status: 503, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  await mount([local, sshPc({})]);
  const line = page.one('.machine-off');
  expect(line.textContent).toContain("hh.example:22 refused the SSH connection");
  const [button] = recheckButtons();
  expect(button?.textContent).toBe("Check again");
  await act(async () => { button!.click(); });
  await act(async () => { recheckButtons()[0]!.click(); });
  expect(asked).toEqual([{ url: expect.stringContaining("/api/machines/hh/session"), method: undefined }]);
  expect([recheckButtons()[0]?.textContent, recheckButtons()[0]!.getAttribute("aria-disabled")]).toEqual(["Checking…", "true"]);
  expect(page.container.querySelectorAll('.machine-error')).toHaveLength(0);
  await page.render(null);
  await mount([local, sshPc({})]);
  await act(async () => { recheckButtons()[0]!.click(); });
  expect(asked).toHaveLength(1);
  await act(async () => { jest.advanceTimersByTime(RECHECK_HOLD_MS - 1); });
  expect(recheckButtons()[0]!.getAttribute("aria-disabled")).toBe("true");
  await act(async () => { jest.advanceTimersByTime(1); });
  expect([recheckButtons()[0]?.textContent, recheckButtons()[0]!.getAttribute("aria-disabled")]).toEqual(["Check again", null]);
  await act(async () => { recheckButtons()[0]!.click(); });
  expect(asked).toHaveLength(2);
});

it("says an SSH PC that got in and kept failing could not be reached once it failed as long as a relay PC's open may, with why and Check again", async () => {
  await mount([local, sshPc({ id: "away", error: "Remote herdr unavailable (503)", failing_ms: 4_000 })]);
  const group = () => page.container.querySelector('[aria-label="PC HostHatch"]');
  expect(group()?.querySelector(".machine-state")?.textContent).toStartWith("Reconnecting…");
  expect(recheckButtons()).toEqual([]);
  await page.render(null);
  await mount([local, sshPc({ id: "away", error: "Remote herdr unavailable (503)", failing_ms: 10_000 })]);
  expect(group()?.querySelector(".machine-state-word")?.textContent).toBe("Could not reach this machine");
  expect(group()?.querySelector(".machine-state-detail")?.textContent).toContain("HostHatch answered but did not finish connecting in time.");
  expect(recheckButtons().map((button) => button.textContent)).toEqual(["Check again"]);
});

it("asks for the Tailscale approval an SSH PC's login waits on, with its link, never as a PC that could not be reached", async () => {
  const check = "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/l15fd6b00309cea";
  await mount([local, sshPc({ id: "check", error: check, action_required: "tailscale_check", failing_ms: 60_000, retry_in_ms: 8_000 })]);
  const group = page.container.querySelector('[aria-label="PC HostHatch"]')!;
  expect(group.querySelector(".machine-action-text strong")?.textContent).toBe("Approve this SSH login in Tailscale");
  expect([...(group.querySelector(".machine-dot")?.classList ?? [])]).toEqual(expect.arrayContaining(["machine-dot", "is-setup"]));
  expect([...group.querySelectorAll<HTMLAnchorElement>(".machine-action a")].map((link) => link.href)).toEqual(["https://login.tailscale.com/a/l15fd6b00309cea"]);
  expect(group.textContent).not.toContain("Could not reach this machine");
  expect(group.textContent).not.toContain("did not finish connecting");
  expect(recheckButtons()).toEqual([]);
});

it("says above the page that an SSH PC waits on its Tailscale approval, with the link, where the sidebar is folded away", async () => {
  const check = "# Tailscale SSH requires an additional check.\n# To authenticate, visit: https://login.tailscale.com/a/l15fd6b00309cea";
  await page.render(createElement(SettingsProvider, null, createElement(MachineActionBanner, { machines: [local, sshPc({ id: "check", error: check, action_required: "tailscale_check" })], onSetup: () => {} })));
  const notice = page.one(".update-notice");
  expect(notice.querySelector("span")?.textContent).toBe("HostHatch waits for you to approve its SSH login in Tailscale.");
  expect([...notice.querySelectorAll<HTMLAnchorElement>("a")].map((link) => [link.textContent, link.href])).toEqual([["Approve in Tailscale", "https://login.tailscale.com/a/l15fd6b00309cea"]]);
  expect(notice.textContent).not.toContain("web access setup");
});

it("says on the off row how long until the server tries the PC again on its own, counting down, and nothing once the time has come", async () => {
  jest.useFakeTimers();
  const retryIn = () => page.container.querySelector(".machine-retry-in")?.textContent ?? null;
  await mount([local, sshPc({ id: "count", retry_in_ms: 8_000 })]);
  expect(retryIn()).toBe("Trying again in 8 s");
  // read where the reader comes to it, not out loud each second from the row's status
  expect(page.container.querySelector('[role="status"] .machine-retry-in')).toBeNull();
  await act(async () => { jest.advanceTimersByTime(3_000); });
  expect(retryIn()).toBe("Trying again in 5 s");
  await act(async () => { jest.advanceTimersByTime(5_000); });
  expect(retryIn()).toBeNull();
  await page.render(null);
  // a server that does not say (an older one, or one trying it right now) gets no count
  await mount([local, sshPc({ id: "count" })]);
  expect(retryIn()).toBeNull();
});

it("tells a failed ask on the off row, and drops it for good when the PC answers", async () => {
  using _fetched = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(JSON.stringify({ error: { code: "remote_unavailable", message: "Temporary gateway error" } }), { status: 502, headers: { "content-type": "application/json" } })) as typeof fetch);
  const failures = () => [...page.container.querySelectorAll('p[role="alert"]')].map((node) => node.textContent);
  await mount([local, sshPc({ id: "gw" })]);
  await act(async () => {
    const [check] = recheckButtons();
    check?.focus();
    check?.click();
  });
  expect(failures()).toEqual([expect.stringContaining("Temporary gateway error")]);
  await page.render(<SettingsProvider>{sidebar([local, sshPc({ id: "gw", state: "connected", error: null })])}</SettingsProvider>);
  expect(failures()).toEqual([]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Collapse HostHatch");
  await page.render(<SettingsProvider>{sidebar([local, sshPc({ id: "gw" })])}</SettingsProvider>);
  expect(failures()).toEqual([]);
});

it("says nothing of an earlier ask that fails after a later one", async () => {
  jest.useFakeTimers();
  const first = Promise.withResolvers<Response>();
  let calls = 0;
  using _fetched = spyOn(globalThis, "fetch").mockImplementation((async (_input: RequestInfo | URL, _init?: RequestInit) => {
    calls++;
    return calls === 1 ? first.promise : new Response(JSON.stringify({ error: { code: "machine_offline", message: "This PC is disconnected" } }), { status: 503, headers: { "content-type": "application/json" } });
  }) as typeof fetch);
  await mount([local, sshPc({ id: "late" })]);
  await act(async () => { recheckButtons()[0]!.click(); });
  await act(async () => { jest.advanceTimersByTime(RECHECK_HOLD_MS); });
  await act(async () => { recheckButtons()[0]!.click(); });
  await act(async () => { first.resolve(new Response(JSON.stringify({ error: { code: "remote_unavailable", message: "Temporary gateway error" } }), { status: 502, headers: { "content-type": "application/json" } })); });
  expect(calls).toBe(2);
  expect(page.container.querySelectorAll('p[role="alert"]')).toHaveLength(0);
});

const hereId = "a".repeat(32);
const relay = "wss://relay.example";

async function withHostedPc(name: string, check: (id: string, held: ReturnType<typeof heldPcCheck>) => Promise<void>, open?: OtherPcsDeps["open"]) {
  const pair = generateKeyPair();
  const id = deriveServerId(pair.publicKey);
  const held = heldPcCheck(id);
  page.window.history.replaceState({}, "", `/s/${hereId}/`);
  page.window.document.head.insertAdjacentHTML("beforeend", '<meta name="ovis-shell" content="relay">');
  Object.defineProperty(page.window.navigator, "locks", { configurable: true, value: sweepLocks() });
  using _saved = spyOn(indexedDeviceStore, "list").mockResolvedValue([]);
  using _lookup = spyOn(indexedDeviceStore, "get").mockResolvedValue(undefined);
  using _probe = spyOn(probes, "checkPc").mockImplementation(held.check);
  const others = new OtherPcs({
    hidden: () => false, onVisibility: () => () => {}, setTimeout: () => () => {}, storage: null, foldKey: (key) => key,
    open: open ?? (() => new Promise(() => {})), events: () => () => {},
    account: { read: async () => true, rows: () => [{ server_id: id, server_public_key: exportPublicKey(pair.publicKey), name, relay, open: true, off: false }] },
  });
  await others.readAccount();
  if (open) {
    others.setFolded(otherPcId(id), false);
    others.setCandidates([{ server_id: id, name, relay }]);
  }
  installOtherPcs(others);
  try { await check(id, held); }
  finally {
    try { await page.render(null); }
    finally { installOtherPcs(null); dropKeptPcFacts(); }
  }
}

it("offers no Check again for a connected PC, offers it on an off PC of the relay as on every off row, and to a device that only watches says why without it", async () => {
  await mount([local, relayPc({ state: "connected", error: null })]);
  expect(recheckButtons()).toHaveLength(0);
  await page.render(null);
  // a hosted relay tree whose check found the PC off reads Off with Check again, as every off row does
  await withHostedPc("HostHatch", async (hhId, held) => {
    const machines = [{ ...local, server_id: hereId }, relayPc({ id: otherPcId(hhId), relay: { server_id: hhId, relay } })];
    await page.render(<SettingsProvider><PagePcs shown machines={machines}>{sidebar(machines)}</PagePcs></SettingsProvider>);
    await within(held.asked, "the sidebar to check HostHatch", 3_000);
    await act(async () => { held.answer({ kind: "offline", reason: "pc", at: Date.now() }); });
    await showOffline();
    expect(recheckButtons()).toHaveLength(1);
    expect(page.one('[class^="machine-dot"]').getAttribute("title")).toContain("Off · The relay answered, but the PC did not.");
    expect(page.one('.machine-off').textContent).toContain("Off · The relay answered, but the PC did not.");
  });
  await mount([local, sshPc({})], true);
  expect(recheckButtons()).toHaveLength(0);
  expect(page.one('.machine-off').textContent).toContain("refused the SSH connection");
});

it("tells a lost relay carrier as a mark beside the PC's own name that opens why and Retry, the lone PC's header kept", async () => {
  const transport = getTransport();
  let retried = 0;
  const at = Date.now() - 120_000;
  // the page lays nothing out: a placed menu would find its anchor out of view and close
  Object.defineProperty(page.window, "requestAnimationFrame", { configurable: true, value: () => 1 });
  const open = async () => {
    await page.render(createElement(SettingsProvider, null, createElement(MachineSidebar, {
      machines: [local], selectedMachineId: "local", selectedPaneId: null, activity, actions,
      onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {}, carrierLost: { at, retry: () => { retried++; } },
    })));
    const mark = page.one('section[aria-label="PC Desk"] header button.machine-lost');
    expect(page.container.querySelector(".machine-header .machine-new")).toBeNull();
    const words = [mark.getAttribute("aria-label"), page.one('.machine-state.visually-hidden').textContent];
    await act(async () => { (mark as HTMLButtonElement).click(); });
    return words;
  };
  // the menu is drawn on the page's body, outside the sidebar
  const note = () => page.container.ownerDocument.querySelector(".machine-menu-note")?.textContent;
  try {
    expect(await open()).toEqual(["Could not reach this machine", "Could not reach this machine"]);
    expect(note()).toBe("Checked 2 min ago.");
    await page.render(null);
    // the reconnect found the relay, and nobody there for the PC: #4909's words for it
    setTransport({ ...transport, unreached: "pc" });
    expect(await open()).toEqual(["Off", "Off"]);
    expect(note()).toBe("The relay answered, but the PC did not. Checked 2 min ago.");
    await act(async () => { [...page.container.ownerDocument.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Retry"))!.click(); });
    expect(retried).toBe(1);
  } finally { setTransport(transport); }
});

it("draws a PC this one only watches there as view only: it says so and offers no new workspace", async () => {
  await mount([local, relayPc({ state: "connected", error: null, view_only: true })]);
  const group = page.one('section[aria-label="PC HostHatch"]');
  expect(group.textContent).toContain("View only");
  const header = group.querySelector<HTMLElement>(".machine-header")!;
  laidOut();
  await act(async () => { header.dispatchEvent(new page.window.MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }) as unknown as Event); });
  const create = document.querySelector<HTMLButtonElement>('[data-item="new"]');
  expect(create?.getAttribute("aria-disabled")).toBe("true");
});

it("names the way each PC is reached beside its name, and opens its menu from the keyboard with no button of its own", async () => {
  const ways = (machines: Machine[]) => machines.map((machine) => page.one(`section[aria-label="PC ${machine.name}"]`).querySelector("[data-way]")?.textContent ?? null);
  const pcs = [local, relayPc({ id: "a", name: "Through", state: "connected", error: null, route: "relay" }), relayPc({ id: "b", name: "Tailnet", state: "connected", error: null, route: "direct", direct_via: "tailscale" }),
    relayPc({ id: "c", name: "Home", state: "connected", error: null, route: "direct", direct_via: "lan" }), sshPc({ id: "d", name: "Box" })];
  await mount(pcs);
  expect(ways(pcs)).toEqual([null, "Relay", "Tailscale", "Same Wi-Fi", "SSH"]);
  const header = page.one('section[aria-label="PC Box"]').querySelector<HTMLElement>(".machine-header")!;
  // drawn, the title is its one control; a screen reader also gets the menu as a button the Tab key skips
  expect([...header.querySelectorAll("button")].map((button) => [button.classList.contains("machine-title") ? "machine-title" : button.className, button.tabIndex])).toEqual([["machine-title", 0], ["visually-hidden machine-menu-reader", -1]]);
  const title = header.querySelector<HTMLButtonElement>("button.machine-title")!;
  laidOut();
  await act(async () => { title.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }) as unknown as Event); });
  const items = [...document.querySelectorAll<HTMLElement>("[data-item]")].map((item) => item.dataset["item"]);
  expect(items[0]).toBe("new");
  expect(items).toContain("remove");
});

it("opens a PC's menu from the button a screen reader reads, and leaves a Tailscale or Same Wi-Fi word unsaid when an older server does not tell", async () => {
  await mount([local, relayPc({ id: "e", name: "Older", state: "connected", error: null, route: "direct" })]);
  const header = page.one('section[aria-label="PC Older"]').querySelector<HTMLElement>(".machine-header")!;
  expect(header.querySelector("[data-way]")).toBeNull();
  laidOut();
  await act(async () => { header.querySelector<HTMLButtonElement>(".machine-menu-reader")!.click(); });
  expect(document.querySelector(".machine-menu-state")?.textContent).toBe("On \u00b7 Direct connection");
  expect(header.querySelector(".machine-title")!.getAttribute("aria-haspopup")).toBeNull();
});

it("names the PC Remove PC asks about with the tail that tells it from another PC of its name", async () => {
  await mount([local, sshPc({ id: "d", name: "Box", state: "connected", error: null, server_id: `0105${"a".repeat(28)}` }), sshPc({ id: "e", name: "Box", state: "connected", error: null, server_id: `29c6${"b".repeat(28)}` })]);
  const title = page.container.querySelectorAll('section[aria-label="PC Box"]')[1]!.querySelector<HTMLButtonElement>("button.machine-title")!;
  laidOut();
  await act(async () => { title.dispatchEvent(new page.window.KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true, cancelable: true }) as unknown as Event); });
  await act(async () => { document.querySelector<HTMLElement>('[data-item="remove"]')!.click(); });
  expect(document.querySelector('[role="alertdialog"]')!.textContent).toStartWith("Remove PC Box · 29c6?");
});

it("leaves a nested link's context menu and modified click to the browser", async () => {
  let opened = 0;
  function Header() {
    const handlers = usePressMenu(() => { opened++; });
    return <header {...handlers}><ExternalLink kind="ovis" href="https://app.ovis.sh/"><svg /></ExternalLink></header>;
  }
  await page.render(<SettingsProvider><Header /></SettingsProvider>);
  const target = page.one("a svg");
  const mouse = (type: string, button: number, ctrlKey = false) =>
    new page.window.MouseEvent(type, { bubbles: true, cancelable: true, button, ctrlKey }) as unknown as Event;
  expect(target.dispatchEvent(mouse("mousedown", 2))).toBe(true);
  expect(target.dispatchEvent(mouse("contextmenu", 2))).toBe(true);
  expect(target.dispatchEvent(new page.window.KeyboardEvent("keydown", { bubbles: true, cancelable: true, key: "F10", shiftKey: true }) as unknown as Event)).toBe(true);
  let reached = false;
  target.addEventListener("click", event => { reached = !event.defaultPrevented; event.preventDefault(); }, { once: true });
  target.dispatchEvent(mouse("click", 0, true));
  expect(reached).toBe(true);
  expect(opened).toBe(0);
});

it("opens a PC's menu on Ctrl+click, where no contextmenu comes, without folding the PC", async () => {
  await mount([local, sshPc({ id: "d", name: "Box", state: "connected", error: null })]);
  const title = page.one('section[aria-label="PC Box"]').querySelector<HTMLButtonElement>("button.machine-title")!;
  const folded = title.getAttribute("aria-expanded");
  laidOut();
  await act(async () => { title.dispatchEvent(new page.window.MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true, button: 0, clientX: 10, clientY: 10 }) as unknown as Event); });
  expect(document.querySelector('[data-item="new"]')).not.toBeNull();
  expect(title.getAttribute("aria-expanded")).toBe(folded);
});

it("names the host beside account PCs even before the first connection is added", async () => {
  const machines = [{ ...local, server_id: "a".repeat(32) }];
  await mount(machines);
  expect(page.container.querySelector(".machine-header")).toBeNull();
  const office: MyPc = {
    server_id: "b".repeat(32), name: "Office", offline: false, outdated: false, last_seen_at: null, added_at: null,
    listed: true, joined: true, paired: false, linked: false, join: { server_public_key: "key", relay: "wss://relay.ovis.sh" },
  };
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [office] }) };
  await page.render(<SettingsProvider><PagePcs shown watching accountSource={source} machines={machines}>{createElement(MachineSidebar, {
    machines, selectedMachineId: "local", selectedPaneId: null, activity, actions,
    onSelect: () => {}, onNew: () => {}, onSetup: () => {}, onUsageLogin: () => {},
  })}</PagePcs></SettingsProvider>);
  expect([...page.container.querySelectorAll(".machine-header .machine-name")].map(el => el.textContent)).toEqual(["Desk", "Office"]);
});

it("says on the link row why an account PC that answers could not be opened, and checks it again through the page's list", async () => {
  const asked: string[] = [];
  let failOpen = true;
  const open: OtherPcsDeps["open"] = (serverId, _signal, fatal) => {
    asked.push(serverId);
    if (failOpen) fatal(new RelayAdmissionTimeoutError("welcome"));
    return new Promise(() => {});
  };
  await withHostedPc("Office", async (officeId, held) => {
    const row = () => page.container.querySelector(`a[href="/s/${officeId}/"]`)?.closest("li") ?? null;
    const said = () => ({ state: row()?.getAttribute("data-pc-state") ?? null, reason: row()?.querySelector(".shell-pc-reason")?.textContent ?? null,
      checkAgain: row()?.querySelector("button.shell-pc-check")?.textContent ?? null });
    await page.render(<SettingsProvider><PagePcs shown>{sidebar([local])}</PagePcs></SettingsProvider>);
    await within(held.asked, "the sidebar to check Office", 3_000);
    const answer = () => act(async () => { held.answer({ kind: "answered", route: "relay", rttMs: 3 }); });
    await answer();
    expect(said()).toEqual({ state: "failed", reason: "Could not reach this machine", checkAgain: "Check again" });
    failOpen = false;
    asked.length = 0;
    await act(async () => { row()!.querySelector<HTMLButtonElement>("button.shell-pc-check")!.click(); });
    expect(asked).toEqual([officeId]);
    expect(held.checks()).toBe(2);
    await answer();
    // with nothing failed, the same check reads as on
    expect(said()).toEqual({ state: "on", reason: null, checkAgain: null });
  }, open);
});

it("shows non-SSH timeout and permission errors on an SSH PC verbatim instead of SSH transport wording (#3439)", async () => {
  for (const error of ["request timeout after 10s", "EACCES: permission denied, open '/tmp/foo'"]) {
    await mount([local, sshPc({ id: "nonssh", name: "Box", state: "error", error })]);
    const group = page.one('section[aria-label="PC Box"]');
    expect(group.querySelector(".machine-off")).toBeNull();
    expect(group.querySelector(".machine-state-detail")?.textContent).toBe(` · ${error}`);
    expect(group.querySelector(".machine-state-raw")).toBeNull();
    expect(group.querySelector(".machine-state-next")).toBeNull();
    await page.render(null);
  }
});

it("parts a PC's state from each detail under it in the text its status gives a screen reader", async () => {
  const herdrAway = { ...local, state: "error", error: "cannot reach herdr: connection refused" } as Machine;
  const signInRefused = sshPc({ id: "build", name: "Build", state: "error", error: "me@build.lan: Permission denied (publickey)." });
  const officeId = "c".repeat(32);
  const office = { server_id: officeId, name: "Office", listed: true, joined: true, last_seen_at: new Date().toISOString() } as MyPc;
  const closed = sshPc({ id: "office", server_id: officeId, name: "Office", state: "disconnected", enabled: false, error: null });
  const source: AccountPcsSource = { account: async () => "acct", list: async () => ({ account: "acct", pcs: [office] }) };
  await page.render(<SettingsProvider><PagePcs shown accountSource={source} machines={[herdrAway, signInRefused, closed]}>{sidebar([herdrAway, signInRefused, closed])}</PagePcs></SettingsProvider>);
  const said = (name: string) => page.one(`section[aria-label="PC ${name}"] .machine-state`).textContent;
  expect({ desk: said("Desk"), build: said("Build"), office: said("Office") }).toEqual({
    desk: "Could not reach this machine · cannot reach herdr: connection refused · Start herdr on this PC, or check HERDR_SOCKET.",
    build: "Could not reach this machine · Build did not accept this web server's SSH key or password. · me@build.lan: Permission denied (publickey). · Reconnect or change its address from its menu: right-click its name, or press and hold it.",
    office: "Seen recently · SSH: Disconnected",
  });

  await page.render(<SettingsProvider><MachineOffLine word="Off" reason="herdr did not answer." nextStep="Start herdr on this PC." checking={false} failure={null} /></SettingsProvider>);
  expect(page.one(".machine-state").textContent).toBe("Off · herdr did not answer. · Start herdr on this PC.");
});
