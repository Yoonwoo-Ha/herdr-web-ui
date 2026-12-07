import type { Machine } from "../../../shared/machines.ts";
import type { MachineEventsFallback } from "../../../shared/protocol.ts";
import { collapsedKey } from "../../components/MachineHeader.tsx";
import { accountDevice, withAccountDevice } from "../account/accountDevice.ts";
import type { SignInKey } from "../account/store.ts";
import { keepEventStream, type EventStreamHandlers } from "../eventStream.ts";
import { keepMachineEvents } from "../machineEventStream.ts";
import { currentSurface } from "../telemetrySurface.ts";
import { HerdrSocket } from "../ws.ts";
import type { RelaySocket } from "./channel.ts";
import { indexedDeviceStore } from "./device.ts";
import { OtherPcs, ROSTER_POLL_MS, type AccountOtherPc, type OtherPcsDeps, type OtherPcTransport } from "./otherPcs.ts";
import { accountOpenablePcs } from "./pcPick.ts";
import type { ProbeTarget } from "./pcStatus.ts";
import { offerOf, type AccountView } from "./shellState.ts";
import { openRelayTransport } from "./transport.ts";

/**
 * The hosted app's list of other PCs (otherPcs.ts) on the page of a PC: each opens with this device's saved pairing as
 * the PC's own page would, on the same carriers (the phone apps' direct sockets included), and follows that PC's own
 * machine events over that session. The account's PCs this device has no pairing for are listed too (`account`, the
 * shell's account controller), each opened through the account key as its own page would open it.
 */
