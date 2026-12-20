import { pcWordText } from "../components/relayPcState.tsx";
/**
 * Radial orbit layout and spring physics for the PCs & devices connection map.
 * Orbit geometry and rubber-band/spring motion adapted from GOAT's FleetGraph
 * (https://github.com/goat-si/goat, MIT license), tailored to Ovis's hub-and-spoke
 * model (this PC at the center, with paired devices and remote PCs around it).
 */
import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import type { RelayStatus } from "../../../../packages/protocol/protocol.ts";
import { routeWords } from "../components/ConnectionLine.tsx";
import { machineStatusDot } from "../components/machineStatusDot.ts";
import type { RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { registeredDeviceLastUse, registeredDeviceName } from "./account/deviceWords.ts";
import { chosenRegistration, hostRoutes, orbitCounts, orbitDeviceConnected, orbitInventory, viewerRoute, type HostRoute, type OrbitLink } from "./orbitInventory.ts";
import { thisDeviceKind } from "./phone.ts";
import { otherPcServer } from "./relay/otherPcs.ts";
import type { StatusDotState } from "../components/StatusDot.tsx";
import { currentLocale, type Translate } from "./i18n.ts";
import { lastSeen } from "./lastSeen.ts";
import { nameTails, tailedName } from "./pcNames.ts";
import { pcWay, pcWayWord } from "./pcWay.ts";
import { pcRowLatency, rowOnline, type PcRow } from "./relay/pcRow.ts";
import type { PcLinksRead } from "./relay/pcLinksCache.ts";
import { deviceKindOf, wordSatellite, type OrbitSatellite, type OrbitTie } from "./orbitSatellites.ts";

export const MAX_ORBIT_NODES = 40;
export const COMPACT_NODE_LIMIT = 6;
export const PULL_REACH = 88;

const SINGLE_RING_LIMIT = 12;
/**
 * The map in its place on the page is as tall whatever it holds, so it draws one ring of no more than this: with more,
 * the two lines of words under a node at the ring's side lie over the node below it. The map over the app draws them all.
 */
export const INLINE_ORBIT_NODES = 8;
const COMPACT_WIDTH = 460;
/** The drawing is as wide as its box up to this, so its text is never drawn smaller than its token. */
const MAX_WIDTH = 960;
const MIN_WIDTH = 300;
const MIN_HEIGHT = 296;
const STIFFNESS = 180;
const DAMPING = 11;
/** Matches DevicesPanel's recent-activity cutoff so a cookie browser isn't marked offline. */
const SEEN_LATELY_MS = 2 * 60_000;

export interface OrbitPoint {
  readonly x: number;
  readonly y: number;
}

export const ZERO_VECTOR: OrbitPoint = { x: 0, y: 0 };

export interface OrbitSpring {
  readonly offset: OrbitPoint;
  readonly velocity: OrbitPoint;
}

/** Eases a raw pointer pull so a node approaches `reach` without ever exceeding it. */
export function rubberBand(pull: OrbitPoint, reach = PULL_REACH): OrbitPoint {
  const distance = Math.hypot(pull.x, pull.y);
  if (distance === 0) return ZERO_VECTOR;
  const eased = reach * (1 - Math.exp(-distance / reach));
  return { x: (pull.x / distance) * eased, y: (pull.y / distance) * eased };
}

/** Advances a damped spring toward rest; returns null once settled. */
export function stepSpring(spring: OrbitSpring, seconds: number): OrbitSpring | null {
  const dt = Math.min(Math.max(seconds, 0), 1 / 30);
  const vx = spring.velocity.x + (-STIFFNESS * spring.offset.x - DAMPING * spring.velocity.x) * dt;
  const vy = spring.velocity.y + (-STIFFNESS * spring.offset.y - DAMPING * spring.velocity.y) * dt;
  const x = spring.offset.x + vx * dt;
  const y = spring.offset.y + vy * dt;
  if (Math.hypot(x, y) < 0.3 && Math.hypot(vx, vy) < 4) return null;
  return { offset: { x, y }, velocity: { x: vx, y: vy } };
}

export type OrbitNodeKind = "pc" | "phone" | "tablet" | "browser";
export type OrbitRouteKind = "relay" | "lan" | "tailscale" | "ssh" | "address" | "direct" | "hc" | "offline" | "unknown";

/** True only when the connection is confirmed over a direct non-relay transport. */
export function isDirectOrbitRoute(route: OrbitRouteKind): boolean {
  return route === "lan" || route === "tailscale" || route === "ssh" || route === "address" || route === "direct";
}

/** True when a PC is reached over an independent SSH tunnel rather than Ovis's relay/direct mesh. */
export function isSshOrbitRoute(route: OrbitRouteKind): boolean {
  return route === "ssh";
}

export type OrbitNode = {
  readonly id: string;
  readonly kind: OrbitNodeKind;
  /** its name, with the tail that tells it from a PC of the same name (`tail`) */
  readonly label: string;
  readonly tail?: string;
  readonly route: OrbitRouteKind;
  /** Only connections made by the host. A viewer-owned session has its own edge. */
  readonly hostRoutes?: readonly HostRoute[];
  readonly viewerSession?: true;
  readonly rttMs: number | null;
  /** Null when live presence cannot be verified (cookie browser, Watch/Portal caller, or recently seen without an active session). */
  readonly status: StatusDotState | null;
  /** The state word from the list, separate from any route shown beside the dot. */
  readonly state: string;
  readonly subtitle: string;
  readonly routeLabel: string;
  /** True only when live connectivity is confirmed (active device connection or connected remote PC). */
  readonly connected: boolean;
  /** True only when confirmed offline/disconnected/errored (never true for unverified watch/portal/cookie devices). */
  readonly offline: boolean;
  /** the device this map is looked at on: it always has a place on the map */
  readonly viewer?: true;
} & ({ readonly targetKind: "machine" | "device" | "link" | "account"; readonly targetId: string }
  | { readonly targetKind: null; readonly targetId: null });

export interface OrbitCenter {
  readonly label: string;
  readonly tail?: string;
  readonly relayPhase: RelayStatus["phase"] | null;
  readonly relayLabel: string | null;
  readonly deviceCount?: number;
  /** of `deviceCount`, those whose dot is green */
  readonly devicesOnCount?: number;
  readonly connectedCount: number;
  readonly totalCount: number;
}

export interface OrbitModel {
  readonly center: OrbitCenter;
  readonly nodes: readonly OrbitNode[];
  /** on an account's map: what each PC drawn says of its own (orbitSatellites), and its live links to other drawn PCs */
  readonly satellites: readonly OrbitSatellite[];
  readonly ties: readonly OrbitTie[];
}

export interface PlacedOrbitNode extends OrbitPoint {
  readonly node: OrbitNode;
  readonly edge: string;
}

export interface OrbitLayout {
  readonly width: number;
  readonly height: number;
  readonly center: OrbitPoint;
  readonly inner: { readonly rx: number; readonly ry: number };
  /** Shared 1-hop gateway point for connected relay nodes; null when no placed node uses the relay. */
  readonly relayHub: OrbitPoint | null;
  readonly compact: boolean;
  readonly labelChars: number;
  readonly nodes: readonly PlacedOrbitNode[];
  /** Nodes the drawing has no room for: they are in the list only. */
  readonly foldedCount: number;
}

const round = (value: number): number => Math.round(value * 10) / 10;

export function orbitEdge(center: OrbitPoint, point: OrbitPoint): string {
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const length = Math.hypot(dx, dy) || 1;
  const bend = 0.16 * length;
  const cx = round((center.x + point.x) / 2 - (dy / length) * bend);
  const cy = round((center.y + point.y) / 2 + (dx / length) * bend);
  return `M${round(center.x)} ${round(center.y)} Q${cx} ${cy} ${round(point.x)} ${round(point.y)}`;
}

/** Straight path between two orbit points (used for SSH tunnels and the center-to-relay-hub trunk). */
export function orbitLine(from: OrbitPoint, to: OrbitPoint): string {
  return `M${round(from.x)} ${round(from.y)} L${round(to.x)} ${round(to.y)}`;
}

/** Gentle quadratic arc from the relay gateway hub to a connected relay node. */
export function orbitRelayLeg(hub: OrbitPoint, target: OrbitPoint): string {
  const dx = target.x - hub.x;
  const dy = target.y - hub.y;
  const length = Math.hypot(dx, dy) || 1;
  const bend = Math.min(18, 0.14 * length);
  const cx = round((hub.x + target.x) / 2 - (dy / length) * bend);
  const cy = round((hub.y + target.y) / 2 + (dx / length) * bend);
  return `M${round(hub.x)} ${round(hub.y)} Q${cx} ${cy} ${round(target.x)} ${round(target.y)}`;
}

/**
 * What a mark of the map covers, its icon and the words under it: `halfW` either side of `x`, `top` above `y` and
 * `bottom` below it.
 */
export interface OrbitBox { readonly x: number; readonly y: number; readonly halfW: number; readonly top: number; readonly bottom: number }

/** The center PC's icon and its two lines of words below it. */
export const orbitCenterBox = (center: OrbitPoint, compact: boolean): OrbitBox => ({ ...center, halfW: compact ? 36 : 46, top: 22, bottom: 58 });
/** A placed node's icon and its two lines of words. */
export const orbitNodeBox = (node: OrbitPoint, compact: boolean): OrbitBox => ({ x: node.x, y: node.y, halfW: compact ? 42 : 52, top: 18, bottom: 45 });
/** The relay hub's mark. */
export const orbitHubBox = (hub: OrbitPoint, compact: boolean): OrbitBox => ({ ...hub, halfW: compact ? 13 : 46, top: 13, bottom: 13 });

/** Signed clearance between two marks: how far apart they are, negative by how deep they overlap. */
export function orbitBoxGap(a: OrbitBox, b: OrbitBox): number {
  const dx = Math.abs(a.x - b.x) - (a.halfW + b.halfW);
  const dy = a.y < b.y + (b.bottom - b.top) / 2 ? (b.y - b.top) - (a.y + a.bottom) : (a.y - a.top) - (b.y + b.bottom);
  const outX = Math.max(0, dx);
  const outY = Math.max(0, dy);
  return outX > 0 || outY > 0 ? Math.hypot(outX, outY) : Math.max(dx, dy);
}

/**
 * Places the shared 1-hop relay gateway between this PC and its connected relay nodes, choosing the clearest
 * spot that avoids overlapping the center PC, its two-line label below, and any placed node's icon or label.
 */
export function orbitRelayHub(
  center: OrbitPoint,
  relayPoints: readonly OrbitPoint[],
  inner: { readonly rx: number; readonly ry: number },
  compact: boolean,
  obstacles: readonly OrbitPoint[] = [],
): OrbitPoint | null {
  if (relayPoints.length === 0) return null;
  let ux = 0;
  let uy = 0;
  for (const point of relayPoints) {
    const dx = point.x - center.x;
    const dy = point.y - center.y;
    const len = Math.hypot(dx, dy) || 1;
    ux += dx / len;
    uy += dy / len;
  }
  const mag = Math.hypot(ux, uy);
  // Opposite relay nodes cancel out to the center: prefer above center, clear of its label below.
  const preferred = mag > 0.25 ? Math.atan2(uy, ux) : -Math.PI / 2;
  const scale = compact ? 0.52 : 0.5;
  const minClear = compact ? 40 : 52;
  const rx = Math.max(minClear, inner.rx * scale);
  const ry = Math.max(minClear, inner.ry * scale);

  // Sample angles around the preferred direction so we stay close to the relay nodes while clearing labels.
  const deltas = [0, 0.35, -0.35, 0.7, -0.7, 1.05, -1.05, 1.4, -1.4, Math.PI / 2, -Math.PI / 2, 2.0, -2.0, 2.5, -2.5, Math.PI];
  let best = { x: round(center.x + rx * Math.cos(preferred)), y: round(center.y + ry * Math.sin(preferred)) };
  let bestScore = -Infinity;

  for (const delta of deltas) {
    const angle = preferred + delta;
    const hx = center.x + rx * Math.cos(angle);
    const hy = center.y + ry * Math.sin(angle);
    // Clearance from center PC icon + its 2-line label below (y = -22 .. +58), and from every placed node's.
    const hub = orbitHubBox({ x: hx, y: hy }, compact);
    let minGap = orbitBoxGap(hub, orbitCenterBox(center, compact));
    for (const node of obstacles) minGap = Math.min(minGap, orbitBoxGap(hub, orbitNodeBox(node, compact)));
    // Strongly prefer non-overlapping spots; among clear spots, stay close to the preferred relay side.
    const score = (minGap >= 0 ? 1000 + Math.min(minGap, 32) : minGap * 20) - Math.abs(delta) * 18;
    if (score > bestScore) {
      bestScore = score;
      best = { x: round(hx), y: round(hy) };
    }
  }
  return best;
}

function seenWhen(device: PairedDevice, now: number): string {
  // Matches DevicesPanel: an account-admitted device is shown by its UTC day, never time of day.
  if (device.through_account && device.last_seen_at !== null) {
    return new Date(device.last_seen_at).toLocaleDateString(currentLocale(), { timeZone: "UTC" });
  }
  return lastSeen(device.last_seen_at, now);
}

/**
 * Which nodes a map with too little room keeps (layoutOrbit): the device it is looked at on, then every node that is on
 * (a green dot), then the rest, a PC before a device; an off or failed node folds first. The head counts every node, and
 * the map says how many it shows.
 */
function nodePriority(node: OrbitNode): number {
  const place = node.viewer ? -1 : node.viewerSession ? 0 : node.status === "ready" ? 1 : node.offline || node.status === "offline" || node.status === "failed" ? 3 : 2;
  return place * 2 + (node.kind === "pc" ? 0 : 1);
}

export function drawnRoutes(node: OrbitNode): readonly OrbitRouteKind[] {
  return node.hostRoutes ?? (node.connected ? [node.route] : []);
}

export function buildOrbitModel({
  machines,
  devices,
  relayStatus,
  watching,
  guest,
  t,
  rowOf,
  links,
  accountDevices,
  pcLinks,
  latencies,
  viaTailscale = false,
  now = Date.now(),
}: {
  readonly machines: readonly Machine[];
  readonly devices: readonly PairedDevice[];
  readonly relayStatus: RelayStatus | null;
  readonly watching: boolean;
  readonly guest: boolean;
  readonly t: Translate;
  /** a PC's row as the list under the map has it (PagePcs.useMachineRow): the map says what the list says */
  readonly rowOf: (machine: Machine) => PcRow;
  /** the other PCs the sidebar lists as link rows (PagePcs.useLinkPcs), each with its row */
  readonly links: readonly OrbitLink[];
  readonly accountDevices?: readonly RegisteredDevice[] | undefined;
  /** each On PC's own links and browsers and the account devices it has connected, as the map read them (usePcLinks) */
  readonly pcLinks?: PcLinksRead | undefined;
  readonly latencies?: ReadonlyMap<string, number> | undefined;
  readonly viaTailscale?: boolean;
  readonly now?: number;
}): OrbitModel {
  const inventory = orbitInventory(machines, devices, links, { accountDevices, read: pcLinks, viaTailscale, now });
  const { local, remotes, signedIn } = inventory;
  // two PCs of one name told apart by the start of their relay IDs, over the PCs the map draws (the roster and its
  // link and account rows), as the sidebar and My PCs tell them
  const tails = nameTails([
    ...[...(local ? [local] : []), ...remotes].map((machine) => ({ key: `machine:${machine.id}`, name: machine.name, serverId: machine.relay?.server_id ?? machine.server_id })),
    ...inventory.pcs.map((link) => ({ key: `${link.kind ?? "link"}:${link.server_id}`, name: link.name ?? "", serverId: link.server_id })),
  ]);
  const tailOf = (key: string): { readonly tail?: string } => {
    const tail = tails.get(key);
    return tail === undefined ? {} : { tail };
  };
  const nodes: OrbitNode[] = [];
  if (inventory.addViewer) {
    const state = t("In use now|pc state");
    nodes.push({ id: "viewer", label: t("This device"), kind: thisDeviceKind() === "phone" ? "phone" : "browser",
      viewer: true, status: "ready", state, subtitle: state, routeLabel: state, rttMs: null, route: "unknown",
      hostRoutes: [], connected: true, offline: false, targetKind: null, targetId: null });
  }

  for (const { row, paired, on } of inventory.registered) {
    const conn = paired?.connection;
    const state = registeredDeviceLastUse(row, t);
    const label = registeredDeviceName(row, t);
    nodes.push({ id: `account-device:${row.key}`, label, kind: deviceKindOf(label), route: "unknown", hostRoutes: conn ? [conn.route] : [],
      state, subtitle: state, routeLabel: conn ? routeWords(conn.route, conn.relay, t) : state, rttMs: conn?.rtt_ms ?? null,
      status: on ? "ready" : null, connected: on, offline: false, ...(row.current ? { viewer: true } : {}),
      ...(paired ? { targetKind: "device", targetId: paired.id } as const : { targetKind: null, targetId: null }) });
  }

  for (const device of inventory.paired) {
    const conn = device.connection;
    const confirmed = conn !== undefined;
    const connected = orbitDeviceConnected(device);
    const seenLately = !device.through_account && device.last_seen_at !== null && now - Date.parse(device.last_seen_at) < SEEN_LATELY_MS;
    const offline = !connected && device.via_relay === true && !watching && !guest && !seenLately;
    const route: OrbitRouteKind = confirmed ? conn.route : offline ? "offline" : "unknown";
    const when = connected ? "" : seenWhen(device, now);
    const state = connected ? t("Connected") : offline ? t("Offline") : t("Last seen {when}", { when });
    // the words of this device's row in the list, so a relay is named there and here alike
    const routeText = confirmed
      ? routeWords(conn.route, conn.relay, t)
      : offline ? t("Offline · last seen {when}", { when }) : state;
    const subtitle = confirmed
      ? (conn.rtt_ms !== null ? `${routeText} · ${t("{n} ms", { n: conn.rtt_ms })}` : routeText)
      : state;
    nodes.push({
      id: `device:${device.id}`,
      kind: deviceKindOf(device.label),
      label: device.label,
      route,
      ...(signedIn ? { hostRoutes: conn ? [conn.route] : [] } : {}),
      rttMs: conn?.rtt_ms ?? null,
      status: connected ? "ready" : offline ? "offline" : null,
      state,
      subtitle,
      routeLabel: routeText,
      connected,
      offline,
      ...(device.current ? { viewer: true } : {}),
      targetKind: "device",
      targetId: device.id,
    });
  }

  for (const machine of remotes) {
    const way = pcWay(machine);
    // the dot and the words of this PC's row in the list, so the two never disagree
    const row = rowOf(machine);
    const connected = rowOnline(row);
    const status = machineStatusDot(machine, row);
    const offline = !connected && status !== "checking" && status !== "needs-you";
    const route: OrbitRouteKind = !connected
      ? (offline ? "offline" : "unknown")
      : way !== null
        ? way
        : machine.kind === "relay" && machine.route === "direct"
          ? "direct"
          : machine.kind === "hc"
            ? "hc"
            : "unknown";
    // an open PC by the way it is reached, which its row in the list names beside it
    const state = pcWordText(row.word, t);
    const words = row.word === "on" && way !== null ? pcWayWord(way, t) : state;
    // this PC's other registrations of the same machine (an SSH PC of it: orbitInventory) are more lines to this one node
    const serverId = machine.relay?.server_id ?? machine.server_id;
    const routes = [...new Set([machine, ...(serverId === undefined ? [] : inventory.registrations.get(serverId) ?? [])].flatMap(hostRoutes))];
    nodes.push({
      id: `machine:${machine.id}`,
      kind: "pc",
      label: tailedName(machine.name, tails.get(`machine:${machine.id}`)),
      ...tailOf(`machine:${machine.id}`),
      route,
      rttMs: pcRowLatency(row),
      ...(signedIn || otherPcServer(machine.id) !== null ? { hostRoutes: routes } : {}),
      status,
      state,
      subtitle: words,
      routeLabel: words,
      connected,
      offline,
      targetKind: "machine",
      targetId: machine.id,
    });
  }

  for (const { kind = "link", server_id, name, row } of inventory.pcs) {
    // Both lists say the checked word. A ready account PC has not opened a route yet.
    const connected = rowOnline(row);
    const offline = row.word === "off";
    const state = pcWordText(row.word, t);
    const registrations = inventory.registrations.get(server_id) ?? [];
    const machine = chosenRegistration(registrations);
    const routes = [...new Set(registrations.flatMap(hostRoutes))];
    nodes.push({
      id: `${kind}:${server_id}`,
      kind: "pc",
      label: name === null ? t("Unnamed PC") : tailedName(name, tails.get(`${kind}:${server_id}`)),
      ...(name === null ? {} : tailOf(`${kind}:${server_id}`)),
      ...(signedIn ? { hostRoutes: routes } : {}),
      route: signedIn ? "unknown" : connected ? row.answer?.route ?? (kind === "account" ? "unknown" : "relay") : offline ? "offline" : "unknown",
      rttMs: pcRowLatency(row),
      status: row.dot ?? null,
      state,
      subtitle: state,
      routeLabel: state,
      connected,
      offline,
      targetKind: machine ? "machine" : kind,
      targetId: machine?.id ?? server_id,
    });
  }

  // A viewer may also reach a PC for which the host has an SSH registration.
  // Keep that host edge, but describe the connection carrying this device's work.
  for (const [index, node] of nodes.entries()) {
    if (node.viewer && viaTailscale && !drawnRoutes(node).some(route => route !== "unknown")) {
      nodes[index] = { ...node, hostRoutes: ["tailscale"], route: "tailscale", routeLabel: routeWords("tailscale", undefined, t) };
      continue;
    }
    const machine = inventory.viewerMachines.get(node.id);
    if (!machine) continue;
    const route = viewerRoute(machine)!;
    const routeLabel = route === "direct" ? t("Direct connection") : routeWords(route, machine.relay?.relay, t);
    // Until the live session's first pong, an existing reachability check is useful
    // only on the same path. A relay check cannot time a new direct carrier.
    const row = rowOf(machine);
    const sameRoute = row.answer?.route === route
      && (route !== "relay" || !row.answer.relay || row.answer.relay === machine.relay?.relay);
    const rttMs = latencies?.get(machine.id) ?? (sameRoute ? pcRowLatency(row) : null);
    const short = route === "relay" ? t("Relay") : route === "tailscale" ? "Tailscale" : route === "lan" ? t("Same Wi-Fi") : t("Direct");
    const subtitle = rttMs === null ? short : `${short} · ${t("{n} ms", { n: rttMs })}`;
    nodes[index] = { ...node, viewerSession: true, route, routeLabel, rttMs, subtitle };
  }
  // the count the map's head says before any of this is worked out, so the two are one count
  const counts = orbitCounts(inventory, rowOf);
  if (signedIn) nodes.sort((a, b) => Number(b.kind === "pc") - Number(a.kind === "pc") || a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
  return {
    center: {
      label: local ? tailedName(local.name, tails.get(`machine:${local.id}`)) : t("This PC"),
      ...(local ? tailOf(`machine:${local.id}`) : {}),
      relayPhase: relayStatus?.phase ?? null,
      relayLabel: relayStatus && relayStatus.phase !== "off" ? routeWords("relay", relayStatus.relay, t) : null,
      ...(counts.devices === undefined ? {} : { deviceCount: counts.devices, devicesOnCount: counts.devicesOn ?? 0 }),
      connectedCount: counts.connected,
      totalCount: counts.total,
    },
    nodes,
    satellites: inventory.satellites.map(fact => wordSatellite(fact, t, now)),
    ties: inventory.ties,
  };
}

/** The drawing's own size for the box it fills: one unit a CSS pixel until the box is wider than the drawing may be. */
export function orbitSize(boxWidth: number, boxHeight: number): { width: number; height: number; compact: boolean } {
  const width = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(boxWidth)));
  return { width, height: Math.max(MIN_HEIGHT, Math.round(boxHeight)), compact: width < COMPACT_WIDTH };
}

