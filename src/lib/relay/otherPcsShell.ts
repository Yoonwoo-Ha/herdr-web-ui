import { LOCAL_MACHINE, type Machine } from "../../../shared/machines.ts";
import type { TelemetryOpenWay } from "../../../shared/telemetry.ts";
import { usageCounters } from "../usageCounters.ts";
import { collapsedKey } from "../../components/MachineHeader.tsx";
import { accountDevice, withAccountDevice } from "../account/accountDevice.ts";
import type { SignInKey } from "../account/store.ts";
import type { PcNameSources } from "../pcNames.ts";
import { serverIdOfPath } from "../shellMode.ts";
import { keepRosterFeed } from "../rosterFeed.ts";
import { RosterLedger } from "../rosterLedger.ts";
import { machineWithPaneStatus } from "../snapshot.ts";
import { currentSurface } from "../telemetrySurface.ts";
import { HerdrSocket } from "../ws.ts";
import type { RelaySocket } from "./channel.ts";
import { indexedDeviceStore } from "./device.ts";
import { OtherPcs, type AccountOtherPc, type OtherPcsDeps } from "./otherPcs.ts";
import { accountOpenablePcs, accountOtherRows } from "./pcPick.ts";
import { pairingTakesOver } from "./pcHub.ts";
import type { ProbeTarget } from "./pcStatus.ts";
import { forgetOfflineFinding, keepFinding } from "./keptPcFacts.ts";
import { markPcRemoved } from "./removedPcs.ts";
import { failureOf, forgetsDevice, offerOf, type AccountView } from "./shellState.ts";
import { openRelayTransport } from "./transport.ts";

/**
 * The hosted app's list of other PCs (otherPcs.ts) on the page of a PC: each opens as the PC's own page would, on the
 * same carriers (the phone apps' direct sockets included), and follows that PC's own machine events over that session.
 * The account's PCs this device has no pairing for are listed too (`account`, the shell's account controller). One the
 * account key opens (pcOpenability) opens by it first, a pairing saved here or not (change 8); a finished pairing here is
 * the fallback for a PC that turns the account key down (pairingTakesOver), tried once, and the only way for the rest.
 * `open`: the shell's own (`mount.open`), the relay transport by default. `countOpen`: how each tree that opened was
 * opened, counted on this page's own PC (its counts are this install's, whichever PC a tree is).
 */
