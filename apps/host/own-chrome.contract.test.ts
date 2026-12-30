import { afterEach, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChromeOffer } from "../../packages/wire/v1.ts";
import { codeOf, offerIn } from "../../packages/browser/bridge.ts";
import { EXTENSION_PATH } from "../../packages/protocol/browser-control.ts";
import { createServer } from "./index.ts";
import { loadRelayIdentity } from "./relay/identity.ts";
import { extension } from "./services/browser/own-bridge.test-helpers.ts";
import { until } from "./services/browser/own-computer.test-helpers.ts";

const TOKEN = "the-token-of-this-pc", FLAG = "OVIS_OWN_CHROME_EXTENSION", ITS = `chrome-extension://${"abcdefgh".repeat(4)}`;
const cleanup: (() => Promise<void> | void)[] = [], before = process.env[FLAG];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  if (before === undefined) delete process.env[FLAG]; else process.env[FLAG] = before;
});

/** An Ovis that nobody gets into without its token, and whoever is in front of it. */
function server(extension = "1") {
  const stateDir = mkdtempSync(join(tmpdir(), "ovis-own-chrome-"));
  process.env[FLAG] = extension;
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir, token: TOKEN, tailscaleOwner: null, sidecar: false, registerBridge: false }), base = `http://127.0.0.1:${app.port}`;
  cleanup.push(async () => { await app.stop(); rmSync(stateDir, { recursive: true, force: true }); });
  const person = { origin: base, authorization: `Bearer ${TOKEN}` };
  return {
    base, stateDir, person,
    asks: (body: unknown, headers: Record<string, string> = person) => fetch(`${base}/v1/chromes`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    /** what becomes of a socket that somebody opens there */
    comes: async (headers: Record<string, string>): Promise<"opens" | "refused"> => {
      const socket = new WebSocket(`${base.replace("http", "ws")}${EXTENSION_PATH}`, { headers } as unknown as string[]);
      try { return await new Promise((over) => { socket.onopen = () => { over("opens"); }; socket.onclose = () => { over("refused"); }; }); } finally { socket.close(); }
    },
  };
}

it("has no door for a Chrome that comes by itself where that is not switched on", async () => {
  const { asks, comes, base } = server("");
  expect([(await asks({ do: "offer" })).status, await comes({ origin: ITS }), (await fetch(`${base}${EXTENSION_PATH}`)).status]).toEqual([404, "refused", 404]);
});

/** an Ovis on Windows has no Chrome of its person's */
const itOffers = it.skipIf(process.platform === "win32");

itOffers("opens that door for an extension alone, once a person has offered this PC, and shuts it with that", async () => {
  const { asks, comes, base, person } = server();
  expect(await comes({ origin: ITS })).toBe("refused");
  // neither an agent of this PC nor somebody without a sign-in offers it
  expect([(await asks({ do: "offer" }, { authorization: person.authorization })).status, (await asks({ do: "offer" }, { origin: base })).status]).toEqual([403, 401]);
  expect(await comes({ origin: ITS })).toBe("refused");
  const offer = ChromeOffer.parse(await (await asks({ do: "offer" })).json());
  // as Tailscale's own proxy on this PC has it, too
  for (const headers of [{ origin: ITS }, { origin: ITS, "x-forwarded-for": "100.100.1.2", "x-forwarded-proto": "https" }]) expect([headers, await comes(headers)]).toEqual([headers, "opens"]);
  for (const headers of [{}, { origin: base }, { origin: "https://evil.test" }, { origin: "null" }, { origin: "chrome-extension://short" }, { origin: ITS, "tailscale-funnel-request": "?1" }, { origin: ITS, "x-forwarded-for": "203.0.113.9" }, { origin: ITS, "x-forwarded-host": "ovis.example.com" }]) expect([headers, await comes(headers as Record<string, string>)]).toEqual([headers, "refused"]);
  const plain = await fetch(`${base}${EXTENSION_PATH}`, { headers: { origin: ITS } });
  expect([plain.status, await plain.json()]).toEqual([404, { error: { code: "not_found", message: `unknown endpoint ${EXTENSION_PATH}` } }]);
  expect([(await asks({ do: "leave", chrome: offer.chrome })).status, await comes({ origin: ITS })]).toEqual([404, "opens"]);
  expect([(await asks({ do: "withdraw", chrome: offer.chrome })).status, (await asks({ do: "withdraw", chrome: offer.chrome })).status]).toEqual([204, 404]);
  expect(await comes({ origin: ITS })).toBe("refused");
});

