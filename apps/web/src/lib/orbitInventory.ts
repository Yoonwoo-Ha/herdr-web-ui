import type { PairedDevice } from "../../../../packages/protocol/access.ts";
import type { Machine } from "../../../../packages/protocol/machines.ts";
import { pcLinks, pcLinksDeviceKey } from "../../../../packages/protocol/pc-links.ts";
import { machineStatusDot } from "../components/machineStatusDot.ts";
import { accountDeviceDay, type RegisteredDevice } from "../../../../packages/account/registeredDevices.ts";
import { pcWay, type PcWay } from "./pcWay.ts";
import { keepNewestDays, pcLinksShown, type PcLinksRead } from "./relay/pcLinksCache.ts";
import { satelliteFacts, satelliteFold, type SatelliteFact } from "./orbitSatellites.ts";
import { isRemoteRosterPc, machineOnline } from "./relay/pcSession.ts";
import { otherPcServer } from "./relay/otherPcs.ts";
import { rowOnline, type PcRow } from "./relay/pcRow.ts";

export interface OrbitLink {
  readonly kind?: "account";
  readonly server_id: string;
  readonly name: string | null;
  readonly row: PcRow;
}

export type HostRoute = PcWay | "direct";

/** Only a session of this page with a confirmed carrier can supply a viewer edge. */
export function viewerRoute(machine: Machine) {
  if (machine.kind !== "relay" || otherPcServer(machine.id) === null || !machineOnline(machine)) return undefined;
  return machine.route === "direct" ? machine.direct_via ?? "direct" : machine.route;
}

export function hostRoutes(machine: Machine): HostRoute[] {
  if (machine.state !== "connected" || otherPcServer(machine.id) !== null) return [];
  const way = pcWay(machine);
  if (way !== null) return [way === "address" ? "ssh" : way];
  return machine.route === "direct" ? ["direct"] : [];
}

/**
 * Which of an account PC's registrations on this host speaks for it on the map (its node's row and the list row a pick
 * goes to): one on a route that is up, else the first as the roster lists them, as the list does. The same on every draw.
 */
export function chosenRegistration<M extends Machine>(registrations: readonly M[]): M | undefined {
  return registrations.find(m => viewerRoute(m) !== undefined)
    ?? registrations.find(m => hostRoutes(m).length > 0) ?? registrations[0];
}

export const orbitDeviceConnected = (device: PairedDevice) => device.connection !== undefined || device.current;

/** What an account's map adds: its devices, each On PC's answer as the map read it (usePcLinks), and the time it is drawn at. */
export interface OrbitAccount {
  readonly accountDevices?: readonly RegisteredDevice[] | undefined;
  readonly read?: PcLinksRead | undefined;
  readonly viaTailscale?: boolean;
  readonly now?: number;
}

/**
 * Identity is independent of how this host reaches it. Keep registrations for edges and actual list-row targets. On an
 * account's map (`accountDevices`) this PC's own SSH and address PCs and code-paired browsers are its satellites, read
 * from its roster as its server answers pc-links (`own`), as every other PC's are from its answer (`read`).
 */
