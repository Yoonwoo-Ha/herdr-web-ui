import { expect, it } from "bun:test";
import { Refusal } from "./ask.ts";
import { Refused } from "./files.ts";
import { FilesThere } from "./files-there.ts";
import type { Runtime } from "./runtime.ts";

type Ran = Awaited<ReturnType<NonNullable<Runtime["exec"]>>>;
const ran = (told: object, bytes = "", code = 0): Ran => ({ code, out: Buffer.from(`${JSON.stringify(told)}\n${bytes}`), cut: false });
const told = (status: number, headers: Record<string, string>, bytes = "", more = false): Ran => ran({ status, headers, more }, bytes);
const read = (exec: () => Promise<Ran>, more: Partial<Parameters<FilesThere["read"]>[2]> = {}, query = "path=a.txt"): Promise<Response> =>
  new FilesThere(exec).read(new URLSearchParams(query), "/srv", { range: null, known: null, until: undefined, ...more });
const why = (exec: () => Promise<Ran>): Promise<unknown> => read(exec).then(() => "given", (error: unknown) => error instanceof Refused ? `${error.status} ${error.code}` : error);

it("opens nothing without the word of the Ovis there, and says what is the matter", async () => {
  const cases: [string, () => Promise<Ran>][] = [
    ["424 ovis_missing", async () => ran({}, "", 127)], ["424 ovis_missing", async () => ran({}, "", 1)], ["424 ovis_old", async () => ({ code: 2, out: Buffer.alloc(0), cut: false })],
    ["424 ovis_off", async () => ran({ off: true })],
    ["424 ovis_old", async () => told(404, {}, '{"error":{"code":"not_found","message":"unknown endpoint /v1/files"}}')],
    ["403 secret", async () => told(403, {}, '{"error":{"code":"secret","message":"No"}}')],
    ["403 not_allowed", async () => told(401, {}, '{"error":{"code":"unauthorized","message":"No"}}')],
    ["500 failed", async () => told(502, {}, "<html>")], ["500 failed", async () => ({ code: 0, out: Buffer.from("Welcome"), cut: false })],
    ["500 failed", async () => ({ ...told(200, {}, "x"), cut: true })],
    ["404 elsewhere", async () => { throw new Refusal("machine.exec: no /bin/sh", "spawn_failed"); }],
    ["503 machine_unavailable", async () => { throw new Refusal("machine.exec: gone", "unavailable"); }], ["500 failed", async () => { throw new Error("no such method"); }], ["500 failed", async () => ran({}, "", 3)],
  ];
  for (const [code, exec] of cases) expect(await why(exec)).toBe(code);
});

it("asks for a path from the pane's folder on, and makes none up where that is not known", async () => {
  const asked = async (path: string, folder: string | null): Promise<string | null> => {
    let query = "";
    await new FilesThere(async (argv) => { ({ query } = JSON.parse(argv.at(-1)!) as { query: string }); return told(200, { "content-type": "text/plain" }); }).read(new URLSearchParams({ path }), folder, { range: null, known: null, until: undefined });
    return new URLSearchParams(query).get("path");
  };
  expect(await Promise.all([asked("a b.txt", "/srv/x"), asked("/etc/a", "/srv"), asked("~/a", "/srv"), asked("a.txt", ""), asked("a.txt", null)])).toEqual(["/srv/x/a b.txt", "/etc/a", "~/a", "a.txt", "a.txt"]);
});

it("lets nothing that is said there be a page of this origin, or be edited", async () => {
  const answer = await read(async () => told(200, { "content-type": "text/html", "set-cookie": "a=b", allow: "GET, PUT", etag: '"1"' }, "<script>"));
  expect(Object.fromEntries(answer.headers)).toMatchObject({ "content-type": "application/octet-stream", allow: "GET", etag: '"1"', "content-security-policy": expect.stringContaining("sandbox") });
  expect(answer.headers.has("set-cookie")).toBe(false);
});

it("ends what is read in parts when the file is another one by now, and when the right to it ends", async () => {
  const parts = (second: Ran) => { const all = [told(200, { "content-type": "video/mp4", etag: '"1"' }, "ab", true), second]; return async () => all.shift()!; };
  expect(await (await read(parts(told(206, { etag: '"1"' }, "cd")))).text()).toBe("abcd");
  await expect(read(parts(told(206, { etag: '"2"' }, "cd"))).then((answer) => answer.text())).rejects.toThrow("changed");
  let ends = (): void => {};
  const held = (await read(parts(told(206, { etag: '"1"' }, "cd")), { until: (end) => { ends = end; return () => {}; } })).body!.getReader();
  await held.read();
  ends();
  await expect(held.read()).rejects.toThrow("right");
});