itOffers("lets in the Chrome that takes the offer, which has nothing else of this PC, and lets go of it", async () => {
  const { asks, comes, base, stateDir, person } = server(), { chrome, hash, code } = ChromeOffer.parse(await (await asks({ do: "offer" })).json()), offer = offerIn(`${base}/${hash}`);
  if (offer === undefined || offer === "newer") throw new Error("there is no offer in that address");
  const its = loadRelayIdentity(stateDir), dials = (address: string): WebSocket => new WebSocket(address, { headers: { origin: ITS } } as unknown as string[]);
  expect([offer.key, await codeOf(offer)]).toEqual([its.public_key, code]);
  const there = await extension({ way: { dials: (address) => dials(address.replace("ws://home-pc:7317", base.replace("http", "ws"))) }, its });
  expect(await there.ovis.begins(offer.secret)).toBe("welcome");
  const shown = async (): Promise<unknown> => {
    const events = await fetch(`${base}/v1/events`, { headers: person }), reader = events.body!.getReader();
    try {
      for (let text = ""; ;) {
        text += new TextDecoder().decode((await reader.read()).value);
        const found = /"chromes":(\[.*?\}\])/.exec(text);
        if (found) return JSON.parse(found[1]!);
      }
    } finally { await reader.cancel(); }
  };
  expect(await shown()).toEqual([{ id: chrome, name: "Mina's MacBook", is: "ready", panes: [], comes: true }]);
  // what it has shown there is no sign-in: nothing else of this PC answers to that origin
  expect((await fetch(`${base}/v1/chromes`, { headers: { origin: ITS } })).status).toBe(401);
  const log = readFileSync(join(stateDir, "http-requests.jsonl"), "utf8");
  for (const word of [offer.secret, there.pair.key, "MacBook"]) expect(log).not.toContain(word);
  expect(log).toContain(EXTENSION_PATH);
  expect((await asks({ do: "leave", chrome })).status).toBe(204);
  await until(() => there.is.over);
  expect(await comes({ origin: ITS })).toBe("refused");
});

itOffers("connects the browser that a person chose, and not Chrome in its place, on this PC as its own shell finds it", async () => {
  const folder = mkdtempSync(join(tmpdir(), "ovis-own-program-")), had = { OVIS_OWN_CHROME: process.env["OVIS_OWN_CHROME"], OVIS_OWN_CHROME_DATA: process.env["OVIS_OWN_CHROME_DATA"], OVIS_OWN_CHROME_SSH: process.env["OVIS_OWN_CHROME_SSH"] };
  cleanup.push(() => {
    for (const [name, was] of Object.entries(had)) if (was === undefined) delete process.env[name]; else process.env[name] = was;
    rmSync(folder, { recursive: true, force: true });
  });
  // there is a computer to choose, and nothing on it is ever reached
  writeFileSync(join(folder, "config"), "Host their-mac\n  HostName 127.0.0.1\n  Port 1\n");
  Object.assign(process.env, { OVIS_OWN_CHROME: join(folder, "none"), OVIS_OWN_CHROME_DATA: folder, OVIS_OWN_CHROME_SSH: join(folder, "config") });
  const { asks, base, person } = server(""), known = await (await fetch(`${base}/v1/chromes`, { headers: person })).json() as { browsers: unknown };
  expect(known.browsers).toEqual([{ id: "chrome", name: "Chrome" }, { id: "aside", name: "Aside" }]);
  const ids = await Promise.all([{}, { browser: "aside" }].map(async (more) => (await (await asks({ do: "begin", at: "their-mac", ...more })).json() as { chrome: string }).chrome));
  expect(new Set(ids).size).toBe(2);
  const events = await fetch(`${base}/v1/events`, { headers: person }), reader = events.body!.getReader();
  let found: { id: string; browser?: string }[] | undefined;
  for (let text = ""; found === undefined;) {
    text += new TextDecoder().decode((await reader.read()).value);
    const all = /"chromes":(\[.*?\}\])/.exec(text);
    if (all) found = JSON.parse(all[1]!) as typeof found;
  }
  await reader.cancel();
  expect(found.map(({ id, browser }) => [id, browser])).toEqual(expect.arrayContaining([[ids[0]!, undefined], [ids[1]!, "Aside"]]));
  expect((await asks({ do: "begin", at: "their-mac", browser: "lynx" })).status).toBe(404);
});
