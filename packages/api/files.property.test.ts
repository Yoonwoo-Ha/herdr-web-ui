import { afterAll, expect, it, spyOn } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, promises, readdirSync, readlinkSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import { join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { createNext, type Next, type Until } from "./index.ts";
import type { Runtime } from "./runtime.ts";

const root = realpathSync(mkdtempSync(join(os.tmpdir(), "files-"))), home = spyOn(os, "homedir").mockReturnValue(root), WINDOWS = process.platform === "win32";
afterAll(() => { home.mockRestore(); rmSync(root, { recursive: true, force: true }); });
const none = (): never => { throw new Error("Only files"); };
/** Ovis with a pane in this folder. */
const inFolder = (folder: string): Next => createNext({ kind: "herdr", read: none, state: none, screen: none, history: none, type: none, change: none, open: none, watched: none, seen: none, running: async () => ({ folder, processes: [], session: null }) } satisfies Runtime);

/** A letter may be one sign, or taken apart into itself and its marks, as a Mac writes it. */
const FORMS = ["NFC", "NFD"] as const;
type Form = (typeof FORMS)[number];
/** One of the folders on the way, or the file: its name, how the disk has that written, and how whoever asks for it writes it. */
interface Step { name: string; there: Form; asked: Form }
const name = fc.string({ unit: fc.constantFrom("é", "Å", "ñ", "ệ", "한", "글", "が", "a", "7", "-"), minLength: 1, maxLength: 6 }).map((letters) => `ö${letters}`);
const step: fc.Arbitrary<Step> = fc.record({ name, there: fc.constantFrom(...FORMS), asked: fc.constantFrom(...FORMS) });

it("finds a file by its path, by the end of that and by some letters, however these are written there and here (#1219)", async () => {
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 2 }), step, fc.boolean(), async (above, file, hasTwin) => {
    const folder = join(root, `${++runs}`), next = inFolder(folder);
    const steps = [...above, { ...file, name: `${file.name}.md` }], written = (which: "there" | "asked", all = steps): string => join(...all.map((one) => one.name.normalize(one[which])));
    const path = join(folder, written("there"));
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "the one");
    // another file whose name is the same but for how its letters are written: a Mac has only one of the two
    const twin = join(path, "..", steps.at(-1)!.name.normalize(file.there === "NFC" ? "NFD" : "NFC")), isTwo = hasTwin && !existsSync(twin);
    if (isTwo) writeFileSync(twin, "the other one");
    const ask = async (address: string, asked: Record<string, string>): Promise<Response> => (await next.fetch(new Request(`http://pc/v1/${address}?${new URLSearchParams(asked)}`)))!;
    // the very one that was asked for comes first
    const wanted = isTwo && file.asked !== file.there ? "the other one" : "the one";
    try {
      for (const asked of [written("asked"), join(folder, written("asked")), `~/${runs}/${written("asked")}`]) {
        const answer = await ask("files", { pane: "p", path: asked, meant: "" });
        expect([asked, answer.status, await answer.text()]).toEqual([asked, 200, wanted]);
      }
      // the page is told where it is, and opens it there
      const at = join(folder, written("asked")), plain = await ask("files", { pane: "p", path: at });
      if (existsSync(at)) expect(await plain.text()).toBe(wanted);
      else expect(((await plain.json()) as { error: { files: string[] } }).error.files.map((one) => one.normalize("NFC"))).toEqual([path.normalize("NFC")]);
      // an agent leaves out the folders before it
      const end = steps.at(-1)!.name.normalize(file.asked), named = await ask("files", { pane: "p", path: join(folder, "gone", end), named: end, ...!isTwo && { meant: "" } });
      if (!isTwo) expect([named.status, await named.text()]).toEqual([200, "the one"]);
      else expect(((await named.json()) as { error: { files: string[] } }).error.files.sort()).toEqual([path, twin].sort());
      const found = await ask("panes/p/files", { named: file.name.normalize(file.asked) });
      expect(((await found.json()) as { files: string[] }).files.map((one) => join(folder, one)).sort()).toEqual([path, ...isTwo ? [twin] : []].sort());
    } finally { rmSync(folder, { recursive: true }); }
  }), { numRuns: 40, examples: [[[{ name: "보고서", there: "NFD", asked: "NFC" }], { name: "요약", there: "NFD", asked: "NFC" }, false], [[], { name: "요약", there: "NFC", asked: "NFD" }, true]] });
});

const MIB = 1024 * 1024, BYTES = Buffer.alloc(9 * MIB);
for (let at = 0; at < BYTES.length; at += 4) BYTES.writeUInt32LE(Math.imul(at, 2_654_435_761) >>> 0, at);
/** A file, how it is asked for, and which bytes of it that means; a null `from` is all of it. */
interface Asked { size: number; download: boolean; from: number | null; to: number }
const file: fc.Arbitrary<Asked> = fc.tuple(fc.oneof(fc.constantFrom(0, 1, MIB, MIB + 1, 3 * MIB, 4 * MIB, 4 * MIB + 1, 9 * MIB), fc.nat(9 * MIB)), fc.boolean(), fc.option(fc.tuple(fc.double({ min: 0, max: 0.99, noNaN: true }), fc.nat(9 * MIB)))).map(([size, download, part]) => {
  const from = part && size > 0 ? Math.floor(size * part[0]) : null;
  return { size, download, from, to: from === null ? size : Math.min(size, from + part![1] + 1) };
});
const asks = ({ download, from, to }: Asked): Request => new Request(`http://pc/v1/files?${new URLSearchParams({ pane: "p", path: "film.bin", ...download && { download: "" } })}`, { headers: from === null ? {} : { range: `bytes=${from}-${to - 1}` } });
const all = (size: number): Asked => ({ size, download: false, from: null, to: size });

