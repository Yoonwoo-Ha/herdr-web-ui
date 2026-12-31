import { afterAll, expect, it, spyOn } from "bun:test";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import * as disk from "node:fs/promises";
import * as os from "node:os";
import { join } from "node:path";
import { Folder } from "../wire/v1.ts";
import { Files, Refused } from "./files.ts";
import { createNext } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "files-"))), home = join(root, "home"), shop = join(home, "shop"), own = join(root, "ovis");
const at = spyOn(os, "homedir").mockReturnValue(home);
afterAll(() => { at.mockRestore(); rmSync(root, { recursive: true, force: true }); });

function put(path: string, text: string | Uint8Array = "secret"): string {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}
// there no link is followed, wherever it leads
const WINDOWS = process.platform === "win32", links = (path: string, code: string): string => WINDOWS && /^(?:docs|notes\.md|settings\.txt|out|(?:newest|harmless)\.pdf)(?:\/|$)/.test(path) ? "link" : code;
const files = new Files([own]);
const pay = put(join(shop, "src/pay.ts"), "one\n"), tag = async (path: string) => (await files.read(path, shop)).headers.get("etag")!;
const why = async (work: Promise<unknown>): Promise<unknown> => work.then(() => "given", (error: unknown) => error instanceof Refused ? error.code : (error as NodeJS.ErrnoException).code);

it("gives nobody a key, a password or Ovis's own records, whatever the path looks like", async () => {
  const key = put(join(home, ".ssh/id"));
  for (const path of [join(own, "device"), join(shop, ".env.local"), join(shop, ".git/config"), join(shop, "tls.key"), join(home, ".claude/x/y.jsonl")]) put(path);
  symlinkSync(join(home, ".ssh"), join(shop, "docs"));
  symlinkSync(key, join(shop, "notes.md"));
  symlinkSync(join(shop, ".env.local"), join(shop, "settings.txt"));
  linkSync(key, join(shop, "second.md"));
  for (const path of ["../.ssh/id", key, "~/.ssh/id", "~/.ssh", "docs/id", "docs", "notes.md", "settings.txt", ".env.local", "src/../.ENV.local", ".git/config", "tls.key", own, join(own, "device"), "~/.claude/x/y.jsonl", `/proc/${process.pid}/environ`, "/proc/self/environ"].filter((path) => process.platform === "linux" || !path.startsWith("/proc")))
    expect([path, await why(files.read(path, shop))]).toEqual([path, links(path, "secret")]);
  expect(await why(files.read("second.md", shop))).toBe("linked");
  expect(await why(files.read("src/pay.ts", ""))).toBe("invalid");
  expect(await why(files.read("nothing.md", shop))).toBe("ENOENT");
});

it("hands a program no file that it would not give somebody to read, and names any other by where it really lies", async () => {
  const cv = put(join(home, "docs/cv.pdf"), "%PDF"), key = put(join(home, ".ssh/id"));
  symlinkSync(cv, join(shop, "newest.pdf"));
  symlinkSync(key, join(shop, "harmless.pdf"));
  for (const path of ["newest.pdf", "../docs/cv.pdf", "~/docs/cv.pdf", cv]) expect([path, await files.handed(path, shop).catch(({ code }: Refused) => code)]).toEqual([path, links(path, cv)]);
  // of a pane that is gone nobody knows the folder: a whole path is one all the same
  expect([await files.handed(cv, ""), await why(files.handed("docs/cv.pdf", ""))]).toEqual([cv, "invalid"]);
  for (const [path, code] of [["harmless.pdf", "secret"], ["~/.ssh/id", "secret"], [join(own, "device"), "secret"], ["../docs", "no_file"], ["none.pdf", "ENOENT"]] as const) expect([path, await why(files.handed(path, shop))]).toEqual([path, links(path, code)]);
});

it.skipIf(WINDOWS)("never waits for a pipe, nor reads a device", async () => {
  Bun.spawnSync(["mkfifo", join(shop, "pipe")]);
  expect([await why(files.read("pipe", shop)), await why(files.read("/dev/zero", shop))]).toEqual(["no_file", "no_file"]);
});

