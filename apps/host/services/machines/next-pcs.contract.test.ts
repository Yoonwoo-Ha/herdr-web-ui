import { afterEach, expect, it, spyOn } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entity, Pc, Pin } from "../../../../packages/wire/v1.ts";
import { LOCKED } from "../../../../packages/api/closing.ts";
import { until } from "../../../../packages/api/live.fixture.ts";
import { Pulls } from "../../../../packages/api/pulls.ts";
import { type Machine, paneStorageId } from "../../../../packages/protocol/machines.ts";
import { closeTestWorkspaces } from "../../../../scripts/test-herdr.ts";
import { herdrRpc, workspaceCreate } from "../../herdr/client.ts";
import { AUDIT_FILE } from "../access/audit-log.ts";
import { createServer } from "../../index.ts";
import { bounded, deferred } from "../../relay/test-helpers.ts";
import { openAddressPcForward } from "./address-pc.ts";
import { passOn, passOnSocket } from "./next-pcs.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function server(token: string) {
  const dir = mkdtempSync(join(tmpdir(), "ovis-next-pcs-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const app = createServer({ port: 0, hostname: "127.0.0.1", stateDir: dir, token, tailscaleOwner: null, sidecar: false, registerBridge: false });
  cleanup.push(() => app.stop());
  return { app, dir, base: `http://127.0.0.1:${app.port}`, devices: app.context.services.devices };
}

/** Adds `b` to the PCs of `a`, whose token `signedIn` has, by its address. Answers its id there once it is reached. */
async function behind(a: ReturnType<typeof server>, signedIn: Record<string, string>, b: ReturnType<typeof server>): Promise<string> {
  const added = await fetch(`${a.base}/api/machines/address`, {
    method: "POST", headers: { ...signedIn, origin: a.base, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" },
    body: JSON.stringify({ address: b.base, code: b.devices.startPairing().code, name: "Desk" }),
  });
  const { machine: { id } } = await added.json() as { machine: Machine };
  await until(async () => (await fetch(`${a.base}/pc/${id}/v1/load`, { headers: signedIn })).status === 200);
  return id;
}

/** What an event stream says first. */
async function firstOf(answer: Response): Promise<Entity[]> {
  const reader = answer.body!.getReader();
  let text = "";
  while (!text.includes("\n\n")) text += new TextDecoder().decode((await bounded(reader.read())).value);
  await reader.cancel();
  return (JSON.parse(text.slice("data: ".length)) as { entities: Entity[] }).entities;
}
const pcOf = async (answer: Response): Promise<Pc> => (await firstOf(answer)).find((entity): entity is Pc => entity.kind === "pc")!;

it("lists another PC and answers its /v1, to who may ask, until it is off", async () => {
  const a = server("fictional-a-token"), b = server("fictional-b-token"), signedIn = { authorization: "Bearer fictional-a-token" }, id = await behind(a, signedIn, b);
  const ask = (path: string, init: RequestInit = {}) => fetch(`${a.base}/pc/${id}${path}`, { headers: signedIn, ...init });
  const status = async (path: string, init: RequestInit = {}) => (await ask(path, init)).status;

  expect((await pcOf(await fetch(`${a.base}/v1/events`, { headers: signedIn }))).others).toMatchObject([{ id, name: "Desk", way: "address" }]);
  // it passes on what is its own only: there the list goes no further. What was chosen there for all devices is told, as far as the new screens know it
  b.app.context.services.preferences.set({ settings: { codexLaunchMode: "readOnly", usageSort: "name" } });
  const told = await pcOf(await ask("/v1/events"));
  expect(told).toMatchObject({ kind: "pc", others: [] });
  expect(told.settings).toEqual({ codexLaunchMode: "readOnly" });
  expect((await fetch(`${a.base}/pc/nobody/v1/load`, { headers: signedIn })).status).toBe(404);
  expect([await status("/v1/alerts"), await status("/v1/here", { method: "POST" }), await status("/v1/counts", { method: "POST" }), await status("/v1/alerts/opened", { method: "POST" })]).toEqual([404, 404, 404, 404]);
  // refused here, whatever that PC would say: an older one takes a key for a way of its own there
  for (const method of ["GET", "POST"]) expect(await (await ask("/v1/way", { method })).json()).toEqual({ error: { code: "not_found", message: "Only this PC itself has that" } });

  const watcher = { authorization: `Device ${a.devices.pair(a.devices.startPairing().code, "Viewer", "watch")!.token}` };
  expect([
    await status("/v1/load", { headers: {} }), await status("/v1/load", { headers: { ...signedIn, "sec-fetch-site": "same-site" } }),
    await status("/v1/load", { headers: watcher }), await status("/v1/files?path=/", { headers: watcher }), await status("/v1/panes/p/message", { method: "POST", headers: watcher }),
  ]).toEqual([401, 403, 200, 403, 403]);
  // a pane there is muted here, where today's Ovis keeps that too, and by nobody who may only watch
  const mute = async (headers: Record<string, string>, path = "/v1/mute") => (await fetch(a.base + path, { method: "POST", headers, body: JSON.stringify({ pane: "p", pc: id, on: true }) })).status;
  expect([await mute(watcher), await mute(signedIn, `/pc/${id}/v1/mute`), await mute(signedIn)]).toEqual([403, 404, 204]);
  const kept = async () => await (await fetch(`${a.base}/api/preferences`, { headers: signedIn })).json() as { muted_panes: string[]; pins: string[] };
  expect((await kept()).muted_panes).toEqual([paneStorageId(id, "p")]);
  // so is what is pinned, and everybody is told of it
  const pin = async (headers: Record<string, string>, pin: Pin, path = "/v1/pin") => (await fetch(a.base + path, { method: "POST", headers, body: JSON.stringify({ pin, on: true }) })).status, there = { pc: id, kind: "workspace", id: "w1" } as const, here = { kind: "pane", id: "w999:p1" } as const;
  expect([await pin(watcher, here), await pin(signedIn, here, `/pc/${id}/v1/pin`), await pin(signedIn, there), await pin(signedIn, here)]).toEqual([403, 404, 204, 204]);
  expect((await kept()).pins).toEqual([`${id}:workspace:w1`, "local:w999:p1"]);
  expect((await pcOf(await fetch(`${a.base}/v1/events`, { headers: signedIn }))).pins).toEqual([there, here]);
  // one of a pane that is not there goes with the next change, but none of another PC
  expect([await pin(signedIn, there), (await kept()).pins]).toEqual([204, [`${id}:workspace:w1`]]);

  // both servers have the same herdr here, so a pane that goes to another workspace does so on this PC and on the other one
  const [from, to] = [await workspaceCreate({ label: "ovis-test-pins-from" }), await workspaceCreate({ label: "ovis-test-pins-to" })], pane = from.root_pane.pane_id;
  cleanup.push(() => closeTestWorkspaces([from.workspace.workspace_id, to.workspace.workspace_id]));
  await until(async () => (await firstOf(await ask("/v1/events"))).some((entity) => entity.kind === "pane" && entity.id === pane));
  a.app.context.services.preferences.set({ settings: {}, pins: [`${id}:${pane}`, `local:${pane}`] });
  const { move_result } = await herdrRpc<{ move_result: { pane: { pane_id: string; tab_id: string; workspace_id: string } } }>("pane.move", { pane_id: pane, destination: { type: "new_tab", workspace_id: to.workspace.workspace_id }, focus: false });
  // each of the two hears of it by itself
  await until(kept, ({ pins }) => !pins.some((key) => key.endsWith(`:${pane}`)));
  expect((await kept()).pins).toEqual([`${id}:${move_result.pane.pane_id}`, `local:${move_result.pane.pane_id}`]);

  // it has the id here that it had before it was moved, and is locked at that PC, by whoever may do more than watch: it holds for who opens that PC by itself as well
  const at = pane, lock = async (base: string, headers: Record<string, string>, on = true) => (await fetch(`${base}/v1/lock`, { method: "POST", headers, body: JSON.stringify({ pane: at, on }) })).status;
  const itself = { authorization: "Bearer fictional-b-token" }, ends = async (base: string, headers: Record<string, string>) => { const answer = await fetch(`${base}/v1/layout`, { method: "POST", headers, body: JSON.stringify({ do: "close", pane: at }) }); return [answer.status, (await answer.json() as { error?: { message: string } }).error?.message]; };
  expect([await lock(`${a.base}/pc/${id}`, watcher), await lock(`${a.base}/pc/${id}`, signedIn)]).toEqual([403, 204]);
  expect([await ends(`${a.base}/pc/${id}`, signedIn), await ends(b.base, itself)]).toEqual([[409, LOCKED], [409, LOCKED]]);
  const locked = async (answer: Response) => (await firstOf(answer)).flatMap((entity) => entity.kind === "pane" && entity.locked ? [entity.id] : []);
  expect([await locked(await ask("/v1/events")), await locked(await fetch(`${b.base}/v1/events`, { headers: itself }))]).toEqual([[at], [at]]);
  // nor is it by today's screens and the SDK, alone, with its tab or with its workspace
  const own = move_result.pane, today = async (what: string, body: object) => { const answer = await fetch(`${b.base}/api/${what}`, { method: "POST", headers: itself, body: JSON.stringify(body) }); return [answer.status, (await answer.json() as { error?: { message: string } }).error?.message]; };
  expect([await today("pane/close", { pane_id: own.pane_id }), await today("tab/close", { tab_id: own.tab_id }), await today("workspace/close", { workspace_id: own.workspace_id }), await today("worktree/remove", { workspace_id: own.workspace_id })]).toEqual(Array.from({ length: 4 }, () => [409, LOCKED]));
  // one that is gone is not found, whatever is locked
  expect((await today("pane/close", { pane_id: "w999:p999" }))[0]).toBe(404);
  expect(await lock(b.base, itself, false)).toBe(204);
  expect(await locked(await ask("/v1/events"))).toEqual([]);

  // what a phone does there stands in the log here, which knows the phone, and in the one there, which knows this PC
  const phone = { authorization: `Device ${a.devices.pair(a.devices.startPairing().code, "Phone", "drive")!.token}` };
  await ask("/v1/layout", { method: "POST", headers: phone, body: JSON.stringify({ do: "close", pane: "w9:p9" }) });
  const line = (what: string, headers: Record<string, string>) => new WebSocket(`${a.base.replace("http", "ws")}/pc/${id}/v1/panes/w9%3Ap9/${what}`, { headers } as never);
  const terminal = line("terminal?viewer=v&columns=80&rows=24", phone);
  terminal.onopen = () => terminal.send(new TextEncoder().encode("hunter2"));
  const written = (dir: string) => readFileSync(join(dir, AUDIT_FILE), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { who: { label?: string }; what: string; target?: object })
    .filter(({ what, target }) => what.startsWith("ws ") || JSON.stringify(target ?? {}).includes("w9:p9")).map(({ who, what, target }) => [who.label, what, target]);
  await until(() => written(a.dir).length === 2 && written(b.dir).length === 2);
  terminal.close();
  // the web page beside a pane there: for the window of a person, as an agent of this PC would see there what they do
  const room = "browser?viewer=v&width=390&height=700&sharpness=2", agent = line(room, signedIn), said: unknown[] = [], turned = deferred<void>();
  agent.onclose = () => turned.resolve();
  agent.onopen = () => said.push("an agent is let in");
  await bounded(turned.promise);
  const page = line(room, { ...phone, origin: a.base });
  page.onmessage = ({ data }) => said.push(JSON.parse(String(data)));
  page.onopen = () => page.send(JSON.stringify({ type: "text", text: "hunter2" }));
  await until(() => said.length === 1 && written(a.dir).length === 3 && written(b.dir).length === 3);
  page.close();
  expect(said).toEqual([{ type: "page", uses: true, page: null, tabs: [] }]);
  // and a file for it, which comes there from that window too
  const gives = (headers: Record<string, string>) => fetch(`${a.base}/pc/${id}/v1/panes/w9%3Ap9/browser/pieces?name=cv.pdf&of=of-one-file&by=w&size=3`, { method: "POST", headers }).then(async (answer) => [answer.status, await answer.json()]);
  expect([await gives(signedIn), await gives({ ...phone, origin: a.base })]).toMatchObject([[403, { error: { code: "browser_control_person_only" } }], [200, { there: 0 }]]);
  const typed = ["ws input", "ws browser-input"];
  expect(written(a.dir)).toEqual([["Phone", "POST /pc/:id/v1/layout close", { pane: "w9:p9", pc: id }], ...typed.map((what) => ["Phone", what, { pane: "w9:p9", pc: id }])]);
  expect(written(b.dir).map(([, ...line]) => line)).toEqual([["POST /v1/layout close", { pane: "w9:p9" }], ...typed.map((what) => [what, { pane: "w9:p9" }])]);

  await b.app.stop();
  await until(async () => await status("/v1/load") === 503);
  expect(await (await ask("/v1/events")).json()).toEqual({ error: { code: "machine_offline", message: "This PC is disconnected" } });
  await fetch(`${a.base}/api/machines/${id}`, { method: "PATCH", headers: { ...signedIn, origin: a.base, "x-herdr-machine": "1", "x-herdr-update": "1", "content-type": "application/json" }, body: JSON.stringify({ enabled: false }) });
  expect((await pcOf(await fetch(`${a.base}/v1/events`, { headers: signedIn }))).others).toMatchObject([{ id, cut: true }]);
}, 20_000);

it("tells a device that may only watch here of no pull request, of this PC or of the one behind it, whichever way it asks", async () => {
  const told = "by-gh", shop = { kind: "workspace", id: "w900", name: "shop", panes: [], tabs: [], branch: "feat/cart", pulls: [{ number: 7, url: `https://github.com/acme/${told}/pull/7`, title: `${told} title`, state: "open" }], base: `${told}/main` } as const;
  // both servers run here, so this is what each of them reads with the sign-in at GitHub
  using _place = spyOn(Pulls.prototype, "place").mockImplementation((workspaces) => [...workspaces, { ...shop, panes: [], tabs: [], pulls: [...shop.pulls] }]);
  const a = server("fictional-a-token"), b = server("fictional-b-token"), id = await behind(a, { authorization: "Bearer fictional-a-token" }, b);
  const device = (role: "drive" | "watch") => { const { token } = a.devices.pair(a.devices.startPairing().code, role, role)!; a.devices.match(token); return { authorization: `Device ${token}` }; }, drives = device("drive"), watches = device("watch");
  /** All that is said until so many PCs have told of that workspace. */
  const hears = async (path: string, headers: Record<string, string>, pcs: number): Promise<string> => {
    const answer = await fetch(a.base + path, { headers }), reader = answer.body!.getReader();
    let text = "";
    expect([path, answer.status]).toEqual([path, 200]);
    for (let part; text.split(`"${shop.id}"`).length <= pcs; text += new TextDecoder().decode(part.value)) if ((part = await bounded(reader.read())).done) throw new Error("It ended");
    await reader.cancel();
    return text;
  };
  const overSocket = async (path: string, headers: Record<string, string>, pcs: number): Promise<string> => {
    const { promise, resolve, reject } = Promise.withResolvers<string>(), socket = new WebSocket(a.base.replace("http", "ws") + path, { headers } as never);
    let text = "";
    socket.binaryType = "arraybuffer";
    socket.onmessage = ({ data }) => { text += new TextDecoder().decode(data as ArrayBuffer); if (text.split(`"${shop.id}"`).length > pcs) resolve(text); else socket.send("more"); };
    socket.onclose = () => reject(new Error("It was closed"));
    try { return await bounded(promise); } finally { socket.close(); }
  };
  for (const [way, one] of [["a request", hears], ["a WebSocket", overSocket]] as const) {
    const [driver, watcher] = [await one("/v1/events?others", drives, 2), await one("/v1/events?others", watches, 2)];
    expect([way, driver.split(shop.pulls[0].title).length - 1, driver.includes(shop.base)]).toEqual([way, 2, true]);
    // it hears of the workspaces themselves, and of nothing that only the sign-in tells
    expect([way, watcher.includes(told), watcher.split('"branch":"feat/cart"').length - 1]).toEqual([way, false, 2]);
  }
  // the other PC knows only that this one asks, which drives it: it would tell all
  expect(await hears(`/pc/${id}/v1/events`, drives, 1)).toContain(shop.pulls[0].title);
  for (const path of [`/pc/${id}/v1/events`, ...["", "machines/local/", `machines/${id}/`].flatMap((pc) => ["workspace/prs", "workspace/prs?refresh=1", "workspace/pr"].map((what) => `/api/${pc}${what}`))]) {
    const answer = await fetch(a.base + path, { headers: watches });
    // a list that is given has no end
    expect([path, answer.status]).toEqual([path, 403]);
    expect(await answer.json()).toEqual({ error: { code: "read_only", message: "this device can only watch" } });
  }
}, 20_000);

/** Another PC that only tells what it is asked, reached as one added by its address. */
function there(answer: (request: Request) => Response) {
  const asked: { url: string; headers: Record<string, string>; body: string }[] = [], heard: string[] = [], sockets = deferred<Bun.ServerWebSocket<unknown>>(), closed = deferred<number>();
  const pc = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request, bun) {
      asked.push({ url: request.url.slice(request.url.indexOf("/v1/")), headers: Object.fromEntries(request.headers), body: await request.clone().text() });
      return bun.upgrade(request, { data: undefined }) ? undefined : answer(request);
    },
    websocket: { open: sockets.resolve, message: (_, message) => void heard.push(String(message)), close: (_, code) => closed.resolve(code) },
  });
  const forward = openAddressPcForward(`http://127.0.0.1:${pc.port}`, "fictional-device-token", () => {});
  cleanup.push(() => { forward.close(); return pc.stop(true); });
  return { asked, heard, socket: sockets.promise, closed: closed.promise, machines: { endpoint: () => forward.endpoint, kindOf: () => "address" as const, stateOf: () => "connected" as const, retryNow: () => {}, subscribe: () => () => {} } };
}

