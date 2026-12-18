import { afterEach, beforeEach, expect, it, jest, mock } from "bun:test";
import { act, createElement } from "react";

import { PagePcs, usePagePcs, type PageAccountRoster } from "../../components/PagePcs.tsx";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { ApiError } from "@ovis/sdk/host";
import * as Api from "../api.ts";
import { openPage, type Page } from "../page.fixture.ts";
import { memoryAccountStore } from "../../../../../packages/account/store.ts";
import { SettingsProvider } from "../settings.ts";
import type { AccountPcs, AccountPcsSource } from "./useAccountPcs.ts";

let nextState: "offline" | "unreachable" | "outdated" | "ready" = "offline";
let customCheck: ((pcs: readonly { server_id: string }[]) => { server_id: string; state: "offline" | "unreachable" | "outdated" | "ready"; retry_after_ms?: number }[]) | null = null;
let customStart: ((pc: { server_id: string }) => Promise<{ ticket: string; key: string; label: string }>) | null = null;
let customPair: ((ticket: string) => Promise<Machine>) | null = null;
let autoLink: true | undefined;
const checked: string[] = [];
let inFlight = 0;
let maxInFlight = 0;
let holdChecks = false;
const held: (() => void)[] = [];

await mock.module("../api.ts", () => ({
  ...Api,
  fetchRelay: async () => ({ phase: "online", blocked: null, sidebar_auto_link_account_pcs: autoLink }),
  checkAccountPcs: async (pcs: readonly { server_id: string }[]) => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    for (const pc of pcs) checked.push(pc.server_id);
    if (holdChecks) await new Promise<void>((resolve) => { held.push(resolve); });
    inFlight -= 1;
    return { pcs: customCheck ? customCheck(pcs) : pcs.map((pc) => ({ server_id: pc.server_id, state: nextState })) };
  },
  startAccountPc: async (pc: { server_id: string }) => {
    if (customStart) return customStart(pc);
    return { ticket: "ticket", key: "key", label: "This PC" };
  },
  pairAccountPc: async (ticket: string) => {
    if (customPair) return customPair(ticket);
    return { id: "remote-1", kind: "remote", name: "Online PC", server_id: OTHER_ID } as unknown as Machine;
  },
}));

const { ACCOUNT_PC_RETRY_GAP_MS, useAccountPcs } = await import("./useAccountPcs.ts");
const { SidebarAccountPcs } = await import("../../components/SidebarAccountPcs.tsx");

const OWN_ID = "a".repeat(32);
const OTHER_ID = "b".repeat(32);
const LOCAL_MACHINE = { id: "local", kind: "local", name: "This PC", server_id: OWN_ID } as Machine;

function SidebarPage({ source, ...roster }: PageAccountRoster & { source: AccountPcsSource }) {
  return <PagePcs shown accountSource={source} {...roster}><SidebarAccountPcs /></PagePcs>;
}

let latest: AccountPcs | undefined;
function Harness({ source, refresh }: { source: AccountPcsSource; refresh: number }) {
  latest = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
  return null;
}

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 25; turn += 1) await act(async () => { await Promise.resolve(); });
};

let page: Page;
beforeEach(() => {
  jest.useFakeTimers();
  page = openPage();
  checked.length = 0;
  nextState = "offline";
  customCheck = null;
  autoLink = undefined;
  inFlight = 0;
  maxInFlight = 0;
  holdChecks = false;
  held.length = 0;
  latest = undefined;
});
afterEach(async () => {
  jest.useRealTimers();
  await page.close();
});

it("recovers an account PC across offline -> unreachable -> ready on cooled-down refreshes", async () => {
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [{ server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" }] }),
    admit: async () => {},
  };

  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("offline");

  // immediate focus refresh inside cooldown does not re-check
  nextState = "unreachable";
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID]);

  // after cooldown, offline PC is re-checked and transitions to unreachable
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID, OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("unreachable");

  // after another cooldown, unreachable PC is re-checked and transitions to ready
  nextState = "ready";
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 3 }) }));
  await flush();
  expect(checked).toEqual([OTHER_ID, OTHER_ID, OTHER_ID]);
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");
});

