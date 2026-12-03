import type { Machine } from "../../../shared/machines.ts";
import { collapsedKey } from "../../components/MachineHeader.tsx";
import { keepEventStream } from "../eventStream.ts";
import { keepMachineEvents } from "../machineEventStream.ts";
import { currentSurface } from "../telemetrySurface.ts";
import { HerdrSocket } from "../ws.ts";
import type { RelaySocket } from "./channel.ts";
import { indexedDeviceStore } from "./device.ts";
import { OtherPcs, type OtherPcsDeps } from "./otherPcs.ts";
import { offerOf } from "./shellState.ts";
import { openRelayTransport } from "./transport.ts";

/**
 * The hosted app's list of other PCs (otherPcs.ts) on the page of a PC: each opens with this device's saved pairing as
 * the PC's own page would, on the same carriers (the phone apps' direct sockets included), and follows that PC's own
 * machine events over that session.
 */
export function shellOtherPcs({ label, directSocket, directTailnet }: { label: string; directSocket?: ((url: string) => RelaySocket) | undefined; directTailnet?: (() => boolean) | undefined }): OtherPcs {
  const deps: OtherPcsDeps = {
    open: async (serverId, signal, fatal) => {
      const device = await indexedDeviceStore.get(serverId);
      if (device === undefined || device.device_id === null) throw new Error("not paired on this device");
      return openRelayTransport(offerOf(device), {
        store: indexedDeviceStore, label, signal, onFatal: fatal,
        ...(directSocket ? { directSocket, ...(directTailnet ? { directTailnet } : {}) } : {}),
      });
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
      }, (callbacks) => keepEventStream("/api/machines/events?compact_agents=1", callbacks, (url) => transport.openEventSource(url)));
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
  };
  return new OtherPcs(deps);
}
