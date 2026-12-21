import { createHash } from "node:crypto";
import type { AccessAnswer } from "../../account/account-devices.ts";
import type { DeviceRole } from "../../../../packages/protocol/protocol.ts";
import { verifyRelayProof } from "../../relay/auth-proof.ts";
import { same } from "./device-pairing.ts";
import type { StoredDevice } from "./device-registry.ts";
import type { DeviceStoreCore } from "./device-store-core.ts";
import type { DeviceMatch, DeviceStoreState } from "./devices.ts";

const LAST_SEEN_WRITE_MS = 60_000;

/** What a cookie token is kept as: only its hash is stored, and only a hash is compared. */
export const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** The fields of the store's state the matching group reads or writes, and no other. */
export type MatchingState = Pick<DeviceStoreState, "devices" | "gateClosedAt" | "unconfirmedFirstPairs" | "pending">;

/**
 * The matching group of DeviceStore (S14, S19, S22, T54, T66): a cookie token to its own row, a first pairing's cookie
 * confirmed once, the last-seen writes, a relay AUTH of a row, of a row that waits to link and of an account row, and
 * what a session's row shows. It works on the store's own state object, through the fields MatchingState names.
 */
export class DeviceMatching {
  constructor(private readonly state: MatchingState, private readonly core: DeviceStoreCore) {}

  /**
   * The row `id` as its own relay session may see it: a device, or one that waits to link (`provisional`). Nothing
   * else is shown a waiting row: no list, no route and no holder of a code knows it, and its role is the one with
   * the fewest rights. This look reads no clock: the two calls such a row may make do (provisionalStands,
   * linkArrived), so a row whose time is over is gone at the first of them, and can make no other call meanwhile.
   */
  sessionRow(id: string): { role: DeviceRole; key: string | undefined; provisional: boolean } | null {
    if (this.core.failsClosed) return null;
    const device = this.state.devices.find((d) => d.id === id);
    // a stale row serves no request, whatever session it holds (S14); while the PC fails closed no
    // session opens another stream either: only this PC itself gets in (S19, P8)
    if (device !== undefined && this.core.stale(device)) return null;
    if (device) {
      const now = Date.now();
      if (!this.core.admission.memberAdmitted(device, now)) return null;
      if (device.before_move?.listed) this.noteSeen(device, now);
      return { role: device.role, key: device.relay_public_key, provisional: false };
    }
    const waiting = this.state.pending?.waiting?.rows.get(id);
    if (waiting) return { role: "watch", key: waiting.key, provisional: true };
    // an account-joined row serves while it is usable here: out of its hold and its waits, and not covered or frozen
    const row = this.core.joinedRows?.row(id) ?? null;
    const access = row && this.core.accountRows.listedAccess(row);
    if (!row || !access || !("ok" in access)) return null;
    // every request of its session is use this PC sees (P9, T54); the store writes the day at most once
    this.core.joinedRows!.seen(id);
    return { role: "drive", key: row.key, provisional: false };
  }