it("bounds concurrency, coalesces rapid focus refreshes, and rotates excess offline PCs across windows", async () => {
  const pcs = Array.from({ length: 11 }, (_, index) => ({
    server_id: index.toString(16).padStart(32, "0"),
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: `PC ${index}`,
  }));
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs }),
    admit: async () => {},
  };

  // bounded concurrency (at most 2 in flight at once)
  holdChecks = true;
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(maxInFlight).toBe(2);
  expect(checked).toHaveLength(2);
  // finish the two held checks in order before releasing the rest
  const initialTwo = held.splice(0);
  holdChecks = false;
  for (const done of initialTwo) done();
  await flush();
  expect(checked).toHaveLength(11);

  // two rapid focus refreshes within the minute issue 0 retries (not 33!)
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(checked).toHaveLength(11);

  // after 1 minute, at most 8 PCs are retried
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 3 }) }));
  await flush();
  expect(checked).toHaveLength(19);
  const firstBatch = checked.slice(11, 19);
  expect(firstBatch).toEqual(pcs.slice(0, 8).map((pc) => pc.server_id));

  // after another minute, rotation covers the remaining 3 PCs (so all 11 offline PCs are checked across two windows)
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 4 }) }));
  await flush();
  expect(checked).toHaveLength(27);
  const secondBatch = checked.slice(19, 27);
  for (const pc of pcs.slice(8, 11)) expect(secondBatch).toContain(pc.server_id);
  expect(new Set([...firstBatch, ...secondBatch]).size).toBe(11);
});

it("shares one automatic retry budget across multiple tabs viewing the same PC and syncs recovered state", async () => {
  const pcs = Array.from({ length: 10 }, (_, index) => ({
    server_id: (index + 1).toString(16).padStart(32, "0"),
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: `Tab PC ${index}`,
  }));
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs }),
    admit: async () => {},
  };
  const views: (AccountPcs | undefined)[] = [undefined, undefined, undefined, undefined];
  function MultiTabHarness({ refresh }: { refresh: number }) {
    views[0] = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
    views[1] = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
    views[2] = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
    views[3] = useAccountPcs({ machines: [LOCAL_MACHINE], source, enabled: true, expect: "acct", refresh, onAdded: () => {} });
    return null;
  }

  await page.render(createElement(SettingsProvider, { children: createElement(MultiTabHarness, { refresh: 0 }) }));
  await flush();
  const initialCount = checked.length;
  expect(views[0]?.stateOf(pcs[0]!.server_id)).toBe("offline");
  expect(views[3]?.stateOf(pcs[0]!.server_id)).toBe("offline");

  // After one cooldown window, all 4 tabs refreshing together share ONE 8-retry budget (not 4 * 8 = 32)
  nextState = "ready";
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(MultiTabHarness, { refresh: 1 }) }));
  await flush();
  expect(checked.length - initialCount).toBe(8);
  // Sibling tabs receive the recovered ready state without sending duplicate requests
  expect(views[0]?.stateOf(pcs[0]!.server_id)).toBe("ready");
  expect(views[3]?.stateOf(pcs[0]!.server_id)).toBe("ready");
});

it("reconciles removed PCs out of the queue, discards late results, and checks re-added PCs fresh", async () => {
  const pc1 = { server_id: "1".repeat(32), server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "PC 1" };
  const pc2 = { server_id: "2".repeat(32), server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "PC 2" };
  const pc3 = { server_id: "3".repeat(32), server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "PC 3" };
  const pc4 = { server_id: "4".repeat(32), server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "PC 4" };
  let listed = [pc1, pc2, pc3];
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: listed }),
    admit: async () => {},
  };

  // Hold the first two in-flight checks (pc1, pc2) while pc3 waits in the queue
  holdChecks = true;
  nextState = "unreachable";
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(checked).toEqual([pc1.server_id, pc2.server_id]);

  // Remove pc1 (in flight) and pc3 (queued), replacing with pc4
  listed = [pc2, pc4];
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();

  // Release the held checks: pc1's late result is discarded, pc3 is never probed, and pc4 runs instead
  const firstTwo = held.splice(0);
  holdChecks = false;
  for (const done of firstTwo) done();
  await flush();
  expect(checked).toEqual([pc1.server_id, pc2.server_id, pc4.server_id]);
  expect(latest?.stateOf(pc1.server_id)).toBeUndefined();
  expect(latest?.stateOf(pc2.server_id)).toBe("unreachable");
  expect(latest?.stateOf(pc4.server_id)).toBe("unreachable");

  // Remove unreachable pc4, then re-add pc4: it must be checked fresh immediately instead of staying stuck on unreachable
  listed = [pc2];
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(latest?.stateOf(pc4.server_id)).toBeUndefined();

  nextState = "ready";
  listed = [pc2, pc4];
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 3 }) }));
  await flush();
  expect(checked).toEqual([pc1.server_id, pc2.server_id, pc4.server_id, pc4.server_id]);
  expect(latest?.stateOf(pc4.server_id)).toBe("ready");
});

