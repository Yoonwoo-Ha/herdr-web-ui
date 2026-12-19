import { expect, it } from "bun:test";
import { act, createElement, useEffect } from "react";
import { openPage } from "../page.fixture.ts";
import { useRosterState } from "../useMachineRoster.ts";
import { memoryAccountStore, newKey } from "../../../../../packages/account/store.ts";
import { SignedOutError } from "../../../../../packages/account/service-wire.ts";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import { machinePath } from "../../../../../packages/protocol/machines.ts";
import { nativeTransport, usesRelay } from "../transport.ts";
import { installOtherPcs, OtherPcs, otherPcId, routedTransport } from "../relay/otherPcs.ts";
import { pagePcDeps } from "../relay/pagePcDeps.ts";
import { browserCandidates, browserPcOpen } from "./browserPcs.ts";
import type { MyPc } from "./myPcs.ts";

const id = "d".repeat(32);
const peer: MyPc = { server_id: id, name: "Desk", offline: false, outdated: false, last_seen_at: null,
  added_at: null, listed: true, joined: true, paired: false, linked: false, accountOpen: true,
  join: { relay: "wss://relay.ovis.sh", server_public_key: "verified-key" } };
const candidates = (listed: Machine[]) => browserCandidates([peer], listed, "own", "acct", "signin", []);

it("projects one device tree for a verified peer, even if the server has an old watch link", () => {
  const saved: Machine = { id: "old", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, snapshot: null };
  expect(candidates([saved])).toEqual([]);
  expect(candidates([{ ...saved, view_only: true }, { ...saved, id: otherPcId(id) }])).toEqual(candidates([]));
  expect(candidates([])).toHaveLength(1);
  expect(browserCandidates([peer, peer], [], "own", "acct", "signin", [])).toHaveLength(1);
  expect(browserCandidates([peer], [], id, "acct", "signin", [])).toEqual([]);
  const { joined: _joined, ...pending } = peer;
  const { accountOpen: _accountOpen, ...unverified } = peer;
  expect(browserCandidates([pending, unverified], [], "own", "acct", "signin", [])).toEqual([]);
  expect(browserCandidates([peer], [], "own", "acct", "signin", [{ server_id: id, why: "here", account: "acct", at: 1 }])).toEqual([]);
});

it("a different sign-in even on the same account cannot open an old browser row", async () => {
  const store = memoryAccountStore();
  await store.set("session", { account: "acct", sign_in_id: "next", service: "https://account.test", provider: "github",
    access_token: "fixture", refresh_token: "fixture", expires_at: 1e12 });
  await store.set("signin_key", { account: "acct", sign_in_id: "next", key: await newKey(), no: 1 });
  let calls = 0;
  const open = browserPcOpen(store, async () => { calls++; throw new Error("unexpected open"); });
  await expect(open(id, new AbortController().signal, () => {}, candidates([])[0]!)).rejects.toBeInstanceOf(SignedOutError);
  expect(calls).toBe(0);
});

it("a browser tree without an open carrier never sends a peer request to its host", async () => {
  const transport = routedTransport(nativeTransport, { transportOf: () => undefined });
  const path = machinePath(otherPcId(id), "session");
  expect(usesRelay(path, transport)).toBe(true);
  expect(usesRelay(machinePath("local", "session"), transport)).toBe(false);
  expect(usesRelay(machinePath("saved", "session"), transport)).toBe(false);
  await expect(transport.fetch(path)).rejects.toThrow("Relay carrier is disconnected");
});

it.each(["drive", "watch"] as const)("shows the browser's %s tree once and restores the saved watch row on sign-out", async role => {
  const page = openPage();
  const saved: Machine = { id: "saved", kind: "relay", relay: { server_id: id, relay: peer.join!.relay },
    name: peer.name, enabled: true, state: "connected", error: null, view_only: true, snapshot: null };
  let failed!: (error: Error) => void;
  const others = new OtherPcs({
    ...pagePcDeps(),
    open: async (_id, _signal, onFatal) => {
      failed = onFatal;
      return { ...nativeTransport, kind: "relay", route: "relay", role, close: () => {}, fetch: async () => Response.json({}) };
    },
    events: (_id, _transport, events) => {
      events.live(true);
      events.machines([{ id: "local", kind: "local", name: peer.name, enabled: true, state: "connected", snapshot: null, error: null }]);
      return () => {};
    },
  });
  installOtherPcs(others);
  function Roster() {
    const { machines, setMachines } = useRosterState();
    // A second registration following the watch link makes a move to the bottom visible.
    useEffect(() => setMachines([saved, { kind: "ssh", id: "other", name: "Other", enabled: true, state: "connected", error: null, snapshot: null }]), []);
    return machines.map(machine => machine.id + (machine.view_only ? " watch" : " drive")).join(",");
  }
  try {
    await page.render(createElement(Roster));
    expect(page.container.textContent).toBe("saved watch,other drive");
    await act(async () => {
      others.setCandidates(candidates([saved]));
      others.setFolded(otherPcId(id), false);
    });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { failed(new Error("browser session ended")); });
    expect(others.failure(id)).toBeDefined();
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(others.folded(otherPcId(id))).toBe(false);
    await act(async () => { others.retry(id); });
    expect(page.container.textContent).toBe(`${otherPcId(id)} ${role},other drive`);
    await act(async () => { others.setCandidates([]); });
    expect(page.container.textContent).toBe("saved watch,other drive");
    expect(saved.view_only).toBe(true);
  } finally {
    installOtherPcs(null);
    await page.close();
  }
});