  /**
   * A relay AUTH for an account-joined row: null when no such row stands here or the signature is not its key's, so a
   * caller without the key learns nothing; else the row's own verdict, read after the proof (T66).
   */
  async matchAccountRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string): Promise<{ match: DeviceMatch } | { refused: Exclude<AccessAnswer, { ok: true }>; holdUntil: string | null } | null> {
    this.core.pc?.refresh();
    if (this.core.joinedRows === null || this.core.accountError !== null || nonce.byteLength !== 32 || !/^[A-Za-z0-9_-]{86}$/.test(signature)) return null;
    const member = this.state.devices.find((d) => d.id === deviceId);
    const row = this.core.joinedRows.row(deviceId);
    if (member ? !member.held || this.core.stale(member) : !row || this.core.accountRows.accountRowStale(row)) return null;
    const key = member?.relay_public_key ?? row?.key;
    if (!key || !await verifyRelayProof(key, { nonce, signature, serverId }) || this.core.accountError !== null) return null;
    const currentMember = this.state.devices.find((d) => d.id === deviceId);
    if (member) {
      if (!currentMember || currentMember.relay_public_key !== key || this.core.stale(currentMember)) return null;
      return this.core.admission.memberAdmitted(currentMember, Date.now()) ? { match: { id: deviceId, label: currentMember.label, role: currentMember.role } } : null;
    }
    const current = this.core.joinedRows.row(deviceId);
    if (currentMember || current === null || current.key !== key) return null;
    const answer = this.core.accountRows.listedAccess(current);
    if (!answer) return null;
    if ("ok" in answer) {
      this.core.joinedRows.seen(deviceId);
      return { match: { id: current.id, label: current.label, role: "drive" } };
    }
    return { refused: answer, holdUntil: this.core.joinedRows.row(deviceId)?.hold_until ?? null };
  }

  /** The transport owns a fresh 32-byte nonce per session and consumes AUTH only once. */
  async matchRelay(deviceId: string, nonce: Uint8Array, signature: string, serverId: string, now = Date.now()): Promise<DeviceMatch | null> {
    // what another Ovis on this folder wrote to the account file since it was last read (a v 2 file fails closed)
    this.core.pc?.refresh();
    if (this.core.failsClosed) return null;
    const device = this.state.devices.find((d) => d.id === deviceId && d.relay_public_key !== undefined);
    // a row that waits to link signs in as any row does, by the key its PAIR named, while it stands; only that
    // sign-in proves the key
    const waiting = device === undefined ? this.core.linking.provisional(deviceId) : undefined;
    const publicKey = device?.relay_public_key ?? waiting?.key;
    if (publicKey === undefined || (device !== undefined && this.core.stale(device))) return null;
    const verified = await verifyRelayProof(publicKey, { nonce, signature, serverId });
    // a log that turned strict while the proof was checked refuses it too (S19)
    if (this.core.failsClosed) return null;
    // the row went, or linked, while its signature was checked: the proof was for a row that is no more
    if (waiting !== undefined) return verified && this.core.linking.provisional(deviceId) === waiting ? { id: waiting.id, label: waiting.label, role: "watch" } : null;
    // Authorization changes during WebCrypto invalidate the proof; a rename does not.
    const current = this.state.devices.find((d) => d.id === deviceId);
    // a block, a freeze or a removal that came while the proof was checked ends it here, before any stream (T66)
    if (!verified || !current || device === undefined || current.role !== device.role || current.relay_public_key !== device.relay_public_key || this.core.stale(current) || !this.core.admission.memberAdmitted(current, now)) return null;
    this.noteSeen(current, now);
    return { id: current.id, label: current.label, role: current.role };
  }

  match(token: string | undefined, now = Date.now()): DeviceMatch | null {
    this.core.pairing.pruneUnconfirmedFirstPairs(now);
    if (!token) return null;
    const digest = hash(token);
    const candidateIndex = this.state.unconfirmedFirstPairs.findIndex(({ device }) => same(digest, device.token_hash));
    if (candidateIndex !== -1) {
      const { device: candidate, origin } = this.state.unconfirmedFirstPairs[candidateIndex]!;
      if (!this.core.admission.admits(undefined)) return null;
      const admitted = this.core.admission.admitted({ ...candidate, last_seen_at: new Date(now).toISOString() }, now);
      const confirmed = admitted;
      const next = [...this.state.devices, confirmed];
      const gate = this.state.gateClosedAt ?? confirmed.created_at;
      // This is an authorization write, not last-seen telemetry: do not match the cookie
      // unless the device and closed gate reached disk together.
      this.core.save(next, gate);
      this.state.devices = next;
      this.state.gateClosedAt = gate;
      // Once one first-pair cookie closes the gate, every sibling candidate is stale:
      // subsequent devices must be issued through the gated pairing flow.
      this.state.unconfirmedFirstPairs = [];
      // So is a code the open LAN started: it admits whoever holds it, and until now anyone on the LAN could start
      // one. It ends with the gate, and whoever shows it is told (endPairing). A code this PC, its token or its owner's
      // login started stays: the request that brings the first cookie back may be the one that redeems it.
      if (this.state.pending?.open) this.core.pairing.endPairing();
      this.core.listeners.announce(confirmed, now, origin);
      return { id: confirmed.id, label: confirmed.label, role: confirmed.role };
    }
    for (const device of this.state.devices) {
      if (!same(digest, device.token_hash)) continue;
      this.core.pc?.refresh();
      if (this.core.failsClosed) return null;
      // a stale row opens nothing, whichever way it signs in (S14, S22)
      if (this.core.stale(device) || !this.core.admission.memberAdmitted(device, now)) return null;
      this.noteSeen(device, now);
      return { id: device.id, label: device.label, role: device.role };
    }
    return null;
  }

  private noteSeen(device: StoredDevice, now: number): void {
    const seen = device.last_seen_at === null ? 0 : Date.parse(device.last_seen_at);
    const before = device.before_move;
    if (this.core.error !== null || (!before?.listed && now - seen < LAST_SEEN_WRITE_MS)) return;
    const at = new Date(now).toISOString();
    const day = at.slice(0, 10);
    if (before?.listed && (device.last_seen_at?.slice(0, 10) ?? before.last_signin_day ?? "") >= day) return;
    try {
      const next = this.state.devices.map((d) => d === device ? { ...d, last_seen_at: at } : d);
      // devices.json is also the authorization registry: a torn write here would lock every device out
      this.core.save(next);
      this.state.devices = next;
    } catch { /* last-seen telemetry must not deny an otherwise valid credential */ }
  }
}