it("rejects delayed or mismatched shared tab updates after a PC is removed and re-added", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key-v1", relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  let listed = [pc];
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: listed }),
    admit: async () => {},
  };
  const oldStartedAt = Date.now();
  nextState = "offline";
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(latest?.stateOf(OTHER_ID)).toBe("offline");

  // Remove and re-add the same PC later, obtaining a fresh "ready" result
  jest.advanceTimersByTime(5_000);
  listed = [];
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();

  jest.advanceTimersByTime(5_000);
  nextState = "ready";
  listed = [pc];
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
  await flush();
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");

  // Deliver a delayed older "outdated" result (started before removal/re-add) AND one with a mismatched relay
  const scope = `${OWN_ID}\nacct`;
  await act(async () => {
    page.window.dispatchEvent(new page.window.CustomEvent("ovis:account-pc-state", {
      detail: { scope, server_id: OTHER_ID, server_public_key: pc.server_public_key, relay: pc.relay, state: "outdated", startedAt: oldStartedAt, at: Date.now() },
    }));
    page.window.dispatchEvent(new page.window.CustomEvent("ovis:account-pc-state", {
      detail: { scope, server_id: OTHER_ID, server_public_key: pc.server_public_key, relay: "wss://relay.ovis.sh", state: "outdated", startedAt: Date.now() + 1_000, at: Date.now() + 1_000 },
    }));
  });
  await flush();
  // Neither stale nor mismatched shared update may overwrite the fresh "ready" status
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");
});

it("automatically re-checks deferred PCs once server retry_after_ms elapses without leaving the page", async () => {
  const pcs = Array.from({ length: 9 }, (_, index) => ({
    server_id: (index + 1).toString(16).padStart(32, "0"),
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: `Online ${index + 1}`,
  }));
  const ninthId = pcs[8]!.server_id;
  let budgetCount = 0;
  let windowStart = Date.now();
  customCheck = (batch) => batch.map((pc) => {
    const now = Date.now();
    if (now - windowStart >= ACCOUNT_PC_RETRY_GAP_MS) {
      budgetCount = 0;
      windowStart = now;
    }
    if (budgetCount >= 8) {
      return { server_id: pc.server_id, state: "unreachable", retry_after_ms: ACCOUNT_PC_RETRY_GAP_MS - (now - windowStart) };
    }
    budgetCount += 1;
    return { server_id: pc.server_id, state: "ready" };
  });
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs }),
    admit: async () => {},
  };

  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  // First 8 PCs are ready immediately; 9th was deferred without falsely marking it unreachable
  for (const pc of pcs.slice(0, 8)) expect(latest?.stateOf(pc.server_id)).toBe("ready");
  expect(latest?.stateOf(ninthId)).toBeUndefined();

  // Staying on the same page (no refresh bump): once the server window elapses, the scheduled timer checks the 9th PC
  act(() => {
    jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  });
  await flush();
  expect(latest?.stateOf(ninthId)).toBe("ready");
});

it("re-checks outdated PCs after the cooldown so an upgraded PC recovers", async () => {
  const pc = {
    server_id: OTHER_ID,
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: "Upgraded PC",
  };
  nextState = "outdated";
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [pc] }),
    admit: async () => {},
  };
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
  await flush();
  expect(latest?.stateOf(OTHER_ID)).toBe("outdated");

  nextState = "ready";
  jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS);
  await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
  await flush();
  expect(latest?.stateOf(OTHER_ID)).toBe("ready");
});

