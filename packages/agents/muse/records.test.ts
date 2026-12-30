import { afterAll, expect, it } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { records } from "./records.ts";

const recorded = (name: string): string[] => readFileSync(new URL(`recordings/${name}.jsonl`, import.meta.url), "utf8").split(/(?<=\n)/);
const root = realpathSync(mkdtempSync(join(tmpdir(), "muse-records-")));
afterAll(() => { rmSync(root, { recursive: true, force: true }); });
let made = 0;
/** A conversation's folder, with what is said in it. */
const conversation = (lines: readonly string[]): { folder: string; record: string } => {
  const folder = join(root, String(++made)), record = join(folder, "session.jsonl");
  mkdirSync(folder); writeFileSync(record, lines.join(""));
  return { folder, record };
};
const said = async (record: string): Promise<string[]> => (await records.read(record))!.entries.flatMap((entry) => entry.type === "user" ? [entry.text] : []);

it("takes back a message that was stopped before any word, also from who has read it", async () => {
  const lines = recorded("1.5.5-talk"), out = lines.findIndex((line) => line.includes('"run_retracted"')), { record } = conversation(lines.slice(0, out));
  const { after } = (await records.read(record))!;
  expect((await said(record)).slice(-2)).toEqual(["Only rye, please", "Wait, not that"]);
  appendFileSync(record, lines[out]!);
  expect(await records.read(record, { after })).toBeNull();
  expect((await said(record)).at(-1)).toBe("Only rye, please");
  appendFileSync(record, lines.slice(out + 1).join(""));
  expect(await said(record)).not.toContain("Wait, not that");
});

it("tells a message with a picture once, and finds the picture beside the record", async () => {
  const { folder, record } = conversation(recorded("1.5.5-talk")), entries = (await records.read(record))!.entries.filter((entry) => entry.type === "user" && entry.text.includes("picture"));
  expect(entries).toMatchObject([{ text: "What is on this picture? [Image #1]", pictures: 1 }]);
  const digest = /"digest":"([\da-f]{64})"/.exec(readFileSync(record, "utf8"))![1]!, place = join(folder, "input-assets", "v1", "sha256", digest.slice(0, 2));
  mkdirSync(place, { recursive: true }); writeFileSync(join(place, digest), "drawn");
  expect(await records.picture!(record, entries[0]!.id, 0)).toEqual({ type: "image/png", data: Buffer.from("drawn").toString("base64") });
});

it("takes the whole paths of an edit from the file beside the record, and from none of another conversation or behind a link", async () => {
  const lines = recorded("1.5.5-talk"), own = String(JSON.parse(lines.find((line) => line.includes("tool_patch.json"))!).stream.id), other = "01a2c538-0540-79b0-b083-eb28c83605ec", day = join(root, "sessions", "2026", "12", "30");
  const inside = (id: string): string => { const folder = join(day, id, "tool-outputs", "run-1"); mkdirSync(folder, { recursive: true }); return join(folder, "call_1-tool_patch.json"); };
  const changed = async (path: string): Promise<unknown[]> => {
    const { record } = conversation(lines.map((line) => line.replace(/"path":"[^"]*-tool_patch\.json"/, `"path":${JSON.stringify(path)}`)));
    return (await records.read(record, { files: true }))!.entries.filter(({ type }) => type === "files");
  };
  const text = JSON.stringify({ files: [{ path: "/home/sam/bakery/price.ts", hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-export const price = 3;", "+export const price = 4;"] }] }] });
  const elsewhere = join(root, "elsewhere-tool_patch.json"), link = join(dirname(inside(own)), "link-tool_patch.json");
  for (const path of [inside(own), inside(other), elsewhere]) writeFileSync(path, text);
  symlinkSync(elsewhere, link);
  expect(await changed(inside(own))).toMatchObject([{ changed: ["/home/sam/bakery/price.ts"], lines: [{ added: 1, removed: 1 }] }]);
  for (const path of [inside(other), elsewhere, link, join(dirname(inside(own)), "gone-tool_patch.json"), `${dirname(inside(own))}/../../../${other}/tool-outputs/run-1/call_1-tool_patch.json`]) expect([path, await changed(path)]).toEqual([path, []]);
});

it("keeps what was said before a side chat out of it", async () => {
  expect(await said(conversation(recorded("1.5.5-side")).record)).toEqual(["What is a sourdough?"]);
});

it("knows a helper and its record", async () => {
  const { folder, record } = conversation(recorded("1.5.5-talk")), tasks = (await records.work!(record, true)).tasks(), helper = tasks.find(({ kind }) => kind === "helper")!;
  expect(helper).toMatchObject({ title: "Count the rolls on the shelf", state: "done" });
  expect(await records.helper!(record, helper.id)).toBeNull();
  const child = join(folder, "subagent", /"child_session_id":"([\da-f-]{36})"/.exec(readFileSync(record, "utf8"))![1]!);
  mkdirSync(child, { recursive: true }); writeFileSync(join(child, "session.jsonl"), "");
  expect(await records.helper!(record, helper.id)).toBe(join(child, "session.jsonl"));
});

it("says that a turn was cut off where its program ended in the midst of it", async () => {
  const { entries, runs } = (await records.read(conversation(recorded("1.5.5-cut")).record))!;
  expect([entries.at(-1), runs?.over]).toMatchObject([{ type: "note", of: "cut" }, true]);
});

it("knows a call that did not do its work by its answer, whoever refused it", async () => {
  const lines = recorded("1.5.5-refused"), refused = "Auto-review refused this action: ", told = async (answer?: string): Promise<unknown[]> => {
    const { record } = conversation(answer === undefined ? lines : lines.map((line) => line.replace(/"text":"Auto-review refused[^"]*"/, `"text":${JSON.stringify(answer)}`)));
    return (await records.read(record))!.entries.flatMap((entry) => entry.type === "tool" ? [entry.ok] : []);
  };
  expect(lines.join("")).toContain(refused);
  expect(await told()).toEqual([false, false]);
  for (const answer of ["tool denied: approval aborted", "tool failed: no such file", "tool cancelled"]) expect(await told(answer)).toEqual([false, false]);
  expect(await told(`It says: ${refused}no`)).toEqual([true, true]);
});

it("knows what it goes on for by itself, and how that stands", async () => {
  expect((await records.work!(conversation(recorded("1.5.5-rewound")).record, true)).goal).toMatchObject({ text: "Bake ten loaves", state: "paused" });
});
