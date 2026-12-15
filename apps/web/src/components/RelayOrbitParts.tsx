/** What the connection map's list and its drawing both say: the links each PC reports, the summary line, the empty-map words and the legend. */
import { chosenRegistration, type OrbitCounts, type OrbitLink } from "../lib/orbitInventory.ts";
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { deviceListWords } from "./DevicesPanel.tsx";
import { useLinkPcs, useMachineRow, usePagePcs } from "./PagePcs.tsx";
import { StatusDot } from "./StatusDot.tsx";

/** PCs without roster groups, with the same rows the page shows in its link and account lists. */
export function useOrbitLinks(machines: readonly Machine[]): readonly OrbitLink[] {
  const links = useLinkPcs(machines);
  const rowOf = useMachineRow();
  const { directoryRows } = usePagePcs();
  // an account PC the roster has a registration of says what that registration's list row and sidebar tree say
  const registration = (serverId: string) => chosenRegistration(machines.filter(m => m.id !== "local" && (m.relay?.server_id ?? m.server_id) === serverId));
  return [...links.pcs.map((pc) => ({ server_id: pc.server_id, name: pc.name, row: links.rowOf(pc.server_id) })),
    ...[...directoryRows.values()].map(({ pc, row }) => {
      const listed = registration(pc.server_id);
      return { kind: "account" as const, server_id: pc.server_id, name: pc.name, row: listed === undefined ? row : rowOf(listed) };
    })];
}

/**
 * The count the map's head says, on the page and over the app. Before the devices are read it says what the list under
 * the map says then (DevicesPanel `deviceListWords`); with nothing around this PC there is nothing to count, and the
 * drawing says so under this PC instead (`orbitNothing`).
 */
export function orbitSummary(t: Translate, devices: readonly PairedDevice[] | null, counts: OrbitCounts): string {
  if (devices === null) return deviceListWords(devices, t);
  if (counts.devices !== undefined) {
    const pcs = counts.total - counts.devices;
    const on = pcs === 1 ? t("{on} of 1 PC on", { on: counts.connected }) : t("{on} of {pcs} PCs on", { on: counts.connected, pcs });
    const devicesOn = counts.devicesOn ?? 0;
    const devicesWord = counts.devices === 0 ? t("{devices} devices", { devices: 0 })
      : counts.devices === 1 ? t("{on} of 1 device on", { on: devicesOn }) : t("{on} of {devices} devices on", { on: devicesOn, devices: counts.devices });
    return `${on} · ${devicesWord}`;
  }
  return counts.total === 0 ? "" : t("{connected} of {total} connected", { connected: counts.connected, total: counts.total });
}

/**
 * What the drawing says under this PC while nothing is around it: the words the list under the map says of no paired
 * device then (DevicesPanel `deviceListWords`): that none is paired or, where this browser came in through the open
 * gate (`openGate`), what the list's own row for this browser says. The map and the list never word it differently.
 * Null while there is a device or a PC to draw, and while the devices are not read yet.
 */
export function orbitNothing(t: Translate, devices: readonly PairedDevice[] | null, openGate: boolean, total: number): string | null {
  return devices !== null && total === 0 ? deviceListWords(devices, t, openGate) : null;
}

export function OrbitLegend() {
  const t = useT();
  return (
    <div className="relay-orbit-legend inline-flex flex-wrap items-center gap-3">
      <span className="relay-orbit-legend-item inline-flex items-center gap-1">
        <span className="relay-orbit-legend-line w-4 h-0 border-t-2 border-status-done" aria-hidden="true" />
        {t("Direct")}
      </span>
      <span className="relay-orbit-legend-item inline-flex items-center gap-1">
        <span className="relay-orbit-legend-line is-relay w-4 h-0 border-0 border-t-2 border-dashed border-accent" aria-hidden="true" />
        {t("Relay")}
      </span>
      <span className="relay-orbit-legend-item inline-flex items-center gap-1">
        <span className="relay-orbit-legend-line is-ssh w-4 h-0 border-t-2 border-status-working rounded-pill shadow-[0_0_0_2px_color-mix(in_srgb,var(--status-working)_22%,transparent)]" aria-hidden="true" />
        SSH
      </span>
      <span className="relay-orbit-legend-item inline-flex items-center gap-1">
        <StatusDot state="ready" size="inline" />
        {t("Connected")}
      </span>
      <span className="relay-orbit-legend-item inline-flex items-center gap-1">
        <StatusDot state="offline" size="inline" />
        {t("Offline")}
      </span>
    </div>
  );
}