it("re-arms remaining deferred PCs on foreground return when the deferred timer fired while hidden", async () => {
  // 17 online PCs: 8 checked immediately, 9 deferred by server retry_after_ms (more than one 8-PC batch)
  const pcs = Array.from({ length: 17 }, (_, index) => ({
    server_id: (index + 1).toString(16).padStart(32, "0"),
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: `Online ${index + 1}`,
  }));
  let budgetCount = 0;
  let windowStart = Date.now();
  customCheck = (batch) => batch.map((pc) => {
    const now = Date.now();
    if (now - windowStart >= ACCOUNT_PC_RETRY_GAP_MS) {
      budgetCount = 0;
      windowStart = now;
    }
    if (budgetCount >= 8) {
      return { server_id: pc.server_id, state: "unreachable", retry_after_ms: ACCOUNT_PC_RETRY_GAP_MS - (now - windowStart) };
    }
    budgetCount += 1;
    return { server_id: pc.server_id, state: "ready" };
  });
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs }),
    admit: async () => {},
  };

  let visibility: DocumentVisibilityState = "visible";
  const origDesc = Object.getOwnPropertyDescriptor(page.window.document, "visibilityState");
  Object.defineProperty(page.window.document, "visibilityState", { configurable: true, get: () => visibility });
  try {
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
    await flush();
    expect(pcs.filter((pc) => latest?.stateOf(pc.server_id) === "ready")).toHaveLength(8);
    expect(pcs.filter((pc) => latest?.stateOf(pc.server_id) === undefined)).toHaveLength(9);

    // Hide the tab through the deferred deadline so the timer fires and clears itself while hidden
    visibility = "hidden";
    act(() => { jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS); });
    await flush();
    expect(pcs.filter((pc) => latest?.stateOf(pc.server_id) === "ready")).toHaveLength(8);

    // Bring the tab back to foreground ONCE: focus refresh claims the next batch AND re-arms a timer for the remainder
    visibility = "visible";
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
    await flush();
    expect(pcs.filter((pc) => latest?.stateOf(pc.server_id) === "ready")).toHaveLength(16);
    expect(latest?.stateOf(pcs[16]!.server_id)).toBeUndefined();

    // Without leaving the page or refreshing again, the re-armed timer checks the 17th PC once the next window opens
    act(() => { jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS); });
    await flush();
    expect(latest?.stateOf(pcs[16]!.server_id)).toBe("ready");
  } finally {
    if (origDesc) Object.defineProperty(page.window.document, "visibilityState", origDesc);
    else delete (page.window.document as unknown as Record<string, unknown>).visibilityState;
  }
});

it("defers Add cleanly when startAccountPc is throttled instead of reporting an online PC as offline, then re-checks automatically", async () => {
  const pc = {
    server_id: OTHER_ID,
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: "Online PC",
  };
  nextState = "ready";
  customStart = async () => {
    throw new ApiError("/api/machines/relay/account/start", 429, "Too many checks right now.", "account_pc_throttled", ACCOUNT_PC_RETRY_GAP_MS);
  };
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [pc] }),
    admit: async () => {},
  };
  try {
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
    await flush();
    expect(latest?.stateOf(OTHER_ID)).toBe("ready");

    // Attempting Add while server probe window is full must NOT surface an offline failure; it defers back to Checking…
    await act(async () => { await latest?.add(pc); });
    await flush();
    expect(latest?.failure).toBeNull();
    expect(latest?.stateOf(OTHER_ID)).toBeUndefined();

    // Once retryAfterMs elapses, the scheduled deferred timer automatically re-checks and restores ready
    checked.length = 0;
    act(() => { jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS); });
    await flush();
    expect(checked).toEqual([OTHER_ID]);
    expect(latest?.stateOf(OTHER_ID)).toBe("ready");
  } finally {
    customStart = null;
  }
});

it("keeps the probe word and offers no second Add when the first pairing is still pending in the roster", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  const source = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs: [pc] }), admit: async () => {} };
  const added = mock((_m: Machine) => {});
  const registered: Machine = { ...LOCAL_MACHINE, id: "pending", server_id: OTHER_ID, kind: "relay", name: "Desk", state: "connecting" };
  const pairing = Promise.withResolvers<Machine>();
  const started = Promise.withResolvers<void>();
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  nextState = "ready";
  customPair = () => { started.resolve(); return pairing.promise; };
  function Presence() {
    const { directoryRows } = usePagePcs();
    const row = directoryRows.get(OTHER_ID)?.row;
    return <output>{row?.word}:{String(row?.actions.add)}</output>;
  }
  const draw = (machines: Machine[]) => page.render(<SettingsProvider><PagePcs shown machines={machines} accountSource={source} onAdded={added}>
    <SidebarAccountPcs /><Presence />
  </PagePcs></SettingsProvider>);
  try {
    await draw([LOCAL_MACHINE]);
    await act(async () => { page.one<HTMLButtonElement>(".account-pc-add").click(); await started.promise; });
    await draw([LOCAL_MACHINE, registered]);
    expect(added).not.toHaveBeenCalled();
    expect(page.one("output").textContent).toBe("on:false");
    expect(page.container.querySelector(".account-pc-add")).toBeNull();
  } finally {
    await act(async () => { pairing.resolve(registered); });
    customPair = null;
    globalThis.fetch = saved;
  }
});

