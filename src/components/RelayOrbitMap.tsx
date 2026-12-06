import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import type { RelayStatus } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { lazyComponent } from "../lib/lazyChunk.ts";
import { otherPcServer } from "../lib/relay/otherPcs.ts";
import { SettingsRow } from "./SettingsControls.tsx";

/** How long the picked node's row stays marked in the list once the map is closed: long enough to find it there. */
const PICK_SHOWN_MS = 4000;

/** The map, its layout and its styles: a chunk of its own, asked for when the row's button is pressed and never with Settings. */
export const RelayOrbitDialog = lazyComponent(() => import("./RelayOrbitDialog.tsx").then((m) => m.RelayOrbitDialog));

export interface OrbitTarget {
  readonly kind: "machine" | "device";
  readonly id: string;
}

/**
 * The node picked in the map, and its row of the list brought into view. The row is looked for after it is drawn as
 * picked, so nothing that drawing moves is left out of where the scroll ends.
 */
export function useOrbitSelection(): readonly [OrbitTarget | null, (target: OrbitTarget | null) => void] {
  const [selected, select] = useState<OrbitTarget | null>(null);
  useLayoutEffect(() => {
    if (selected === null) return;
    const attr = selected.kind === "machine" ? "data-machine" : "data-device";
    for (const row of document.querySelectorAll<HTMLElement>(`.settings-dialog [${attr}]`)) {
      if (row.getAttribute(attr) !== selected.id) continue;
      row.scrollIntoView?.({ block: "nearest" });
      break;
    }
  }, [selected]);
  return [selected, select];
}

/**
 * The devices as the list of PCs & devices last read them, kept for the map outside the page's own state: a read of
 * the list draws nothing but the list again. The row asks only whether there is a device, and the open map reads them all.
 */
export interface DeviceListStore {
  readonly set: (devices: readonly PairedDevice[]) => void;
  readonly get: () => readonly PairedDevice[];
  readonly subscribe: (heard: () => void) => () => void;
}

export function createDeviceListStore(): DeviceListStore {
  let devices: readonly PairedDevice[] = [];
  const hearers = new Set<() => void>();
  return {
    set: (next) => { devices = next; for (const heard of [...hearers]) heard(); },
    get: () => devices,
    subscribe: (heard) => { hearers.add(heard); return () => { hearers.delete(heard); }; },
  };
}

/** A PC the map draws around this one: any other PC of the list (MyPcRows), which leaves out the hosted app's own rows. */
export function isOrbitPc(machine: Machine): boolean {
  return machine.kind !== "local" && otherPcServer(machine.id) === null;
}

export interface RelayOrbitMapProps {
  readonly machines: readonly Machine[];
  readonly devices: DeviceListStore;
  readonly relayStatus: RelayStatus | null;
  readonly watching: boolean;
  readonly guest: boolean;
  readonly selectedTarget: OrbitTarget | null;
  readonly onSelectTarget: (target: OrbitTarget | null) => void;
}

/**
 * One row under the list of PCs & devices, drawn while there is a device or another PC to show; its button opens the map
 * over the app. Until then nothing of the map is worked out: whether there is anything to show is asked of the lists as they are.
 */
export function RelayOrbitMap(props: RelayOrbitMapProps) {
  const { machines, devices } = props;
  const anyDevice = useSyncExternalStore(devices.subscribe, () => devices.get().length > 0);
  if (!anyDevice && !machines.some(isOrbitPc)) return null;
  return <RelayOrbitRow {...props} />;
}

/** Mounted only while there is something to show, so an open map never outlives an emptied roster. */
function RelayOrbitRow({ selectedTarget, onSelectTarget, ...roster }: RelayOrbitMapProps) {
  const t = useT();
  const [map, setMap] = useState<"closed" | "loading" | "open" | "failed">("closed");
  const [showAgents, setShowAgents] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const open = map === "open";

  const openMap = (): void => {
    if (map !== "closed") return;
    setMap("loading");
    void RelayOrbitDialog.preload().then(() => setMap("open"), () => setMap("failed"));
  };
  const close = useCallback(() => setMap("closed"), []);

  // the keyboard goes back to the button without scrolling to it: the picked row stays where the list was left
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  // the picked row is marked for as long as the map is open and a moment after, to be found in the list; then the mark goes
  useEffect(() => {
    if (open || selectedTarget === null) return;
    const timer = setTimeout(() => onSelectTarget(null), PICK_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [open, selectedTarget, onSelectTarget]);

  return (
    <>
      {/* a chunk that did not come is not asked for again (lazyChunk): the row says so and offers the way out */}
      <SettingsRow label={t("Connection map")} description={map === "failed" ? t("Ovis could not load. Check your connection, then try again.") : undefined} keywords={t("connection map orbit topology network relay direct")}>
        {map === "failed" ? (
          <button type="button" className="btn" onClick={() => window.location.reload()}>{t("Reload app")}</button>
        ) : (
          <button ref={opener} type="button" className="btn" aria-haspopup="dialog" aria-expanded={open} aria-busy={map === "loading" || undefined} data-testid="relay-orbit-open" onClick={openMap}>
            {map === "loading" ? t("Opening…") : t("Open map")}
          </button>
        )}
      </SettingsRow>
      {open && (
        <RelayOrbitDialog {...roster} selectedTarget={selectedTarget} onSelectTarget={onSelectTarget} showAgents={showAgents} onToggleAgents={setShowAgents} onClose={close} />
      )}
    </>
  );
}
