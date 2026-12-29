import { expect, it } from "bun:test";
import { exportPublicKey, generateKeyPair } from "../../../../../packages/mux/relay-e2ee.ts";
import { encodeOffer, type RelayOffer } from "../../../../../packages/mux/relay-offer.ts";
import { deriveServerId } from "../../../../../packages/crypto/relay-server-proof.ts";
import { shellEntry } from "../relay/shellState.ts";
import { linkOf } from "./links.ts";

const { publicKey } = generateKeyPair(), ID = deriveServerId(publicKey), offer: RelayOffer = { v: 1, server_id: ID, server_public_key: exportPublicKey(publicKey), relay: "wss://relay.ovis.sh", code: "123456" };
const OURS = "https://app.ovis.sh", IPHONE = "capacitor://app.ovis.sh";

it("takes the link and the QR code of a PC in a browser and in both apps", () => {
  for (const origin of [OURS, IPHONE]) {
    expect(linkOf(` ${encodeOffer(offer, OURS)} `, origin)).toMatchObject({ offer: { server_id: ID, code: "123456" } });
    expect(linkOf(`${OURS}/s/${ID}/`, origin)).toEqual({ pc: ID, signIn: null });
    expect(linkOf(`${OURS}/s/${ID}/#sign-in=github`, origin)).toEqual({ pc: ID, signIn: `/s/${ID}/#sign-in=github` });
    expect(linkOf(`${OURS}/s/${ID}/#offer=xx`, origin)).toBe("damaged");
  }
  // and where the phone itself opens the app at such a link
  expect(shellEntry(encodeOffer(offer, OURS).replace(OURS, IPHONE))).toMatchObject({ serverId: ID, damaged: false, offer: { code: "123456" } });
});

it("takes no pairing link of another site, however much it looks like ours", () => {
  const link = encodeOffer(offer, OURS);
  for (const origin of [OURS, IPHONE]) for (const other of ["https://app.0vis.sh", "https://app.ovis.sh.example.com", "https://app.ovis.sh@example.com", "http://app.ovis.sh", "https://app.ovis.sh:8443"]) expect(linkOf(link.replace(OURS, other), origin)).toBe("foreign");
  expect(linkOf(link.replace(OURS, "evil://app.ovis.sh"), IPHONE)).toBe("no_address");
});

it("tells the page of a PC, and whether it brings a code", () => {
  expect(linkOf("https://pc.example.com/?pair=123456", IPHONE)).toMatchObject({ asks: true });
  expect(linkOf("192.168.0.12:7421", IPHONE)).toMatchObject({ asks: false });
  expect([linkOf("http://pc.example.com/", OURS), linkOf("not an address", OURS), linkOf(`${OURS}/link?code=ABCD-1234`, OURS)]).toEqual(["plain", "no_address", "sign_in_code"]);
});
