import { afterAll, beforeAll, expect, it, setSystemTime, spyOn } from "bun:test";
import { closeSync, linkSync, mkdirSync, mkdtempSync, promises, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Files } from "../../../packages/api/files.ts";
import { fc } from "../../../packages/protocol/property.test-helpers.ts";
import { FILMS } from "../../../packages/wire/page.ts";
import { createServer } from "../index.ts";
import { setFilePoolOptions } from "../platform/file-pool.ts";
import * as held from "../platform/held-open.ts";
import { forgetPageMedia, keepPageMedia, pageFileHooks } from "../services/files/file-page.ts";
import { type FileTask, runFileTask } from "../services/files/file-tasks.ts";
import type { OpenedVerifiedFile, UntilEnds } from "../services/files/file-view.ts";
import type { MachineManager } from "../services/machines/machines.ts";
import { filmsFor, handleFileRequest } from "./file-routes.ts";
import { handleMachineRequest } from "./machine-api.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "films-"))), folder = join(root, "pages"), MIB = 1024 * 1024, roots = process.env["OVIS_MEDIA_ROOTS"];
let app: ReturnType<typeof createServer>, origin = "", /** What happens on the disk right before the films of a page get their addresses. */ meanwhile = (): void => {};
const inline = (task: object) => { if ((task as FileTask).op === "films") meanwhile(); return runFileTask(task as FileTask); };
beforeAll(() => {
  process.env["OVIS_MEDIA_ROOTS"] = join(root, "shared");
  // a thread of its own knows only what stood there as Ovis was started
  setFilePoolOptions({ inline });
  // where Ovis has its own records nobody opens a file, and here that is beside the pages
  app = createServer({ port: 0, hostname: "127.0.0.1", token: "", stateDir: join(folder, "records"), machines: false, registerBridge: false, terminalAttach: false, sidecar: false });
  origin = `http://127.0.0.1:${app.port}`;
});
afterAll(async () => { await app.stop(); setFilePoolOptions(); if (roots === undefined) delete process.env["OVIS_MEDIA_ROOTS"]; else process.env["OVIS_MEDIA_ROOTS"] = roots; rmSync(root, { recursive: true, force: true }); });

/** Where a film may lie, seen from the page. The owner of the PC lets pages play what is in the shared folder. */
const WAYS = { beside: "", below: "takes/of today/", shared: "../shared/", above: "../", hidden: ".kept/", records: "records/", gone: "gone/" };
/**
 * A film or a sound that a page names, or what it says to be one: how large it is, and in which element it stands. `by`: a link
 * beside the page leads to it, which is called as it is or says no kind. `twice`: it has a second name on the disk, by which it may
 * be a secret. `swapped`: another one, with such a name, takes its place right after somebody looked whether a person may open it.
 */
interface Film { name: string; kind: string; at: keyof typeof WAYS; size: number; element: "video" | "audio" | "source"; plain: boolean; by: "itself" | "a link" | "a bare link"; twice: boolean; swapped: boolean }
const film = fc.record({
  name: fc.constantFrom("demo", "my film", "한 장면", "a&b", "100%"), kind: fc.constantFrom("mp4", "webm", "mp3", "wav", "txt"), at: fc.constantFrom("beside", "beside", "beside", ...Object.keys(WAYS)),
  size: fc.constantFrom(3, 70_000, 8 * MIB, 8 * MIB + 1, 40 * MIB), element: fc.constantFrom("video", "audio", "source"), plain: fc.boolean(),
  by: fc.constantFrom("itself", "itself", "itself", "a link", "a bare link"), twice: fc.constantFrom(false, false, false, true), swapped: fc.constantFrom(false, false, false, true),
}) as fc.Arbitrary<Film>;
/** What the `n`th one of a page is called beside it. */
const called = ({ name, kind, by }: Film, n: string): string => `${n} ${name}${by === "a bare link" ? "" : `.${kind}`}`;
/** So a page names it, the `n`th there: as it is called, or with the signs of an address. */
const written = (one: Film, n: string): string => {
  const { at, plain, by } = one, path = `${by === "itself" ? WAYS[at] : ""}${called(one, n)}`;
  return plain && !path.includes("%") ? path.replaceAll("&", "&amp;") : path.split("/").map(encodeURIComponent).join("/");
};
const drawn = ({ element }: Film, src: string): string => element === "source" ? `<video controls><source src="${src}"></video>` : `<${element} controls src="${src}"></${element}>`;