it("starts no sidebar PC link until a press, which starts and completes exactly one link", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Online PC" };
  nextState = "ready";
  const starts: string[] = [];
  const pairs: string[] = [];
  const addedMachines: Machine[] = [];
  const linked: Machine = { ...LOCAL_MACHINE, id: "remote-1", kind: "relay", server_id: OTHER_ID };
  customStart = async ({ server_id }) => {
    starts.push(server_id);
    return { ticket: "link-ticket", key: "key", label: "This PC" };
  };
  customPair = async (ticket) => {
    pairs.push(ticket);
    return linked;
  };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [pc] }),
    admit: async () => {},
  };
  try {
    await page.render(createElement(SettingsProvider, {
      children: createElement(SidebarPage, {
        machines: [LOCAL_MACHINE],
        source,
        onAdded: (machine) => { addedMachines.push(machine); },
      }),
    }));
    expect(checked).toEqual([OTHER_ID]);
    expect(page.one("[data-pc-state]").getAttribute("data-pc-state")).toBe("ready");
    expect(starts).toEqual([]);
    expect(pairs).toEqual([]);

    await act(async () => { page.one<HTMLButtonElement>("[data-pc-state] button").click(); });
    expect(starts).toEqual([OTHER_ID]);
    expect(pairs).toEqual(["link-ticket"]);
    expect(addedMachines).toEqual([linked]);
  } finally {
    globalThis.fetch = savedFetch;
    customStart = null;
    customPair = null;
  }
}, 2000);

it.each(["manual", "automatic"])("shows why %s Add failed on an online PC until a retry", async (mode) => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  const source = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs: [pc] }), admit: async () => {} };
  const added = mock((_machine: Machine) => {});
  autoLink = mode === "automatic" ? true : undefined;
  nextState = "ready";
  customPair = async () => { throw new ApiError("/pair", 409, "private diagnostic", "account_pc_refused"); };
  const saved = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: saved.preconnect });
  try {
    await page.render(<SettingsProvider><SidebarPage machines={[LOCAL_MACHINE]} source={source} onAdded={added} /></SettingsProvider>);
    const add = () => act(async () => { page.one<HTMLButtonElement>(".account-pc-add").click(); });
    if (mode === "manual") await add();
    const row = page.one(".account-pc-group");
    expect(row.getAttribute("data-pc-state")).toBe("ready");
    const message = () => row.querySelector('[role="alert"]:not(.visually-hidden)')?.textContent ?? "";
    expect(message()).toContain("That PC did not take the request.");
    expect(row.textContent).not.toContain("private diagnostic");
    expect(added).not.toHaveBeenCalled();

    customPair = null;
    await act(async () => {
      page.window.dispatchEvent(new page.window.Event("blur"));
      page.window.dispatchEvent(new page.window.Event("focus"));
    });
    if (mode === "manual") {
      expect(message()).toContain("That PC did not take the request.");
      expect(added).not.toHaveBeenCalled();
      await add();
    }
    expect(added).toHaveBeenCalledTimes(1);
    expect(page.container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    globalThis.fetch = saved;
    customPair = null;
  }
});