// Bun leaves the length of a stream out, so that only its own server shows what becomes of an answer
it.skipIf(WINDOWS)("tells how large a file is, and of up to 4 MiB of it also the length, and gives each byte of what is asked for (#2317)", async () => {
  const folder = join(root, "film"), path = join(folder, "film.bin"), unix = join(root, "ovis.sock"), next = inFolder(folder), server = Bun.serve({ unix, fetch: async (request) => (await next.fetch(request))! });
  mkdirSync(folder);
  try {
    await fc.assert(fc.asyncProperty(file, async (asked) => {
      const { size, from, to } = asked, request = asks(asked), mine = BYTES.subarray(from ?? 0, to);
      writeFileSync(path, BYTES.subarray(0, size));
      const answer = await fetch(request.url, { unix, headers: request.headers }), bytes = Buffer.from(await answer.arrayBuffer());
      expect([answer.status, answer.headers.get("content-range"), bytes.equals(mine)]).toEqual([from === null ? 200 : 206, from === null ? null : `bytes ${from}-${to - 1}/${size}`, true]);
      expect(answer.headers.get("content-disposition")).toEndWith(`; size=${size}`);
      // of more than that Bun tells none: it has to be able to stop
      if (to - (from ?? 0) <= 4 * MIB) expect(answer.headers.get("content-length")).toBe(String(bytes.length));
      // the relay tells it of any, and holds each part that it is given until that is through: many files at once must not fill it
      const relayed = (await next.fetch(asks(asked), undefined, null, true, false, { inParts: true }))!, parts = await Array.fromAsync(relayed.body ?? []);
      expect([relayed.headers.get("content-length"), Buffer.concat(parts).equals(mine), Math.max(0, ...parts.map((one) => one.length)) <= MIB]).toEqual([String(bytes.length), true, true]);
    }), { numRuns: 40, examples: [[all(MIB + 1)], [all(4 * MIB)], [all(9 * MIB)], [{ size: 9 * MIB, download: true, from: 0, to: 3 * MIB }]] });
  } finally { await server.stop(true); }
});

/** When the right to a file ends: `early`, so many turns after it was asked for, or once so many parts of it were read, while the next one `isAwaited` or not. */
type Moment = { early: number } | { early: null; parts: number; isAwaited: boolean };
const moment: fc.Arbitrary<Moment> = fc.oneof(fc.record({ early: fc.nat(30) }), fc.record({ early: fc.constant(null), parts: fc.oneof(fc.nat(3), fc.nat(40)), isAwaited: fc.boolean() }));

it("gives nothing more of a file once the right to it has ended, at whatever moment that is, but for the one piece of 4 MiB at most that was handed over by then (#7788)", async () => {
  const folder = join(root, "over"), path = join(folder, "film.bin"), next = inFolder(folder);
  mkdirSync(folder);
  await fc.assert(fc.asyncProperty(file, fc.boolean(), moment, async (asked, inParts, moment) => {
    writeFileSync(path, BYTES.subarray(0, asked.size));
    const ends = new Set<() => void>(), until: Until = (end) => { ends.add(end); return () => { ends.delete(end); }; }, over = (): void => { for (const end of ends) end(); };
    const answered = next.fetch(asks(asked), until, "phone", true, true, { inParts }), mine = BYTES.subarray(asked.from ?? 0, asked.to);
    if (moment.early !== null) {
      for (let n = 0; n < moment.early; n++) await promises.stat(root);
      over();
    }
    const answer = (await answered)!;
    if (answer.status === 403) return expect([moment.early !== null, (await answer.json() as { error: { code: string } }).error.code, ends.size]).toEqual([true, "revoked", 0]);
    const reader = answer.body?.getReader(), came: Uint8Array[] = [], read = async (): Promise<boolean> => { const part = (await reader?.read())?.value; if (part) came.push(part); return part !== undefined; };
    let isWhole = false, before = 0;
    if (moment.early === null) {
      for (let n = 0; n < moment.parts && !isWhole; n++) isWhole = !await read();
      before = came.length;
      const last = moment.isAwaited && !isWhole ? read() : null;
      over();
      isWhole ||= await last?.then((more) => !more, () => false) ?? false;
    }
    let isCut = false;
    try { while (!isWhole) isWhole = !await read(); } catch { isCut = true; }
    const bytes = Buffer.concat(came), isMore = came.length > before;
    // whoever has a part of it is told that it is not all
    expect(bytes.equals(isCut ? mine.subarray(0, bytes.length) : mine)).toBe(true);
    if (isMore) expect([isCut, mine.length <= (inParts ? MIB : 4 * MIB)]).toEqual([false, true]);
    // nobody listens for it any more, and the file is closed
    const open = (): string[] => readdirSync("/proc/self/fd").filter((fd) => { try { return readlinkSync(`/proc/self/fd/${fd}`) === path; } catch { return false; } });
    if (process.platform === "linux") for (let tries = 0; open().length > 0; tries++) { expect(tries).toBeLessThan(20_000); await promises.stat(root); }
    expect(ends.size).toBe(0);
  }), { numRuns: 100, examples: [[all(9 * MIB), false, { early: null, parts: 1, isAwaited: false }], [{ ...all(9 * MIB), download: true }, false, { early: null, parts: 3, isAwaited: true }], [{ size: 9 * MIB, download: false, from: 0, to: 9 * MIB }, false, { early: null, parts: 0, isAwaited: true }], [all(9 * MIB), true, { early: null, parts: 2, isAwaited: true }], [all(3 * MIB), true, { early: null, parts: 1, isAwaited: false }], [all(9 * MIB), false, { early: 0 }]] });
});
