import { afterAll, beforeAll, expect, it } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNext } from "../../packages/api/index.ts";
import type { Runtime } from "../../packages/api/runtime.ts";
import { MOST_AT_ONCE } from "../../packages/wire/read-file.ts";
import { heldBy } from "./plugin-read-file.ts";

/** Another machine: its person's folder, the `ovis` command there, and the Ovis that runs there. */
const root = realpathSync(mkdtempSync(join(tmpdir(), "read-file-"))), shop = join(root, "shop"), records = join(root, "records");
let there: Bun.Server<undefined> | null = null, token = "", isWell = true, more: Record<string, string> = {}, asked: (string | null)[] = [];
const serve = (at: { port: number; hostname: string } | { unix: string } = { port: 0, hostname: "127.0.0.1" }): Bun.Server<undefined> => {
  const next = createNext({ kind: "herdr-core", running: async () => { throw new Error("no such pane"); } } as unknown as Runtime, records);
  return Bun.serve({ ...at, async fetch(request) {
    asked.push(request.headers.get("authorization"));
    if (!isWell && new URL(request.url).pathname === "/api/health") return Response.json({ ok: false, error: { message: "herdr is gone" } }, { status: 503 });
    if (new URL(request.url).pathname === "/api/health") return Response.json({ ok: true, herdr: { version: "0.1.23", protocol: 1 }, auth: { required: token !== "", authenticated: true } });
    if (token !== "" && request.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 });
    return await next.fetch(request) ?? new Response(null, { status: 404 });
  } });
};
let port = 0;
const exec: NonNullable<Runtime["exec"]> = async ([program, ...args]) => {
  const { HOME: _, ...env } = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:OVIS|HERDR|PORT$|HOST$)/.test(name)));
  const child = Bun.spawn([program!, ...args], { env: { ...env, HOME: root, PORT: String(port), OVIS_TOKEN: token, ...more }, cwd: root, stdout: "pipe", stderr: "ignore" });
  const out = Buffer.from(await new Response(child.stdout).arrayBuffer());
  return { code: await child.exited, out, cut: false };
};
/** This PC's side. */
const here = createNext({ kind: "herdr-core", elsewhere: "lab", exec, running: async () => ({ folder: shop, processes: [] }) } as unknown as Runtime);
const get = async (query: Record<string, string>, headers: Record<string, string> = {}, method = "GET"): Promise<Response> => (await here.fetch(new Request(`http://ovis/v1/files?${new URLSearchParams({ pane: "t1", ...query })}`, { method, headers })))!;
const code = async (answer: Response): Promise<string> => (await answer.json() as { error: { code: string } }).error.code;

beforeAll(() => {
  for (const folder of [shop, records, join(root, ".local/bin")]) mkdirSync(folder, { recursive: true });
  const ovis = join(root, ".local/bin/ovis");
  writeFileSync(ovis, `#!/bin/sh\nexec '${process.execPath}' '${join(import.meta.dir, "plugin.ts")}' "$@"\n`);
  chmodSync(ovis, 0o755);
  writeFileSync(join(records, "device"), "secret");
  symlinkSync(records, join(shop, "docs"));
  writeFileSync(join(shop, "it's.md"), "# One\n");
  there = serve();
  port = there.port!;
});
afterAll(async () => { await there?.stop(true); rmSync(root, { recursive: true, force: true }); });

it.skipIf(process.platform === "win32")("reads a file of another machine as the Ovis there gives it, and nothing that it keeps closed", async () => {
  const file = await get({ path: "it's.md" }), tag = file.headers.get("etag")!;
  expect([file.status, file.headers.get("content-type"), file.headers.get("allow"), await file.text()]).toEqual([200, "text/plain; charset=utf-8", "GET", "# One\n"]);
  expect((await get({ path: "it's.md" }, { "if-none-match": tag })).status).toBe(304);
  const folder = await get({ path: shop });
  expect([folder.headers.get("etag"), folder.headers.get("allow"), (await folder.json() as { entries: { name: string }[] }).entries.map(({ name }) => name)]).toEqual([null, "GET", ["docs", "it's.md"]]);
  // by a link into its records, which only the Ovis there knows of
  expect(await code(await get({ path: "docs/device" }))).toBe("secret");
  expect(await code(await get({ path: "none.md" }))).toBe("not_found");
  expect((await get({ path: "it's.md" }, { "if-match": tag }, "PUT")).status).toBe(404);
}, 60_000);