it("plays each film and sound of a page, however large it is and from any place in it, and gives the page no file that a person may not open there (#1188)", async () => {
  let count = 0;
  mkdirSync(join(root, "second"));
  await fc.assert(fc.asyncProperty(fc.array(film, { minLength: 1, maxLength: 4 }), fc.double({ min: 0, max: 1, noNaN: true }), async (films, place) => {
    const run = count++, page = join(folder, `${run}.html`), made = [page], nameOf = (n: number): string => `${run}-${n}`, pathOf = ({ name, kind, at }: Film, n: number): string => join(folder, `${WAYS[at]}${nameOf(n)} ${name}.${kind}`);
    const put = (path: string, text: string, size: number): void => { made.push(path); mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text.slice(0, size)); truncateSync(path, size); }, names = (path: string, n: number): void => { const other = join(root, "second", `${made.length} ${nameOf(n)}`); made.push(other); linkSync(path, other); };
    mkdirSync(folder, { recursive: true });
    writeFileSync(page, films.map((one, n) => drawn(one, written(one, nameOf(n)))).join("\n"));
    for (const [n, one] of films.entries()) {
      const path = pathOf(one, n), link = join(folder, called(one, nameOf(n)));
      // all that is behind it is empty, and takes no room on the disk
      if (one.at !== "gone") put(path, `${n} ${one.name}`, one.size);
      if (one.twice && one.at !== "gone") names(path, n);
      if (one.by !== "itself" && link !== path) { made.push(link); symlinkSync(relative(folder, path), link); }
    }
    meanwhile = () => { for (const [n, one] of films.entries()) if (one.swapped && one.at !== "gone") { const other = join(root, "second", `other ${nameOf(n)}`); put(other, "another", one.size); names(other, n); renameSync(other, pathOf(one, n)); } };
    const ask = (headers: Record<string, string> = {}): Promise<Response> => fetch(`${origin}/v1/files?${new URLSearchParams({ path: page, page: "" })}`, { headers });
    const answer = await ask(), tag = answer.headers.get("etag")!, all: string[] = [];
    meanwhile = () => {};
    new HTMLRewriter().on("video[src], audio[src], source[src]", { element: (one) => { all.push(one.getAttribute("src")!); } }).transform(await answer.text());
    const frame = (await fetch(`${origin}/v1/page`)).headers, large: string[] = [];
    for (const [n, one] of films.entries()) {
      const src = all[n]!, path = pathOf(one, n), isShared = one.at === "shared";
      if (/^(?:above|hidden|records|gone)$/.test(one.at) || one.kind === "txt" || (one.twice && !isShared)) { expect(src).toBe(written(one, nameOf(n))); continue; }
      // of a smaller one the page has the bytes already that a person may see
      if (src.startsWith("data:")) { if (!one.swapped) expect(Buffer.from(src.slice(src.indexOf(",") + 1), "base64").equals(readFileSync(path))).toBe(true); expect([one.size <= 8 * MIB, isShared]).toEqual([true, false]); continue; }
      if (one.swapped && !isShared) { expect(src).toBe(written(one, nameOf(n))); continue; }
      large.push(src);
      expect(src).toStartWith(origin + FILMS);
      // the frame that draws the page may ask for it, and in no other folder
      const policy = / media-src ([^;]*);/.exec(frame.get("content-security-policy")!)![1]!.split(" "), opens = new URLPattern(JSON.parse(/^\((".*")\)$/.exec(frame.get("connection-allowlist")!)![1]!) as string);
      expect([policy.filter((one) => !/^(?:data|blob):$/.test(one)), opens.test(src), opens.test(`${origin}/v1/files?path=${page}`)]).toEqual([[origin + FILMS], true, false]);
      // a player asks from any place on, and hears how much there is
      const from = Math.floor(place * (one.size - 1)), to = Math.min(one.size, from + 1_000), part = await fetch(src, { headers: { range: `bytes=${from}-${to - 1}` } });
      expect([part.status, part.headers.get("content-range"), part.headers.get("content-type")?.split("/")[0]]).toEqual([206, `bytes ${from}-${to - 1}/${one.size}`, /^(?:mp4|webm)$/.test(one.kind) ? "video" : "audio"]);
      expect(Buffer.from(await part.arrayBuffer()).equals(readFileSync(path).subarray(from, to))).toBe(true);
    }
    // what plays goes on while the page is the same, and one that was made anew is another page
    if (!films.some((one) => one.swapped)) expect((await ask({ "if-none-match": tag })).status).toBe(304);
    if (large.length > 0) {
      const n = all.indexOf(large[0]!), path = pathOf(films[n]!, n);
      expect((await fetch(large[0]!, { method: "HEAD" })).status).toBe(200);
      utimesSync(path, 1_000, 1_000);
      expect([(await fetch(large[0]!)).status, (await ask({ "if-none-match": tag })).status]).toEqual([404, 200]);
    }
    for (const path of made) rmSync(path, { force: true });
  }), {
    numRuns: 30,
    examples: ([{}, { by: "a bare link" }, { element: "audio", size: 3 }, { twice: true }, { at: "records" }, { at: "records", by: "a link" }, { swapped: true }, { at: "shared", twice: true }] as Partial<Film>[])
      .map((how) => [[{ name: "demo", kind: "mp4", at: "beside", size: 9 * MIB, element: "video", plain: true, by: "itself", twice: false, swapped: false, ...how }], 0.5]),
  });
}, 60_000);

