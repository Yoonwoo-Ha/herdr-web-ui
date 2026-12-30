/**
 * MachineManager's types, constants and small helpers (machines.ts): the runtime's shape, the refusals and the messages
 * the manager shows.
 */
import type { Machine, PcUpdateOffer, SshPcFailure } from "../../../../packages/protocol/machines.ts";
import type { HerdrPane, SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { alertStatus } from "../../../../packages/protocol/notify-policy.ts";
import type { FinishEpochLedger } from "../../panes/finish-epoch-ledger.ts";
import type { RemoteFailures } from "./remote-failures.ts";
import type { MachineBridge } from "../../herdr-core/machine-bridge.ts";
import { addressOrigin, type AddressPcForward } from "./address-pc.ts";
import { sshDestination, type SshLink } from "./ssh-link.ts";

/** The registration of a PC that was added here: an address PC's in address-pcs.json, an SSH PC's in ssh-pcs.json. */
export type StoredMachine = { id: string; name: string; enabled: boolean; snapshot?: SessionSnapshot | null } & ({ kind: "address"; address: string } | { kind: "ssh"; destination: string; /** Runtime.slot */ slot?: string });
/** The kinds of PC that are added here. Each has a file of its own, as an older release refuses to start on a kind it does not know; the folder of that name has the device tokens. */
export const ADDED_KINDS = ["address", "ssh"] as const;
export type AddedKind = typeof ADDED_KINDS[number];
export const isAdded = (kind: Machine["kind"]): kind is AddedKind => kind === "address" || kind === "ssh";
export interface Runtime {
  machine: Machine;
  forward?: AddressPcForward | undefined;
  /** an SSH PC's connection, from the moment it is tried */
  link?: SshLink | undefined;
  /** the herdr session that the Ovis of this SSH PC serves there: another Ovis of that account does not know this PC's device token */
  slot?: string | undefined;
  /** the boot id of the Ovis an SSH PC was reached at last, by which the same PC under another name is known at once */
  boot?: string | undefined;
  /** a person turned this SSH PC on just now: an Ovis that does not run there is started, which no try of the server's own does */
  asked?: boolean;
  hc?: { id: string; name: string; bridge?: MachineBridge | undefined };
  endpoint?: { url: string; token: string } | undefined;
  observer?: WebSocket | undefined;
  retry?: ReturnType<typeof setTimeout> | undefined;
  /** when `retry` runs, by `now` (Machine.retry_in_ms) */
  retryAt?: number;
  triedAt?: number;
  poll?: ReturnType<typeof setInterval>;
  refreshTimer?: ReturnType<typeof setTimeout> | undefined;
  attempts: number;
  /**
   * when, by `now`, the first of the tries to connect that failed in a row since the session was last up failed
   * (Machine.failing_ms); a session lost is not a failed try
   */
  failingSince?: number | undefined;
  generation: number;
  refreshing: boolean;
  refreshQueued: boolean;
  snapshotRevision: number;
  terminals: Set<() => void>;
  acceptedEpoch?: string | undefined;
  candidate?: SessionSnapshot | undefined;
  candidateRun?: string | undefined;
  verification?: SourceCheck | undefined;
  finishes: FinishEpochLedger;
  failures: RemoteFailures;
  /** the connection (`generation`) web push last had a roster of that no status frame raced */
  alertsRead?: number;
  ownOffer?: PcUpdateOffer | null | undefined;
  /** the release that offer names (its latest_revision): an update asked for installs only that one */
  offerRevision?: string | undefined;
  offerTimer?: ReturnType<typeof setInterval> | undefined;
  offerReading?: number | undefined;
  ownJob?: { id: string; abort: AbortController; finished?: Promise<void>; asked?: boolean } | undefined;
  moveWatch?: { timer?: ReturnType<typeof setTimeout>; reading: boolean; again: boolean } | undefined;
}
export class PcUpdateRefused extends Error {}
export function savedOrigin(value: unknown): value is string {
  try { return addressOrigin(value) === value; } catch { return false; }
}
export function savedDestination(value: unknown): value is string {
  try { return sshDestination(value).text === value; } catch { return false; }
}
/** What a registration says of its PC beside what every PC has, or null for one that is damaged. */
export function savedPlace(kind: AddedKind, item: StoredMachine): Pick<Machine, "address" | "ssh"> | null {
  if (item.kind !== kind) return null;
  if (item.kind === "address") return savedOrigin(item.address) ? { address: item.address } : null;
  return savedDestination(item.destination) ? { ssh: { destination: item.destination } } : null;
}
/** So long an SSH PC is left alone after a failure that only a person ends: each try is a refused sign-in in that PC's log, which some block an address for. */
export const SSH_SETTLED_RETRY_MS = 10 * 60_000;
export const SSH_SETTLED: ReadonlySet<SshPcFailure> = new Set(["host_key", "host_key_changed", "auth", "approval", "unsupported", "unsafe", "no_ovis", "no_ssh", "windows"]);
/**
 * how often a PC's move badge is read again: every minute, and every 5 s while its move waits or runs.
 * Each read has that PC build its whole plan, so not more often.
 */
export const MOVE_OFFER_MS = { idle: 60_000, active: 5000 };
export const HC_MACHINE_MANAGED = "This PC is a machine of herdr-core: add, rename or remove it with `hc machine` or in the Herdr app.";
export const SOURCE_CHECK_INTERVAL_MS = 1000;
export const DEMANDED_RETRY_INTERVAL_MS = 5000;
/** So many times a PC that was lost is tried once a second, as an update of its Ovis takes it away for a few; then ever less often. */
export const QUICK_TRIES = 8;
export interface SourceCheck { token: number; promise: Promise<string | null>; abort: AbortController }
export type SourceProof = { boot_id: string } | { refused: "unknown" | "interval" | "unverified" };

export function olderOrderRead(cached: SessionSnapshot | null | undefined, incoming: SessionSnapshot): boolean {
  return !!cached && typeof cached.order_epoch === "string" && cached.order_epoch === incoming.order_epoch
    && Number.isSafeInteger(cached.read_seq) && Number.isSafeInteger(incoming.read_seq) && incoming.read_seq! < cached.read_seq!;
}

export const OWN_UPDATE_POLL_MS = 2000;
export const OWN_UPDATE_START_MS = 60_000;
export const OWN_CHECK_WAIT_MS = 30_000;


export function forAlerts(panes: readonly HerdrPane[]): HerdrPane[] {
  return panes.map((pane) => pane.background_wait ? { ...pane, agent_status: alertStatus(pane.agent_status, true) } : pane);
}