it("gives a page, a script and a picture that is one to nobody as something that runs", async () => {
  for (const [name, type] of [["a.html", "text/plain"], ["a.js", "text/plain"], ["a.svg", "image/svg+xml"], ["a.md", "text/plain"]] as const) {
    const { headers } = await files.read(put(join(shop, name), "<script>1</script>"), shop);
    expect([name, headers.get("content-type")!.split(";")[0], headers.get("x-content-type-options"), headers.get("content-security-policy")!.split(";")[0]]).toEqual([name, type, "nosniff", "sandbox"]);
  }
  const { headers } = await files.read(put(join(shop, "a.bin"), new Uint8Array([1, 0, 2])), shop);
  expect([headers.get("content-type"), headers.get("content-disposition")!.split(";")[0]]).toEqual(["application/octet-stream", "attachment"]);
});

it("gives a folder, a file and the part of a film that is asked for", async () => {
  const folder = Folder.parse(await (await files.read("~/shop/src", "")).json());
  expect([folder.path, folder.entries.map(({ name, folder: is, size }) => [name, is, size])]).toEqual([join(shop, "src"), [["pay.ts", false, 4]]]);
  const film = Uint8Array.from({ length: 3 * 1024 * 1024 }, (_, i) => i % 251), path = put(join(shop, "film.mp4"), film);
  expect(await (await files.read(path, shop)).bytes()).toEqual(film);
  const some = await files.read(path, shop, { range: "bytes=2000000-2000009" });
  expect([some.status, some.headers.get("content-range"), await some.bytes()]).toEqual([206, `bytes 2000000-2000009/${film.length}`, film.subarray(2_000_000, 2_000_010)]);
  expect((await files.read(path, shop, { range: "bytes=9000000-" })).status).toBe(416);
  expect(await (await files.read(put(join(shop, "short.log"), "line\n".repeat(1_600_000)), shop)).bytes()).toHaveLength(8_000_000);
  const long = put(join(shop, "long.log"), "line\n".repeat(1_700_000));
  expect(await why(files.read(long, shop))).toBe("too_large");
  expect(await (await files.read(long, shop, { range: "bytes=-5" })).text()).toBe("line\n");
  expect(await why(files.read(long, shop, { range: "all of it" }))).toBe("too_large");
});

