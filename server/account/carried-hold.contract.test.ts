import { afterEach, expect, test } from "bun:test";
import { relayConnection } from "../relay/test-helpers.ts";
import { ACCOUNT, createListedPc } from "./listed-pc.test-helpers.ts";
import { linkRecord, sendLink } from "./pairing.test-helpers.ts";

const closes: (() => void)[] = [];
afterEach(() => { for (const close of closes.splice(0)) close(); });

test("T38: a signed member link keeps its snapshot credential alongside the linked member row", async () => {
  const { fixture, device, member } = await createListedPc(close => closes.push(close));
  const { accountRows, devices } = fixture.app.context.services;
  expect(accountRows?.access(device.id)).toEqual({ ok: true });
  const link = await relayConnection(fixture);
  await link.auth(member);
  const signed = await linkRecord(member.id, ACCOUNT, { spki: member.publicKey, keys: member.keys }, { spki: device.publicKey, keys: device.keys });
  expect((await sendLink(link, signed)).status).toBe(200);
  expect(accountRows?.row(device.id)?.key).toBe(device.publicKey);
  expect(devices.sessionRow(member.id)?.key).toBe(device.publicKey);
  expect(devices.sessionRow(device.id)?.key).toBe(device.publicKey);
});
