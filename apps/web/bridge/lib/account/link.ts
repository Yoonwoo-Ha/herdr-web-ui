/** What a device sends a PC of its own row there, over its own session: the PC sees by that which of its devices asks. */
import { type LinkRecord, newRecordId, signAccountRecord } from "../../../../../packages/crypto/account-records.ts";
import type { AccountKey } from "../../../../../packages/account/store.ts";
import type { RelayDevice, RelayDeviceStore } from "../relay/device.ts";

export type PcFetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The PC refused an account request; `code` is its error code, never its words; `retryAfterMs`: the wait its `retry-after` named. */
export class AccountPcError extends Error {
  /** `firstLink`: the PC turned a marked pairing's first link away, and ended its row (firstLinkRefusal) */
  constructor(readonly status: number, readonly code: string, readonly retryAfterMs: number | null = null, readonly firstLink = false) {
    super(`The PC answered ${status} (${code})`);
    this.name = "AccountPcError";
  }
}

/** Another page has paired with that PC anew, or forgotten it. */
export class PairedAnewError extends TypeError {
  constructor() { super("This PC's pairing changed while it was being linked"); }
}

export async function refusal(response: Response): Promise<AccountPcError> {
  let code = "http_error";
  try {
    const body = await response.json() as { error?: { code?: unknown } };
    if (typeof body.error?.code === "string" && /^[a-z_]{1,40}$/.test(body.error.code)) code = body.error.code;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const seconds = Number(response.headers.get("retry-after") ?? Number.NaN);
  return new AccountPcError(response.status, code, Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : null);
}

export async function post(fetch: PcFetch, path: string, body: unknown): Promise<Response> {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-herdr-machine": "1" }, body: JSON.stringify(body) });
  if (!response.ok) throw await refusal(response);
  return response;
}

/**
 * Makes this device's row on the PC an account member: a `link` signed by the account key proves
 * both keys, and the PC swaps the row's key in one write. The device then signs in with the
 * account key there, so the saved pairing takes it too.
 */
export async function linkThisDevice(options: { fetch: PcFetch; device: RelayDevice; key: AccountKey; account: string; store: RelayDeviceStore; now?: () => number }): Promise<RelayDevice> {
  const { device, key } = options;
  if (device.device_id === null) throw new TypeError("Only a device the PC admitted can be linked");
  const record: LinkRecord = await signAccountRecord({
    v: 1, kind: "link", account: options.account, key: key.public_spki, server_id: device.server_id, device_id: device.device_id,
    old_key: device.public_spki, issued_at: new Date((options.now ?? Date.now)()).toISOString(), id: newRecordId(), signer: key.public_spki,
  }, key.private_key);
  const isOther = (current: RelayDevice): boolean => current.device_id !== device.device_id || current.public_spki !== device.public_spki || current.server_public_key !== device.server_public_key;
  // kept before sending: if the answer is lost after the PC swapped the key, the next sign-in tries this one.
  // A pairing that another page has made since, or forgotten, is none of this link's
  await options.store.update(device.server_id, (current) => {
    if (current === undefined || isOther(current)) throw new PairedAnewError();
    return { ...current, pending_key: { private_key: key.private_key, public_spki: key.public_spki } };
  });
  await post(options.fetch, "/api/account/link", { record });
  return options.store.update(device.server_id, (current) => {
    // only the pairing the link was signed for takes the key: one changed meanwhile is left as it is
    if (current === undefined || isOther(current)) throw new PairedAnewError();
    const { pending_key: _sent, ...rest } = current;
    return { ...rest, private_key: key.private_key, public_spki: key.public_spki, account: options.account };
  });
}