export function shellOtherPcs({ label, directSocket, directTailnet, account }: { label: string; directSocket?: ((url: string) => RelaySocket) | undefined; directTailnet?: (() => boolean) | undefined; account?: ShellAccount | undefined }): OtherPcs {
  const direct = directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {};
  // the account's PCs as the newest read found them: the rows, and the ones the account's key opens, by the account read
  let accountRows: readonly AccountOtherPc[] = [];
  let byAccount = new Map<string, { readonly target: ProbeTarget; readonly account: string }>();
  /** the account the rows were read for */
  let rowsFor: string | null = null;
  let reads = 0;
  const clear = (): void => { accountRows = []; byAccount = new Map(); rowsFor = null; };
  const deps: OtherPcsDeps = {
    open: async (serverId, signal, fatal) => {
      const device = await indexedDeviceStore.get(serverId);
      if (device !== undefined && device.device_id !== null) return openRelayTransport(offerOf(device), { store: indexedDeviceStore, label, signal, onFatal: fatal, ...direct });
      // the key signed in now, of the account that listed the PC: a sign-out or another account since opens nothing
      const opens = byAccount.get(serverId), key = account?.openKey ?? null;
      if (opens === undefined || key === null || key.account !== opens.account || account?.signedInAs?.account !== opens.account) throw new Error("not paired on this device");
      const offer = { v: 1 as const, server_id: serverId, server_public_key: opens.target.server_public_key, relay: opens.target.relay, ...(opens.target.name ? { name: opens.target.name } : {}) };
      return openRelayTransport(offer, { store: withAccountDevice(indexedDeviceStore, accountDevice(offer, key.key)), accountOpensAll: true, label, signal, onFatal: fatal, ...direct });
    },
    events: (machineId, transport, events) => {
      let self: Machine | undefined;
      // rosters taken so far: a full read begun before the latest one is older than it, and is dropped
      let taken = 0;
      const socket = new HerdrSocket(`${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/ws?machine_id=${encodeURIComponent(machineId)}&surface=${currentSurface()}`);
      const machines = (list: readonly Machine[]): void => {
        taken += 1;
        self = list.find((machine) => machine.id === "local") ?? self;
        events.machines(list);
      };
      const stop = keepMachineEvents(socket, {
        opened: () => events.live(true), lost: () => events.live(false), closed: () => events.live(false),
        message: (payload) => {
          if (payload.type === "machines") machines(payload.machines);
          else if (payload.type === "machine-message") events.message(payload);
        },
        previous: (id) => (id === "local" ? self : undefined),
        // a pushed roster this page could not read in full: that PC's own full read takes its place
        unreadable: () => {
          const begun = taken;
          void transport.fetch("/api/machines").then(async (response) => {
            const read = response.ok ? ((await response.json()) as { machines: Machine[] }).machines : null;
            if (read !== null && taken === begun) machines(read);
          }).catch(() => undefined);
        },
      }, (callbacks, use) => keepRosterFeed(transport, { ...callbacks, polling: events.polling }, use));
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
    ...(account === undefined ? {} : {
      account: {
        rows: () => accountRows,
        read: async () => {
          const mine = ++reads;
          // rows of an account signed out or switched since are never listed again, whatever the read below finds
          if (rowsFor !== null && account.signedInAs?.account !== rowsFor) clear();
          // a read of the account that failed leaves what the controller holds now, which is read below as it is
          await account.reread().catch(() => undefined);
          const view = account.state, signedIn = account.signedInAs, key = account.openKey;
          if (mine !== reads) return;
          if (view?.kind !== "signed-in" || view.pcs === null || signedIn === undefined) { clear(); return; }
          const devices = await indexedDeviceStore.list();
          // a newer read began while the pairings were read: its word stands
          if (mine !== reads) return;
          // the sign-in changed meanwhile (a sign-out, another account): nothing of the account read before stays listed
          if (account.state !== view) {
            if (account.signedInAs?.account !== signedIn.account) clear();
            return;
          }
          const saved = new Set(devices.filter((device) => device.device_id !== null).map((device) => device.server_id));
          byAccount = new Map(key === null ? [] : accountOpenablePcs(view.pcs, { account: signedIn.account, devices }).map((target) => [target.server_id, { target, account: signedIn.account }]));
          // a PC of the account that finished joining it, with a key and relay its id vouches for; a pairing here lists it already
          accountRows = view.pcs.flatMap((pc) => pc.paired || pc.joined !== true || pc.join === undefined || saved.has(pc.server_id) ? []
            : [{ server_id: pc.server_id, name: pc.name, relay: pc.join.relay, server_public_key: pc.join.server_public_key, open: byAccount.has(pc.server_id), off: pc.state === "offline" }]);
          rowsFor = signedIn.account;
        },
      },
    }),
  };
  return new OtherPcs(deps);
}


/**
 * The machine event stream of another PC's row, or its roster read in its place: a PC ends the socket's machine events once
 * its roster outgrows what it queues for a slow carrier, and refuses the stream to a device the account let in
 * (local_only, server/account/dispatch-rights.ts), whose one roster read there is GET /api/machines. From the stream's
 * first failure until it opens, that read is made every ROSTER_POLL_MS and told as the stream's roster. A PC that named
 * that read when it ended the events (`use: "poll"`) is never asked for the stream: the reads begin at once.
 * `polling` is told each time the reads start or stop standing in for the stream, so the row can say it is read, not pushed.
 */
export function keepRosterFeed(transport: Pick<OtherPcTransport, "fetch" | "openEventSource">, handlers: EventStreamHandlers & { polling?(on: boolean): void },
  // never optional: a caller that drops what the PC named would knock on the refused stream again
  use: MachineEventsFallback | undefined, every = ROSTER_POLL_MS, schedule = (run: () => void, ms: number): (() => void) => { const timer = setInterval(run, ms); return () => clearInterval(timer); }): () => void {
  let stopped = false;
  let stopPoll: (() => void) | undefined;
  // each run of reads, from a refusal of the stream to its opening or the end: a read answered after its run is dropped
  let round = 0;
  let reading: number | undefined;
  // the reads stand in for the stream: what they found is what the row is told, not each failed retry of the stream
  let read = false;
  const reads = (on: boolean): void => { if (read === on) return; read = on; handlers.polling?.(on); };
  const poll = async (): Promise<void> => {
    const mine = round;
    if (reading === mine) return;
    reading = mine;
    let machines: unknown;
    try {
      const response = await transport.fetch("/api/machines?compact_agents=1");
      if (response.ok) machines = ((await response.json()) as { machines?: unknown }).machines;
    } catch { machines = undefined; } finally { if (reading === mine) reading = undefined; }
    if (mine !== round) return;
    if (!Array.isArray(machines)) { if (read) { reads(false); handlers.lost(); } return; }
    if (!read) { reads(true); handlers.opened(); }
    handlers.message(new MessageEvent("message", { data: JSON.stringify({ type: "machines", machines }) }));
  };
  const endPoll = (): void => { stopPoll?.(); stopPoll = undefined; reads(false); round += 1; };
  if (use === "poll") {
    stopPoll = schedule(() => { void poll(); }, every);
    void poll();
    return () => { stopped = true; endPoll(); };
  }
  const stopStream = keepEventStream("/api/machines/events?compact_agents=1", {
    ...handlers,
    opened: () => { endPoll(); handlers.opened(); },
    lost: () => { if (!read) handlers.lost(); },
    closed: () => {
      if (!read) handlers.closed();
      if (stopPoll || stopped) return;
      stopPoll = schedule(() => { void poll(); }, every);
      void poll();
    },
  }, (url) => transport.openEventSource(url));
  return () => { stopped = true; endPoll(); stopStream(); };
}

/** What the list reads of the shell's account controller (accountController.ts). */
export interface ShellAccount {
  readonly state: AccountView | null | undefined;
  readonly signedInAs: { readonly account: string } | undefined;
  readonly openKey: SignInKey | null;
  reread(): Promise<void>;
}
