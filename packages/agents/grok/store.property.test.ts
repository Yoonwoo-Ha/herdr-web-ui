import { BinaryWriter, WireType } from "@bufbuild/protobuf/wire";
import { Database } from "bun:sqlite";
import { afterAll, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import type { Entry } from "../../wire/v1.ts";
import { agentOf } from "../index.ts";
import { PAGE } from "../jsonl.ts";
import capture from "./recordings/2.0.13-store.json";

const records = agentOf("grok")!.records!, root = mkdtempSync(join(tmpdir(), "grok-stores-"));
afterAll(() => rmSync(root, { recursive: true }));

/** A message as Grok writes its pieces: text and other messages by their numbers, or a number. */
function message(...fields: (readonly [number: number, value: string | Uint8Array | number])[]): Uint8Array {
  const writer = new BinaryWriter();
  for (const [number, value] of fields) if (typeof value === "number") writer.tag(number, WireType.Varint).uint64(value); else writer.tag(number, WireType.LengthDelimited).bytes(typeof value === "string" ? new TextEncoder().encode(value) : value);
  return writer.finish();
}

type Step = { says: string } | { reads: string; found: string | null } | { does: true };
interface Turn { asks: string; steps: Step[]; done: boolean }
/** A conversation of Grok 2 in a store of its own, written anew as often as something changes in it. */
class Store {
  readonly record: string;
  readonly #db: Database;
  readonly #kept = new Set<string>();
  constructor(readonly id: string) {
    this.record = join(root, id, "session.sqlite");
    mkdirSync(dirname(this.record), { recursive: true });
    this.#db = new Database(this.record);
    this.#db.run("PRAGMA synchronous = OFF");
    this.#db.run("CREATE TABLE ItemTable (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
    this.#db.run("CREATE TABLE cursorDiskKV (key TEXT UNIQUE ON CONFLICT REPLACE, value BLOB)");
  }
  keeps(key: string, value: unknown): void { this.#db.run("INSERT INTO ItemTable VALUES (?, ?)", [`agentHost:${key}`, JSON.stringify(value)]); }
  piece(bytes: Uint8Array, hex = new Bun.CryptoHasher("sha256").update(bytes).digest("hex")): Uint8Array {
    if (!this.#kept.has(hex)) this.#db.run("INSERT INTO cursorDiskKV VALUES (?, ?)", [`agentKv:blob:${hex}`, bytes]);
    this.#kept.add(hex);
    return Buffer.from(hex, "hex");
  }
  stands(turns: readonly Turn[]): void {
    const time = Date.UTC(2026, 11, 6), ids = turns.map(({ asks, steps, done }, n) => {
      const at = time + n * 60_000, prompt = this.piece(message([1, asks], [2, `m${n}`], [25, at]));
      const all = steps.map((step, i) => this.piece("says" in step ? message([1, message([1, step.says], [2, at + i], [3, at + i + 1])])
        : message([2, message("reads" in step ? [8, message([1, message([1, step.reads])], ...step.found === null ? [] : [[2, message([1, message([1, step.found])])] as const])] : [1, message([1, message([1, "ls"])])], [57, `call_${n}_${i}`], [59, at + i], ...!("reads" in step) || step.found !== null ? [[60, at + i + 1] as const] : [])])));
      return this.piece(message([1, message([1, prompt], ...all.map((id) => [2, id] as const), [3, `t${n}`], [17, message([1, `t${n}`], [2, done ? 2 : 1], [3, at])])]));
    });
    // beside its turns a root names what the model is given, which nobody said
    const own = this.piece(new TextEncoder().encode(JSON.stringify({ role: "user", content: "Nobody said this" })));
    this.keeps("sessionManifest", { sessionId: this.id, origin: "host-native", manifestVersion: 1, latestRootBlobIdHex: Buffer.from(this.piece(message([1, own], ...ids.map((id) => [8, id] as const)))).toString("hex") });
  }
  [Symbol.dispose](): void { this.#db.close(); }
}

const words = fc.oneof(fc.string({ minLength: 1, maxLength: 30 }), fc.constantFrom("Look:\n\n```ts\nlet a\n```", "빌드해 줘")).map((text) => text.trim()).filter(Boolean);
const step: fc.Arbitrary<Step> = fc.oneof(fc.record({ says: words }), fc.record({ reads: fc.stringMatching(/^\/[a-z]{1,8}\.ts$/), found: fc.option(words) }), fc.constant({ does: true as const }));
/** What comes next in a conversation: one more step of the answer or many, its end, a new message, or somebody goes back to before one. */
const next = fc.oneof({ weight: 5, arbitrary: fc.record({ step }) }, { weight: 1, arbitrary: fc.record({ many: fc.integer({ min: 2, max: 2 * PAGE }) }) }, { weight: 2, arbitrary: fc.constant({ ends: true as const }) }, { weight: 3, arbitrary: fc.record({ asks: words }) }, { weight: 1, arbitrary: fc.record({ back: fc.nat({ max: 3 }) }) });

const seenIn = (entries: readonly Entry[]): unknown[][] => entries.map((entry) => entry.type === "tool" ? ["tool", entry.summary, entry.ok] : [entry.type, "text" in entry ? entry.text : ""]);
const seenOf = (turns: readonly Turn[]): unknown[][] => turns.flatMap(({ asks, steps }) => [["user", asks], ...steps.map((step) => "says" in step ? ["text", step.says] : "reads" in step ? ["tool", step.reads, step.found === null ? null : true] : ["tool", "tool", true])]);

let made = 0;
it("shows a conversation of Grok 2 out of its store, page by page and as it goes on, the same to who has followed it as to who comes later, also where somebody went back in it (#6602, #6617)", async () => {
  await fc.assert(fc.asyncProperty(words, fc.array(next, { maxLength: 40 }), fc.integer({ min: 1, max: 5 }), async (asks, all, often) => {
    using store = new Store(`s${++made}`);
    let turns: Turn[] = [{ asks, steps: [], done: false }], view: Entry[] = [], after: string | null = null;
    store.keeps("turnModel", { modelId: "grok-4.7", parameters: [] });
    const look = async (): Promise<void> => {
      store.stands(turns);
      const more = after === null ? null : await records.read(store.record, { after, files: true }), page = more ?? (await records.read(store.record, { files: true }))!;
      if (!more) view = [];
      for (const entry of page.entries) { const at = view.findIndex(({ id }) => id === entry.id); if (at < 0) view.push(entry); else view[at] = entry; }
      ({ after } = page);
      // pages before the newest one are read as somebody scrolls up
      const whole = [...page.entries];
      for (let { before } = more ? { before: null } : page; before !== null;) { const older = (await records.read(store.record, { before }))!; expect(older.entries.length).toBeLessThanOrEqual(PAGE); whole.unshift(...older.entries); view.unshift(...older.entries); ({ before } = older); }
      expect(seenIn(view)).toEqual(seenOf(turns));
      if (!more) expect(seenIn(whole)).toEqual(seenOf(turns));
    };
    for (const [n, one] of all.entries()) {
      const last = turns.at(-1)!;
      if ("step" in one) turns = [...turns.slice(0, -1), { ...last, steps: [...last.steps, one.step], done: false }];
      else if ("many" in one) turns = [...turns.slice(0, -1), { ...last, steps: [...last.steps, ...Array.from({ length: one.many }, (_, i): Step => i % 2 ? { does: true } : { says: `Step ${i}` })], done: false }];
      // a tool that has not answered does by the time that its turn is over
      else if ("ends" in one) turns = [...turns.slice(0, -1), { ...last, steps: last.steps.map((step) => "reads" in step ? { ...step, found: step.found ?? "late" } : step), done: true }];
      else if ("asks" in one) turns = [...turns, { asks: one.asks, steps: [], done: false }];
      else turns = turns.slice(0, Math.max(1, turns.length - one.back));
      if (n % often === 0) await look();
    }
    await look();
    const { entries, runs } = (await records.read(store.record))!, tool = entries.findLast((entry) => entry.type === "tool" && entry.summary.startsWith("/")), read = turns.flatMap(({ steps }) => steps).findLast((step) => "reads" in step);
    expect(runs).toEqual({ model: { id: "grok-4.7", name: "grok-4.7" } });
    if (tool && read && "reads" in read) expect(await records.detail(store.record, tool.id)).toMatchObject({ given: { path: read.reads }, answer: read.found });
    // what runs behind its turn nobody has found in there yet: so nobody says that nothing does
    expect((await records.work!(store.record)).goesOn().background).toBe("unknown");
    const mark = await records.mark(store.record);
    store.stands([...turns, { asks: "One more", steps: [], done: false }]);
    expect(await records.mark(store.record)).not.toBe(mark);
  }), { numRuns: 60, examples: [["sample prompt", [{ step: { says: "I will read it." } }, { step: { reads: "/sample.ts", found: "local sample file" } }, { step: { says: "sample response" } }, { ends: true }, { asks: "second question" }, { step: { says: "sample response" } }, { ends: true }, { back: 1 }], 1], ["One", [{ asks: "Two" }, { back: 1 }], 1]] });
});

it("reads the store that Grok 2.0.13 wrote", async () => {
  using store = new Store(capture.manifest.sessionId);
  store.keeps("sessionManifest", capture.manifest);
  store.keeps("turnModel", capture.model);
  for (const [hex, bytes] of Object.entries(capture.blobs)) store.piece(Buffer.from(bytes, "base64"), hex);
  const { entries, runs } = (await records.read(store.record))!;
  expect(seenIn(entries)).toEqual([["user", "sample prompt"], ["text", "I will read it."], ["tool", expect.stringMatching(/\/cwd\/sample\.txt$/), true], ["text", "sample response"], ["user", "second question"], ["text", "sample response"]]);
  expect(entries.every(({ at }) => at !== null && at > Date.UTC(2026, 11, 12))).toBe(true);
  expect([runs?.model?.name, await records.first!(store.record), await records.about(store.record)]).toEqual(["local", "sample prompt", null]);
  expect(await records.detail(store.record, entries[2]!.id)).toMatchObject({ answer: "local sample file" });
  store.keeps("sessionManifest", { ...capture.manifest, latestRootBlobIdHex: capture.previousRoot });
  expect((await records.read(store.record))!.entries).toEqual(entries.slice(0, 4));
});
