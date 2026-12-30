import { afterAll, expect, it, setSystemTime } from "bun:test";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Entry } from "../../wire/v1.ts";
import { records } from "./records.ts";

const folder = mkdtempSync(join(tmpdir(), "codex-segments-"));
afterAll(() => rmSync(folder, { recursive: true }));

const BACK = "Conversation reverted to this point", THREAD = "01a2bafa-662b-77b2-8bff-916be58afbb1", OTHER = "01a2bafa-662b-77b2-8bff-000000000001";
let homes = 0, clock = Date.parse("2026-12-29T03:00:00Z");
/** A home of Codex, in which each rollout begins at the ordinal where it goes on. */
function home() {
  const root = join(folder, `home-${homes++}`), day = join(root, "sessions/2026/12/29"), files = new Map<string, { path: string; id: string; first: number; lines: string[] }>();
  mkdirSync(day, { recursive: true });
  const line = (type: string, payload: object): string => `${JSON.stringify({ timestamp: new Date(clock += 1_000).toISOString(), type, payload })}\n`;
  const write = (name: string): void => { const { path, lines } = files.get(name)!; writeFileSync(path, lines.join("")); };
  const it = {
    root, path: (name: string) => files.get(name)!.path,
    /** Where a rollout ends just now, as `history_base` says it: of one that itself goes on from another by its own id. */
    place: (name: string) => { const file = files.get(name)!, lines = file.lines.length; return { thread_id: file.id, end_ordinal_exclusive: file.first + lines, end_byte_offset: Buffer.byteLength(file.lines.slice(0, lines).join("")) }; },
    begin(name: string, base?: object, meta: object = {}, thread = THREAD): string {
      const piece = `01a2bfd6-4a2b-7fd0-a521-${String(files.size).padStart(12, "0")}`, path = join(day, `rollout-2026-12-29T12-00-${String(files.size).padStart(2, "0")}-${thread}${base ? `_${piece}` : ""}.jsonl`);
      files.set(name, { path, id: base ? piece : thread, first: Number((base as { end_ordinal_exclusive?: number })?.end_ordinal_exclusive) || 0, lines: [line("session_meta", { id: thread, ...base && { history_base: base }, ...meta })] });
      write(name);
      return path;
    },
    add(name: string, ...told: [type: string, payload: object][]) { files.get(name)!.lines.push(...told.map(([type, payload]) => line(type, payload))); write(name); return files.get(name)!.lines.length; },
    /** A question and its answer. */
    turn: (name: string, asked: string, answer = `${asked}!`) => it.add(name, ["event_msg", { type: "task_started" }], ["response_item", { type: "message", role: "user", content: [{ type: "input_text", text: asked }] }],
      ["response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] }], ["event_msg", { type: "task_complete" }]),
    /** One that somebody stopped on its way. */
    stopped: (name: string, asked: string) => it.add(name, ["event_msg", { type: "task_started" }], ["response_item", { type: "message", role: "user", content: [{ type: "input_text", text: asked }] }], ["event_msg", { type: "turn_aborted", reason: "interrupted" }]),
  };
  return it;
}
const words = (entries: readonly Entry[]): string[] => entries.map((entry) => "text" in entry ? entry.text ?? "" : entry.type);
/** All of a conversation, page by page, as somebody reads who scrolls to its beginning. */
async function whole(record: string): Promise<{ entries: Entry[]; pages: number }> {
  let page = (await records.read(record, { files: true }))!, pages = 1;
  const entries = [...page.entries];
  for (; page.before !== null; pages++) { page = (await records.read(record, { before: page.before, files: true }))!; entries.unshift(...page.entries); }
  expect(new Set(entries.map(({ id }) => id)).size).toBe(entries.length);
  return { entries, pages };
}

it("tells what was said before somebody went back, up to there, and writes into no rollout", async () => {
  const codex = home(), root = codex.begin("root");
  for (const asked of ["one", "two", "three"]) codex.turn("root", asked);
  const place = codex.place("root");
  codex.stopped("root", "taken back");
  // stopped alone takes nothing back
  expect(words((await whole(root)).entries)).toEqual(["one", "one!", "two", "two!", "three", "three!", "taken back", "Conversation interrupted"]);
  const next = codex.begin("next", place), before = [root, next].map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs]);
  expect(words((await whole(next)).entries)).toEqual(["one", "one!", "two", "two!", "three", "three!", BACK]);
  expect([root, next].map((path) => [readFileSync(path, "utf8"), statSync(path).mtimeMs])).toEqual(before);
  codex.turn("next", "four");
  const { entries } = (await records.read(next))!, times = entries.flatMap(({ at }) => at ?? []);
  expect(words(entries)).toEqual(["one", "one!", "two", "two!", "three", "three!", BACK, "four", "four!"]);
  expect(times).toEqual(times.toSorted((a, b) => a - b));
  // its screen shows those lines too, and by them it is known
  expect(await records.known!(next)).toEqual(["one", "one!", "two", "two!", "three", "three!", "four", "four!"]);
});

