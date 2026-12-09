import { chosenRegistration, orbitCounts, orbitInventory, type OrbitCounts, type OrbitLink } from "../lib/orbitInventory.ts";
import type { RegisteredDevice } from "../lib/account/registeredDevices.ts";
import { Suspense, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Maximize2 } from "lucide-react";

import "./RelayOrbitMap.css";

import type { PairedDevice } from "../../shared/access.ts";
import type { Machine } from "../../shared/machines.ts";
import type { RelayStatus } from "../../shared/protocol.ts";
import { useT, type Translate } from "../lib/i18n.ts";
import { lazyComponent } from "../lib/lazyChunk.ts";
import { usePageLinksRead } from "../lib/relay/pcLinksReach.ts";
import type { PcLinksRead } from "../lib/relay/pcLinksCache.ts";
import { deviceListWords } from "./DevicesPanel.tsx";
import { useLinkPcs, useMachineRow, usePagePcDemand, usePagePcs } from "./PagePcs.tsx";
import { RenderBoundary } from "./RenderBoundary.tsx";
import { SettingsGroup, SettingsQuery, SettingsRow } from "./SettingsControls.tsx";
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
  /** `link`: a PC listed by server ID in Settings and the sidebar, without a roster tree */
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
    if (selected === null) return;
    // an account PC's row is its account row or, when this page opens it itself, its link row; a PC this page opens
    // itself with no roster tree and no account row (off, failed or removed alike) has only its link row
    const attrs = selected.kind === "account" ? ["data-account-pc", "data-pc-link"]
      : selected.kind === "link" ? ["data-pc-link"]
      : [selected.kind === "machine" ? "data-machine" : "data-device"];
    for (const row of document.querySelectorAll<HTMLElement>(attrs.map(attr => `.settings-dialog [${attr}]`).join(","))) {
      if (!attrs.some(attr => row.getAttribute(attr) === selected.id)) continue;
      row.scrollIntoView?.({ block: "nearest" });
      break;
    }
  }, [selected]);
  return [selected, select];
}

/**
 * The devices as the list of PCs & devices last read them, kept for the map outside the page's own state: a read of
 * the list draws nothing but the list and the map again. `get` is null until the list has been read once: until then
 * the map counts nothing and draws this PC alone.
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

const NO_DEVICES: readonly PairedDevice[] = [];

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

export interface RelayOrbitMapProps {
  readonly machines: readonly Machine[];
  readonly devices: DeviceListStore;
  readonly accountDevices?: readonly RegisteredDevice[] | undefined;
  readonly relayStatus: RelayStatus | null;
  readonly watching: boolean;
  readonly guest: boolean;
  /** this browser came in through this PC's open gate, as the list under the map reads it: the map words nothing paired as the list does then */
  readonly openGate?: boolean;
  readonly selectedTarget: OrbitTarget | null;
  readonly onSelectTarget: (target: OrbitTarget | null) => void;
  readonly onShowList?: () => void;
}

const NO_LINKS: PcLinksRead = { byPc: new Map(), connectedDevices: new Set(), deviceDays: new Map() };

/**
 * What every On PC of the account says of its own, as the page's one reader read it (PagePcs, usePageLinksRead): its
 * satellites, and the account devices it has connected now. Only an account's map draws it.
 */
function useOrbitPcLinks(accountDevices: readonly RegisteredDevice[] | undefined): PcLinksRead {
  const read = usePageLinksRead();
  return accountDevices === undefined ? NO_LINKS : read;
}

/**
 * The connection map at the top of PCs & devices, always there: this PC in the middle and, around it, whatever the list
 * under it has, which may be nothing (owner, 2026-12-08: never a missing map). Its place is taken at its full size from
 * the page's first frame, before the devices are read and before the drawing's chunk is in, and kept whatever is read,
 * so the list under it never moves. A search of the settings finds it as one row, whose button opens the map over the
 * app.
 */