it.skipIf(process.platform === "win32")("brings a file that is longer than one answer in parts, a page too, and a part of one", async () => {
  const bytes = Buffer.alloc(MOST_AT_ONCE + 1_000, "0123456789"), film = join(shop, "film.mp4");
  writeFileSync(film, bytes);
  const whole = await get({ path: "film.mp4" });
  expect(Buffer.from(await whole.arrayBuffer()).equals(bytes)).toBe(true);
  const part = await get({ path: "film.mp4" }, { range: "bytes=5-" });
  expect([part.status, part.headers.get("content-range"), Buffer.from(await part.arrayBuffer()).equals(bytes.subarray(5))]).toEqual([206, `bytes 5-${bytes.length - 1}/${bytes.length}`, true]);
  writeFileSync(join(shop, "film.png"), bytes);
  writeFileSync(join(shop, "page.html"), '<img src="film.png">');
  expect(await (await get({ path: "page.html", page: "" })).text()).toBe(`<img src="data:image/png;base64,${bytes.toString("base64")}">`);
}, 60_000);

it("knows whose the other end of its own connection is, and not of another one to that port", () => {
  const row = (local: string, remote: string, state: string, uid: number, inode = 1234): string => `   0: 0100007F:${local} 0100007F:${remote} ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 ${inode} 1 0 100 0 0 10 0`;
  const head = "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode", listens = row("1C95", "0000", "0A", 1000), mine = row("9C40", "1C95", "01", 1000);
  const held = (...rows: string[]): number | null => heldBy(0x1c95, 0x9c40, [head, listens, mine, ...rows].join("\n"));
  expect([held(row("1C95", "9C40", "01", 1001)), held(row("1C95", "9C40", "01", 1000)), held(row("1C95", "9C40", "03", 1001, 0))]).toEqual([1001, 1000, 1001]);
  // nobody has taken it yet, or it is not there; or two are, of which one may be a stranger's
  expect([held(row("1C95", "9C40", "01", 0, 0)), held(), held(row("1C95", "9C41", "01", 1000)), held(row("1C95", "9C40", "01", 1000), row("1C95", "9C40", "01", 1001))]).toEqual([null, null, null, null]);
});

it.skipIf(process.platform === "win32")("asks a machine profile at its own socket alone, and nobody at the port once that is dead", async () => {
  const state = join(root, "profile"), socket = join(state, "serve.sock");
  mkdirSync(join(state, "serve.lock"), { recursive: true });
  chmodSync(state, 0o700);
  writeFileSync(join(state, "serve.lock/http.json"), JSON.stringify({ door: 1, socket }));
  token = "letmein";
  more = { OVIS_PREVIEW: "fleet", OVIS_PROFILE: "machine", OVIS_STATE_DIR: state };
  // it takes its owner at that socket itself, without a token
  const own = Bun.serve({ unix: socket, fetch: async (request) => { asked.push(request.headers.get("authorization")); return new URL(request.url).pathname === "/api/health" ? Response.json({ ok: true, herdr: {}, auth: { required: false, authenticated: true } }) : new Response("own", { headers: { "content-type": "text/plain" } }); } });
  chmodSync(socket, 0o600);
  try {
    asked.length = 0;
    expect(await (await get({ path: "it's.md" })).text()).toBe("own");
    expect(asked).toEqual([null, null]);
    await own.stop(true);
    // as one that crashed leaves it
    if (!existsSync(socket)) await Bun.$`${process.execPath} -e "Bun.listen({ unix: process.argv[1], socket: { data() {} } }); process.kill(process.pid, 'SIGKILL')" ${socket}`.nothrow().quiet();
    chmodSync(socket, 0o600);
    asked.length = 0;
    expect(await code(await get({ path: "it's.md" }))).toBe("ovis_off");
    expect(asked).toEqual([]);
  } finally { token = ""; more = {}; await own.stop(true); }
}, 60_000);

it.skipIf(process.platform === "win32")("comes in with the token of the Ovis there, and says when none runs", async () => {
  token = "letmein";
  try { expect(await (await get({ path: "it's.md" })).text()).toBe("# One\n"); } finally { token = ""; }
  // one whose herdr is gone gives its files all the same
  isWell = false;
  try { expect(await (await get({ path: "it's.md" })).text()).toBe("# One\n"); } finally { isWell = true; }
  await there!.stop(true);
  there = null;
  const off = await get({ path: "it's.md" });
  expect([off.status, await code(off)]).toEqual([424, "ovis_off"]);
}, 60_000);
