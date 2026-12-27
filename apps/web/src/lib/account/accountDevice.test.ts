import { beforeEach, expect, it } from "bun:test";
import { accountDeviceId } from "../../../../../packages/crypto/account-records.ts";
import { fakeIndexedDB } from "../indexedDB.fake.ts";
import { indexedDeviceStore } from "../../../../../next/bridge/lib/relay/device.ts";
import { accountDevice, AccountRowImmutableError, withAccountDevice } from "./accountDevice.ts";

const offer = { v: 1 as const, server_id: "0123456789abcdef0123456789abcdef", server_public_key: "pc-key", relay: "wss://relay.ovis.sh", name: "Desk" };

beforeEach(() => { Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: fakeIndexedDB().factory }); });

async function key() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { private_key: pair.privateKey, public_spki: `spki-${crypto.randomUUID()}` };
}

it("builds an immutable account-key device row and leaves the underlying device store untouched on update", async () => {
  const accountKey = await key();
  const device = accountDevice(offer, accountKey);
  expect(device.server_id).toBe(offer.server_id);
  expect(device.device_id).toBe(accountDeviceId(offer.server_id, accountKey.public_spki));
  expect(device.public_spki).toBe(accountKey.public_spki);

  const wrapped = withAccountDevice(indexedDeviceStore, device);
  expect(await wrapped.get(offer.server_id)).toEqual(device);
  expect(await wrapped.get("f".repeat(32))).toBeUndefined();

  const updated = await wrapped.update(offer.server_id, (row) => ({ ...row!, name: "Updated" }));
  expect(updated.name).toBe("Updated");
  expect(await indexedDeviceStore.get(offer.server_id)).toBeUndefined();

  await expect(wrapped.update(offer.server_id, (row) => ({ ...row!, public_spki: "other" }))).rejects.toBeInstanceOf(AccountRowImmutableError);
});
