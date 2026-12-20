/**
 * What each PC of the account says of its own (its SSH and address PCs, its code-paired browsers), as small nodes that
 * hang off that PC's node on the connection map: the same nodes, words and dots whichever PC is in the middle, read
 * from the same facts (the PC's pc-links answer; the middle PC's own roster, projected as its server would). One machine
 * is one node, by its server ID only: a link to a PC the map already draws is a line between the two, and one machine
 * several PCs reach is one satellite with a line from each that has it connected.
 */
import type { DeviceRoute } from "../../../../packages/protocol/access.ts";
import { pcWordText } from "../components/relayPcState.tsx";
import type { StatusDotState } from "../components/StatusDot.tsx";
import type { Translate } from "./i18n.ts";
import { lastSeen } from "./lastSeen.ts";
import { labelDevice } from "./phone.ts";
import type { pcLinksShown } from "./relay/pcLinksCache.ts";
import { pcRow, type PcRowWord } from "./relay/pcRow.ts";
import { linkSession } from "./relay/pcSession.ts";

/** At most this many of one PC's satellites are drawn until its +N is opened. */
export const SATELLITES_SHOWN = 3;

export type OrbitSatelliteKind = "pc" | "phone" | "tablet" | "browser";
export type OrbitSatelliteLine = "ssh" | "direct" | "relay";

type Shown = ReturnType<typeof pcLinksShown>;

/** A satellite as every map has it, before it is worded: what the map counts (its dot) and draws. */
export type SatelliteFact = {
  /** the same on every map: its server ID's when known, else its PC's and its id on that PC */
  readonly id: string;
  /** the node it hangs off: of the PCs that have it, the one first by server ID, the same on every map */
  readonly owner: string;
  readonly kind: OrbitSatelliteKind;
  readonly label: string;
  /** a link's row word, or a browser's connection and when it was last seen */
  readonly says: { readonly word: PcRowWord } | { readonly connected: boolean; readonly lastSeenAt: string | null };
  readonly status: StatusDotState | null;
  /** one line from each PC drawn that has it connected now */
  readonly lines: readonly { readonly from: string; readonly line: OrbitSatelliteLine }[];
  readonly dimmed: boolean;
  /** when its PCs' answers are not live: when the one it is worded from was last checked */
  readonly lastChecked: string | null;
  /** drawn only once its PC's +N is opened: a browser not seen for 30 days */
  readonly folded: boolean;
} & ({ readonly targetKind: "machine" | "device"; readonly targetId: string } | { readonly targetKind: null; readonly targetId: null });

/** A satellite worded; Omit taken over each target form apart, so which form it is stays known. */
export type OrbitSatellite = SatelliteFact extends infer F ? F extends SatelliteFact
  ? Omit<F, "says"> & { readonly state: string; readonly subtitle: string; readonly routeLabel: string; readonly rttMs: null } : never : never;

/** A live connection between nodes, including sessions the viewing device opens itself. */
export interface OrbitTie {
  readonly id: string;
  readonly viewer?: true;
  readonly from: string;
  readonly to: string;
  readonly route: OrbitSatelliteLine;
}

export interface SatelliteSources {
  /** each PC's answer by its server ID, this map's own PC's among them */
  readonly answers: ReadonlyMap<string, Shown>;
  /** the node of every PC the map draws, by its server ID: `center` for this map's own */
  readonly nodeOf: ReadonlyMap<string, string>;
  /** how this map's own PC reaches one of its paired devices now */
  readonly hostRoute: (deviceId: string) => DeviceRoute | undefined;
  /**
   * The node of each device of the account the map draws, by pcLinksDeviceKey, and the one this map is looked at on: a
   * browser a PC has paired that is one of them is that node, never a satellite too.
   */
  readonly deviceNodes?: ReadonlyMap<string, string>;
  readonly viewerNode?: string | null;
}

export function deviceKindOf(label: string): OrbitSatelliteKind {
  const kind = labelDevice(label);
  if (kind === "iPhone" || kind === "Android") return "phone";
  if (kind === "iPad") return "tablet";
  return "browser";
}

interface Held {
  readonly ownerServer: string;
  readonly owner: string;
  readonly host: boolean;
  readonly shown: Shown;
  readonly localId: string;
  readonly connected: boolean;
  readonly line: OrbitSatelliteLine | null;
  readonly fact: Pick<SatelliteFact, "kind" | "label" | "says" | "status" | "folded">;
}