it("says how the letters of an old text are written, which nobody edits, and gives none of what is no text", async () => {
  const korean = [0xb0, 0xa1, 0xb3, 0xaa, 0xb4, 0xd9], of = async (name: string, bytes: readonly number[] | string) => {
    const { headers } = await files.read(put(join(shop, "old", name), typeof bytes === "string" ? bytes : new Uint8Array(bytes)), shop, { anyLetters: true });
    return [headers.get("content-type"), headers.get("allow")];
  };
  // 가나다, with a letter that came later (똠) and one that broke off
  expect(await of("a.txt", [...korean, 0x0a, 0x8c, 0x63, 0x20, 0x61, 0xb0])).toEqual(["text/plain; charset=euc-kr", "GET"]);
  expect(await Promise.all([of("b.txt", [0xff, 0xfe, 0x00, 0xac, 0x0a, 0x00]), of("c.txt", [0xfe, 0xff, 0xac, 0x00])])).toEqual([["text/plain; charset=utf-16le", "GET"], ["text/plain; charset=utf-16be", "GET"]]);
  // café in Latin letters, and new Korean ones of which one broke: neither is old Korean
  for (const [i, bytes] of [[0x63, 0x61, 0x66, 0xe9, 0x20], [...Buffer.from("가나다라 마바사").subarray(1)]].entries()) expect(await of(`d${i}.txt`, bytes)).toEqual(["text/plain; charset=utf-8", "GET"]);
  // ruled lines, a comment in a frame, a table, Chinese signs among them, and the sign that ends a file of DOS
  const hex = (text: string) => [...Buffer.from(text, "hex")], old = [
    "a6a1a6a1a6a1a6a1a6a1a6a1a6a1a6a10abbe7bfeb20bcb3b8edbcad0aa6a1a6a1a6a1a6a1a6a1a6a1a6a1a6a10a",
    "2f2a20a6aca6aca6aca6aca6aca6aca6aca6aca6aca6ac0a202a20c7d5b0e8b8a620b1b8c7d1b4d90a202a20a6aca6aca6aca6aca6aca6aca6aca6aca6aca6ac202a2f0a696e7420613b0a",
    "a6a3a6a1a6a1a6a8a6a1a6a1a6a40aa6a2b0a1a6a2b3aaa6a20aa6a6a6a1a6a1a6aaa6a1a6a1a6a50a",
    "d3def9dbdac5cfd020facadbf620c1a631c1b620b4ebc7d1b9ceb1b9c0ba20b9cec1d6b0f8c8adb1b9c0ccb4d92e0a",
    "b0a1b3aab4d91a",
  ];
  for (const [i, text] of old.entries()) expect(await of(`g${i}.txt`, hex(text))).toEqual(["text/plain; charset=euc-kr", "GET"]);
  // Russian, Japanese and French ones of that time are none of these: of the first two hardly a letter could be read
  const others = ["cff0e8e2e5f22c20fdf2ee20eee1fbf7edfbe920f0f3f1f1eae8e920f2e5eaf1f22e20deebff20e820dff8e020f7e8f2e0fef220e6f3f0ede0eb2e0a", "a4b3a4eca4cfb8c5a4a4c6fccbdcb8eca4cecab8becfa4c7a4b9a1a3b4c1bbfaa4e2beafa4b7a4a2a4eaa4dea4b9a1a30a", "44e96ae02076753a20e0206c61206372e86d65206272fb6ce9652c20e96ce876652e0a"];
  expect(await Promise.all(others.map((text, i) => of(`h${i}.txt`, hex(text))))).toEqual([["application/octet-stream", "GET"], ["application/octet-stream", "GET"], ["text/plain; charset=utf-8", "GET"]]);
  // what a program wrote for itself is no text, however little of it there is
  expect(await of("i.bin", [...korean, 0x02, 0x17, ...korean])).toEqual(["application/octet-stream", "GET"]);
  expect(await of("k.bin", [0x89, 0xa2, 0xc3, 0xf0, 0x9b, 0x41, 0xe2, 0x85, 0xd0, 0x99, 0xff, 0x7a, 0xaa, 0x84, 0xc1, 0x92])).toEqual(["application/octet-stream", "GET"]);
  // a page from before this takes every text for UTF-8: it is told of none
  expect((await files.read(join(shop, "old/a.txt"), shop)).headers.get("content-type")).toBe("application/octet-stream");
  expect([await of("e.txt", "가나다\n"), await of("f.txt", [...korean, 0])]).toEqual([["text/plain; charset=utf-8", "GET, PUT"], ["application/octet-stream", "GET"]]);
});

it("answers with a word while a folder or a file is as it was read, and a folder is another only by its names", async () => {
  const folder = join(shop, "same"), log = put(join(folder, "a.log"), "one\n"), read = async (path: string, known: string | null) => { const { status, headers } = await files.read(path, shop, { known }); return [status, headers.get("etag")!] as const; };
  const [, list] = await read(folder, null), [, text] = await read(log, null);
  expect([await read(folder, list), await read(log, text)]).toEqual([[304, list], [304, text]]);
  // a long one is packed on its way, which gives it a weak tag
  expect(await read(log, `W/${text}`)).toEqual([304, text]);
  put(log, "one\ntwo\n");
  expect([await read(folder, list), (await read(log, text))[0]]).toEqual([[304, list], 200]);
  put(join(folder, "b.log"));
  const [status, now] = await read(folder, list);
  expect([status, now === list, (await read(folder, now))[0]]).toEqual([200, false, 304]);
  rmSync(log);
  mkdirSync(log);
  expect((await read(folder, now))[0]).toBe(200);
});