const PHONE = { requestHost: "pc:7317", forwarded: false, client: "10.0.0.2", access: { level: "full", via: "device", role: "drive", device: { id: "phone", label: "Phone", role: "drive" } } } as const;
/** What this address answers the phone. */
const phoneAt = (address: string, headers: Record<string, string> = {}, until?: UntilEnds): Promise<Response | null> => handleFileRequest(new Request(address, { headers }), new URL(address), new URL(address).pathname, PHONE, {}, until);

it("plays no more of a film of a page once the right of who had that drawn has ended, at whatever moment that is, and never again from its address (#7788)", async () => {
  const folder = join(root, "over"), page = join(folder, "report.html"), film = join(folder, "film.mp4"), size = 9 * MIB;
  mkdirSync(folder);
  writeFileSync(page, `<video controls src="film.mp4"></video>`);
  writeFileSync(film, "");
  truncateSync(film, size);
  const { dev, ino } = statSync(film, { bigint: true });
  await fc.assert(fc.asyncProperty(fc.nat(size - 1), fc.nat(14), fc.boolean(), fc.boolean(), fc.boolean(), async (from, parts, isAwaited, isDrawn, isOldPage) => {
    const ends = new Set<() => void>(), until: UntilEnds = (end) => { ends.add(end); return () => { ends.delete(end); }; }, over = (): void => { for (const end of ends) end(); };
    /** Has the page drawn, for these screens or for the ones from before /v1, and gives the address of its film. */
    const drawn = async (): Promise<string> => {
      if (isOldPage) return / src="(http[^"]+)"/.exec(await (await phoneAt(`http://pc:7317/api/fs/file?${new URLSearchParams({ path: page, render: "1" })}`, {}, until))!.text())![1]!;
      const films = filmsFor(new Request("http://pc:7317/v1/files?page"), PHONE, until)!, { films: [given], keep } = await films.of(page, [{ name: "film.mp4", file: `${dev}:${ino}` }]);
      keep();
      films.done();
      return given!.address;
    };
    const address = await drawn(), plays = async (): Promise<Response> => (await phoneAt(address, { range: `bytes=${from}-` }))!;
    if (!isDrawn) {
      over();
      return expect((await plays()).status).toBe(404);
    }
    const answer = await plays(), reader = answer.body!.getReader();
    let came = 0, isWhole = false;
    const read = async (): Promise<void> => { const { done, value } = await reader.read(); isWhole = done; came += value?.length ?? 0; };
    for (let n = 0; n < parts && !isWhole; n++) await read();
    const before = came, last = isAwaited && !isWhole ? read() : null;
    over();
    const how = await (async () => { await last; while (!isWhole) await read(); return "whole"; })().catch(() => "cut");
    expect([answer.status, came, how]).toEqual([206, before, before === size - from && isWhole ? "whole" : "cut"]);
    expect((await plays()).status).toBe(404);
    // and it is closed
    const open = (): string[] => readdirSync("/proc/self/fd").filter((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`) === film; } catch { return false; } });
    if (process.platform === "linux") for (let tries = 0; open().length > 0; tries++) { expect(tries).toBeLessThan(20_000); await promises.stat(film); }
  }), { numRuns: 60, examples: [[0, 2, false, true, false], [0, 2, true, true, false], [0, 0, false, false, false], [0, 2, false, true, true]] });
});

/** What happens between two looks at a page, by the one who has it or by others. */
const HAPPENS = {
  "minutes pass": fc.integer({ min: 1, max: 40 }),
  "others open pages": fc.oneof(fc.integer({ min: 1, max: 60 }), fc.integer({ min: 4_090, max: 4_100 })),
  "they come from another address": fc.constant(0), "they come as another device": fc.constant(0), "their right ends, and they get it again": fc.constant(0), "their device is forgotten, and comes back": fc.constant(0),
  "a film is another": fc.nat(1), "the page is another": fc.constant(0), "nothing": fc.constant(0),
};
const happens = fc.oneof(...Object.entries(HAPPENS).map(([what, much]) => fc.record({ what: fc.constant(what as keyof typeof HAPPENS), much })));

it("gives somebody a page that they have anew once a film in it plays no more for them or is another, and not before (#1188)", async () => {
  const own = join(root, "again"), page = join(own, "report.html"), films = ["one.mp4", "two.mp3"].map((name) => join(own, name)), files = new Files();
  mkdirSync(own);
  for (const film of films) { writeFileSync(film, ""); truncateSync(film, 9 * MIB); }
  let count = 0, now = Date.now();
  try {
    await fc.assert(fc.asyncProperty(fc.array(happens, { minLength: 1, maxLength: 8 }), async (all) => {
      const ends = new Set<() => void>(), until: UntilEnds = (end) => { ends.add(end); return () => { ends.delete(end); }; }, over = (): void => { for (const end of ends) end(); };
      let client = "10.0.0.2", device = "phone", has = { html: "", tag: "" };
      const who = () => ({ requestHost: "pc:7317", forwarded: false, client, access: { level: "full", via: "device", role: "drive", device: { id: device, label: "Theirs", role: "drive" } } }) as const;
      const looks = async (): Promise<number> => {
        const from = filmsFor(new Request("http://pc:7317/v1/files?page"), who(), until)!, answer = await files.page(page, null, has.tag || null, from).finally(from.done);
        if (answer.status === 200) has = { html: await answer.text(), tag: answer.headers.get("etag")! };
        // it stays that of what they have
        else expect(answer.headers.get("etag")).toBe(has.tag);
        return answer.status;
      };
      const plays = async (html = has.html): Promise<boolean[]> => await Promise.all([...html.matchAll(/src="(http[^"]+)"/g)].map(async ([, src]) => (await handleFileRequest(new Request(src!, { method: "HEAD" }), new URL(src!), new URL(src!).pathname, who()))!.status === 200));
      writeFileSync(page, `<p>${count++}</p>${drawn({ element: "video" } as Film, "one.mp4")}${drawn({ element: "audio" } as Film, "two.mp3")}`);
      setSystemTime(now);
      expect([await looks(), await plays()]).toEqual([200, [true, true]]);
      for (const { what, much } of all) {
        const isPage = what === "the page is another";
        if (what === "minutes pass") setSystemTime(now += much * 60_000);
        // each address goes once so many newer ones were given
        else if (what === "others open pages") keepPageMedia(Array.from({ length: much }, () => [crypto.randomUUID(), { requested: "", roots: [], mime: "", expires: now + 40 * 60_000, dev: 0n, ino: 0n, size: 0, mtimeNs: 0n, client: "10.0.0.9", device: null }]));
        else if (what === "they come from another address") client = client === "10.0.0.2" ? "10.0.0.3" : "10.0.0.2";
        else if (what === "they come as another device") device = device === "phone" ? "tablet" : "phone";
        else if (what === "their right ends, and they get it again") over();
        else if (what === "their device is forgotten, and comes back") forgetPageMedia({ device });
        else if (what === "a film is another") utimesSync(films[much]!, count, ++count);
        else if (isPage) writeFileSync(page, `${readFileSync(page, "utf8")}<p>more</p>`);
        // the page first: an address that is over is forgotten as soon as somebody asks for it
        const had = has.html, status = await looks(), isStill = !isPage && (await plays(had)).every(Boolean);
        expect([status, await plays()]).toEqual([isStill ? 304 : 200, [true, true]]);
      }
      // nothing of it is left for the next one
      over();
    }), { numRuns: 100, examples: [[[{ what: "minutes pass", much: 31 }]], [[{ what: "minutes pass", much: 20 }, { what: "nothing", much: 0 }, { what: "minutes pass", much: 9 }]], [[{ what: "others open pages", much: 4_095 }]], [[{ what: "their right ends, and they get it again", much: 0 }]]] });
  } finally { setSystemTime(); }
});

const BYTES = Buffer.alloc(9 * MIB), MOST = 4 * MIB, SIZES = [1, 256 * 1024, 256 * 1024 + 1, 3 * MIB, MOST, MOST + 1, 9 * MIB];
for (let at = 0; at < BYTES.length; at += 4) BYTES.writeUInt32LE(Math.imul(at, 2_654_435_761) >>> 0, at);
/** A file, which bytes of it are asked for, where a null `from` is all of it, and what it is read from: a disk that is fast or slow, or a handle of Windows. One `isFar` is on another PC, and passes through this one. */
interface Asked { isFar: boolean; source: "fast" | "slow" | "handle"; size: number; from: number | null; to: number }
const asked: fc.Arbitrary<Asked> = fc.tuple(fc.boolean(), fc.constantFrom("fast", "slow", "handle"), fc.constantFrom(...SIZES), fc.option(fc.tuple(fc.double({ min: 0, max: 0.99, noNaN: true }), fc.nat(9 * MIB)))).map(([isFar, source, size, part]) => {
  const from = part ? Math.floor(size * part[0]) : null, to = from === null ? size : Math.min(size, from + part![1] + 1);
  // up to that the system sends it by itself from a fast disk, and closes it with some later collection: see file-view.test.ts
  return { isFar, source: source === "fast" && to - (from ?? 0) <= MOST ? "slow" : source, size, from, to };
});
/** When the right to it ends: `early`, so many turns after it was asked for, or once so many parts of it were read, while the next one `isAwaited` or not. */
type Moment = { early: number } | { early: null; parts: number; isAwaited: boolean };
const moment: fc.Arbitrary<Moment> = fc.oneof(fc.record({ early: fc.nat(30) }), fc.record({ early: fc.constant(null), parts: fc.oneof(fc.nat(3), fc.nat(40)), isAwaited: fc.boolean() }));
const large = (source: Asked["source"], isFar = false): Asked => ({ isFar, source, size: 9 * MIB, from: null, to: 9 * MIB });

it("gives nothing more of a file at its old address, from this PC or through it from another one, once the right to it has ended, at whatever moment that is, but for one piece of 4 MiB at most (#7788)", async () => {
  const folder = join(root, "old"), pathOf = (size: number): string => join(folder, `${size}.bin`), live = new Set<number>();
  mkdirSync(folder);
  for (const size of SIZES) writeFileSync(pathOf(size), BYTES.subarray(0, size));
  // to the other PC this one is a device, whose right does not end
  const far = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: async (request) => (await phoneAt(request.url, Object.fromEntries(request.headers), () => () => {}))! });
  const machines = { endpoint: () => ({ url: far.url.origin, token: "fictional" }) } as unknown as MachineManager;
  let isHandle = false;
  const spies = [
    // that the other PC did not answer any more
    spyOn(console, "error").mockImplementation(() => {}),
    // elsewhere a descriptor stands for the handle that only Windows has
    ...process.platform === "win32" ? [] : [
      spyOn(held, "readWindowsRawHandle").mockImplementation((handle, buffer, offset, length, position) => readSync(Number(handle), buffer, offset, length, position)),
      spyOn(held, "closeWindowsHandle").mockImplementation((handle) => { closeSync(Number(handle)); live.delete(Number(handle)); }),
    ],
  ];
  setFilePoolOptions({ inline: (task) => {
    const answer = runFileTask(task as FileTask), { ok } = (answer ?? {}) as { ok?: OpenedVerifiedFile };
    return isHandle && ok && ok.fd !== null ? { ok: { ...ok, fd: null, winHandle: BigInt(ok.fd), fast: false } } : answer;
  } });
  pageFileHooks.opened = (fd) => { live.add(fd); };
  pageFileHooks.closed = (fd) => { live.delete(fd); };
  try {
    await fc.assert(fc.asyncProperty(asked, moment, async ({ isFar, source, size, from, to }, moment) => {
      isHandle = source === "handle";
      pageFileHooks.fastDiskMs = source === "fast" ? 60_000 : 0;
      const query = new URLSearchParams({ path: pathOf(size) }), headers: Record<string, string> = from === null ? {} : { range: `bytes=${from}-${to - 1}` };
      const mine = BYTES.subarray(from ?? 0, to), ends = new Set<() => void>(), isAwaited = moment.early === null && moment.isAwaited;
      let isOver = false;
      const until: UntilEnds = (end) => { ends.add(end); if (isOver) end(); return () => { ends.delete(end); }; }, over = (): void => { isOver = true; for (const end of ends) end(); };
      const answered = isFar ? handleMachineRequest(new Request(`http://pc:7317/api/machines/b/fs/file?${query}`, { headers }), machines, { onRevoke: until }) : phoneAt(`http://pc:7317/api/fs/file?${query}`, headers, until);
      if (moment.early !== null) {
        for (let n = 0; n < moment.early; n++) await promises.stat(root);
        over();
      }
      const answer = (await answered)!, reader = answer.body!.getReader(), came: Uint8Array[] = [], read = async (): Promise<boolean> => { const part = (await reader.read()).value; if (part) came.push(part); return part !== undefined; };
      // it had ended before the other PC answered
      const isRefused = isFar && moment.early !== null && answer.status === 504;
      if (!isRefused) expect(answer.status).toBe(from === null ? 200 : 206);
      let isWhole = isRefused, isCut = isRefused, before = 0;
      if (moment.early === null) {
        for (let n = 0; n < moment.parts && !isWhole; n++) isWhole = !await read();
        before = came.length;
        const last = isAwaited && !isWhole ? read() : null;
        over();
        isWhole ||= await last?.then((more) => !more, () => false) ?? false;
      }
      try { while (!isWhole) isWhole = !await read(); } catch { isCut = true; }
      const bytes = Buffer.concat(came);
      // whoever has a part of it is told that it is not all
      expect(bytes.equals(isCut ? mine.subarray(0, bytes.length) : mine)).toBe(true);
      // of another PC's file the part that was awaited may be here already
      if (came.length > before + Number(isFar && isAwaited)) expect([isCut, mine.length <= MOST]).toEqual([false, true]);
      // the file is closed, after a read that was under way, and nobody listens for it any more
      for (let tries = 0; live.size > 0; tries++) { expect(tries).toBeLessThan(20_000); await promises.stat(root); }
      expect(ends.size).toBe(0);
    }), { numRuns: 100, examples: [
      [large("fast"), { early: null, parts: 1, isAwaited: false }], [large("slow"), { early: null, parts: 1, isAwaited: true }], [large("handle"), { early: null, parts: 2, isAwaited: true }],
      [large("handle"), { early: 0 }], [large("fast", true), { early: null, parts: 1, isAwaited: false }], [large("slow", true), { early: null, parts: 0, isAwaited: true }],
    ] });
  } finally {
    await far.stop(true);
    for (const spy of spies) spy.mockRestore();
    for (const hook of ["opened", "closed", "fastDiskMs"] as const) delete pageFileHooks[hook];
    setFilePoolOptions({ inline });
  }
});
