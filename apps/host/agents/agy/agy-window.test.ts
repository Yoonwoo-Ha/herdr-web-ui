import { expect, it, spyOn } from "bun:test";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { appendFileSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { LEDGERS_KEPT } from "../common/history-kept.ts";
import { HistoryChanged } from "../common/conversation-shared.ts";
import { agyTranscriptPage } from "../../panes/transcript-pages.ts";
import { SnapshotUnavailable } from "../../platform/sqlite-snapshot.ts";
import { AGY_READER, AgyReaderUnavailable, readAgyPages } from "./agy-page-reader.ts";
import { agyDatabasePath, agyToolOutput, forgetAgyState, withAgyHistory } from "./agy.ts";

const count = 400;
const next = 2 * count;
const prompts = Array.from({ length: count }, (_, i) => `question ${i}`);
const step = (step_index: number, type: string, content: string, extra = {}) =>
  JSON.stringify({ step_index, type, status: "DONE", content, ...extra }) + "\n";
type Page = Awaited<ReturnType<typeof agyTranscriptPage>>;
const questions = (page: Page) => page.turns.flatMap(t => t.role === "user" && t.parts[0]?.kind === "text" ? [t.parts[0].text] : []);

function withLedger(run: (path: string, db: Database) => Promise<void>) {
  return withTempDir("agy-window-", async dir => {
    const path = join(realpathSync(dir), "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const catalog = agyDatabasePath(path);
    mkdirSync(dirname(path), { recursive: true });
    mkdirSync(dirname(catalog), { recursive: true });
    const db = new Database(catalog);
    try {
      db.exec("PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER DEFAULT 3); CREATE INDEX idx_steps_status ON steps(status)");
      await run(path, db);
    } finally { db.close(); forgetAgyState(path); }
  });
}

function ledger(run: (path: string, db: Database) => Promise<void>, prefix = "") {
  return withLedger(async (path, db) => {
    const insert = db.query("INSERT INTO steps(idx) VALUES (?)");
    db.transaction(() => { for (let n = 0; n < next; n++) insert.run(n); })();
    const body = "x".repeat(12 * 1024);
    writeFileSync(path, prefix + prompts.map((q, i) =>
      step(2 * i, "USER_INPUT", q) + step(2 * i + 1, "PLANNER_RESPONSE", `answer ${i} ${body}`)).join(""));
    await run(path, db);
  });
}

it("keeps one logical AGY step even when its record repeats more than 100,000 times", () => withLedger(async (path, db) => {
  db.exec("INSERT INTO steps(idx) VALUES (0)");
  writeFileSync(path, step(0, "USER_INPUT", "timer").repeat(100_001));
  const page = await agyTranscriptPage(path, { prompts: 1 });
  expect(questions(page)).toEqual(["timer"]);
  expect(page.cursor).toBeNull();
}));

it.skipIf(!AGY_READER)("can read earlier AGY turns after the recent window fills its replay cache", () => withLedger(async (path, db) => {
  db.exec("INSERT INTO steps(idx) VALUES (0),(1),(2)");
  const timer = step(2, "USER_INPUT", "timer");
  writeFileSync(path, step(0, "USER_INPUT", "earlier") +
    step(1, "PLANNER_RESPONSE", "x".repeat(600 * 1024)) + timer);
  expect(await withAgyHistory(path, value => value.indices)).toEqual([1, 2]);
  appendFileSync(path, timer.repeat(100_001));
  expect(await withAgyHistory(path, value => value.indices)).toEqual([1, 2]);
  const page = await agyTranscriptPage(path, { prompts: 2 });
  expect(questions(page)).toEqual(["earlier", "timer"]);
}));

it("ends a bare AGY compact when a backward page expansion finds the preceding prompt", () => withLedger(async (path, db) => {
  db.exec("INSERT INTO steps(idx) VALUES (0),(1)");
  writeFileSync(path, step(0, "USER_INPUT", "<USER_REQUEST>\n/compact\n</USER_REQUEST>\n<ADDITIONAL_METADATA>") +
    step(1, "CHECKPOINT", "x".repeat(600 * 1024)));
  const projection = await withAgyHistory(path, value => value, undefined, { prompts: 1 });
  expect(projection.indices).toEqual([0, 1]);
  expect(projection.activity).toBe("idle");
}));

it.skipIf(!AGY_READER)("opens recent AGY turns despite an unreadable old prefix", () => ledger(async path => {
  const page = await agyTranscriptPage(path, { prompts: 3 });
  expect(questions(page)).toEqual(prompts.slice(-3));
  expect(page.cursor).toBeTruthy();
}, "malformed old record\n"));

it("pages across AGY windows exactly once and keeps older cursors and live tool outputs usable", () => ledger(async (path, db) => {
  const size = 31;
  const latest = await agyTranscriptPage(path, { prompts: size });
  expect(questions(latest)).toEqual(prompts.slice(-size));
  const result = "tool result\n".repeat(600);
  db.exec(`INSERT INTO steps(idx) VALUES (${next}),(${next + 1}),(${next + 2})`);
  appendFileSync(path, step(next, "USER_INPUT", "new") + step(next + 1, "PLANNER_RESPONSE", "", {
    tool_calls: [{ name: "run_command", args: { CommandLine: "pwd" } }],
  }) + step(next + 2, "GENERIC", result));
  const live = await agyTranscriptPage(path, { from: latest.cursor!, prompts: size + 1 });
  expect(live.history_id).toBe(latest.history_id);
  expect(questions(live)).toEqual([...prompts.slice(-size), "new"]);
  const tool = live.turns.at(-1)?.parts.find(part => part.kind === "tool");
  expect(tool).toMatchObject({ name: "run_command", summary: "pwd" });
  expect(tool?.output_ref).toBeTruthy();
  let cursor = latest.cursor;
  for (let end = count - size; end > 0; end -= size) {
    expect(cursor).toBeTruthy();
    const page = await agyTranscriptPage(path, { before: cursor!, prompts: size });
    expect(page.history_id).toBe(latest.history_id);
    expect(questions(page)).toEqual(prompts.slice(Math.max(0, end - size), end));
    expect(page.turns.length).toBe(2 * Math.min(end, size));
    cursor = page.cursor;
  }
  expect(cursor).toBeNull();
  const refreshed = await agyTranscriptPage(path, { from: latest.cursor!, prompts: size + 1 });
  expect(questions(refreshed)).toEqual(questions(live));
  expect(refreshed.cursor).toBe(latest.cursor);
  expect(await agyToolOutput(path, tool!.output_ref!)).toBe(result);
}));

it("retires rewound AGY steps even if the catalog reuses their numbers before the new lines arrive", () => ledger(async (path, db) => {
  const read = () => agyTranscriptPage(path, { prompts: 3 });
  const first = await read();
  db.exec(`DELETE FROM steps WHERE idx >= ${next - 2}`);
  const rewound = await read();
  expect(rewound.history_id).not.toBe(first.history_id);
  expect(questions(rewound)).toEqual(prompts.slice(-4, -1));
  const stale = await agyTranscriptPage(path, { before: first.cursor! }).catch((error: unknown) => error);
  expect(stale).toBeInstanceOf(HistoryChanged);
  db.exec(`INSERT INTO steps(idx) VALUES (${next - 2}),(${next - 1})`);
  expect(questions(await read())).toEqual(questions(rewound));
  appendFileSync(path, step(next - 2, "USER_INPUT", prompts.at(-1)!) + step(next - 1, "PLANNER_RESPONSE", "replacement"));
  const replaced = await read();
  expect(questions(replaced)).toEqual(prompts.slice(-3));
  expect(replaced.turns.at(-1)?.parts[0]).toMatchObject({ kind: "text", text: "replacement" });
}));

it("keeps recent turns when a timer repeats a row from before the window", () => ledger(async (path, db) => {
  const page = await agyTranscriptPage(path, { prompts: 3 });
  db.exec(`INSERT INTO steps(idx) VALUES (${next})`);
  appendFileSync(path, step(0, "USER_INPUT", prompts[0]!) + step(next, "PLANNER_RESPONSE", "timer"));
  const fresh = await agyTranscriptPage(path, { prompts: 3 });
  expect(fresh.history_id).toBe(page.history_id);
  expect(questions(fresh)).toEqual(prompts.slice(-3));
  forgetAgyState(path);
  expect(questions(await agyTranscriptPage(path, { prompts: 3 }))).toEqual(prompts.slice(-3));
}));

it("keeps an AGY model selection before the recent window when replies omit their model", () => withLedger(async (path, db) => {
  db.exec("INSERT INTO steps(idx) VALUES (0),(1),(2),(3),(4),(5),(6),(7)");
  const selection = "<USER_REQUEST>choose</USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (Medium).\n</USER_SETTINGS_CHANGE>";
  writeFileSync(path, step(0, "USER_INPUT", selection) + step(1, "PLANNER_RESPONSE", "an early answer")
    + step(2, "USER_INPUT", "recent") + step(3, "PLANNER_RESPONSE", "x".repeat(320 * 1024))
    + step(4, "USER_INPUT", "latest") + step(5, "PLANNER_RESPONSE", "x".repeat(320 * 1024))
    + step(6, "USER_INPUT", "another") + step(7, "PLANNER_RESPONSE", "done"));
  const read = () => withAgyHistory(path, value => [value.model, value.reasoning_effort], undefined, { prompts: 1 });
  expect(await read()).toEqual(["Gemini 4 Neon", "medium"]);
  expect((await agyTranscriptPage(path, { prompts: 1 })).metadata).toMatchObject({ model: "Gemini 4 Neon", reasoning_effort: "medium" });
  db.exec("DELETE FROM steps WHERE idx=0");
  expect(await read()).toEqual([null, null]);
}));

it("does not publish old repeated AGY prompts as the latest page", () => withLedger(async (path, db) => {
  db.exec("INSERT INTO steps(idx) VALUES (0),(1),(2),(3),(4),(5)");
  const first = step(0, "USER_INPUT", "earliest"), second = step(2, "USER_INPUT", "earlier");
  writeFileSync(path, first + step(1, "PLANNER_RESPONSE", "one") + second + step(3, "PLANNER_RESPONSE", "two")
    + step(4, "USER_INPUT", "latest") + step(5, "PLANNER_RESPONSE", "three") + (first + second).repeat(5_000));
  expect(questions(await agyTranscriptPage(path, { prompts: 1 }))).toEqual(["latest"]);
}));

it.skipIf(process.platform !== "linux")("only treats a loader error as an unavailable AGY reader on exit 1", () => withLedger(async (path) => {
  const exe = join(dirname(path), "stand-in-reader");
  const read = () => readAgyPages(exe, agyDatabasePath(path), null);
  writeFileSync(exe, "#!/bin/sh\necho \"$0: /lib/libc.so.6: version 'GLIBC_9.99' not found (required by $0)\" >&2\nexit 1\n", { mode: 0o700 });
  expect(read).toThrow(AgyReaderUnavailable);
  writeFileSync(exe, "#!/bin/sh\nexit 1\n");
  expect(read).toThrow(SnapshotUnavailable);
}));

it.skipIf(!AGY_READER)("charges physical repeats to the AGY index budget even after the first scan", () => withLedger(async (path, db) => {
  const kept = LEDGERS_KEPT.entries;
  try {
    LEDGERS_KEPT.entries = 128;
    db.exec("INSERT INTO steps(idx) VALUES (0),(1),(2)");
    const timer = step(2, "USER_INPUT", "timer");
    writeFileSync(path, step(0, "USER_INPUT", "early") + step(1, "PLANNER_RESPONSE", "x".repeat(600 * 1024)) + timer);
    const read = () => withAgyHistory(path, value => value.revision);
    const revision = await read();
    appendFileSync(path, timer.repeat(200));
    expect(await read()).toBe(revision);
    await withLedger(async (other, catalog) => {
      catalog.exec("INSERT INTO steps(idx) VALUES (0)");
      writeFileSync(other, step(0, "USER_INPUT", "another conversation"));
      await withAgyHistory(other, () => {});
    });
    // Two logical steps fit, but all the replay rows do not. Reopening must scan
    // again yet keep the existing revision, then a second warm read needs no scan.
    using reads = spyOn(fs, "readSync");
    expect(await read()).toBe(revision);
    const scans = () => reads.mock.calls.filter(call => call[1].byteLength === 64 * 1024).length;
    expect(scans()).toBeGreaterThan(0);
    reads.mockClear();
    expect(await read()).toBe(revision);
    expect(scans()).toBe(0);
  } finally { LEDGERS_KEPT.entries = kept; }
}));