it("follows as often as somebody went back, whichever rollout they went back into", async () => {
  const codex = home();
  codex.begin("root");
  codex.turn("root", "one");
  const afterOne = codex.place("root");
  codex.turn("root", "two");
  codex.begin("a", codex.place("root"));
  codex.turn("a", "three");
  const inA = codex.place("a");
  codex.turn("a", "gone");
  codex.begin("b", inA);
  codex.stopped("b", "stopped");
  // twice in a row, with nothing said between
  codex.begin("c", codex.place("b"));
  const d = codex.begin("d", codex.place("c"));
  codex.turn("d", "four");
  expect(words((await whole(d)).entries)).toEqual(["one", "one!", "two", "two!", BACK, "three", "three!", BACK, "stopped", "Conversation interrupted", BACK, BACK, "four", "four!"]);
  // as long as each other, these are not the same
  const twins = [codex.begin("twin", codex.place("c")), codex.begin("other", codex.place("c"))];
  expect(new Set(twins.map((path) => statSync(path).size)).size).toBe(1);
  expect(new Set(await Promise.all(twins.map((path) => records.mark(path)))).size).toBe(2);
  // past all of these, into the first one
  const e = codex.begin("e", afterOne);
  codex.turn("e", "five");
  expect(words((await whole(e)).entries)).toEqual(["one", "one!", BACK, "five", "five!"]);
});