function nodeAngles(count: number, compact: boolean): number[] {
  if (count === 0) return [];
  if (count === 1) return [0];
  if (count === 2) return compact ? [-Math.PI / 2, Math.PI / 2] : [Math.PI, 0];
  return Array.from({ length: count }, (_, index) => -Math.PI / 2 + ((index + (compact ? 0.25 : 0.5)) * 2 * Math.PI) / count);
}

export function layoutOrbit(
  nodes: readonly OrbitNode[],
  width: number,
  height: number,
  options: { readonly compact: boolean; readonly limit?: number },
): OrbitLayout {
  const { compact } = options;
  const limit = Math.min(options.limit ?? MAX_ORBIT_NODES, compact ? COMPACT_NODE_LIMIT : MAX_ORBIT_NODES);
  // Stable sort: equal priorities keep the list's input order, including same-name PCs at the cutoff.
  const shown = nodes.length > limit ? [...nodes].sort((a, b) => nodePriority(a) - nodePriority(b)).slice(0, limit) : nodes;

  const center: OrbitPoint = { x: round(width / 2), y: round(height / 2) };
  const staggered = !compact && shown.length > SINGLE_RING_LIMIT;
  const inner = {
    rx: compact ? round(width * 0.3) : round(width * (staggered ? 0.27 : 0.31)),
    ry: compact ? round(height * 0.28) : round(height * (staggered ? 0.27 : 0.3)),
  };

  const angles = nodeAngles(shown.length, compact);

  const placed = shown.map((node, index): PlacedOrbitNode => {
    const angle = angles[index] ?? 0;
    const band = staggered && index % 2 === 1 ? 1.24 : 1;
    const x = round(center.x + inner.rx * band * Math.cos(angle));
    const y = round(center.y + inner.ry * band * Math.sin(angle));

    return { node, x, y, edge: orbitEdge(center, { x, y }) };
  });

  const relayPoints = placed
    .filter(({ node }) => drawnRoutes(node).includes("relay"))
    .map(({ x, y }) => ({ x, y }));
  const relayHub = orbitRelayHub(center, relayPoints, inner, compact, placed);

  return { width, height, center, inner, relayHub, compact, labelChars: compact ? 13 : staggered ? 14 : 18, nodes: placed, foldedCount: nodes.length - shown.length };
}

export function truncateOrbitLabel(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A label as drawn in `max` characters: a long name is shortened before its tail, which always stays whole. */
export function truncateTailedLabel(label: string, tail: string | undefined, max: number): string {
  if (tail === undefined) return truncateOrbitLabel(label, max);
  const name = label.slice(0, label.length - ` · ${tail}`.length);
  return tailedName(truncateOrbitLabel(name, Math.max(2, max - tail.length - 3)), tail);
}