it("writes over the text somebody read and over no other", async () => {
  const text = (words: string) => new TextEncoder().encode(words);
  chmodSync(pay, 0o750);
  const first = await tag(pay), { ino } = statSync(pay);
  // both began with the same text: one of them has to look again
  const two = await Promise.allSettled([files.write("src/pay.ts", shop, first, text("mine, and longer\n")), files.write(pay, shop, `W/${first}`, text("yours\n"))]);
  expect(two.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect((two[1] as PromiseRejectedResult).reason).toMatchObject({ code: "changed", tag: await tag(pay) });
  await files.write(pay, shop, await tag(pay), text("짧게\n"));
  expect([readFileSync(pay, "utf8"), statSync(pay).mode & 0o777, statSync(pay).ino]).toEqual(["짧게\n", WINDOWS ? 0o666 : 0o750, ino]);
});

it("writes only text, and only below the pane's folder", async () => {
  const other = put(join(home, "other/a.md"), "a"), hook = put(join(shop, ".git/hooks/pre-commit"), "a");
  symlinkSync(other, join(shop, "away.md"));
  const words = new TextEncoder().encode("b");
  for (const [path, folder] of [[other, shop], ["../other/a.md", shop], ["away.md", shop], [hook, shop], [pay, home], [pay, "/"], [pay, ""]] as const) {
    if (WINDOWS && path === "away.md") continue;
    expect([path, folder, await why(files.write(path, folder, await tag(path), words))]).toEqual([path, folder, "outside"]);
    expect((await files.read(path, folder || shop)).headers.get("allow")).toBe(folder ? "GET" : "GET, PUT");
  }
  expect(await why(files.write(pay, shop, await tag(pay), new Uint8Array([98, 0])))).toBe("no_text");
  expect([readFileSync(other, "utf8"), readFileSync(hook, "utf8")]).toEqual(["a", "a"]);
});

it("makes a file or a folder below the pane's folder, with those on the way to it, and never over one that is there", async () => {
  await files.make("notes/plan/a.md", shop, "file");
  await files.make(join(shop, "empty"), shop, "folder");
  expect([readFileSync(join(shop, "notes/plan/a.md"), "utf8"), statSync(join(shop, "empty")).isDirectory()]).toEqual(["", true]);
  for (const path of ["src/pay.ts", "src", "empty"]) for (const what of ["file", "folder"] as const) expect([path, await why(files.make(path, shop, what))]).toEqual([path, "exists"]);
  symlinkSync(join(home, "other"), join(shop, "out"));
  for (const [path, folder, code] of [
    ["../b.md", shop, "outside"], ["out/b.md", shop, "outside"], [".git/hooks/post-merge", shop, "outside"], ["b.md", home, "outside"], ["b.md", "", "invalid"], ["a\nb", shop, "invalid"],
    [".env", shop, "secret"], ["keys/tls.key", shop, "secret"], ["../.ssh/more/b", shop, "secret"], ["src/pay.ts/b", shop, "exists"], ["src/pay.ts/c/b", shop, "exists"],
  ] as const) expect([path, await why(files.make(path, folder, "file"))]).toEqual([path, links(path, code)]);
  expect(existsSync(join(shop, "keys"))).toBe(false);
  expect(await Promise.all(["src", "..", ".git"].map(async (path) => (await files.read(path, shop)).headers.get("allow")))).toEqual(["GET, PUT", "GET", "GET"]);
});

it("makes a folder for new work without a pane, also in one's own folder, and nothing among keys or in Git's", async () => {
  await files.make(join(home, "new/app"), null, "folder");
  await files.make("~/.hidden", null, "folder");
  expect([statSync(join(home, "new/app")).isDirectory(), existsSync(join(home, ".hidden"))]).toEqual([true, true]);
  // folders of keys are closed also while they are not there, by any way to write them
  symlinkSync(home, join(root, "way"));
  for (const path of [".aws", ".AWS/x", ".aw\u017f", ".\u017fsh", ".\u00dfh", ".codex/more"]) for (const from of [home, "~", join(root, "way")]) expect([path, from, await why(files.make(`${from}/${path}`, null, "folder"))]).toEqual([path, from, WINDOWS && from === join(root, "way") ? "link" : "secret"]);
  const keptMac = new Files([join(home, "keys"), join(home, "열쇠")]);
  for (const path of ["\u212aeys", "KEYS/x", "열쇠".normalize("NFD")]) expect([path, await why(keptMac.make(join(home, path), null, "folder"))]).toEqual([path, "secret"]);
  at.mockReturnValue(join(root, "way"));
  expect(await why(files.make(join(home, ".aws"), null, "folder"))).toBe("secret");
  at.mockReturnValue(home);
  mkdirSync(join(root, "gitdir"));
  symlinkSync(join(root, "gitdir"), join(home, "new/.git"));
  expect(await why(files.make(join(home, "new/.git/hooks"), null, "folder"))).toBe(WINDOWS ? "link" : "outside");
  expect(await Promise.all([home, join(shop, ".git"), join(WINDOWS ? home : join(root, "way"), "new")].map(async (path) => (await files.read(path, null)).headers.get("allow")))).toEqual(["GET, PUT", "GET", "GET, PUT"]);
  for (const [path, what, code] of [[join(home, "new"), "folder", "exists"], [join(home, "a.md"), "file", "outside"], ["app", "folder", "invalid"], [join(home, ".ssh/more"), "folder", "secret"], [join(shop, ".git/more"), "folder", "outside"]] as const) {
    expect([path, await why(files.make(path, null, what))]).toEqual([path, code]);
  }
});

it("answers over /v1 with the tag to save with, refuses a stale one with the new tag, and other pages altogether", async () => {
  const none = (): never => { throw new Error("Only files"); };
  const runtime: Runtime = { kind: "herdr", read: none, state: none, screen: none, history: none, type: none, change: none, open: none, watched: none, seen: none, running: async () => ({ folder: shop, processes: [], session: null }) };
  const next = createNext(runtime), ask = async (init: RequestInit = {}) => (await next.fetch(new Request("http://pc/v1/files?pane=p&path=src/pay.ts", init)))!;
  const etag = (await ask()).headers.get("etag")!, save = (tag: string, body: string) => ask({ method: "PUT", headers: { "if-match": tag }, body });
  const saved = await save(etag, "new\n"), stale = await save(etag, "old\n");
  expect([saved.status, stale.status, stale.headers.get("etag"), readFileSync(pay, "utf8")]).toEqual([204, 412, saved.headers.get("etag"), "new\n"]);
  expect((await ask({ headers: { "if-none-match": saved.headers.get("etag")! } })).status).toBe(304);
  const make = (path: string) => next.fetch(new Request(`http://pc/v1/files?pane=p&path=${path}`, { method: "PUT", headers: { "if-none-match": "*" } }));
  expect([(await make("made&folder"))!.status, (await make("made/a.md"))!.status, (await make("made/a.md"))!.status, statSync(join(shop, "made/a.md")).size]).toEqual([201, 201, 409, 0]);
  // without a pane a folder is made in one's own folder too, and nothing is written
  const alone = async (method: string, more: string, headers: Record<string, string> = {}) => (await next.fetch(new Request(`http://pc/v1/files?path=${encodeURIComponent(home)}${more}`, { method, headers })))!;
  expect([(await alone("GET", "")).headers.get("allow"), (await alone("PUT", "/project&folder", { "if-none-match": "*" })).status, (await alone("PUT", "/a.md", { "if-none-match": "*" })).status, statSync(join(home, "project")).isDirectory()]).toEqual(["GET, PUT", 201, 403, true]);
  // a folder is listed though that of the pane is gone
  expect((await files.read(shop, join(root, "gone"))).headers.get("allow")).toBe("GET");
  // the files of the folder that is shown, by a part of their name
  const found = async (more: string) => (await next.fetch(new Request(`http://pc/v1/panes/p/files?named=pa&${more}`)))!.json();
  expect([await found("below=src"), await found("below=..&most=-1"), await found("below=../.ssh")]).toEqual([{ files: ["pay.ts"] }, { files: [expect.any(String)] }, { error: expect.objectContaining({ code: "secret" }) }]);
  // who lost the right to it while they waited reads and writes nothing
  const ends = async (init: RequestInit): Promise<number> => (await next.fetch(new Request("http://pc/v1/files?pane=p&path=src/pay.ts", init), (end) => { end(); return () => {}; }))!.status;
  expect([await ends({}), await ends({ method: "PUT", headers: { "if-match": saved.headers.get("etag")! }, body: "late\n" }), readFileSync(pay, "utf8")]).toEqual([403, 403, "new\n"]);
  expect([(await ask({ method: "PUT", body: "x" })).status, (await ask({ method: "DELETE" })).status, (await ask({ headers: { "sec-fetch-site": "same-site" } })).status]).toEqual([428, 405, 403]);
});

it("tells which file is meant by a path where none is: the letters as a Mac takes them apart, or the folders an agent left out", async () => {
  const none = (): never => { throw new Error("Only files"); }, mac = join(home, "mac");
  const runtime: Runtime = { kind: "herdr", read: none, state: none, screen: none, history: none, type: none, change: none, open: none, watched: none, seen: none, running: async () => ({ folder: mac, processes: [], session: null }) };
  const next = createNext(runtime), ask = async (path: string, named?: string, more = ""): Promise<unknown> => {
    const answer = (await next.fetch(new Request(`http://pc/v1/files?${new URLSearchParams({ pane: "p", path, ...named === undefined ? {} : { named } })}${more}`)))!;
    return answer.ok ? await answer.text() : ((await answer.json()) as { error: unknown }).error;
  };
  const apart = (path: string): string => path.normalize("NFD"), missing = (...files: string[]) => ({ code: "not_found", message: "There is no such file", files: files.map((file) => join(mac, file)) });
  put(join(mac, apart("보고서/요약.md")), "all is well");
  for (const file of ["web/src/pay.ts", "api/src/pay.ts", "api/src/only.ts", "web/shot.png", ...Array.from({ length: 12 }, (_, n) => `many/${n}/one.ts`)]) put(join(mac, file), file);
  // Git tells of links too, and nobody hears of one that leads to a key, by whichever kind
  const key = put(join(home, ".ssh/id_mac"));
  symlinkSync(key, join(mac, "web/linked.md"));
  linkSync(key, join(mac, "web/twin.md"));
  symlinkSync(join(mac, "web/shot.png"), join(mac, "web/fine.md"));
  expect(Bun.spawnSync(["git", "-C", mac, "init", "-q"]).exitCode).toBe(0);
  // as the disk has it, wherever the path begins, and also without its folder
  for (const path of ["보고서/요약.md", join(mac, "보고서/요약.md"), "~/mac/보고서/요약.md"]) expect(await ask(path)).toEqual(missing(apart("보고서/요약.md")));
  expect([await ask(join(mac, apart("보고서/요약.md"))), await ask("요약.md", "요약.md")]).toEqual(["all is well", missing(apart("보고서/요약.md"))]);
  // without the folders before it, by the name as it was written, whichever folder the text is in
  expect([await ask("only.ts", "only.ts"), await ask(join(mac, "docs/only.ts"), "only.ts"), await ask(join(mac, "src/pay.ts"), "./src/pay.ts")]).toEqual([missing("api/src/only.ts"), missing("api/src/only.ts"), missing("api/src/pay.ts", "web/src/pay.ts")]);
  // one that is told whole is that one or none, and nothing is looked for above the pane's own folder
  expect([await ask(join(mac, "only.ts")), await ask(join(mac, "only.ts"), join(mac, "only.ts")), await ask("../only.ts", "../only.ts"), await ask("gone.ts", "gone.ts"), await ask(mac + "/x", ".")]).toEqual(Array(5).fill(missing()));
  expect([await ask("linked.md", "linked.md"), await ask("twin.md", "twin.md"), await ask("fine.md", "fine.md")]).toEqual([missing(), missing(), WINDOWS ? missing() : missing("web/fine.md")]);
  expect(await ask("one.ts", "one.ts")).toEqual({ ...missing(...[0, 1, 10, 11, 2, 3, 4, 5, 6, 7].map((n) => `many/${n}/one.ts`)), more: true });
  // the pane has gone elsewhere since: its folder has another file of that name, which is not the one
  expect(await ask(join(shop, "only.ts"), "only.ts")).toEqual(missing());
  // a picture in a text has nobody to choose
  expect([await ask("shot.png", "shot.png", "&meant"), await ask("pay.ts", "pay.ts", "&meant")]).toEqual(["web/shot.png", missing("api/src/pay.ts", "web/src/pay.ts")]);
});

it("stops in the middle of a film when the right to it ends", async () => {
  put(join(shop, "long.mp4"), new Uint8Array(5 * 1024 * 1024));
  // whole, as a download is, by a part, as every player asks for one, and as the relay hands it on
  for (const how of [{}, { range: "bytes=0-" }, { inParts: true }]) {
    let end = (): void => {}, waits = 0;
    const { body } = await files.read("long.mp4", shop, { ...how, until: (stop) => { waits++; end = stop; return () => { waits--; }; } });
    const reader = body!.getReader();
    expect((await reader.read()).done).toBe(false);
    end();
    expect(await reader.read().catch((error: Error) => error.message)).toBe("The right to this file ended");
    expect(waits).toBe(0);
  }
});

// whoever is root may look everywhere
it.skipIf(process.platform !== "linux" || process.getuid?.() === 0)("opens what is on a disk that is mounted a second time where nobody may look, and still nothing in a closed folder", async () => {
  const whole = join(root, "whole"), work = join(home, "work"), keys = join(home, "more-keys");
  for (const folder of [work, keys]) mkdirSync(folder, { recursive: true });
  for (const folder of ["shut/work", "shut/more-keys"]) mkdirSync(join(whole, folder), { recursive: true });
  writeFileSync(join(work, "plan.md"), "plan\n");
  writeFileSync(join(keys, "key.txt"), "key\n");
  chmodSync(join(whole, "shut"), 0o000);
  const real = disk.readFile, mounts = [["1:1", "/", "/"], ["9:9", "/", whole], ["9:9", "/shut/work", work], ["9:9", "/shut/more-keys", keys]].map(([disk, root, at], id) => `${id} 0 ${disk} ${root} ${at} rw - xfs /dev/x rw`).join("\n");
  const read = spyOn(disk, "readFile").mockImplementation(((path: string, ...how: []) => path === "/proc/self/mountinfo" ? Promise.resolve(mounts) : real(path, ...how)) as never);
  try {
    const files = new Files([keys]);
    expect(await (await files.read(join(work, "plan.md"), work)).text()).toBe("plan\n");
    expect(await (await files.read(work, work)).json()).toMatchObject({ path: work, entries: [{ name: "plan.md" }] });
    expect(await why(files.read(join(keys, "key.txt"), keys))).toBe("secret");
    expect(read).toHaveBeenCalled();
  } finally { read.mockRestore(); chmodSync(join(whole, "shut"), 0o700); }
});

it("opens no sign-in of another account or program, and any other file with such a name", async () => {
  for (const path of [".codex-work/auth.json", ".claude-work/.credentials.json", ".omo/agent/auth.json", ".omo/agent/models.json", ".gemini/oauth_creds.json"]) {
    put(join(home, path));
    expect([path, await why(files.read(`~/${path}`, shop))]).toEqual([path, "secret"]);
  }
  put(join(shop, "auth.json"), "{}");
  expect(await why(files.read("auth.json", shop))).toBe("given");
});