it("keeps manual Add but never auto-links another PC with unreadable denials", async () => {
  const rows = [OTHER_ID, "c".repeat(32)].map((server_id) => ({ server_id, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: server_id }));
  const db = memoryAccountStore();
  const reading = Promise.withResolvers<never>(), refresh = Promise.withResolvers<never>();
  let reads = 0;
  const source: AccountPcsSource = { store: { ...db, get: () => (++reads === 1 ? reading : refresh).promise }, account: async () => "acct", list: async () => ({ account: "acct", pcs: rows }), admit: async () => {} };
  autoLink = true; nextState = "ready";
  const starts: string[] = [];
  customStart = async ({ server_id }) => { starts.push(server_id); throw new ApiError("/start", 403, "denied", "account_pc_declined"); };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  try {
    await page.render(createElement(SettingsProvider, { children: createElement(SidebarPage, { machines: [LOCAL_MACHINE], source, onAdded: () => {} }) }));
    expect(page.container.querySelectorAll("[data-pc-state=ready]").length).toBe(2);
    expect(page.container.querySelector("[data-pc-state=ready] button")).toBeNull();
    await act(async () => { reading.reject(new Error("unreadable")); });
    expect(page.container.querySelectorAll("[data-pc-state=ready] button").length).toBe(2);
    await act(async () => {
      page.window.dispatchEvent(new page.window.Event("blur"));
      page.window.dispatchEvent(new page.window.Event("focus"));
    });
    expect(reads).toBe(2);
    expect(page.container.querySelectorAll("[data-pc-state=ready] button").length).toBe(2);
    await act(async () => { refresh.reject(new Error("still unreadable")); });
    expect(starts).toEqual([]);
    const manual = page.container.querySelectorAll<HTMLButtonElement>("[data-pc-state=ready] button");
    expect(manual.length).toBe(2);
    await act(async () => manual[0]!.click());
    expect(starts).toEqual([OTHER_ID]);
  } finally { globalThis.fetch = savedFetch; customStart = null; }
}, 5000);

it("clearing every cache never asks again for a declined sidebar link", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  const source = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs: [pc] }), admit: async () => {} };
  const starts: string[] = [];
  autoLink = true;
  nextState = "ready";
  customStart = async ({ server_id }) => { starts.push(server_id); throw new ApiError("/start", 403, "denied", "account_pc_declined"); };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
  try {
    for (const visit of [1, 2, 3]) {
      if (visit === 3) { page.window.localStorage.clear(); page.window.sessionStorage.clear(); }
      await page.render(createElement(SettingsProvider, { children: createElement(SidebarPage, { key: visit, source, machines: [LOCAL_MACHINE], onAdded: () => {} }) }));
      expect(page.one("[data-pc-state]").getAttribute("data-pc-state")).toBe("ready");
      expect(page.container.querySelector('.account-pc-group :is([role="alert"], [role="status"]):not(.visually-hidden)')?.textContent).toBe("Not approved");
      expect(page.container.querySelector(".account-pc-add")).toBeNull();
      expect(starts).toEqual([OTHER_ID]);
    }
  } finally {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage); else Reflect.deleteProperty(globalThis, "localStorage");
    globalThis.fetch = savedFetch;
    customStart = null;
  }
}, 5000);

it("imports a second sidebar decline before auto-link even with existing decisions", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Desk" };
  const source = { store: memoryAccountStore(), account: async () => "acct", list: async () => ({ account: "acct", pcs: [pc] }), admit: async () => {} };
  // One PC was denied by this version, another by an earlier version in the same browser.
  await source.store.set("declined_links", { [`acct:${OWN_ID}:older`]: "" });
  page.window.localStorage.setItem(`ovis:declined-pc:acct:${OWN_ID}:${OTHER_ID}`, "");
  const starts: string[] = [];
  autoLink = true;
  nextState = "ready";
  customStart = async ({ server_id }) => { starts.push(server_id); throw new ApiError("/start", 403, "denied", "account_pc_declined"); };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
  try {
    for (const visit of [1, 2, 3]) {
      if (visit === 3) { page.window.localStorage.clear(); page.window.sessionStorage.clear(); }
      await page.render(createElement(SettingsProvider, { children: createElement(SidebarPage, { key: visit, source, machines: [LOCAL_MACHINE], onAdded: () => {} }) }));
      expect(page.one("[data-pc-state]").getAttribute("data-pc-state")).toBe("ready");
      expect(starts).toEqual([]);
    }
  } finally {
    if (storage) Object.defineProperty(globalThis, "localStorage", storage); else Reflect.deleteProperty(globalThis, "localStorage");
    globalThis.fetch = savedFetch;
    customStart = null;
  }
}, 5000);

