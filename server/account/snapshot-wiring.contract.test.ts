import { AccountMailbox } from "./mailbox.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { bytesToHex } from "@noble/hashes/utils.js";
import { exportAccountKey } from "../../shared/account-records.ts";
import { FakeAccountService } from "../../shared/account-service-fake.ts";
import { importPublicKey } from "../../shared/relay-e2ee.ts";
import { rotateRelayIdentity } from "../relay/identity.ts";
import { relayAccountFixture } from "../relay/test-helpers.ts";

const ACCOUNT = "acct_1";
const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

async function server(accountOpensAll: boolean) {
  const service = new FakeAccountService();
  service.opensAll = true;
  const { fixture, member } = await relayAccountFixture("drive", ACCOUNT, { accountOpensAll, accountService: { url: "https://account.test", fetch: service.fetch } });
  closes.push(() => fixture.close());
  const { services } = fixture.app.context;
  rotateRelayIdentity(fixture.stateDir);
  const identity = services.relay.currentIdentity();
  if (!identity) throw new Error("the fixture has no relay identity");
  const token = service.issueToken(ACCOUNT);
  await service.fetch(new Request(`https://account.test/v1/pcs/${identity.server_id}`, { method: "PUT", headers: { authorization: `Bearer ${token}` },
    body: JSON.stringify({ label: "PC", public_key: bytesToHex(importPublicKey(identity.public_key)), relay: "wss://relay.ovis.sh" }) }));
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  service.registerDevice(ACCOUNT, await exportAccountKey(pair.publicKey), "Laptop");
  return { service, services, member, identity, token, fixture };
}

describe("S2-24 the server wires the whole read only under the release flag (G1, P24)", () => {
  test("a null mailbox challenge is refused without acknowledging a page", async () => {
    const { services, identity } = await server(false);
    const mailbox = new AccountMailbox({ devices: services.devices, identity: () => identity, service: "https://account.test",
      fetch: async () => Response.json(null) });
    expect(await mailbox.pull()).toBe(0);
    expect(mailbox.error).toBe("The account service sent no challenge");
  });



  test("G1: with OVIS_ACCOUNT_OPENS_ALL on, the PC's mailbox reads and commits the account's snapshot", async () => {
    const { service, services } = await server(true);
    expect(services.devices.account()).toBe(ACCOUNT);
    expect(await services.accountMailbox.readSnapshot()).toMatchObject({ committed: true });
    expect(service.requests.some((request) => request.includes("/v1/pc/snapshot"))).toBe(true);
  });





});
