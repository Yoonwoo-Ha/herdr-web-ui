import { describe, expect, test } from "bun:test";
import { toBase64Url } from "../crypto/base64url.ts";
import { agreed, Answer, codeOf, fromChrome, fromOvis, Hello, type Offer, offered, offerIn, proofOf, proves, written } from "./bridge.ts";
import type { Message } from "./cdp.ts";
import { keepFieldScript, replaceFieldScript } from "./field-scripts.ts";
import { findElementScript, findListScript, isScript, selectScript, whereScript } from "./page-scripts.ts";

const PAGE = "https://ovis.test:7317/settings/browser?at=own-chrome", OFFER: Offer = { v: 1, key: `${"A".repeat(43)}=`, secret: "s".repeat(22), name: "home-pc" };
const keyPair = async (): Promise<{ own: CryptoKey; key: string }> => {
  const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  return { own: privateKey, key: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("spki", publicKey))) };
};
const at = (given: unknown): string => `${PAGE}#my-chrome=${toBase64Url(new TextEncoder().encode(typeof given === "string" ? given : JSON.stringify(given)))}`;

describe("an offer", () => {
  test("is read where Ovis shows it, whatever the PC is called", () => {
    for (const name of ["home-pc", "하늘의 맥 미니 🌊", ""]) expect(offerIn(PAGE + offered({ ...OFFER, name }))).toEqual({ ...OFFER, name });
  });
  test("is none where it is not whole, too long, or of nobody", () => {
    for (const address of ["", "no address", PAGE, `${PAGE}#`, `${PAGE}#my-chrome=`, `${PAGE}#my-chrome=!!`, `${PAGE}#offer=abc`, at("{"), at("null"), at("[]"), at(1), at({}), at({ ...OFFER, key: "short" }), at({ ...OFFER, secret: `${"s".repeat(22)}x` }), at({ ...OFFER, name: "x".repeat(61) }), at({ ...OFFER, v: "1" }), at({ ...OFFER, more: "x".repeat(1_000) })]) expect(offerIn(address)).toBeUndefined();
  });
  test("of a later version is told apart", () => {
    expect(offerIn(at({ v: 2, else: true }))).toBe("newer");
  });
  test("has a code that another one does not have, by its key or by its secret", async () => {
    const codes = await Promise.all([OFFER, { ...OFFER, key: `${"B".repeat(43)}=` }, { ...OFFER, secret: "t".repeat(22) }].map(codeOf));
    expect(new Set(codes).size).toBe(3);
    expect(codes[0]).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    // the name is what it says of itself, and nothing to go by
    expect(await codeOf({ ...OFFER, name: "another" })).toBe(codes[0]!);
  });
});

describe("who comes", () => {
  test("proves its key for that channel alone", async () => {
    const [{ own, key }, other] = await Promise.all([keyPair(), keyPair()]), channel = crypto.getRandomValues(new Uint8Array(32)), proof = await proofOf(own, channel);
    expect(await proves({ key, proof }, channel)).toBe(true);
    // what was heard on one channel is no proof on the next, nor is that of another key
    expect(await proves({ key, proof }, crypto.getRandomValues(new Uint8Array(32)))).toBe(false);
    expect(await proves({ key: other.key, proof }, channel)).toBe(false);
    expect(await proves({ key, proof: await proofOf(other.own, channel) }, channel)).toBe(false);
    for (const [k, p] of [["", proof], ["!!", proof], [key.slice(4), proof], [key, ""], [key, "A".repeat(86)]] as const) expect(await proves({ key: k, proof: p }, channel)).toBe(false);
  });
  test("is heard, whatever else it says some day, but for what is no greeting", () => {
    const hello: Hello = { type: "hello", speaks: [1], key: "k".repeat(122), proof: "p".repeat(86), name: "MacBook", chrome: "159.0.1.2", version: "0.1.0", mac: true };
    expect(Hello.parse(hello)).toEqual(hello);
    expect(Hello.parse({ ...hello, speaks: [3, 2, 1], more: { any: 1 } })).toEqual({ ...hello, speaks: [3, 2, 1] });
    for (const no of [{ speaks: [] }, { speaks: "1" }, { key: "k" }, { proof: "" }, { name: "x".repeat(61) }, { mac: 1 }, { line: { id: "x", heard: -1 } }, { line: { id: "x", heard: 0.5 } }, { secret: "short" }, { type: "welcome" }]) expect(Hello.safeParse({ ...hello, ...no }).success).toBe(false);
  });
  test("goes by the newest version that both know, and hears which of them is too old", () => {
    expect(agreed([1], [1])).toBe(1);
    expect(agreed([3, 1, 2], [2, 1])).toBe(2);
    expect(agreed([1], [3, 2])).toBe("extension");
    expect(agreed([4, 3], [2, 1])).toBe("ovis");
    expect(Answer.parse({ type: "refused", why: "ovis" })).toEqual({ type: "refused", why: "ovis" });
  });
  test("is let in wherever that PC has its relay, and knows of none where that cannot be read here", () => {
    const welcome = { type: "welcome", speaks: 1, name: "home-pc", line: { id: "x", heard: 0 } } as const, id = "0".repeat(32);
    // as long as one may be (mux/relay-offer.ts)
    for (const at of ["wss://relay.test", "wss://relay.test:8443", `wss://${"a".repeat(244)}.test`]) expect(Answer.parse({ ...welcome, relay: { at, id } })).toEqual({ ...welcome, relay: { at, id } });
    for (const relay of [undefined, null, "wss://relay.test", { at: "wss://relay.test" }, { at: "ws://relay.test", id }, { at: "wss://relay.test/else", id }, { at: "wss://me@relay.test", id }, { at: "wss://relay.test", id: "home-pc" }]) {
      const { relay: known, ...its } = Answer.parse({ ...welcome, relay }) as Answer & { type: "welcome" };
      expect([its, known]).toEqual([welcome, undefined]);
    }
  });
});

