/**
 * A PC as far as it decides whom it lets in (docs/account.md, "How it works"), with its account's service and the line to
 * it. It is a model, without a connection or a real key: the PC's own tests hold it to the same rules
 * (apps/host/account/snapshot-admission.contract.test.ts, unknown-key-signin.contract.test.ts).
 */
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { MuxProtocolError } from "../../../../../packages/mux/relay-mux.ts";
import type { RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { RelayPcOfflineError } from "../relay/channel.ts";
import type { openRelayTransport } from "../relay/transport.ts";

/** So long it does not read its account again for a key that it did not find there. */
const HOLDS_MS = 60_000;
const { publicKey } = generateKeyPair();

export class PcGate {
  readonly offer: RelayOffer = { v: 1, server_id: deriveServerId(publicKey), server_public_key: exportPublicKey(publicKey), relay: "wss://relay.test", name: "Desk" };
  /** The PC's row in the account, as the service gives it. */
  readonly listed = { server_id: this.offer.server_id, label: "Desk", public_key: Buffer.from(publicKey).toString("hex"), relay: this.offer.relay, added_at: "2026-12-01T00:00:00Z", last_seen_at: "2026-12-01T00:00:00Z" };
  /** Whether the PC is in the account, whether the account's service answers at all, and the PC itself, and whether there is a line to the PC. */
  inAccount = true;
  answers = true;
  answersPc = true;
  online = true;
  /** The keys of the sign-ins that the service holds good, and from when on it names each. */
  readonly signedIn = new Map<string, number>();
  /** When this device tried which key, whether that came to the PC or not. */
  readonly asked: { readonly key: string; readonly at: number }[] = [];
  /** The keys that were paired here, and those that were removed here since. */
  readonly #paired = new Set<string>();
  readonly #removed = new Set<string>();
  /** The account's devices, as it read them last. */
  #read: ReadonlySet<string> = new Set();
  readonly #held = new Map<string, number>();
  #sessions: { readonly key: string; readonly end: (error: Error) => void }[] = [];
  #made = 0;

  /** One that was removed here stays out until it is paired here again, whatever the account says. `asked`: the PC may read its account for that. */
  lets(key: string, asked = false): boolean { return !this.#removed.has(key) && (this.#paired.has(key) || (this.inAccount && (asked && this.answers && this.answersPc ? this.signedIn : this.#read).has(key))); }

  /** It reads its account, as every five minutes and for a key that it does not know. Whether the service answered. */
  reads(): boolean {
    if (!this.inAccount || !this.answers || !this.answersPc) return false;
    this.#read = new Set([...this.signedIn].flatMap(([key, from]) => from <= Date.now() ? [key] : []));
    this.#ends("auth_revoked");
    return true;
  }
  /** Somebody at the PC removes what it lists of these keys. */
  removes(keys: Iterable<string>): void {
    for (const key of keys) if (this.#paired.delete(key) || (this.inAccount && this.#read.has(key))) this.#removed.add(key);
    this.#ends("auth_revoked");
  }
  /** It comes into the account, or leaves it. */
  joins(isIn: boolean): void {
    this.inAccount = isIn;
    if (!this.reads()) this.#read = new Set();
    this.#ends("auth_revoked");
  }
  /** The line to it breaks, or is there again: then every session that was open signs in once more. */
  connects(isOn: boolean): void {
    this.online = isOn;
    if (isOn) this.#ends("auth_failed");
  }
  #ends(code: "auth_revoked" | "auth_failed"): void {
    if (!this.online) return;
    const over = this.#sessions.filter(({ key }) => !this.lets(key));
    this.#sessions = this.#sessions.filter((one) => !over.includes(one));
    for (const { end } of over) end(new MuxProtocolError(code, code));
  }

  readonly open = (async (offer: RelayOffer, options: Parameters<typeof openRelayTransport>[1] = {}) => {
    const store = options.store!, row = await store.get(offer.server_id), key = row?.public_spki ?? `paired ${++this.#made}`;
    this.asked.push({ key, at: Date.now() });
    if (!this.online) throw new RelayPcOfflineError();
    if (offer.code !== undefined) {
      this.#paired.add(key);
      this.#removed.delete(key);
      await store.update(offer.server_id, () => ({ server_id: offer.server_id, server_public_key: offer.server_public_key, relay: offer.relay, name: "Desk", label: "Phone", device_id: `device of ${key}`, public_spki: key, private_key: {} as CryptoKey }));
    }
    if (!this.lets(key) && Date.now() >= (this.#held.get(key) ?? 0) && this.reads() && !this.lets(key)) this.#held.set(key, Date.now() + HOLDS_MS);
    if (!this.lets(key)) throw new MuxProtocolError("auth_failed", "auth_failed");
    const session = { key, end: (error: Error) => { options.onFatal?.(error); } }, isOn = (): boolean => this.online;
    this.#sessions.push(session);
    return { get route() { return isOn() ? "relay" : undefined; }, deviceId: `device of ${key}`, deviceKey: key, close: () => { this.#sessions = this.#sessions.filter((one) => one !== session); }, fetch: async () => new Response() };
  }) as unknown as typeof openRelayTransport;
}