it("keeps a throttled automatic SidebarAccountPcs Add retry alive even when a delayed pre-Add tab update arrives during Retry-After", async () => {
  const pc = {
    server_id: OTHER_ID,
    server_public_key: "key",
    relay: "wss://relay-ap.ovis.sh",
    name: "Online PC",
  };
  nextState = "ready";
  autoLink = true;
  let startCalls = 0;
  const addedMachines: Machine[] = [];
  customStart = async () => {
    startCalls += 1;
    if (startCalls === 1) {
      throw new ApiError("/api/machines/relay/account/start", 429, "Too many checks right now.", "account_pc_throttled", ACCOUNT_PC_RETRY_GAP_MS);
    }
    return { ticket: "ticket-2", key: "key-2", label: "This PC" };
  };
  customPair = async () => ({ id: "remote-1", kind: "remote", name: "Online PC", server_id: OTHER_ID } as unknown as Machine);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: [pc] }),
    admit: async () => {},
  };
  try {
    const preAddStartedAt = Date.now() - 1;
    await page.render(createElement(SettingsProvider, {
      children: createElement(SidebarPage, {
        machines: [LOCAL_MACHINE],
        source,
        onAdded: (machine) => { addedMachines.push(machine); },
      }),
    }));
    await flush();
    // Initial check ran and first Add hit 429 throttled -> deferred back to Checking…
    expect(checked).toEqual([OTHER_ID]);
    expect(startCalls).toBe(1);
    expect(page.window.document.querySelector("[data-pc-state]")?.getAttribute("data-pc-state")).toBe("checking");

    // Deliver a delayed shared tab update from BEFORE Add started during Retry-After: it MUST be ignored
    const scope = `${OWN_ID}\nacct`;
    await act(async () => {
      page.window.dispatchEvent(new page.window.CustomEvent("ovis:account-pc-state", {
        detail: {
          scope,
          server_id: OTHER_ID,
          server_public_key: pc.server_public_key,
          relay: pc.relay,
          state: "unreachable",
          startedAt: preAddStartedAt,
          at: Date.now(),
        },
      }));
    });
    await flush();
    expect(page.window.document.querySelector("[data-pc-state]")?.getAttribute("data-pc-state")).toBe("checking");

    // Once Retry-After elapses, the deferred check runs AND SidebarAccountPcs automatically retries Add and succeeds!
    act(() => { jest.advanceTimersByTime(ACCOUNT_PC_RETRY_GAP_MS); });
    await flush();
    expect(checked).toEqual([OTHER_ID, OTHER_ID]);
    expect(startCalls).toBe(2);
    expect(addedMachines[0]?.server_id).toBe(OTHER_ID);
  } finally {
    globalThis.fetch = savedFetch;
    customStart = null;
    customPair = null;
  }
});

it("retries automatic SidebarAccountPcs Add on a moved relay after a stale Add on the old relay settles", async () => {
  const relayA = "wss://relay.ovis.sh";
  const relayB = "wss://relay-ap.ovis.sh";
  let listed = [{ server_id: OTHER_ID, server_public_key: "key", relay: relayA, name: "Moved Box" }];
  nextState = "ready";
  autoLink = true;
  const startedRelays: string[] = [];
  const holdFirstAdd = Promise.withResolvers<never>();
  const addedMachines: Machine[] = [];
  customStart = async (pc: { server_id: string; relay?: string }) => {
    startedRelays.push((pc as { relay: string }).relay);
    if (startedRelays.length === 1) return holdFirstAdd.promise;
    return { ticket: "ticket-b", key: "key-b", label: "This PC" };
  };
  customPair = async () => ({ id: "remote-b", kind: "remote", name: "Moved Box", server_id: OTHER_ID } as unknown as Machine);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: listed }),
    admit: async () => {},
  };
  try {
    // 1. Hold Add on relay A, move the row to relay B, let B check ready, then reject A with 429 throttled
    await page.render(createElement(SettingsProvider, {
      children: createElement(SidebarPage, {
        machines: [LOCAL_MACHINE],
        source,
        onAdded: (machine) => { addedMachines.push(machine); },
      }),
    }));
    await flush();
    expect(startedRelays).toEqual([relayA]);

    listed = [{ server_id: OTHER_ID, server_public_key: "key", relay: relayB, name: "Moved Box" }];
    await act(async () => { page.window.dispatchEvent(new page.window.Event("ovis:account-pcs-changed")); });
    await flush();

    holdFirstAdd.reject(new ApiError("/api/machines/relay/account/start", 429, "Too many checks right now.", "account_pc_throttled", ACCOUNT_PC_RETRY_GAP_MS));
    await flush();

    // Sidebar MUST release the old relay A tried mark and automatically start Add on relay B!
    expect(startedRelays).toEqual([relayA, relayB]);
    expect(addedMachines[0]?.server_id).toBe(OTHER_ID);
  } finally {
    globalThis.fetch = savedFetch;
    customStart = null;
    customPair = null;
  }
});