export function shellOtherPcs({ label, directSocket, directTailnet, account, open = openRelayTransport, countOpen = (way) => usageCounters.countOpenWay(way, LOCAL_MACHINE) }: { label: string; directSocket?: ((url: string) => RelaySocket) | undefined; directTailnet?: (() => boolean) | undefined; account?: ShellAccount | undefined; open?: typeof openRelayTransport; countOpen?: (way: TelemetryOpenWay) => void }): OtherPcs {
  const direct = directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {};
  const pageId = serverIdOfPath(window.location.pathname);
  let pagePc: PcNameSources | null = null;
  // the account's PCs as the newest read found them: the rows, and the ones the account's key opens, by the account read
  let accountRows: readonly AccountOtherPc[] = [];
  let byAccount = new Map<string, { readonly target: ProbeTarget; readonly account: string }>();
  /** the account the rows were read for */
  let rowsFor: string | null = null;
  let reads = 0;
  const clear = (): void => {
    accountRows = []; byAccount = new Map(); rowsFor = null;
    if (pagePc !== null) pagePc = { ...pagePc, accountLabel: undefined };
  };
  const deps: OtherPcsDeps = {
    open: async (serverId, signal, fatal) => {
      const device = await indexedDeviceStore.get(serverId);
      // the key signed in now, of the account that listed the PC: a sign-out or another account since opens nothing
      const opens = byAccount.get(serverId), key = account?.openKey ?? null;
      const accountWay = opens !== undefined && key !== null && key.account === opens.account && account?.signedInAs?.account === opens.account
        ? { ...opens.target, key } : undefined;
      const paired = device !== undefined && device.device_id !== null ? device : undefined;
      // The tree's transport, including a reconnect on the same session, hears the final
      // relay's assignment before a roster or open error. A missing field on an old relay
      // is not an absence. Ignore a late assignment once the tree was closed.
      const onAssigned = (pc: ProbeTarget) => (online?: boolean) => {
        if (online === false && !signal.aborted) keepFinding(serverId, { kind: "offline", reason: "pc", at: Date.now() }, pc);
      };
      // only this device's own pairing can be revoked by the PC: kept as removed (removedPcs) past this page, an update
      // included, as the front page keeps its own PC's. The account key's refusal is the account's word, not kept here
      const revoked = (error: Error): void => {
        if (forgetsDevice(failureOf(error, { code: false, paired: true }))) markPcRemoved({ server_id: serverId, account: null, why: "revoked", at: Date.now(), ...(paired?.name ? { name: paired.name } : {}) });
      };
      const byPairing = async (way: "saved_pairing" | "saved_fallback") => {
        if (paired === undefined) throw new Error("not paired on this device");
        let opened: Awaited<ReturnType<typeof open>>;
        try { opened = await open(offerOf(paired), { store: indexedDeviceStore, label, signal, onAssigned: onAssigned(paired), onFatal: (error) => { revoked(error); fatal(error); }, ...direct }); }
        catch (error) { if (error instanceof Error) revoked(error); throw error; }
        countOpen(way);
        if (!signal.aborted) forgetOfflineFinding(serverId);
        return opened;
      };
      if (accountWay === undefined) return byPairing("saved_pairing");
      const offer = { v: 1 as const, server_id: serverId, server_public_key: accountWay.server_public_key, relay: accountWay.relay, ...(accountWay.name ? { name: accountWay.name } : {}) };
      let opened: Awaited<ReturnType<typeof open>>;
      try {
        opened = await open(offer, { store: withAccountDevice(indexedDeviceStore, accountDevice(offer, accountWay.key.key)), accountOpensAll: true, label, signal, onAssigned: onAssigned(offer), onFatal: fatal, ...direct });
      } catch (error) {
        if (paired !== undefined && pairingTakesOver(error)) return byPairing("saved_fallback");
        throw error;
      }
      countOpen("account_key");
      if (!signal.aborted) forgetOfflineFinding(serverId);
      return opened;
    },
    events: (machineId, transport, events) => {
      // that PC's rows as shown, its pane statuses on them: every roster of the feed goes through `ledger` onto them
      let shown: Machine[] = [];
      const ledger = new RosterLedger();
      const socket = new HerdrSocket(`${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws?machine_id=${encodeURIComponent(machineId)}&surface=${currentSurface()}`);
      const stop = keepRosterFeed(socket, transport, {
        ledger,
        opened: () => events.live(true), lost: () => events.live(false), closed: () => events.live(false), polling: events.polling,
        message: (payload, _kept, answer) => {
          if (payload.type === "machines" && answer !== undefined) {
            shown = answer.over(shown);
            events.machines(shown);
          } else if (payload.type === "machine-message") {
            const status = payload.message;
            if (status.type === "pane-status") shown = shown.map((machine) => machine.id === payload.machine_id ? machineWithPaneStatus(machine, status) : machine);
            events.message(payload);
          }
        },
        previous: (id) => shown.find((machine) => machine.id === id),
        // a pushed roster this page could not read in full: that PC's own full read takes its place
        unreadable: () => {
          const ticket = ledger.begin();
          void transport.fetch("/api/machines").then(async (response) => {
            const read = response.ok ? ((await response.json()) as { machines: Machine[] }).machines : null;
            const answer = read === null ? null : ledger.answer(read, ticket);
            if (read === null) ledger.end(ticket);
            if (answer === null) return;
            shown = answer.over(shown);
            events.machines(shown);
          }).catch(() => { ledger.end(ticket); });
        },
      }, { schedule: (run, ms) => { const timer = window.setInterval(run, ms); return () => window.clearInterval(timer); } });
      return () => { stop(); socket.close(); };
    },
    hidden: () => document.visibilityState === "hidden",
    onVisibility: (listener) => {
      document.addEventListener("visibilitychange", listener);
      return () => document.removeEventListener("visibilitychange", listener);
    },
    setTimeout: (run, ms) => { const timer = window.setTimeout(run, ms); return () => window.clearTimeout(timer); },
    storage: (() => { try { return localStorage; } catch { return null; } })(),
    foldKey: (machineId) => collapsedKey(machineId),
    ...(account === undefined && pageId === null ? {} : {
      account: {
        rows: () => accountRows,
        pagePc: () => pagePc,
        read: async () => {
          const mine = ++reads;
          // rows of an account signed out or switched since are never listed again, whatever the read below finds
          if (rowsFor !== null && account?.signedInAs?.account !== rowsFor) clear();
          // a read of the account that failed leaves what the controller holds now, which is read below as it is
          await account?.reread().catch(() => undefined);
          const view = account?.state, signedIn = account?.signedInAs, key = account?.openKey ?? null;
          if (mine !== reads) return false;
          const directory = view?.kind === "signed-in" && view.pcs !== null && signedIn !== undefined
            ? { pcs: view.pcs, account: signedIn.account, fresh: view.error === null } : null;
          // Discard signed-out rows even if reading this device's pairing next fails.
          if (directory === null) clear();
          const devices = pageId !== null || directory !== null ? await indexedDeviceStore.list() : [];
          // a newer read began while the pairings were read: its word stands
          if (mine !== reads) return false;
          // the sign-in changed meanwhile (a sign-out, another account): nothing of the account read before stays listed
          if (account?.state !== view) {
            if (account?.signedInAs?.account !== signedIn?.account) clear();
            return false;
          }
          if (pageId !== null) {
            const pairing = devices.find((device) => device.server_id === pageId && device.device_id !== null);
            pagePc = { serverId: pageId, pairingName: pairing === undefined ? undefined : pairing.name ?? null,
              accountLabel: directory === null ? undefined : account?.directory?.find((pc) => pc.server_id === pageId)?.label };
          }
          if (directory === null) return true;
          // the rows a failed read kept are listed, and none of them opens by the account key (pcOpenability `stale_read`)
          const { pcs, fresh } = directory;
          byAccount = new Map(key === null ? [] : accountOpenablePcs(pcs, { account: directory.account, devices, fresh }).map((target) => [target.server_id, { target, account: directory.account }]));
          accountRows = accountOtherRows(pcs, { devices, fresh, keyed: key !== null });
          rowsFor = directory.account;
          return true;
        },
      },
    }),
  };
  return new OtherPcs(deps);
}


/** What the list reads of the shell's account controller (accountController.ts). */
export interface ShellAccount {
  readonly directory?: readonly { readonly server_id: string; readonly label: string }[];
  readonly state: AccountView | null | undefined;
  readonly signedInAs: { readonly account: string } | undefined;
  readonly openKey: SignInKey | null;
  reread(): Promise<void>;
}
