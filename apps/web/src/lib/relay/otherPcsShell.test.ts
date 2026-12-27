import { seedOpenCaches } from "./openCaches.fixture.ts";
import { newKey } from "../../../../../packages/account/store.ts";
import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { act, createElement, useEffect } from "react";
import type { Machine } from "../../../../../packages/protocol/machines.ts";
import type { MyPc } from "../../../../../next/bridge/lib/account/myPcs.ts";
import type { SignInKey } from "../../../../../packages/account/store.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { openPage } from "../page.fixture.ts";
import { AccountOpenUnsupportedError, withServer } from "../../../../../packages/mux/relay-channel.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import { readRemovals } from "../../../../../next/bridge/lib/relay/removedPcs.ts";
import { indexedDeviceStore, type RelayDevice } from "../../../../../next/bridge/lib/relay/device.ts";
import { useRosterState } from "../useMachineRoster.ts";
import { installOtherPcs, otherPcId, withOtherPcs } from "./otherPcs.ts";
import { shellOtherPcs, type ShellAccount } from "./otherPcsShell.ts";
import type { RelayTransportOptions } from "../../../../../next/bridge/lib/relay/transport.ts";

describe("the account's PCs the sidebar lists (shellOtherPcs, pcOpenability)", () => {
  const indexed = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  let page: ReturnType<typeof openPage>;
  beforeEach(() => { page = openPage(); Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory }); });
  afterEach(async () => {
    if (indexed) Object.defineProperty(globalThis, "indexedDB", indexed); else Reflect.deleteProperty(globalThis, "indexedDB");
    await page.close();
  });

  // an account PC the account's key opens: trusted, confirmed, past its new window, nothing saved on this device
  const row: MyPc = { server_id: "a".repeat(32), name: "Desk", offline: false, outdated: false, last_seen_at: new Date().toISOString(), added_at: new Date(Date.now() - 864e5).toISOString(),
    listed: true, joined: true, paired: false, linked: false, join: { server_public_key: "server-key", relay: "wss://relay.example" }, accountOpen: true };
  const signedIn = (error: string | null): ShellAccount => ({
    state: { kind: "signed-in", provider: "github", pcs: [row], error }, signedInAs: { account: "acct" },
    openKey: { account: "acct", sign_in_id: "s1", no: 1 } as unknown as SignInKey, reread: async () => {},
  });
  const listed = async (error: string | null) => {
    const pcs = shellOtherPcs({ label: "test", account: signedIn(error) });
    await pcs.readAccount();
    return pcs.accountPcs();
  };

  it("opens a row by the account key when the account's read answered", async () => {
    expect(await listed(null)).toEqual([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example", server_public_key: "server-key", open: true, off: false, lastSeenAt: row.last_seen_at }]);
  });

  it("keeps the verified route but not the last seen fact when the account read fails", async () => {
    expect(await listed("The account service could not be reached.")).toEqual([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example", server_public_key: "server-key", open: true, off: false }]);
  });

  it("drops hosted account links and trees on sign-out without waiting for a directory read", async () => {
    const before = signedIn(null);
    const pending = Promise.withResolvers<void>();
    let signedInNow = true;
    const account: ShellAccount = {
      get state(): ShellAccount["state"] { return signedInNow ? before.state : { kind: "signed-out", error: null }; },
      get signedInAs() { return signedInNow ? before.signedInAs : undefined; },
      get openKey() { return signedInNow ? before.openKey : null; },
      reread: () => signedInNow ? Promise.resolve() : pending.promise,
    };
    const pcs = shellOtherPcs({ label: "test", account });
    const codeId = "b".repeat(32);
    const code = { server_id: codeId, name: "Code PC", relay: "wss://relay.example" };
    try {
      await pcs.readAccount();
      pcs.setCandidates([code, ...pcs.accountPcs()]);
      expect(pcs.rows().map((pc) => pc.id)).toEqual([otherPcId(codeId), otherPcId(row.server_id)]);

      signedInNow = false;
      const reread = pcs.readAccount();
      try {
        expect({ links: pcs.accountPcs().map((pc) => pc.server_id), trees: pcs.rows().map((pc) => pc.id) })
          .toEqual({ links: [], trees: [otherPcId(codeId)] });
      } finally {
        pending.resolve();
        await reread;
      }
    } finally { pcs.dispose(); }
  });

  // change 8: the account key first for the account's PCs; a finished pairing here is the fallback for a PC that does not take it
  describe("which way a tree opens", () => {
    const saved = async (deviceId: string | null): Promise<RelayDevice> => {
      const key = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      return { server_id: row.server_id, server_public_key: "server-key", relay: "wss://relay.example", device_id: deviceId, private_key: key.privateKey, public_spki: "fixture", label: "Phone", name: "Desk" };
    };
    it("names the hosted page's own group from its finished pairing, then the account label if unpaired, then the PC itself", async () => {
      page.window.history.replaceState(null, "", `/s/${row.server_id}/`);
      const roster: Machine[] = [{ id: "local", name: "cursor", kind: "local", enabled: true, state: "connected", error: null, snapshot: null }];
      const account = { ...signedIn(null), directory: [{ server_id: row.server_id, label: "Studio" }] };
      const pcs = shellOtherPcs({ label: "test", account });
      installOtherPcs(pcs);
      function Group() {
        const { machines, setMachines } = useRosterState();
        useEffect(() => setMachines(roster), []);
        return machines.find((pc) => pc.id === "local")?.name;
      }
      try {
        await page.render(createElement(Group));
        const names: (string | undefined | null)[][] = [];
        const readName = async () => {
          await act(async () => { await pcs.readAccount(); });
          names.push([page.container.textContent, withOtherPcs(roster)[0]?.name]);
        };
        const device = await saved("paired");
        await indexedDeviceStore.update(row.server_id, () => device);
        await readName();
        await indexedDeviceStore.update(row.server_id, () => ({ ...device, name: "" }));
        await readName();
        await indexedDeviceStore.remove(row.server_id);
        await readName();
        account.directory = [];
        await readName();
        expect(names).toEqual([["Desk", "Desk"], ["cursor", "cursor"], ["Studio", "Studio"], ["cursor", "cursor"]]);
        expect(roster[0]?.name).toBe("cursor");
      } finally { installOtherPcs(null); }
    });
    // what the myPcs read makes of a PC a finished pairing here lists: the pairing's row, with the account's route for the key
    const { join: _join, ...unjoined } = row;
    const pairedRow: MyPc = { ...unjoined, paired: true, accountRoute: { server_public_key: "server-key", relay: "wss://relay.example" } };
    // the same PC when it does not take the account's devices: only the pairing here opens it
    const { accountOpen: _accountOpen, ...pairedOnly } = pairedRow;
    /** Each open the tree asks for, by the way it went (the account key or the pairing's own row); the last one asked ends the test's opens. */
    const opens = async (pc: MyPc, device: RelayDevice, refuse: (accountKey: boolean) => Error, expected: number) => {
      await indexedDeviceStore.update(device.server_id, () => device);
      const asked: { accountKey: boolean; row: string | null | undefined }[] = [];
      const done = Promise.withResolvers<void>();
      // the account's sign-in key this device signs in with (accountDevice reads it)
      const signInKey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey;
      const openKey = { account: "acct", sign_in_id: "s1", no: 1, key: { private_key: signInKey, public_spki: "account-spki" } } as unknown as SignInKey;
      const pcs = shellOtherPcs({
        label: "test", account: { ...signedIn(null), openKey, state: { kind: "signed-in", provider: "github", pcs: [pc], error: null } },
        open: async (offer, options?: RelayTransportOptions) => {
          const accountKey = options?.accountOpensAll === true;
          asked.push({ accountKey, row: (await options?.store?.get(offer.server_id))?.device_id });
          if (asked.length === expected) done.resolve();
          throw refuse(accountKey);
        },
      });
      try {
        await pcs.readAccount();
        pcs.setCandidates([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example" }]);
        pcs.setInUse(otherPcId(row.server_id));
        await Promise.race([done.promise, new Promise((_, fail) => setTimeout(() => fail(new Error(`asked ${JSON.stringify(asked)}`)), 3_000))]);
        return asked;
      } finally { pcs.dispose(); }
    };
    const stop = (): Error => new RangeError("stop after observing the open");
    /** PR 16: the way a tree that opened was counted under (countOpen), once it opened; `refuse` turns a way down. */
    const counts = async (pc: MyPc, device: RelayDevice | null, refuse: (accountKey: boolean) => Error | null) => {
      if (device !== null) await indexedDeviceStore.update(device.server_id, () => device);
      const counted: string[] = [];
      const first = Promise.withResolvers<void>();
      const signInKey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey;
      const openKey = { account: "acct", sign_in_id: "s1", no: 1, key: { private_key: signInKey, public_spki: "account-spki" } } as unknown as SignInKey;
      const pcs = shellOtherPcs({
        label: "test", account: { ...signedIn(null), openKey, state: { kind: "signed-in", provider: "github", pcs: [pc], error: null } },
        open: async (_offer, options?: RelayTransportOptions) => {
          const refusal = refuse(options?.accountOpensAll === true);
          if (refusal !== null) throw refusal;
          return { route: "relay", close: () => {}, fetch: async () => Response.json({ machines: [] }) } as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof shellOtherPcs>[0]["open"]>>>;
        },
        countOpen: (way) => { counted.push(way); first.resolve(); },
      });
      try {
        await pcs.readAccount();
        pcs.setCandidates([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example" }]);
        pcs.setInUse(otherPcId(row.server_id));
        await Promise.race([first.promise, new Promise((_, fail) => setTimeout(() => fail(new Error("no open was counted")), 3_000))]);
        return counted;
      } finally { pcs.dispose(); }
    };

    it("PR 16: counts a tree the account key opened as account_key", async () => {
      expect(await counts(pairedRow, await saved("paired"), () => null)).toEqual(["account_key"]);
    });

    it("PR 16: counts a tree its finished pairing opened after an old PC turned the key down as saved_fallback", async () => {
      expect(await counts(pairedRow, await saved("paired"), (accountKey) => (accountKey ? new AccountOpenUnsupportedError() : null))).toEqual(["saved_fallback"]);
    });

    it("PR 16: counts a tree only a pairing here opens as saved_pairing", async () => {
      expect(await counts(pairedOnly, await saved("paired"), () => null)).toEqual(["saved_pairing"]);
    });

    it("keeps a PC as removed only when it turned this device's own pairing away, never when it turned the account key away", async () => {
      /** what is kept once the PC refused the first open as an unknown key: the second open, its try again, comes only after the first was handled */
      const keptAfterRefusal = async (pc: MyPc, device: RelayDevice) => {
        page.window.localStorage.clear();
        await indexedDeviceStore.update(device.server_id, () => device);
        const signInKey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey;
        const openKey = { account: "acct", sign_in_id: "s1", no: 1, key: { private_key: signInKey, public_spki: "account-spki" } } as unknown as SignInKey;
        let asked = 0;
        const again = Promise.withResolvers<void>();
        const pcs = shellOtherPcs({
          label: "test", account: { ...signedIn(null), openKey, state: { kind: "signed-in", provider: "github", pcs: [pc], error: null } },
          open: async () => { if (++asked === 2) again.resolve(); throw new MuxProtocolError("auth_failed", ""); },
        });
        try {
          await pcs.readAccount();
          pcs.setCandidates([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example" }]);
          pcs.setInUse(otherPcId(row.server_id));
          await Promise.race([again.promise, new Promise((_, fail) => setTimeout(() => fail(new Error(`asked ${asked} times`)), 5_000))]);
          return readRemovals().map((removal) => [removal.server_id, removal.account, removal.why]);
        } finally { pcs.dispose(); }
      };
      // the account key, no pairing here: the account's word, which a newer read can change
      expect(await keptAfterRefusal(row, await saved(null))).toEqual([]);
      // this device's own pairing: the PC revoked it
      expect(await keptAfterRefusal(pairedOnly, await saved("paired"))).toEqual([[row.server_id, null, "revoked"]]);
    });

    it.each([
      ["auth_failed", "account", false, "not-added-yet"],
      ["not_listed", "account", false, "not-added-yet"],
      ["admission", "account", false, "not-added-yet"],
      ["auth_revoked", "account", false, "revoked"],
      // the PC had let the key in, and knows it no more
      ["auth_failed", "account", true, "revoked"],
      ["not_listed", "account", true, "not-added-yet"],
      ["auth_failed", "pairing", false, "revoked"],
    ] as const)("says of a PC that answered %s to its %s (opened before: %p) that it is %s", async (code, way, opened, said) => {
      const device = await saved(way === "pairing" ? "paired" : null);
      await indexedDeviceStore.update(device.server_id, () => device);
      const refusal = new MuxProtocolError(code, "");
      const account = { ...signedIn(null), openKey: { account: "acct", sign_in_id: "s1", no: 1, key: await newKey() },
        state: { kind: "signed-in" as const, provider: "github" as const, pcs: [way === "pairing" ? pairedOnly : row], error: null } };
      let turnedAway: (() => void) | undefined;
      const pcs = shellOtherPcs({ label: "test", account, open: async (_offer, options) => {
        if (!opened) throw refusal;
        turnedAway = () => { options?.onFatal?.(refusal); };
        return { route: "relay", close() {}, fetch: () => new Promise(() => undefined) } as unknown as Awaited<ReturnType<NonNullable<Parameters<typeof shellOtherPcs>[0]["open"]>>>;
      } });
      jest.useFakeTimers();
      try {
        await pcs.readAccount();
        pcs.setCandidates([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example" }]);
        pcs.setInUse(otherPcId(row.server_id));
        for (let turn = 0; turn < 400 && pcs.failure(row.server_id) === undefined; turn++) { jest.advanceTimersByTime(100); turnedAway?.(); await indexedDeviceStore.get(row.server_id); }
        expect(pcs.failure(row.server_id)).toBe(said);
      } finally { pcs.dispose(); jest.useRealTimers(); }
    });

    it("lists the same sidebar rows and opens them the same way after clearing browser storage", async () => {
      const device = await saved("paired"), key = await newKey();
      const remote = { ...row, server_id: "b".repeat(32) };
      const traces = [];
      const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: page.window.localStorage });
      try {
        for (const clear of [false, true]) {
          Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory });
          await indexedDeviceStore.update(device.server_id, () => ({ ...device }));
          seedOpenCaches(page.window.localStorage, page.window.sessionStorage, "acct", remote.server_id, "0".repeat(64));
          if (clear) { page.window.localStorage.clear(); page.window.sessionStorage.clear(); }
          const asked: string[] = [], observed = Promise.withResolvers<void>();
          const pcs = shellOtherPcs({ label: "fixture", account: { ...signedIn(null), openKey: { account: "acct", sign_in_id: "s1", no: 1, key }, state: { kind: "signed-in", provider: "github", pcs: [remote], error: null } },
            open: async (offer, options) => { asked.push(`${offer.server_id}:${options?.accountOpensAll ? "account" : "pairing"}`); if (asked.length === 2) observed.resolve(); throw stop(); } });
          try {
            await pcs.readAccount();
            const listed = pcs.accountPcs();
            pcs.setCandidates([{ server_id: device.server_id, name: device.name ?? null, relay: device.relay }, ...listed]);
            pcs.setInUse(otherPcId(device.server_id)); pcs.setInUse(otherPcId(remote.server_id));
            await observed.promise;
            traces.push({ listed: listed.map((pc) => [pc.server_id, pc.open]), opened: asked.sort() });
          } finally { pcs.dispose(); }
        }
      } finally { if (storage) Object.defineProperty(globalThis, "localStorage", storage); else Reflect.deleteProperty(globalThis, "localStorage"); }
      expect(traces[0]).toEqual(traces[1]);
      expect(traces[0]).toEqual({ listed: [[remote.server_id, true]], opened: [`${device.server_id}:pairing`, `${remote.server_id}:account`] });
    }, 5000);

    it("opens a PC a finished pairing here lists by the account key first", async () => {
      expect(await opens(pairedRow, await saved("paired"), stop, 1)).toEqual([{ accountKey: true, row: expect.stringMatching(/./) }]);
    });

    it("opens it by its finished pairing here, once, when the PC does not take the account's way (an old PC)", async () => {
      const asked = await opens(pairedRow, await saved("paired"), (accountKey) => accountKey ? new AccountOpenUnsupportedError() : stop(), 2);
      expect(asked).toEqual([{ accountKey: true, row: expect.stringMatching(/./) }, { accountKey: false, row: "paired" }]);
    });

    it("asks a PC that is in no account its version once, so its row says why it did not open (#7322)", async () => {
      const asked: { accountKey: boolean; device: unknown }[] = [];
      const signInKey = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey;
      const openKey = { account: "acct", sign_in_id: "s1", no: 1, key: { private_key: signInKey, public_spki: "account-spki" } } as unknown as SignInKey;
      const pcs = shellOtherPcs({
        label: "test", account: { ...signedIn(null), openKey, state: { kind: "signed-in", provider: "github", pcs: [row], error: null } },
        open: async (offer, options?: RelayTransportOptions) => {
          const accountKey = options?.accountOpensAll === true;
          asked.push({ accountKey, device: accountKey ? "account" : await options?.store?.get(offer.server_id) });
          throw accountKey ? new AccountOpenUnsupportedError() : withServer(new MuxProtocolError("auth_failed", ""), { version: "0.5.18", relayProtocol: 1 });
        },
      });
      try {
        await pcs.readAccount();
        const failed = Promise.withResolvers<void>();
        pcs.subscribe(() => { if (pcs.failures().size > 0) failed.resolve(); });
        pcs.setCandidates([{ server_id: row.server_id, name: "Desk", relay: "wss://relay.example" }]);
        pcs.setInUse(otherPcId(row.server_id));
        await Promise.race([failed.promise, new Promise((_, fail) => setTimeout(() => fail(new Error(`asked ${JSON.stringify(asked)}`)), 3_000))]);
        expect([...pcs.failures()]).toEqual([[row.server_id, "not-in-account"]]);
        expect(asked).toEqual([{ accountKey: true, device: "account" }, { accountKey: false, device: undefined }]);
      } finally { pcs.dispose(); }
    });

    it("opens a PC whose pairing here never finished by the account key", async () => {
      expect(await opens(row, await saved(null), stop, 1)).toEqual([{ accountKey: true, row: expect.stringMatching(/./) }]);
    });
  });
});
