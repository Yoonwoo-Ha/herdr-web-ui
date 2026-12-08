import { rowOnline, type PcRow } from "../lib/relay/pcRow.ts";
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Maximize2 } from "lucide-react";

import "./RelayOrbitMap.css";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import type { RelayStatus } from "../../shared/protocol.ts";
import { useT } from "../lib/i18n.ts";
import { lazyComponent } from "../lib/lazyChunk.ts";
import type { OrbitLink } from "../lib/relayOrbitLayout.ts";
import { useLinkPcs, useMachineRow, usePagePcs } from "./PagePcs.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { SettingsGroup, SettingsQuery, SettingsRow, Toggle } from "./SettingsControls.tsx";
import { StatusDot } from "./StatusDot.tsx";

/** How long the picked node's row stays marked in the list once the map a search found is closed: long enough to find it there. */
const PICK_SHOWN_MS = 4000;

/**
 * The drawing, its layout and its styles: one chunk of their own, asked for when PCs & devices is drawn and never with
 * Settings. `RelayOrbitStage` draws in the place this file keeps at the top of the page, `RelayOrbitDialog` over the app.
 */
export const RelayOrbitStage = lazyComponent(() => import("./RelayOrbitDialog.tsx").then((m) => m.RelayOrbitStage));
export const RelayOrbitDialog = lazyComponent(() => import("./RelayOrbitDialog.tsx").then((m) => m.RelayOrbitDialog));

export interface OrbitTarget {
  /** `link`: a PC the sidebar lists as a link row, which has no row in this list */
  readonly kind: "machine" | "device" | "link" | "account";
  readonly id: string;
}

/**
 * The node picked in the map, and its row of the list brought into view. The row is looked for after it is drawn as
 * picked and the map has drawn what it says of the pick under itself, so nothing that drawing moves is left out of
 * where the scroll ends.
 */
