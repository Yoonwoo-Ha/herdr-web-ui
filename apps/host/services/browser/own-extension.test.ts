import { expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { connect } from "node:net";
import { dirname } from "node:path";
import { door, EXTENSION } from "./own-extension.ts";

const ORIGIN = `chrome-extension://${EXTENSION}`;
/** Whoever has the socket asks to come in by that path, as from there. */
const comes = (socket: string, path: string, origin?: string): Promise<string> => new Promise((resolve, reject) => {
  const line = connect(socket, () => { line.write([`GET ${path} HTTP/1.1`, "Host: 127.0.0.1", "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", ...origin === undefined ? [] : [`Origin: ${origin}`], "", ""].join("\r\n")); });
  line.once("data", (data) => { resolve(data.toString().split(" ")[1]!); line.destroy(); });
  line.once("error", reject);
});

test("the door is this user's alone, and lets in the extension once, by a path that nobody can guess", async () => {
  const { socket, address, came, left } = door(), folder = dirname(socket), path = new URL(new URL(address(4_711)).searchParams.get("mcpRelayUrl")!).pathname;
  expect([statSync(folder).mode & 0o777, statSync(socket).mode & 0o777]).toEqual([0o700, 0o600]);
  for (const [at, origin] of [["/", ORIGIN], [`${path}/`, ORIGIN], [path, undefined], [path, "https://shop.test"], [path, "chrome-extension://another"], ["/json/version", undefined]] as const) expect([at, origin, await comes(socket, at, origin)]).toEqual([at, origin, "404"]);
  expect(await comes(socket, path, ORIGIN)).toBe("101");
  expect(await came).toBeDefined();
  // that one is over, and with it the door
  expect((await left).code).toBe(1_006);
  expect(existsSync(folder)).toBe(false);
});

test("a tab goes out by a path of its own, once: a connection that ends as soon as it has that tab", async () => {
  const { socket, address, out, came, close } = door(), pathOf = (url: string) => new URL(new URL(url).searchParams.get("mcpRelayUrl")!).pathname;
  const enters = (url: string): WebSocket => new WebSocket(`ws+unix://${socket}:${pathOf(url)}`, { headers: { origin: ORIGIN } } as unknown as string[]);
  const first = enters(address(4_711, { key: "its key", group: 7 }));
  await came;
  const { url, over } = out(4_711, "its key");
  expect(Object.fromEntries(new URL(url).searchParams)).toMatchObject({ tabGroup: "false", closeTabsOnDisconnect: "true", token: "its key" });
  expect([pathOf(url) === pathOf(address(4_711)), url.includes("tabGroupTitle")]).toEqual([false, false]);
  const leaves = enters(url), asked = await new Promise<string>((says) => { leaves.onmessage = ({ data }) => { says(data as string); }; }), ended = new Promise<number>((says) => { leaves.onclose = ({ code }) => { says(code); }; });
  expect(JSON.parse(asked)).toMatchObject({ method: "Browser.getVersion" });
  leaves.send(JSON.stringify({ id: (JSON.parse(asked) as { id: number }).id, result: {} }));
  expect(await ended).toBe(1_000);
  await over;
  expect(await comes(socket, pathOf(url), ORIGIN)).toBe("404");
  // the first one goes on
  expect(first.readyState).toBe(WebSocket.OPEN);
  close();
});

test("its page is given where to come to, and the key only where there is one", () => {
  const { address, close } = door(), of = (...given: Parameters<typeof address>) => Object.fromEntries(new URL(address(...given)).searchParams);
  expect(address(4_711)).toStartWith(`${ORIGIN}/connect.html?`);
  const all = { mcpRelayUrl: expect.stringMatching(/^ws:\/\/127\.0\.0\.1:4711\/[\da-f-]{36}$/), client: "{\"name\":\"Ovis\"}", protocolVersion: "3", background: "true" };
  // as it only asks for their yes nothing of it is to stay there: a group would
  expect(of(4_711)).toEqual({ ...all, tabGroup: "false" });
  const mine = of(4_711, { key: "its key", group: 7, resume: true }), { tabGroupTitle: name = "" } = mine;
  expect(mine).toEqual({ ...all, tabGroupTitle: name, tabGroupColor: "blue", token: "its key", resumeSession: "true" });
  // each reads the same, and is another one
  const names = [name, ...[0, 6, 28, 2 ** 32 - 1].map((group) => of(4_711, { key: "its key", group })["tabGroupTitle"]!)];
  expect([new Set(names).size, new Set(names.map((one) => one.replace(/[\u2060-\u2063]+$/, "")))]).toEqual([5, new Set(["Ovis"])]);
  close();
});
