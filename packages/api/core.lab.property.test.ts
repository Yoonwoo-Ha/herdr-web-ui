import { expect, it } from "bun:test";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { extname, join } from "node:path";
import { fc } from "../protocol/property.test-helpers.ts";
import { Lab } from "./core-lab.fixture.ts";
import { createNext, type Next, type Until } from "./index.ts";
import { truly } from "./upload.ts";

const name: fc.Arbitrary<string> = fc.oneof(fc.constantFrom("shot.png", "사진 1.png", "a'b \"c\" $HOME.jpg", "../../.ssh/config", ".env", "two\nlines.txt", "", "-n", `${"긴 이름 ".repeat(60)}.pdf`), fc.string({ maxLength: 12, unit: "grapheme" }));
/** How it is sent: all of it at once, or in pieces that end at these parts of it, each of which may come twice, as after an answer that was lost. */
type How = "at once" | { to: number; twice: boolean }[];
const sent: fc.Arbitrary<How> = fc.oneof(fc.constant("at once" as const), fc.array(fc.record({ to: fc.double({ min: 0, max: 1, noNaN: true }), twice: fc.boolean() }), { maxLength: 4 }));
/** So many bytes, others in each part that goes there by itself. */
const bytesOf = (size: number): Uint8Array<ArrayBuffer> => new Uint8Array(size).map((_, at) => at % 251);

async function send(next: Next, name: string, bytes: Uint8Array<ArrayBuffer>, how: How, until?: Until): Promise<{ path?: string }> {
  const post = async (what: string, query: Record<string, string>, body: Uint8Array<ArrayBuffer> | null = null): Promise<{ path?: string }> => {
    const answer = (await next.fetch(new Request(`http://pc/v1/panes/t1/${what}?${new URLSearchParams({ name, ...query })}`, { method: "POST", body }), until))!, said = await answer.text();
    if (!answer.ok) throw new Error(`${answer.status} ${said}`);
    return JSON.parse(said) as { path?: string };
  };
  if (how === "at once") return await post("files", {}, bytes);
  const its = { of: crypto.randomUUID(), by: "window", sum: "", size: String(bytes.length) }, ends = [...new Set([...how.map(({ to }) => Math.floor(to * bytes.length)), bytes.length])].sort((a, b) => a - b);
  let last = await post("pieces", its), at = 0;
  for (const [n, end] of ends.entries()) {
    for (let times = how[n]?.twice ? 2 : 1; times > 0; times--) last = await post("pieces", { ...its, at: String(at) }, bytes.slice(at, end));
    at = end;
  }
  return last;
}

it.skipIf(process.platform === "win32")("hands a file for a pane on another machine to that machine, once and whole, where its programs find it, and keeps nothing of it here (#4926)", async () => {
  using lab = new Lab();
  const next = createNext(lab.runtime);
  try {
    await fc.assert(fc.asyncProperty(name, /* so many bytes, or these */ fc.oneof(fc.nat({ max: 5_000 }), fc.uint8Array({ maxLength: 2_000 })), sent, async (name, file, how) => {
      const bytes = typeof file === "number" ? bytesOf(file) : new Uint8Array(file);
      for (const before of readdirSync(lab.files)) rmSync(join(lab.files, before));
      const { path } = await send(next, name, bytes, how);
      expect([path === undefined ? undefined : readFileSync(path).equals(bytes), readdirSync(lab.files).map((name) => join(lab.files, name)), readdirSync(lab.folder)]).toEqual([true, [path!], []]);
      // an agent knows a picture by the end of its name, which says what it is as on this PC
      if (/^\.(?:png|jpg|pdf|txt)$/.test(extname(name))) expect(extname(path!)).toBe(extname((await truly(name, new Blob([bytes]).stream()))[0]));
    }), { numRuns: 60, examples: [
      ["shot.png", new Uint8Array([1, 2, 3]), "at once"], ["shot.png", new Uint8Array([1, 2, 3]), [{ to: 0.5, twice: true }]],
      // a phone calls it by another kind than it is
      ["shot.png", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "at once"],
      // more than herdr-core takes at once
      ["film.mp4", 8 * 1024 * 1024 + 5, []], ["film.mp4", 20_000_000, "at once"],
    ] });
  } finally { await next.stop(); }
});

const LARGE = 8 * 1024 * 1024 + 5;
/** At which question to that machine something happens: it refuses that one, or the device that sends the file may not any more. Those it was given before are known, and so is the one that puts them together. */
const trouble = fc.record({ at: fc.nat({ max: 4 }), is: fc.constantFrom("refused" as const, "not allowed any more" as const) });

it.skipIf(process.platform === "win32")("leaves nothing on another machine of a file that it did not get whole, or whose sender may not send it any more, and names none there (#4926)", async () => {
  using lab = new Lab();
  const next = createNext(lab.runtime);
  try {
    await fc.assert(fc.asyncProperty(fc.oneof({ weight: 9, arbitrary: fc.nat({ max: 5_000 }) }, { weight: 1, arbitrary: fc.constant(LARGE) }), fc.constantFrom<How[]>("at once", []), trouble, async (size, how, { at, is }) => {
      for (const before of readdirSync(lab.files)) rmSync(join(lab.files, before));
      let asked = 0, ends = (): void => {};
      lab.hears = ({ method }) => {
        if ((method !== "terminal.put" && method !== "machine.exec") || asked++ !== at) return;
        if (is === "refused") return "refuses";
        ends();
      };
      const path = await send(next, "film.mp4", bytesOf(size), how, (end) => { ends = end; return () => {}; }).then(({ path }) => path, () => undefined);
      expect([path === undefined, readdirSync(lab.files).length]).toEqual(asked > at ? [true, 0] : [false, 1]);
      // what is there of it is taken away, and nothing else is asked for any more
      if (asked > at) expect(asked - at - 1).toBeLessThanOrEqual(1);
    }), { numRuns: 40, examples: [
      // the second part is refused, and the access ends with the last one or while they are put together
      [LARGE, "at once", { at: 1, is: "refused" }], [LARGE, "at once", { at: 1, is: "not allowed any more" }], [LARGE, [], { at: 2, is: "not allowed any more" }], [5, "at once", { at: 0, is: "not allowed any more" }],
    ] });
  } finally { lab.hears = () => {}; await next.stop(); }
});

it.skipIf(process.platform === "win32")("waits no longer for a file that falls silent on its way to another machine, once its sender may not send it any more (#4926)", async () => {
  using lab = new Lab();
  const next = createNext(lab.runtime);
  try {
    await fc.assert(fc.asyncProperty(fc.constantFrom("shot.png", "notes.txt"), fc.array(fc.nat({ max: 3_000 }), { maxLength: 3 }), async (name, parts) => {
      let ends = (): void => {}, isLeft = false;
      // it has sent these, and says nothing more
      const body = new ReadableStream<Uint8Array>({ pull(to) { const size = parts.shift(); if (size === undefined) { setTimeout(() => { ends(); }, 1); return new Promise(() => {}); } to.enqueue(new Uint8Array(size + 1)); }, cancel() { isLeft = true; } }, { highWaterMark: 0 });
      const answer = next.fetch(new Request(`http://pc/v1/panes/t1/files?name=${name}`, { method: "POST", body }), (end) => { ends = end; return () => {}; });
      expect(await Promise.race([answer.then((answer) => answer!.status), Bun.sleep(2_000).then(() => "nobody answers")])).toBe(403);
      expect([isLeft, readdirSync(lab.files)]).toEqual([true, []]);
    }), { numRuns: 20 });
  } finally { await next.stop(); }
});