export function useOrbitSelection(): readonly [OrbitTarget | null, (target: OrbitTarget | null) => void] {
  const [selected, select] = useState<OrbitTarget | null>(null);
  useLayoutEffect(() => {
    if (selected === null || selected.kind === "link") return;
    const attr = selected.kind === "machine" ? "data-machine" : selected.kind === "account" ? "data-account-pc" : "data-device";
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
 * the list draws nothing but the list and the map again. `get` is null until the list has been read once, which is
 * how the map knows to keep its place for devices it cannot draw yet.
 */
export interface DeviceListStore {
  readonly set: (devices: readonly PairedDevice[]) => void;
  readonly get: () => readonly PairedDevice[] | null;
  readonly subscribe: (heard: () => void) => () => void;
}

export function createDeviceListStore(): DeviceListStore {
  let devices: readonly PairedDevice[] | null = null;
  const hearers = new Set<() => void>();
  return {
    set: (next) => { devices = next; for (const heard of [...hearers]) heard(); },
    get: () => devices,
    subscribe: (heard) => { hearers.add(heard); return () => { hearers.delete(heard); }; },
  };
}

/**
 * Set while the devices last read on this device left the map nothing to draw: a PC that had devices once, or has its
 * relay on, and lists none now. Its place is then not kept before the next read, so it is not shown and taken back on
 * every visit. A key of its own, never in ovis:settings (docs/development.md, Stored-format changes).
 */
export const ORBIT_EMPTY_KEY = "ovis:connection-map-empty";

function lastReadEmpty(): boolean {
  try { return window.localStorage.getItem(ORBIT_EMPTY_KEY) !== null; } catch { return false; }
}

function rememberEmpty(empty: boolean): void {
  try {
    if (empty) window.localStorage.setItem(ORBIT_EMPTY_KEY, "1");
    else window.localStorage.removeItem(ORBIT_EMPTY_KEY);
  } catch {
    // a browser that keeps nothing asks the PC each time, as on a first visit
  }
}

/** A PC of the roster the map draws around this one: any other one the sidebar lists, the hosted app's trees too. */
export function isOrbitPc(machine: Machine): boolean {
  return machine.kind !== "local";
}

/** PCs without roster groups, with the same rows the page shows in its link and account lists. */
export function useOrbitLinks(machines: readonly Machine[]): readonly OrbitLink[] {
  const links = useLinkPcs(machines);
  const { accountPcs } = usePagePcs();
  return [...links.pcs.map((pc) => ({ server_id: pc.server_id, name: pc.name, row: links.rowOf(pc.server_id) })),
    ...accountPcs.map(({ pc, row }) => ({ kind: "account" as const, server_id: pc.server_id, name: pc.name, row }))];
}

/** A device the map counts as connected: one of its sessions is up, or it is the device that asks. */
export function orbitDeviceConnected(device: PairedDevice): boolean {
  return device.connection !== undefined || device.current;
}

/**
 * How many of the devices and PCs around this one are connected, counted as the map draws them (buildOrbitModel): a PC
 * by its row in the list (`rowOf`, PagePcs.useMachineRow), a link row's PC by its row being On.
 */
export function orbitCounts(machines: readonly Machine[], devices: readonly PairedDevice[], rowOf: (machine: Machine) => PcRow, links: readonly OrbitLink[]): { readonly connected: number; readonly total: number } {
  const pcs = machines.filter(isOrbitPc);
  return {
    connected: devices.filter(orbitDeviceConnected).length + pcs.filter((machine) => rowOnline(machine, rowOf(machine))).length + links.filter((link) => link.row.word === "on").length,
    total: devices.length + pcs.length + links.length,
  };
}

export interface RelayOrbitMapProps {
  readonly machines: readonly Machine[];
  readonly devices: DeviceListStore;
  readonly relayStatus: RelayStatus | null;
  readonly watching: boolean;
  readonly guest: boolean;
  /** this PC says nothing was ever paired with it, so the first read of the devices lists none: no place is kept for them */
  readonly nothingPaired?: boolean;
  readonly selectedTarget: OrbitTarget | null;
  readonly onSelectTarget: (target: OrbitTarget | null) => void;
}

/**
 * The connection map at the top of PCs & devices, drawn while there is a device or another PC to show. Its place is
 * taken at its full size from the page's first frame, before the devices are read and before the drawing's chunk is in,
 * so the list under it never moves when either arrives; only a first read that finds nothing to draw gives the place
 * back, and is remembered so the next visit keeps none. A search of the settings finds it as one row, whose button
 * opens the map over the app.
 */
export function RelayOrbitMap(props: RelayOrbitMapProps) {
  const { machines, devices, nothingPaired = false } = props;
  const searching = useContext(SettingsQuery).length > 0;
  const list = useSyncExternalStore(devices.subscribe, devices.get);
  // settled as the page is first drawn: a gate that closes later is told by the device it lets in
  const [keepsPlace] = useState(() => !nothingPaired && !lastReadEmpty());
  const links = useOrbitLinks(machines);
  const any = machines.some(isOrbitPc) || links.length > 0 || (list !== null && list.length > 0);
  const read = list !== null;
  useEffect(() => { if (read) rememberEmpty(!any); }, [read, any]);
  if (searching) return any ? <OrbitRow {...props} /> : null;
  if (!any && !(list === null && keepsPlace)) return null;
  return <OrbitCard {...props} list={list} />;
}

/** The map over the app: asked for by a button, which takes the keyboard back when it closes. */
function useMapDialog() {
  const [map, setMap] = useState<"closed" | "loading" | "open" | "failed">("closed");
  const opener = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const open = map === "open";

  const openMap = (): void => {
    if (map !== "closed") return;
    setMap("loading");
    void RelayOrbitDialog.preload().then(() => setMap("open"), () => setMap("failed"));
  };
  const close = useCallback(() => setMap("closed"), []);
  const showList = useCallback(() => {
    const settings = opener.current?.closest(".settings-dialog");
    if (!settings) return;
    // Leave a filtered search through the existing page tab. Commit the close and its focus return before
    // focusing and scrolling the full list, not the result behind the dialog.
    flushSync(() => {
      close();
      if (settings.classList.contains("is-searching")) {
        settings.querySelector<HTMLButtonElement>('[data-settings-page="environments"]')?.click();
      }
    });
    const list = settings.querySelector<HTMLElement>('[data-section="devices"]');
    list?.focus({ preventScroll: true });
    list?.scrollIntoView?.({ block: "start" });
  }, [close]);

  // the keyboard goes back to the button without scrolling to it: the picked row stays where the list was left
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  return { map, open, opener, openMap, close, showList };
}

export function OrbitLegend() {
  const t = useT();
  return (
    <div className="relay-orbit-legend">
      <span className="relay-orbit-legend-item">
        <span className="relay-orbit-legend-line" aria-hidden="true" />
        {t("Direct")}
      </span>
      <span className="relay-orbit-legend-item">
        <span className="relay-orbit-legend-line is-relay" aria-hidden="true" />
        {t("Relay")}
      </span>
      <span className="relay-orbit-legend-item">
        <StatusDot state="ready" size="inline" />
        {t("Connected")}
      </span>
      <span className="relay-orbit-legend-item">
        <StatusDot state="offline" size="inline" />
        {t("Offline")}
      </span>
    </div>
  );
}

/** In the drawing's place when its chunk did not come: it is not asked for again (lazyChunk), so the way out is offered. */
function StageFailed() {
  const t = useT();
  return (
    <div className="relay-orbit-stage is-failed" role="alert">
      <p className="settings-hint">{t("Ovis could not load. Check your connection, then try again.")}</p>
      <button type="button" className="btn" onClick={() => window.location.reload()}>{t("Reload app")}</button>
    </div>
  );
}

/**
 * The map in its place: a head, the box the drawing fills and a legend, all drawn here so the place is whole before
 * the drawing is. Mounted only while there is something to show or to wait for, so an open map never outlives an
 * emptied roster.
 */
function OrbitCard({ machines, devices, relayStatus, watching, guest, selectedTarget, onSelectTarget, list }: RelayOrbitMapProps & { readonly list: readonly PairedDevice[] | null }) {
  const t = useT();
  const rowOf = useMachineRow();
  const links = useOrbitLinks(machines);
  const [showAgents, setShowAgents] = useState(false);
  const { map, open, opener, openMap, close, showList } = useMapDialog();
  const drawn = { machines, devices, relayStatus, watching, guest, selectedTarget, onSelectTarget, showAgents, onShowList: showList };
  return (
    <SettingsGroup title={t("Connection map")} section="connection-map">
      <div className="relay-orbit-card" data-agents={showAgents ? "" : undefined} data-testid="relay-orbit-map">
        <div className="relay-orbit-head">
          {/* one line whatever it says: the head is as tall before the devices are read as after */}
          <span className="relay-orbit-summary">{list === null ? t("Loading…") : t("{connected} of {total} connected", orbitCounts(machines, list, rowOf, links))}</span>
          <div className="relay-orbit-actions">
            <label className="relay-orbit-toggle">
              {t("Agents & motion")}
              <Toggle checked={showAgents} label={t("Agents & motion")} onChange={setShowAgents} />
            </label>
            <button ref={opener} type="button" className="icon-button" aria-label={t("Open map")} title={t("Open map")} aria-haspopup="dialog" aria-expanded={open} disabled={map === "failed"} data-testid="relay-orbit-open" onClick={openMap}>
              <Maximize2 aria-hidden="true" />
            </button>
          </div>
        </div>
        <RenderBoundary resetKey={null} fallback={() => <StageFailed />}>
          <Suspense fallback={<div className="relay-orbit-stage" aria-busy="true" />}>
            <RelayOrbitStage {...drawn} covered={open} />
          </Suspense>
        </RenderBoundary>
        <div className="relay-orbit-footer"><OrbitLegend /></div>
      </div>
      {open && <RelayOrbitDialog {...drawn} onToggleAgents={setShowAgents} onClose={close} />}
    </SettingsGroup>
  );
}

/** What a search of the settings finds: one row by the map's name and its words, whose button opens the map over the app. */
function OrbitRow({ selectedTarget, onSelectTarget, nothingPaired: _nothingPaired, ...roster }: RelayOrbitMapProps) {
  const t = useT();
  const [showAgents, setShowAgents] = useState(false);
  const { map, open, opener, openMap, close, showList } = useMapDialog();

  // with no map on the page to clear it in, the pick is marked while the map is open and a moment after, then the mark goes
  useEffect(() => {
    if (open || selectedTarget === null) return;
    const timer = setTimeout(() => onSelectTarget(null), PICK_SHOWN_MS);
    return () => clearTimeout(timer);
  }, [open, selectedTarget, onSelectTarget]);

  return (
    <SettingsGroup section="connection-map">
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
        <RelayOrbitDialog {...roster} selectedTarget={selectedTarget} onSelectTarget={onSelectTarget} showAgents={showAgents} onToggleAgents={setShowAgents} onClose={close} onShowList={showList} />
      )}
    </SettingsGroup>
  );
}