it("discards a late Add account_pc_outdated error when the PC was removed and re-added with the same tuple while Add was pending", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Re-added Box" };
  let listed = [pc];
  nextState = "ready";
  const holdAdd = Promise.withResolvers<never>();
  customStart = async () => holdAdd.promise;
  const source: AccountPcsSource = {
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: listed }),
    admit: async () => {},
  };
  try {
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 0 }) }));
    await flush();
    expect(latest?.stateOf(OTHER_ID)).toBe("ready");

    // Start Add on the original target entry and hold it in flight
    const pendingAdd = latest!.add(pc);
    await flush();

    // Remove the PC from the directory, then re-add it with the EXACT same tuple -> fresh check returns ready
    listed = [];
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 1 }) }));
    await flush();
    listed = [pc];
    await page.render(createElement(SettingsProvider, { children: createElement(Harness, { source, refresh: 2 }) }));
    await flush();
    expect(latest?.stateOf(OTHER_ID)).toBe("ready");

    // Now the stale original Add rejects with account_pc_outdated: it MUST NOT overwrite the re-added row's ready state or failure!
    holdAdd.reject(new ApiError("/api/machines/relay/account/start", 409, "Update Ovis on that PC first.", "account_pc_outdated"));
    await act(async () => { await pendingAdd; });
    await flush();
    expect(latest?.stateOf(OTHER_ID)).toBe("ready");
    expect(latest?.failure).toBeNull();
  } finally {
    customStart = null;
  }
});

it("retries automatic SidebarAccountPcs Add when the only PC is removed and re-added with the same tuple while Add is pending", async () => {
  const pc = { server_id: OTHER_ID, server_public_key: "key", relay: "wss://relay-ap.ovis.sh", name: "Only Box" };
  let listed = [pc];
  nextState = "ready";
  autoLink = true;
  let startCalls = 0;
  const holdFirstAdd = Promise.withResolvers<never>();
  const addedMachines: Machine[] = [];
  customStart = async () => {
    startCalls += 1;
    if (startCalls === 1) return holdFirstAdd.promise;
    return { ticket: "ticket-2", key: "key-2", label: "This PC" };
  };
  customPair = async () => ({ id: "remote-only", kind: "remote", name: "Only Box", server_id: OTHER_ID } as unknown as Machine);
  const savedFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(async () => Response.json({ account: "acct" }), { preconnect: savedFetch.preconnect });
  const source: AccountPcsSource = {
    store: memoryAccountStore(),
    account: async () => "acct",
    list: async () => ({ account: "acct", pcs: listed }),
    admit: async () => {},
  };
  try {
    await page.render(createElement(SettingsProvider, {
      children: createElement(SidebarPage, {
        machines: [LOCAL_MACHINE],
        source,
        onAdded: (machine) => { addedMachines.push(machine); },
      }),
    }));
    await flush();
    expect(startCalls).toBe(1);

    // Remove the ONLY PC (listing becomes empty []), then re-add the exact same tuple
    listed = [];
    await act(async () => { page.window.dispatchEvent(new page.window.Event("ovis:account-pcs-changed")); });
    await flush();
    listed = [pc];
    await act(async () => { page.window.dispatchEvent(new page.window.Event("ovis:account-pcs-changed")); });
    await flush();

    // Old Add fails after the re-add: sidebar MUST NOT stay stuck on Connecting…; it retries Add on the re-added PC!
    holdFirstAdd.reject(new ApiError("/api/machines/relay/account/start", 409, "Update Ovis on that PC first.", "account_pc_outdated"));
    await flush();
    expect(startCalls).toBe(2);
    expect(addedMachines[0]?.server_id).toBe(OTHER_ID);
  } finally {
    globalThis.fetch = savedFetch;
    customStart = null;
    customPair = null;
  }
});
