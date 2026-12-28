import { afterAll, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sides } from "./sides.ts";

const root = mkdtempSync(join(tmpdir(), "ovis-omp-sides-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

// as omp 18.14 keeps them (packages/coding-agent/src/session/btw-history.ts), with made-up words
const said = (question: string, at: number, more = {}) => ({ question, answer: `About ${question}`, status: "complete", createdAt: at, updatedAt: at + 1_000, ...more });
const topic = (id: string, at: number, more = {}) => ({ ...said(id, at), id, leafId: null, ...more });
function conversation(name: string): { record: string; folder: string; save: (topic: object, file?: string) => void } {
  const record = join(root, `${name}.jsonl`), folder = join(root, name, "btw-history");
  mkdirSync(folder, { recursive: true });
  return { record, folder, save: (topic, file = `entry-${(topic as { id: string }).id}.json`) => writeFileSync(join(folder, file), JSON.stringify(topic)) };
}

it("tells what was asked beside a conversation, the newest first, by its title and with what was asked after it", async () => {
  const { record, folder, save } = conversation("told");
  save(topic("old", 1_000, { images: [{ data: "AAAA" }], followUps: [said("and then", 2_000), said("now", 3_000, { answer: "", status: "running" })] }));
  save(topic("new", 9_000, { status: "error", error: "refused" }));
  writeFileSync(join(folder, "entry-old.title"), "Rounding\n");
  expect(await sides(record)).toEqual({ sides: [
    { id: "new", title: null, question: "new", answer: "About new", state: "error", at: 9_000, error: "refused", more: [] },
    { id: "old", title: "Rounding", question: "old", answer: "About old", state: "complete", at: 1_000, more: [{ question: "and then", answer: "About and then", state: "complete", at: 2_000 }, { question: "now", answer: "", state: "running", at: 3_000 }] },
  ] });
  save(topic("new", 9_000, { answer: "It worked the second time" }));
  expect((await sides(record)).sides[0]).toMatchObject({ state: "complete", answer: "It worked the second time" });
});

it("takes nothing that omp itself would not: another name, other fields, a helper's, a link, a folder that is one", async () => {
  const { record, folder, save } = conversation("others");
  save(topic("kept", 1));
  save(topic("renamed", 2), "entry-other.json");
  save(topic("thinks", 3, { status: "thinking" }));
  save(topic("extra", 4, { surprise: true }));
  writeFileSync(join(folder, "entry-broken.json"), "{");
  mkdirSync(join(folder, "sessions"));
  save(topic("helper", 5), "sessions/entry-helper.json");
  writeFileSync(join(root, "outside.json"), JSON.stringify(topic("linked", 6)));
  symlinkSync(join(root, "outside.json"), join(folder, "entry-linked.json"));
  expect((await sides(record)).sides.map(({ id }) => id)).toEqual(["kept"]);
  mkdirSync(join(root, "elsewhere"));
  symlinkSync(folder, join(root, "elsewhere", "btw-history"));
  expect(await sides(join(root, "elsewhere.jsonl"))).toEqual({ sides: [] });
  expect(await sides(join(root, "never.jsonl"))).toEqual({ sides: [] });
});

it("says that there are more than it tells", async () => {
  const many = conversation("many"), long = conversation("long");
  for (let i = 0; i <= 100; i++) {
    many.save(topic(`n${i}`, 1_000 + i));
    utimesSync(join(many.folder, `entry-n${i}.json`), i + 1, i + 1);
  }
  const told = await sides(many.record);
  expect([told.sides.length, told.sides[0]!.id, told.sides.at(-1)!.id, told.more]).toEqual([100, "n100", "n1", true]);
  for (let i = 0; i < 4; i++) long.save(topic(`w${i}`, i, { answer: "a".repeat(400_000) }));
  expect(await sides(long.record)).toMatchObject({ sides: [{ id: "w3" }, { id: "w2" }], more: true });
});

it("leaves out what is too long and no other, and says so of a title too", async () => {
  const { record, save } = conversation("longest");
  save(topic("short", 1));
  save(topic("huge", 2, { answer: "a".repeat(1_100_000) }));
  expect(await sides(record)).toMatchObject({ sides: [{ id: "short" }], more: true });
  const titled = conversation("titled");
  titled.save(topic("one", 1));
  for (const [length, title] of [[300, "t".repeat(300)], [301, "t".repeat(300)], [5_000, null]] as const) {
    writeFileSync(join(titled.folder, "entry-one.title"), "t".repeat(length));
    expect(await sides(titled.record)).toEqual({ sides: [expect.objectContaining({ id: "one", title })], ...length > 300 && { more: true } });
  }
});

// nothing is shut to root
it.skipIf(process.getuid?.() === 0)("keeps what it told while a file or the folder cannot be read, and reads it once it can", async () => {
  const { record, folder, save } = conversation("shut"), file = join(folder, "entry-one.json");
  save(topic("one", 1));
  const first = await sides(record);
  expect(first.sides).toHaveLength(1);
  save(topic("one", 1, { answer: "Another answer" }));
  chmodSync(file, 0);
  expect(await sides(record)).toEqual(first);
  chmodSync(folder, 0o300);
  expect(await sides(record)).toEqual(first);
  chmodSync(folder, 0o700);
  chmodSync(file, 0o600);
  expect((await sides(record)).sides[0]!.answer).toBe("Another answer");
});