export function orbitInventory(machines: readonly Machine[], devices: readonly PairedDevice[], links: readonly OrbitLink[], { accountDevices, read, viaTailscale, now = Date.now() }: OrbitAccount = {}) {
  const local = machines.find(m => m.kind === "local");
  const signedIn = accountDevices !== undefined;
  const opened = machines.filter(m => viewerRoute(m) !== undefined && (!local?.server_id || otherPcServer(m.id) !== local.server_id));
  const accounts = new Set(links.filter(l => signedIn && l.kind === "account").map(l => l.server_id));
  const registrations = new Map<string, Machine[]>();
  const remotes = machines.filter(machine => {
    if (!isRemoteRosterPc(machine)) return false;
    const id = machine.relay?.server_id ?? machine.server_id;
    if (signedIn && id !== undefined && id === local?.server_id) return false;
    const satellite = signedIn && (machine.kind === "ssh" || machine.kind === "address");
    if ((!id || !accounts.has(id)) && !satellite) return true;
    // an SSH or address PC of no account is this PC's satellite, unless the map draws that machine as a node already (a
    // relay tree, a link row of it): then, as an account PC's, it is a registration of that node, its route a line to it
    if (id) registrations.set(id, [...(registrations.get(id) ?? []), machine]);
    return false;
  });
  const pcs = links.filter(l => accountDevices === undefined || (l.server_id !== local?.server_id && (!accounts.has(l.server_id) || l.kind === "account")));
  const keys = new Set(accountDevices?.map(d => d.key));
  const viewerKey = accountDevices?.find(d => d.current)?.key;
  const pairs = new Map<string, PairedDevice>();
  // an older PC (0.5.15) lists the account's devices without their key: each such row is one of them, the caller's own
  // by `current`, another by its name where exactly one other device of the account has that name and no row of its own.
  // Two others of one name, or a label the PC keeps that differs from the account's, tie to none: that row is not drawn
  const named = (label: string) => {
    const match = accountDevices?.filter(d => !d.current && d.label === label && !devices.some(row => row.account_device_key === d.key)) ?? [];
    return match.length === 1 ? match[0]!.key : undefined;
  };
  const paired = devices.filter(d => {
    // A member row names its account key (as pcLinks does); a plain code-paired row none, and only the current caller can
    // identify itself on both lists.
    const key = d.account_device_key ?? d.account_key ?? (d.current ? viewerKey : d.through_account ? named(d.label) : undefined);
    // a device of the account no key or name ties to one of its devices is drawn by the account's own list, never twice
    if (key === undefined && d.through_account && accountDevices !== undefined) return false;
    if (key === undefined || !keys.has(key)) return true;
    if (!pairs.has(key) || d.connection) pairs.set(key, d);
    return false;
  });
  // a code-paired row the viewer matched to its own account device is that device's node, never a browser of this PC too
  const showViewer = opened.length > 0 || viaTailscale;
  const viewerPair = showViewer && !viewerKey ? paired.find(d => d.current) : undefined;
  const own = signedIn ? pcLinks(machines, devices.filter(d => d.through_account || (paired.includes(d) && d !== viewerPair))) : null;
  // an account device is on while any PC that is on has it connected now, as that PC answers: never from a kept answer
  const connected = new Set([...read?.connectedDevices ?? [], ...own?.devices.filter(d => d.connected).map(d => d.account_device_key) ?? []]);
  // the newest day any source has for each device: every PC's answer, this PC's own (its rows), and the account's list
  const days = keepNewestDays(new Map(read?.deviceDays), own?.devices ?? []);
  // on: this device, one a PC that is on has connected now, or one this PC's own row of it (keyed or not) has connected now
  const registered = (accountDevices ?? []).map(row => ({ row: { ...row, lastUse: accountDeviceDay(row, devices, days) }, paired: pairs.get(row.key),
    on: row.current || connected.has(pcLinksDeviceKey(row.key)) || pairs.get(row.key)?.connection !== undefined }));
  const viewer = registered.find(({ row }) => row.current);
  const viewerNode = viewer ? `account-device:${viewer.row.key}` : viewerPair ? `device:${viewerPair.id}` : showViewer ? "viewer" : null;
  // the node of each PC drawn, by its server ID, which satellites hang off and links between PCs join
  const nodeOf = new Map<string, string>([[local?.server_id ?? "", "center"]]);
  for (const machine of remotes) {
    const id = machine.relay?.server_id ?? machine.server_id;
    if (id !== undefined && !nodeOf.has(id)) nodeOf.set(id, `machine:${machine.id}`);
  }
  for (const { kind = "link", server_id } of pcs) nodeOf.set(server_id, `${kind}:${server_id}`);
  const answers = new Map(read?.byPc);
  if (own !== null) answers.set(local?.server_id ?? "", pcLinksShown(own, true, now));
  const { satellites, ties: reported } = signedIn
    ? satelliteFacts({ answers, nodeOf, hostRoute: id => devices.find(d => d.id === id)?.connection?.route,
      deviceNodes: new Map(registered.map(({ row }) => [pcLinksDeviceKey(row.key), `account-device:${row.key}`])),
      viewerNode })
    : { satellites: [], ties: [] };
  const viewerMachines = new Map<string, Machine>();
  for (const machine of opened) {
    const target = nodeOf.get(otherPcServer(machine.id)!) ?? `machine:${machine.id}`;
    if (target !== "center") viewerMachines.set(target, machine);
  }
  // A peer's last pc-links read may predate a handoff. The current carrier wins.
  const ties = reported.filter(tie => !(tie.to === viewerNode && viewerMachines.has(tie.from)));
  if (viewerNode) for (const [target, machine] of viewerMachines) {
    ties.push({ id: `viewer:${target}`, viewer: true, from: viewerNode, to: target, route: machine.route === "relay" ? "relay" : "direct" });
  }
  return { local, remotes, pcs, registrations, paired: signedIn ? paired.filter(d => d.through_account || d === viewerPair) : paired,
    registered, signedIn, satellites, ties, viewerMachines, addViewer: viewerNode === "viewer" };
}

export interface OrbitCounts { readonly connected: number; readonly total: number; readonly devices?: number; readonly devicesOn?: number }

/** The satellites a map draws before any +N is opened: each PC's few kept by satelliteFold, which the head counts. */
function drawnSatellites(satellites: readonly SatelliteFact[]): SatelliteFact[] {
  const owners = new Map<string, SatelliteFact[]>();
  for (const satellite of satellites) owners.set(satellite.owner, [...owners.get(satellite.owner) ?? [], satellite]);
  return [...owners.values()].flatMap(list => [...satelliteFold(list, false).shown]);
}

/** The head's numbers, which are the dots the map draws: a PC's or a device's, a satellite drawn among them. */
export function orbitCounts(inventory: ReturnType<typeof orbitInventory>, rowOf: (m: Machine) => PcRow): OrbitCounts {
  const { remotes, pcs, paired, registered, signedIn } = inventory;
  const satellites = drawnSatellites(inventory.satellites);
  const [moonPcs, moonDevices] = [satellites.filter(s => s.kind === "pc"), satellites.filter(s => s.kind !== "pc")];
  const green = (list: readonly { readonly status: string | null }[]) => list.filter(s => s.status === "ready").length;
  const devices = paired.length + registered.length + moonDevices.length + Number(inventory.addViewer);
  const on = remotes.filter(m => signedIn ? machineStatusDot(m, rowOf(m)) === "ready" : rowOnline(rowOf(m))).length + pcs.filter(pc => rowOnline(pc.row)).length + green(moonPcs);
  const total = remotes.length + pcs.length + moonPcs.length + devices;
  const devicesOn = paired.filter(orbitDeviceConnected).length + Number(inventory.addViewer);
  return signedIn || inventory.viewerMachines.size > 0
    ? { connected: on, total, devices, devicesOn: devicesOn + registered.filter(d => d.on).length + green(moonDevices) }
    : { connected: on + devicesOn, total };
}