export function RelayOrbitMap(props: RelayOrbitMapProps) {
  const searching = useContext(SettingsQuery).length > 0;
  const list = useSyncExternalStore(props.devices.subscribe, props.devices.get);
  usePagePcDemand(!searching);
  const { accountCheck } = usePagePcs();
  const accountDevices = accountCheck === null ? undefined : props.accountDevices ?? [];
  return searching ? <OrbitRow {...props} accountDevices={accountDevices} /> : <OrbitCard {...props} accountDevices={accountDevices} list={list} />;
}

/** The map over the app: asked for by a button, which takes the keyboard back when it closes. */
function useMapDialog(onShowList: RelayOrbitMapProps["onShowList"]) {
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
  const closeAndShowList = useCallback(() => {
    // The dialog's focus return must finish before the page focuses the list.
    flushSync(close);
    onShowList?.();
  }, [close, onShowList]);

  // the keyboard goes back to the button without scrolling to it: the picked row stays where the list was left
  useEffect(() => {
    if (wasOpen.current && !open) opener.current?.focus({ preventScroll: true });
    wasOpen.current = open;
  }, [open]);

  return { map, open, opener, openMap, close, showList: onShowList === undefined ? undefined : closeAndShowList };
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
        <span className="relay-orbit-legend-line is-ssh" aria-hidden="true" />
        SSH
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
 * the drawing is.
 */
function OrbitCard({ machines, devices, accountDevices, relayStatus, watching, guest, openGate = false, selectedTarget, onSelectTarget, onShowList, list }: RelayOrbitMapProps & { readonly list: readonly PairedDevice[] | null }) {
  const t = useT();
  const rowOf = useMachineRow();
  const links = useOrbitLinks(machines);
  const pcLinks = useOrbitPcLinks(accountDevices);
  const { map, open, opener, openMap, close, showList } = useMapDialog(onShowList);
  const drawn = { machines, devices, accountDevices, pcLinks, relayStatus, watching, guest, openGate, selectedTarget, onSelectTarget };
  // the head says the dots the drawing under it draws (orbitDrawnCounts); the whole inventory only until it has drawn
  const [shown, setShown] = useState<OrbitCounts | null>(null);
  return (
    <SettingsGroup title={t("Connection map")} section="connection-map">
      <div className="relay-orbit-card" data-testid="relay-orbit-map">
        <div className="relay-orbit-head">
          {/* one line whatever it says: the head is as tall before the devices are read as after */}
          <span className="relay-orbit-summary">{orbitSummary(t, list, shown ?? orbitCounts(orbitInventory(machines, list ?? NO_DEVICES, links, { accountDevices, read: pcLinks }), rowOf))}</span>
          <div className="relay-orbit-actions">
            <button ref={opener} type="button" className="icon-button" aria-label={t("Open map")} title={t("Open map")} aria-haspopup="dialog" aria-expanded={open} disabled={map === "failed"} data-testid="relay-orbit-open" onClick={openMap}>
              <Maximize2 aria-hidden="true" />
            </button>
          </div>
        </div>
        <RenderBoundary resetKey={null} fallback={() => <StageFailed />}>
          <Suspense fallback={<div className="relay-orbit-stage" aria-busy="true" />}>
            <RelayOrbitStage {...drawn} covered={open} onShowList={onShowList} onDrawn={setShown} />
          </Suspense>
        </RenderBoundary>
        <div className="relay-orbit-footer"><OrbitLegend /></div>
      </div>
      {open && <RelayOrbitDialog {...drawn} onClose={close} onShowList={showList} />}
    </SettingsGroup>
  );
}

/** What a search of the settings finds: one row by the map's name and its words, whose button opens the map over the app. */
function OrbitRow({ selectedTarget, onSelectTarget, onShowList, openGate = false, ...roster }: RelayOrbitMapProps) {
  const t = useT();
  const { map, open, opener, openMap, close, showList } = useMapDialog(onShowList);
  const pcLinks = useOrbitPcLinks(roster.accountDevices);

  usePagePcDemand(open);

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
        <RelayOrbitDialog {...roster} pcLinks={pcLinks} openGate={openGate} selectedTarget={selectedTarget} onSelectTarget={onSelectTarget} onClose={close} onShowList={showList} />
      )}
    </SettingsGroup>
  );
}