export function satelliteFacts({ answers, nodeOf, hostRoute, deviceNodes = new Map(), viewerNode = null }: SatelliteSources) {
  const held = new Map<string, Held[]>();
  const ties = new Map<string, OrbitTie>();
  const hold = (key: string, entry: Held) => held.set(key, [...held.get(key) ?? [], entry]);
  for (const [ownerServer, shown] of [...answers].sort(([a], [b]) => a.localeCompare(b))) {
    const owner = nodeOf.get(ownerServer);
    if (owner === undefined) continue;
    const host = owner === "center";
    for (const link of shown.links) {
      const route = link.kind === "ssh" ? "ssh" : link.kind === "address" ? "direct" : null;
      const other = link.server_id === undefined ? undefined : nodeOf.get(link.server_id);
      if (other !== undefined) {
        // this map's own PC's link to a PC it draws is its own line to that node (orbitInventory's registration)
        if (!host && other !== owner && link.connected && route !== null) {
          const id = `${[ownerServer, link.server_id].sort().join(":")}:${route}`;
          if (!ties.has(id)) ties.set(id, { id, from: owner, to: other, route });
        }
        continue;
      }
      const row = link.state === null ? pcRow({}) : pcRow({ session: linkSession({ ...link, state: link.state }) });
      hold(link.server_id === undefined ? `${ownerServer}:link:${link.id}` : `server:${link.server_id}`, {
        ownerServer, owner, host, shown, localId: link.id, connected: link.connected, line: link.connected ? route : null,
        fact: { kind: "pc", label: link.name, says: { word: row.word }, status: row.dot ?? null, folded: false },
      });
    }
    for (const browser of shown.browsers) {
      const device = browser.current ? viewerNode : browser.account_device_key === undefined ? undefined : deviceNodes.get(browser.account_device_key);
      if (device !== undefined && device !== null) {
        // one device, one node: that PC's live direct way to it is a line to its node; a relay way goes through the relay
        const direct = browser.connected && (browser.route === "lan" || browser.route === "tailscale");
        if (!host && direct) {
          const id = `${ownerServer}:${device}:direct`;
          if (!ties.has(id)) ties.set(id, { id, from: owner, to: device, route: "direct" });
        }
        continue;
      }
      const way = host && browser.connected ? hostRoute(browser.id) : undefined;
      hold(`${ownerServer}:browser:${browser.id}`, {
        ownerServer, owner, host, shown, localId: browser.id, connected: browser.connected, line: way === "lan" || way === "tailscale" ? "direct" : null,
        fact: { kind: deviceKindOf(browser.label), label: browser.label, says: { connected: browser.connected, lastSeenAt: browser.last_seen_at },
          status: browser.connected ? "ready" : null, folded: browser.folded },
      });
    }
  }
  const satellites = [...held].map(([id, entries]): SatelliteFact => {
    const [first] = entries as [Held, ...Held[]];
    // worded by one that has it connected, else one whose answer is live, else the first: whichever PC draws the map
    const told = entries.find(e => e.connected) ?? entries.find(e => !e.shown.dimmed) ?? first;
    const here = entries.find(e => e.host);
    const dimmed = entries.every(e => e.shown.dimmed);
    return { id, owner: first.owner, ...told.fact, dimmed, lastChecked: dimmed ? told.shown.lastChecked : null,
      lines: entries.flatMap(e => e.line === null ? [] : [{ from: e.owner, line: e.line }]),
      ...(here === undefined ? { targetKind: null, targetId: null } : { targetKind: told.fact.kind === "pc" ? "machine" : "device", targetId: here.localId }) };
  });
  return { satellites, ties: [...ties.values()] };
}

/** A satellite's words: its row's, or a browser's as the list of devices says them; dimmed, when it was last checked. */
export function wordSatellite({ says, ...fact }: SatelliteFact, t: Translate, now: number): OrbitSatellite {
  const state = "word" in says ? pcWordText(says.word, t)
    : says.connected ? t("Connected") : t("Last seen {when}", { when: lastSeen(says.lastSeenAt, now) });
  return { ...fact, state, subtitle: fact.lastChecked ?? state, routeLabel: fact.lastChecked ?? state, rttMs: null };
}

const foldPlace = ({ status }: Pick<SatelliteFact, "status">) => status === "ready" ? 0 : status === "offline" || status === "failed" ? 2 : 1;

/**
 * One PC's satellites as drawn: the first few not folded, the rest behind its +N; all of them once that is opened. As the
 * ring's nodes (nodePriority), the ones that are on keep their places first and the off or failed ones fold first; the
 * head counts the ones drawn (orbitCounts).
 */
export function satelliteFold<T extends Pick<SatelliteFact, "folded" | "status">>(list: readonly T[], expanded: boolean): { shown: readonly T[]; more: number } {
  if (expanded) return { shown: list, more: 0 };
  const shown = list.filter(satellite => !satellite.folded).sort((a, b) => foldPlace(a) - foldPlace(b)).slice(0, SATELLITES_SHOWN);
  return { shown, more: list.length - shown.length };
}