it("tells it page by page over the files, and each entry's own detail and picture", async () => {
  const codex = home(), png = "data:image/png;base64,iVBORw0KGgo=";
  codex.begin("root");
  codex.add("root", ["response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "look" }, { type: "input_image", image_url: png }] }]);
  codex.add("root", ["response_item", { type: "function_call", call_id: "c1", name: "exec_command", arguments: '{"cmd":"ls"}' }], ["response_item", { type: "function_call_output", call_id: "c1", output: "first" }]);
  for (let i = 0; i < 90; i++) codex.turn("root", `r${i}`, "x".repeat(8_000));
  codex.begin("a", codex.place("root"));
  for (let i = 0; i < 90; i++) codex.turn("a", `a${i}`, "y".repeat(8_000));
  const b = codex.begin("b", codex.place("a"));
  codex.add("b", ["response_item", { type: "function_call", call_id: "c1", name: "exec_command", arguments: '{"cmd":"pwd"}' }], ["response_item", { type: "function_call_output", call_id: "c1", output: "last" }]);
  const { entries, pages } = await whole(b), mine = words(entries).filter((text) => /^[ra]\d+$/.test(text));
  expect(pages).toBeGreaterThan(4);
  expect(mine).toEqual(["r", "a"].flatMap((sign) => Array.from({ length: 90 }, (_, i) => `${sign}${i}`)));
  const tools = entries.filter(({ type }) => type === "tool");
  expect(await Promise.all(tools.map(async ({ id }) => (await records.detail(b, id))!.answer))).toEqual(["first", "last"]);
  expect(await records.picture!(b, entries[0]!.id, 0)).toMatchObject({ type: "image/png" });
  // an entry of no file of it
  expect(await records.detail(b, "nobody~12.0")).toBeNull();
});

it("goes on by no place of the rollout before, though the conversation is called the same", async () => {
  const codex = home(), root = codex.begin("root");
  codex.turn("root", "one");
  const place = codex.place("root");
  codex.turn("root", "gone");
  const stale = (await records.read(root))!, next = codex.begin("next", place, { base_instructions: "x".repeat(20_000) });
  // the new file is longer by now than the place it was read up to
  expect(Number(stale.after)).toBeLessThan(statSync(next).size);
  expect(await records.read(next, { after: stale.after })).toBeNull();
  const now = (await records.read(next))!;
  // what stood there before is called as it was
  expect(now.entries.slice(0, 2)).toEqual(stale.entries.slice(0, 2));
  // somebody was scrolling up as it was gone back
  expect(words((await records.read(next, { before: stale.after }))!.entries)).toEqual(["one", "one!"]);
  codex.turn("next", "two");
  expect(words((await records.read(next, { after: now.after }))!.entries)).toEqual(["two", "two!"]);
});

it("tells what is in the newest rollout alone where the one before is not there, or not so", async () => {
  const says = async (base: unknown, more?: (codex: ReturnType<typeof home>) => void): Promise<string[]> => {
    const codex = home();
    codex.begin("root");
    codex.turn("root", "one");
    const next = codex.begin("next", typeof base === "function" ? base(codex.place("root")) : base as object);
    codex.turn("next", "two");
    more?.(codex);
    return words((await whole(next)).entries);
  };
  const alone = [BACK, "two", "two!"], all = ["one", "one!", ...alone];
  expect(await says((place: object) => place)).toEqual(all);
  type Place = ReturnType<ReturnType<typeof home>["place"]>;
  for (const wrong of [
    (place: Place) => ({ ...place, end_byte_offset: place.end_byte_offset - 1 }), (place: Place) => ({ ...place, end_byte_offset: place.end_byte_offset + 9_999 }), (place: Place) => ({ ...place, end_ordinal_exclusive: place.end_ordinal_exclusive - 1 }),
    (place: Place) => ({ ...place, end_ordinal_exclusive: -1 }), (place: Place) => ({ ...place, end_byte_offset: "12" }), (place: Place) => ({ ...place, end_byte_offset: 1e300 }), (place: Place) => ({ ...place, thread_id: "../../etc" }), (place: Place) => ({ ...place, thread_id: OTHER }),
    () => ({}), () => [], () => "root", () => 7, () => ({ thread_id: null }),
  ]) expect(await says(wrong), String(wrong)).toEqual(alone);
  expect(await says((place: object) => place, (codex) => rmSync(codex.path("root")))).toEqual(alone);
  expect(await says((place: object) => place, (codex) => { rmSync(codex.path("root")); mkdirSync(codex.path("root")); })).toEqual(alone);
  // the same twice: nobody knows which one it was
  expect(await says((place: object) => place, (codex) => { const other = codex.path("root").replace("T12-00-00", "T12-00-59"); writeFileSync(other, readFileSync(codex.path("root"))); })).toEqual(alone);
});

it("comes to an end where rollouts name each other", async () => {
  const codex = home();
  const a = codex.begin("a", { thread_id: THREAD, end_ordinal_exclusive: 3, end_byte_offset: 400 });
  codex.turn("a", "one");
  const b = codex.begin("b", codex.place("a"));
  codex.turn("b", "two");
  // the first one goes on from the second, or from itself
  for (const place of [codex.place("b"), codex.place("a")]) {
    const [head, ...rest] = readFileSync(a, "utf8").split("\n"), meta = JSON.parse(head!);
    writeFileSync(a, [JSON.stringify({ ...meta, payload: { ...meta.payload, history_base: place } }), ...rest].join("\n"));
    for (const record of [a, b]) expect(words((await whole(record)).entries).filter((text) => text === "two").length).toBeLessThan(2);
  }
});

it("finds a rollout that comes back later, and stops at one that goes while it is read", async () => {
  const codex = home(), root = codex.begin("root");
  codex.turn("root", "one");
  const next = codex.begin("next", codex.place("root")), away = join(codex.root, "away");
  codex.turn("next", "two");
  renameSync(root, away);
  const now = Date.now();
  try {
    setSystemTime(now);
    const missing = await records.mark(next), stale = (await records.read(next))!.after;
    expect(words((await records.read(next))!.entries)).toEqual([BACK, "two", "two!"]);
    renameSync(away, root);
    // it is not looked for at each look
    expect(words((await records.read(next))!.entries)).toEqual([BACK, "two", "two!"]);
    setSystemTime(now + 11_000);
    expect(await records.mark(next)).not.toBe(missing);
    expect(await records.read(next, { after: stale })).toBeNull();
    expect(words((await records.read(next))!.entries)).toEqual(["one", "one!", BACK, "two", "two!"]);
    renameSync(root, away);
    expect(await records.mark(next)).toBe(missing);
    expect(words((await records.read(next))!.entries)).toEqual([BACK, "two", "two!"]);
  } finally { setSystemTime(); }
});

it("tells of a fork what was said before it, by whose words alone it is not known, and gives nobody what a helper or a side chat was given", async () => {
  const codex = home();
  codex.begin("root", undefined, {}, OTHER);
  codex.turn("root", "one");
  const place = codex.place("root"), fork = codex.begin("fork", place);
  codex.turn("fork", "two");
  expect(words((await whole(fork)).entries)).toEqual(["one", "one!", BACK, "two", "two!"]);
  expect(await records.known!(fork)).toEqual(["two", "two!"]);
  for (const meta of [{ thread_source: "tui_side_chat" }, { thread_source: "subagent", subagent_history_start_ordinal: 5 }]) {
    const side = codex.begin(JSON.stringify(meta), place, meta);
    codex.turn(JSON.stringify(meta), "aside");
    expect(words((await whole(side)).entries)).not.toContain("one");
  }
});

it("goes on reading a rollout whose first line is still being written", async () => {
  const codex = home();
  codex.begin("root");
  codex.turn("root", "one");
  const next = codex.begin("next", codex.place("root")), line = readFileSync(next, "utf8");
  writeFileSync(next, line.slice(0, 40));
  expect((await records.read(next))!.entries).toEqual([]);
  appendFileSync(next, line.slice(40));
  expect(words((await records.read(next))!.entries)).toEqual(["one", "one!", BACK]);
});

it("keeps a linked sessions root through multiple rewinds and a move into the archive", async () => {
  const codex = home(), first = codex.begin("root");
  codex.turn("root", "one");
  codex.begin("a", codex.place("root"));
  codex.turn("a", "two");
  const latest = codex.begin("b", codex.place("a"));
  const sessions = join(codex.root, "sessions"), shared = join(codex.root, "shared");
  renameSync(sessions, shared);
  symlinkSync(shared, sessions, "junction");
  const expected = ["one", "one!", BACK, "two", "two!", BACK];
  expect(words((await whole(latest)).entries)).toEqual(expected);
  const archive = join(codex.root, "archived_sessions");
  mkdirSync(archive);
  renameSync(first, join(archive, first.split(/[\\/]/).at(-1)!));
  expect(words((await whole(latest)).entries)).toEqual(expected);
});

it("never returns an old tool or answer beyond the retained byte range", async () => {
  const codex = home(), root = codex.begin("root");
  codex.add("root", ["response_item", { type: "function_call", call_id: "c", name: "exec_command", arguments: "{}" }]);
  const latest = codex.begin("a", codex.place("root"));
  codex.add("root", ["response_item", { type: "function_call_output", call_id: "c", output: "taken back" }],
    ["response_item", { type: "function_call", call_id: "d", name: "exec_command", arguments: "{}" }]);
  const calls = (await whole(root)).entries.filter(({ type }) => type === "tool");
  expect(calls).toHaveLength(2);
  expect((await records.detail(latest, calls[0]!.id))?.answer).toBeNull();
  expect(await records.detail(latest, calls[1]!.id)).toBeNull();
});

it("retains displayed words when a page of reasoning precedes the next reply", async () => {
  const codex = home();
  codex.begin("root");
  codex.turn("root", "one");
  const latest = codex.begin("a", codex.place("root"));
  for (let i = 0; i < 45; i++) codex.add("a", ["response_item", { type: "reasoning", summary: "thinking" }]);
  codex.turn("a", "two");
  expect(await records.known!(latest)).toEqual(["one", "one!", "two", "two!"]);
});

it("keeps the retained prompt and model above a long parent page", async () => {
  const codex = home(), root = codex.begin("root");
  codex.add("root", ["turn_context", { model: "gpt-5", effort: "high" }]);
  codex.turn("root", "one");
  for (let i = 0; i < 180; i++) codex.add("root", ["response_item", { type: "reasoning", summary: "x".repeat(7000) }]);
  const next = codex.begin("next", codex.place("root")), original = (await records.read(root))!;
  expect(original.wrote).toBeNumber();
  expect(original.runs?.model?.id).toBe("gpt-5");
  codex.add("root", ["turn_context", { model: "gpt-4", effort: "low" }]);
  const fresh = (await records.read(next))!;
  expect(fresh.wrote).toBe(original.wrote);
  expect(fresh.runs).toEqual(original.runs);
});