it("edits a file there with the tag it was read with, and says no word of who asks", async () => {
  const { asked, machines } = there(() => new Response(null, { status: 204, headers: { etag: '"2"', allow: "GET, PUT", "set-cookie": "a=b", "x-more": "1" } }));
  const answer = await passOn(machines, "b", "/v1/files?path=a.txt", new Request("http://a/pc/b/v1/files?path=a.txt", {
    method: "PUT", body: "new", headers: { "if-match": '"1"', "content-type": "text/plain", cookie: "ovis_token=ours", authorization: "Bearer ours", "tailscale-user-login": "me@example.com", "x-forwarded-for": "203.0.113.9" },
  }), false);
  expect([answer.status, answer.headers.get("etag"), answer.headers.get("allow"), answer.headers.get("set-cookie"), answer.headers.get("x-more")]).toEqual([204, '"2"', "GET, PUT", null, null]);
  expect(asked).toMatchObject([{ url: "/v1/files?path=a.txt", body: "new", headers: { "if-match": '"1"', "content-type": "text/plain", authorization: "Device fictional-device-token" } }]);
  await passOn(machines, "b", "/v1/files?path=b.txt", new Request("http://a/pc/b/v1/files?path=b.txt", { method: "PUT", headers: { "if-none-match": "*" } }), false);
  expect(asked[1]).toMatchObject({ url: "/v1/files?path=b.txt", headers: { "if-none-match": "*" } });
  for (const name of ["cookie", "tailscale-user-login", "x-forwarded-for"]) expect(asked[0]!.headers[name]).toBeUndefined();
});