describe("what is said on the line", () => {
  const over = (cdp: Message) => { const said = fromOvis(written({ cdp })); return said && "cdp" in said ? said.cdp : undefined; };
  test("has a script by its name, and in the words of the one who hears it", () => {
    const script = findElementScript("#a"), text = written({ cdp: { id: 1, method: "Runtime.evaluate", params: { expression: script, returnByValue: true }, sessionId: "s" } });
    expect(text).not.toContain("querySelector");
    const heard = over({ id: 1, method: "Runtime.evaluate", params: { expression: script, returnByValue: true }, sessionId: "s" });
    expect(isScript(heard?.params?.["expression"])).toBe(true);
    expect(String(heard?.params?.["expression"])).toBe(String(script));
    for (const name of ["source", "functionDeclaration"]) expect(String(over({ method: "x", params: { [name]: whereScript } })?.params?.[name])).toBe(String(whereScript));
  });
  test("has the choice of an option by its name and what is chosen, with a list by its selector or its ref", () => {
    for (const script of [findListScript(["#country"]), findListScript(["@e1", "snap-1", "doc-1"]), selectScript({ label: "\uB300\uD55C\uBBFC\uAD6D" }), selectScript({ index: 2 })]) {
      const params = { expression: script, contextId: 7, returnByValue: true, awaitPromise: true, userGesture: true }, said = JSON.parse(written({ cdp: { id: 1, method: "Runtime.evaluate", params } })) as { cdp: Message };
      expect(said.cdp.params!["expression"]).toEqual(script.called);
      const heard = over({ id: 1, method: "Runtime.evaluate", params })?.params?.["expression"];
      expect([isScript(heard), String(heard)]).toEqual([true, String(script)]);
    }
  });
  test("has no script that is not known, nor one that is given what it does not take, nor any in other words", () => {
    const heard = (expression: unknown): unknown => (fromOvis(JSON.stringify({ cdp: { id: 1, method: "Runtime.evaluate", params: { expression } } })) as { cdp: Message }).cdp.params!["expression"];
    for (const no of [{ script: "nobody knows", given: [] }, { script: "find", given: [1] }, { script: "find", given: ["#a", "#b"] }, { script: "where", given: ["); alert(1"] }, { script: "select", given: [{ value: "a", index: 1 }] }, { script: "find-list", given: [["#a", "b"]] }, { script: "select", given: [{ index: "0); alert(1" }] }, { script: "constructor", given: [] }, { script: "__proto__", given: [] }]) expect(heard(no)).toBeUndefined();
    // the gate hears of these as they are, and lets neither through (gate.test.ts)
    for (const no of ["alert(1)", { text: "alert(1)" }, ["alert(1)"]]) expect(isScript(heard(no))).toBe(false);
  });
  test("is what this version knows, and nothing else", () => {
    expect([fromOvis(`{"closes":7}`), fromChrome(`{"empties":true}`), fromChrome(`{"leaves":true}`), fromChrome(`{"closed":7}`)]).toEqual([{ closes: 7 }, { empties: true }, { leaves: true }, { closed: 7 }]);
    for (const no of ["{}", "null", "[]", "1", `{"closes":false}`, `{"closes":true}`, `{"closed":1.5}`, `{"cdp":1}`, `{"cdp":{"id":"1"}}`, `{"cdp":{"method":1}}`, `{"cdp":{"params":[]}}`, `{"opens":true}`]) expect([no, fromOvis(no), fromChrome(no)]).toEqual([no, undefined, undefined]);
    expect(() => fromOvis("{")).toThrow();
  });
  test("comes as it was said", () => {
    const messages: Message[] = [{ id: 3, result: {} }, { id: 4, error: { code: -32_000, message: "no" } }, { id: 5, sure: 2, method: "Page.reload", params: {} }, { id: 6, sure: false }, { method: "Page.screencastFrame", params: { data: "abc", metadata: { timestamp: 1.5 }, sessionId: 2 }, sessionId: "s" }, { method: "Target.targetDestroyed", params: { targetId: "t", barred: "near" } }];
    for (const cdp of messages) expect(fromChrome(written({ cdp }))).toEqual({ cdp });
  });
});

test("an address that somebody has made up breaks nothing", () => {
  const says = (what: unknown): string => `https://evil.test/#my-chrome=${Buffer.from(JSON.stringify(what)).toString("base64url")}`;
  expect([{ v: { toString: 0 } }, { v: "2" }, { v: [2] }, null, 7, [], { v: 1 }].map((what) => offerIn(says(what)))).toEqual(Array.from({ length: 7 }, () => undefined));
  expect(offerIn(says({ v: 2 }))).toBe("newer");
});

test("the scripts that have the text of a field replaced go by their names too", () => {
  for (const its of [replaceFieldScript("#a", null, "", "doc", "id", "looks"), keepFieldScript("id")]) {
    const said = fromOvis(written({ cdp: { id: 1, method: "Runtime.evaluate", params: { expression: its } } }));
    expect(String(said && "cdp" in said && said.cdp.params?.["expression"])).toBe(String(its));
  }
});
