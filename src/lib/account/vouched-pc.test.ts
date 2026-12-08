import { afterEach, describe, expect, it, setSystemTime } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { exportPublicKey, generateKeyPair } from "../../../shared/relay-e2ee.ts";
import { deriveServerId } from "../../../shared/relay-server-proof.ts";
import type { RelayDevice } from "../relay/device.ts";
import type { AccountService, DirectoryPc } from "./service.ts";
import { vouchedPcName } from "./vouched-pc.ts";

const ACCOUNT = "acct_1";
const ACCOUNT_KEY = "member-key";
const HOUR = 3_600_000;

afterEach(() => { setSystemTime(); });

async function vouchedOf(newUntil: string | null): Promise<string | null> {
  const source = generateKeyPair(), through = generateKeyPair();
  const sourceId = deriveServerId(source.publicKey), throughId = deriveServerId(through.publicKey);
  const key = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"])).privateKey;
  const saved = (serverId: string, publicKey: Uint8Array): RelayDevice & { account_enrollment: { account: string; state: "complete" } } => ({
    server_id: serverId, server_public_key: exportPublicKey(publicKey), relay: "wss://relay.example", device_id: "member", private_key: key,
    public_spki: ACCOUNT_KEY, label: "Member phone", account: ACCOUNT, account_enrollment: { account: ACCOUNT, state: "complete" },
  });
  const listed = { server_id: sourceId, label: "Source PC", added_at: new Date(Date.now() - 2 * HOUR).toISOString(), last_seen_at: new Date(Date.now() - 60_000).toISOString(),
    public_key: bytesToHex(source.publicKey), relay: "wss://relay.example", new_until: newUntil, admitted_at: new Date(Date.now() - 2 * HOUR).toISOString() };
  const directory: DirectoryPc[] = [listed];
  const service = { listPcs: async () => directory } as unknown as AccountService;
  const member = { account: ACCOUNT, accountKey: ACCOUNT_KEY, paired: { list: async () => [saved(throughId, through.publicKey), saved(sourceId, source.publicKey)] } };
  return await vouchedPcName(service, { through: throughId, proven_server_id: sourceId }, member);
}

describe("a legacy vouched PC name depends on pairing and identity evidence, not a new-PC window", () => {
  it("names a PC the account no longer lists as new", async () => {
    expect(await vouchedOf(null)).toBe("Source PC");
  });

  it.each([
    ["48 hours ahead", 48 * HOUR],
    ["48 hours behind", -48 * HOUR],
  ])("names a PC the old service still lists as new, with this device's clock %s", async (_case, shift) => {
    const newUntil = new Date(Date.now() + HOUR).toISOString();
    setSystemTime(new Date(Date.now() + shift));
    expect(await vouchedOf(newUntil)).toBe("Source PC");
  });
});