it("says in words that the Ovis there is too old, and never that whoever asks is signed out", async () => {
  const code = async (answer: () => Response) => {
    const said = await passOn(there(answer).machines, "b", "/v1/events", new Request("http://a/"), false);
    return [said.status, (await said.json() as { error: { code: string } }).error.code];
  };
  expect(await code(() => new Response("<!doctype html>", { headers: { "content-type": "text/html; charset=utf-8" } }))).toEqual([409, "pc_update_required"]);
  expect(await code(() => Response.json({}, { status: 401 }))).toEqual([502, "machine_refused"]);
});

it("ends a stream when the right to it ends", async () => {
  const { machines } = there(() => new Response(new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode(":\n\n")) }), { headers: { "content-type": "text/event-stream" } }));
  let end = (): void => {}, waiting = true;
  const answer = await passOn(machines, "b", "/v1/events", new Request("http://a/"), true, (over) => { end = over; return () => { waiting = false; }; });
  const reader = answer.body!.getReader();
  expect((await reader.read()).done).toBe(false);
  end();
  expect(await bounded(reader.read().then(({ done }) => done, () => true))).toBe(true);
  expect(waiting).toBe(false);
});

it("lets who may only watch look at a terminal there, and neither type, size nor take it", async () => {
  const look = async (watches: boolean) => {
    const { asked, heard, socket, closed, machines } = there(() => new Response(null, { status: 400 })), told: unknown[] = [];
    const passed = passOnSocket(machines, "b", "/v1/panes/p/terminal?viewer=v&columns=80&rows=24&fit=always&take=1", watches)!;
    passed.bind({ send: (message) => told.push(typeof message === "string" ? message : [...message]), close: () => {} });
    // sent before the other end is there, and still told in their order
    const typed = Buffer.from("ls");
    for (const message of [typed, '{"type":"seen","frames":1}', '{"type":"there"}', '{"type":"size","columns":10,"rows":10}']) passed.message(message);
    typed.fill("x");
    const far = await bounded(socket);
    far.send("word");
    far.send(new Uint8Array([1, 2]));
    await until(() => told.length === 2 && heard.length === (watches ? 2 : 4));
    // it was lost, so its place there is kept for a while
    passed.close();
    expect(await bounded(closed)).not.toBe(1000);
    expect(told).toEqual(["word", [1, 2]]);
    return [asked[0]!.url, heard];
  };
  expect(await look(true)).toEqual(["/v1/panes/p/terminal?viewer=watches+v&columns=80&rows=24&watches=1", ['{"type":"seen","frames":1}', '{"type":"there"}']]);
  expect(await look(false)).toEqual(["/v1/panes/p/terminal?viewer=v&columns=80&rows=24&fit=always&take=1", ["ls", '{"type":"seen","frames":1}', '{"type":"there"}', '{"type":"size","columns":10,"rows":10}']]);
});
