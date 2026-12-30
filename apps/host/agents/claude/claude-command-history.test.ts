import { afterEach, describe, expect, it, jest, setSystemTime, spyOn } from "bun:test";
import { tempFolders } from "../../../../packages/protocol/fs-test-helpers.ts";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { appendFileSync, chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { commandHistory, commandHistorySettled, commandHistorySize, historyVersion, holdCommandHistory, paceWholeChecksForTests, resetCommandHistory, waitCommandHistory, watchCommandHistory } from "./claude-command-history.ts";
import { ClaudeSubagentStatus } from "./claude-subagent-status.ts";
import { forgetSubagents, wholeClaudeSubagents } from "./claude-subagents.ts";
import { scanClaudeTasks } from "./claude-task-scan.ts";
import { TranscriptBusyError, transcriptReader, type TranscriptFile } from "../../platform/transcript-reader.ts";

const newDir = tempFolders();
const release: (() => void)[] = [];
afterEach(() => {
  for (const done of release.splice(0)) done();
  resetCommandHistory();
  newDir.removeAll();
});
function fixture(name = "parent") {
  const root = newDir("ovis-command-history-");
  const path = join(root, name);
  writeFileSync(path, "");
  return { path, root, limit: () => statSync(path).size };
}
const json = (entry: unknown): string => `${JSON.stringify(entry)}\n`;
const notice = (id: string, status = "completed"): string => json({ type: "queue-operation", operation: "enqueue", timestamp: "2026-10-01T12:00:00.000Z", content: `<task-notification><task-id>${id}</task-id><status>${status}</status><summary>Background command finished</summary></task-notification>` });
const filler = json({ type: "progress", value: "x".repeat(1024) }).repeat(1024);
function heard(path: string, test: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const stop = watchCommandHistory(path, () => { if (test()) { stop!(); resolve(); } });
    expect(stop).not.toBeNull();
    release.push(stop!);
  });
}

it("reuses complete all-ID coverage for newly discovered IDs and scans only appends", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("first") + notice("discovered_later", "failed") + filler);
  const first = await waitCommandHistory(s.path, s.limit());
  expect(first).toMatchObject({ complete: true, through: s.limit() });
  expect(first!.ends.map((end) => end.id)).toEqual(["first", "discovered_later"]);
  const again = commandHistory(s.path, s.limit());
  expect(again).toEqual(first);
  expect(commandHistorySize().waiting).toBe(0);
  appendFileSync(s.path, notice("next"));
  const next = await waitCommandHistory(s.path, s.limit());
  expect(next!.ends.map((end) => end.id)).toEqual(["first", "discovered_later", "next"]);
});

it("invalidates completion authority on replacement, truncation and same-size rewrites", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("old"));
  expect((await waitCommandHistory(s.path, s.limit()))!.ends).toHaveLength(1);
  const replacement = join(s.root, "replacement");
  writeFileSync(replacement, notice("new"));
  renameSync(replacement, s.path);
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["new"]);
  writeFileSync(s.path, notice("alt"));
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["alt"]);
  writeFileSync(s.path, "{}\n");
  expect((await waitCommandHistory(s.path, s.limit()))!.ends).toEqual([]);
});

it("invalidates completion authority on a same-size rewrite within the timestamp tick of the check", async () => {
  const s = fixture();
  // one timestamp for both writes, as two writes a millisecond apart keep on Windows; a minute ahead,
  // so every check of this test begins within its tick however slowly it runs
  const tick = Math.ceil(Date.now() / 1000) + 60;
  writeFileSync(s.path, notice("new"));
  utimesSync(s.path, tick, tick);
  const before = historyVersion(s.path);
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["new"]);
  writeFileSync(s.path, notice("alt"));
  utimesSync(s.path, tick, tick);
  expect(historyVersion(s.path)).toEqual(before);
  expect(commandHistory(s.path, s.limit(), false)!.ends).toEqual([]);
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["alt"]);
});

it("times the recheck within a version's tick for a watch taken again after the last one let go", async () => {
  const s = fixture();
  const tick = Math.ceil(Date.now() / 1000) + 60;
  writeFileSync(s.path, notice("same"));
  utimesSync(s.path, tick, tick);
  await waitCommandHistory(s.path, s.limit());
  commandHistory(s.path, s.limit());
  expect(commandHistorySize().timers).toBe(0);
  release.push(watchCommandHistory(s.path, () => {})!);
  expect(commandHistorySize().timers).toBe(1);
});

async function racy(body: string) {
  const s = fixture();
  const tick = Math.ceil(Date.now() / 1000) + 60;
  writeFileSync(s.path, body);
  utimesSync(s.path, tick, tick);
  await waitCommandHistory(s.path, s.limit());
  return s;
}
function reads(run: () => unknown): Promise<{ bytes: number; calls: number }> {
  const spy = spyOn(fs, "readSync");
  return Promise.resolve(run()).then(() => ({ bytes: spy.mock.calls.reduce((sum, call) => sum + ((call as unknown[])[3] as number), 0), calls: spy.mock.calls.length })).finally(() => spy.mockRestore());
}

it("vouches every end line within a tick without dropping old ends behind a line budget", async () => {
  const big = (id: string) => json({ ...JSON.parse(notice(id)), pad: "x".repeat(900 * 1024) });
  const ids = ["a", "b", "c", "d", "e"];
  const s = await racy(ids.map(big).join(""));
  const now = commandHistory(s.path, s.limit(), false)!;
  expect(now.ends.map((end) => end.id)).toEqual(ids);
  expect(now.complete).toBe(true);
  appendFileSync(s.path, json({ type: "progress" }));
  utimesSync(s.path, Math.ceil(Date.now() / 1000) + 60, Math.ceil(Date.now() / 1000) + 60);
  expect(await waitCommandHistory(s.path, s.limit())).toMatchObject({ complete: true, ends: ids.map((id) => ({ id })) });
});

it("shares one recheck within a version's tick among the requests that wait, reading only the lines of its ends", async () => {
  const s = await racy(filler.repeat(2) + notice("same"));
  const read = await reads(async () => { for (let request = 0; request < 5; request++) expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["same"]); });
  expect(read.bytes).toBeLessThan(s.limit());
});

it("reads the lines of ends close together at once", async () => {
  const s = await racy(Array.from({ length: 50 }, (_, index) => notice(`id${index}`)).join(""));
  const read = await reads(() => expect(commandHistory(s.path, s.limit(), false)!.ends).toHaveLength(50));
  expect(read.calls).toBe(1);
});

it("rechecks a version whose mtime is far ahead of the clock within the check interval", async () => {
  const s = fixture();
  // 60 days ahead: past setTimeout's limit, a delay that long would fire at once, again and again
  const tick = Math.ceil(Date.now() / 1000) + 60 * 86_400;
  writeFileSync(s.path, notice("same"));
  utimesSync(s.path, tick, tick);
  await waitCommandHistory(s.path, s.limit());
  const timers = spyOn(globalThis, "setTimeout");
  try {
    release.push(watchCommandHistory(s.path, () => {})!);
    const delays = timers.mock.calls.map((call) => call[1] as number);
    expect(delays).toHaveLength(1);
    expect(delays[0]).toBeLessThanOrEqual(5000);
  } finally { timers.mockRestore(); }
  using _clock = spyOn(Date, "now").mockReturnValue(Date.now() + 6000);
  commandHistory(s.path, s.limit());
  expect(commandHistorySize().waiting).toBe(1);
});

it("reads again no more than its budget of bytes, the gaps between lines read at once too", async () => {
  const gap = json({ type: "progress", value: "x".repeat(1024) }).repeat(60);
  const s = await racy(Array.from({ length: 100 }, (_, index) => gap + notice(`id${index}`)).join(""));
  const read = await reads(() => commandHistory(s.path, s.limit(), false));
  expect(read.bytes).toBeLessThanOrEqual(4 * 1024 * 1024);
});

it("forgets every end once any byte it read is rewritten, though the transcript only grew", async () => {
  const s = fixture();
  const head = filler.repeat(2);
  writeFileSync(s.path, head + notice("same") + filler.repeat(2));
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["same"]);
  const fd = openSync(s.path, "r+");
  writeSync(fd, Buffer.from(notice("else")), 0, Buffer.byteLength(notice("else")), Buffer.byteLength(head));
  closeSync(fd);
  appendFileSync(s.path, notice("next"));
  const after = await waitCommandHistory(s.path, s.limit());
  expect(after).toMatchObject({ complete: true, through: s.limit() });
  expect(after!.ends.map((end) => end.id)).toEqual(["else", "next"]);
});

it("tells no end it read before a rewrite that also grew the transcript until those bytes are checked again", async () => {
  const s = fixture();
  const head = filler.repeat(2);
  writeFileSync(s.path, head + notice("same") + filler);
  const limit = s.limit();
  expect((await waitCommandHistory(s.path, limit))!.ends.map((end) => end.id)).toEqual(["same"]);
  const fd = openSync(s.path, "r+");
  writeSync(fd, Buffer.from(notice("else")), 0, Buffer.byteLength(notice("else")), Buffer.byteLength(head));
  closeSync(fd);
  appendFileSync(s.path, notice("next"));
  expect(commandHistory(s.path, limit)).toMatchObject({ complete: false, ends: [] });
  const checked = await waitCommandHistory(s.path, limit);
  expect(checked).toMatchObject({ complete: true });
  expect(checked!.ends.map((end) => end.id)).toEqual(["else", "next"]);
});

it.each([["the newline after it", 0], ["the newline before it (joining it to the record before)", -1]])("tells no end of a line once %s is rewritten", async (_, shift) => {
  const s = fixture();
  const head = json({ type: "progress" });
  writeFileSync(s.path, head + notice("same") + filler);
  const limit = s.limit();
  await waitCommandHistory(s.path, limit);
  const fd = openSync(s.path, "r+");
  const at = shift === 0 ? Buffer.byteLength(head + notice("same")) - 1 : Buffer.byteLength(head) - 1;
  writeSync(fd, Buffer.from(" "), 0, 1, at);
  closeSync(fd);
  appendFileSync(s.path, "\n");
  expect(commandHistory(s.path, limit, false)).toMatchObject({ complete: false, ends: [] });
});

it("tells an end at once while the transcript grows, when its line begins exactly where a read chunk began", async () => {
  const s = fixture();
  const pad = json({ type: "progress", value: "" });
  const first = json({ type: "progress", value: "x".repeat(1024 * 1024 - Buffer.byteLength(pad)) });
  expect(Buffer.byteLength(first)).toBe(1024 * 1024);
  writeFileSync(s.path, first + notice("same") + filler);
  const limit = s.limit();
  await waitCommandHistory(s.path, limit);
  appendFileSync(s.path, notice("next"));
  expect(commandHistory(s.path, limit, false)).toMatchObject({ complete: true, ends: [{ id: "same" }] });
});

it("tells the ends it read at once while the transcript only grows, before any check of it", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("same") + filler);
  const limit = s.limit();
  await waitCommandHistory(s.path, limit);
  appendFileSync(s.path, notice("next"));
  expect(commandHistory(s.path, limit, false)).toMatchObject({ complete: true, ends: [{ id: "same" }] });
  expect(commandHistory(s.path, limit, false, new Map([["other", 0]]))!.ends).toEqual([]);
});

it("shares accepted notice and successful TaskStop semantics without accepting quoted output", async () => {
  const s = fixture();
  const timestamp = "2026-10-01T12:00:00.000Z";
  writeFileSync(s.path, notice("accepted")
    + json({ type: "queue-operation", operation: "remove", timestamp, content: JSON.parse(notice("removed")).content })
    + json({ type: "user", timestamp, message: { content: [{ type: "tool_result", content: JSON.parse(notice("quoted")).content }] } })
    + json({ type: "user", timestamp, message: { content: [{ type: "tool_result" }] }, toolUseResult: { task_type: "shell", task_id: "stopped" } })
    + json({ type: "user", timestamp, message: { content: [{ type: "tool_result", is_error: true }] }, toolUseResult: { task_type: "shell", task_id: "failed_stop" } }));
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => [end.id, end.status])).toEqual([["accepted", "completed"], ["stopped", "cancelled"]]);
});

it("takes no end from a row of another session", async () => {
  const s = fixture("this-session.jsonl");
  const foreign = { ...JSON.parse(notice("foreign")), sessionId: "other-session" };
  const own = { ...JSON.parse(notice("own")), sessionId: "this-session" };
  writeFileSync(s.path, json(foreign) + json(own) + notice("unnamed"));
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["own", "unnamed"]);
});

it("reads through oversized and malformed records, which prove nothing", async () => {
  const s = fixture();
  writeFileSync(s.path, "x".repeat(2 * 1024 * 1024) + "\nnot json\n" + notice("accepted"));
  const evidence = await waitCommandHistory(s.path, s.limit());
  expect(evidence).toMatchObject({ complete: true, through: s.limit() });
  expect(evidence!.ends.map((end) => end.id)).toEqual(["accepted"]);
});

it("answers a request at once while a record waits to be written whole, and reads it once it is", async () => {
  const s = fixture();
  const record = notice("finished");
  writeFileSync(s.path, record.slice(0, -4));
  const boundary = s.limit();
  const partial = await waitCommandHistory(s.path, boundary, 60_000);
  expect(partial).toMatchObject({ complete: false, through: 0, ends: [] });
  expect(commandHistorySize().waiting).toBe(0);
  appendFileSync(s.path, record.slice(-4));
  const completed = await waitCommandHistory(s.path, boundary);
  expect(completed).toMatchObject({ complete: true, through: s.limit() });
  expect(completed!.ends.map((end) => end.id)).toEqual(["finished"]);
}, 5000);

it("follows a transcript replaced while a request waits, within the same deadline", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("old") + filler.repeat(4));
  const waiting = waitCommandHistory(s.path, s.limit(), 60_000);
  const replacement = join(s.root, "replacement");
  writeFileSync(replacement, notice("new"));
  renameSync(replacement, s.path);
  commandHistory(s.path, s.limit());
  expect((await waiting)!.ends.map((end) => end.id)).toEqual(["new"]);
}, 5000);

it("answers a waiting request when a read fails, and tries again after a backoff while watched", async () => {
  if (process.platform === "win32" || process.getuid?.() === 0) return; // an unreadable file needs POSIX modes and no root
  const s = fixture();
  writeFileSync(s.path, notice("late"));
  chmodSync(s.path, 0o000);
  commandHistory(s.path, s.limit(), false);
  const recovered = heard(s.path, () => commandHistory(s.path, s.limit(), false)?.complete === true);
  const failed = await waitCommandHistory(s.path, s.limit(), 60_000);
  expect(failed).toMatchObject({ complete: false, through: 0 });
  expect(commandHistorySize().timers).toBe(1);
  chmodSync(s.path, 0o644);
  await recovered;
  expect(commandHistory(s.path, s.limit(), false)!.ends.map((end) => end.id)).toEqual(["late"]);
}, 5000);

it("evicts the least recently used read, never a watched one", () => {
  const paths = Array.from({ length: 16 }, (_, index) => { const s = fixture(`s${index}`); writeFileSync(s.path, notice(`c${index}`)); return s.path; });
  for (const path of paths) expect(commandHistory(path, 0, false)).not.toBeNull();
  const owner = watchCommandHistory(paths[0]!, () => {});
  release.push(owner!);
  commandHistory(paths[1]!, 0, false);
  const extra = fixture("extra");
  writeFileSync(extra.path, notice("x"));
  expect(commandHistory(extra.path, 0, false)).not.toBeNull();
  expect(commandHistorySize().sessions).toBe(16);
  expect(watchCommandHistory(paths[2]!, () => {})).toBeNull();
  for (const path of [paths[0]!, paths[1]!]) { const watch = watchCommandHistory(path, () => {}); expect(watch).not.toBeNull(); release.push(watch!); }
  for (const path of paths.slice(3)) { const watch = watchCommandHistory(path, () => {}); release.push(watch!); }
  const watched = watchCommandHistory(extra.path, () => {});
  release.push(watched!);
  expect(commandHistory(paths[2]!, 0, false)).toBeNull();
  expect(commandHistorySize().sessions).toBe(16);
});

it("lets a small session finish before a large one, a slice each in turn", async () => {
  const large = fixture();
  writeFileSync(large.path, Array.from({ length: 40_000 }, (_, index) => notice(`l${index}`)).join(""));
  commandHistory(large.path, large.limit());
  let largeDone = false;
  void heard(large.path, () => commandHistory(large.path, large.limit(), false)?.through === large.limit()).then(() => { largeDone = true; });
  const small = fixture("small");
  writeFileSync(small.path, notice("small"));
  expect((await waitCommandHistory(small.path, small.limit()))!.complete).toBe(true);
  expect(largeDone).toBe(false);
});

it("drops every read and timer once the last server lets go", async () => {
  const hold = holdCommandHistory();
  const s = fixture();
  writeFileSync(s.path, filler.repeat(8));
  commandHistory(s.path, s.limit());
  release.push(watchCommandHistory(s.path, () => {})!);
  expect(commandHistorySize()).toMatchObject({ sessions: 1, waiting: 1 });
  hold();
  expect(commandHistorySize()).toMatchObject({ sessions: 0, waiting: 0, timers: 0 });
});

const gate = () => { let open!: () => void; const opened = new Promise<void>((resolve) => { open = resolve; }); return { opened, open }; };
type Work = (file: TranscriptFile) => Promise<unknown>;
function wrapReads(wrap: (path: string, work: Work) => Work): void {
  const read = transcriptReader.read.bind(transcriptReader);
  const spy = spyOn(transcriptReader, "read").mockImplementation(((path: string, work: Work, options?: { deadline?: number }) => read(path, wrap(path, work), options)) as typeof transcriptReader.read);
  release.push(() => spy.mockRestore());
}
/** The same until it is taken back. */
function wrapped(wrap: (file: Parameters<Work>[0]) => Parameters<Work>[0]): () => void {
  const read = transcriptReader.read.bind(transcriptReader);
  const spy = spyOn(transcriptReader, "read").mockImplementation(((path: string, work: Work, options?: { deadline?: number }) => read(path, (file) => work(wrap(file)), options)) as typeof transcriptReader.read);
  return () => spy.mockRestore();
}
function holdSlices() {
  const entered = gate(), held = gate();
  wrapReads((_, work) => async (file) => { entered.open(); await held.opened; return work(file); });
  return { entered: entered.opened, release: held.open };
}
/**
 * Every window read takes 10 ms of the clock (performance.now), more than a slice, and opening a
 * transcript `openMs`, though no time passes: storage as slow as an SSHFS home.
 */
function slowReads(read: (path: string, reads: number) => void = () => {}, openMs = 0, look?: number) {
  const real = performance.now.bind(performance), base = real();
  let looked = 0;
  const clock = look === undefined ? real : () => base + (looked += look);
  let waited = 0;
  const reads = new Map<string, number>(), leases = new Map<string, number>();
  const now = spyOn(performance, "now").mockImplementation(() => clock() + waited);
  release.push(() => now.mockRestore());
  wrapReads((path, work) => { leases.set(path, (leases.get(path) ?? 0) + 1); waited += openMs; return (file) => work({ ...file, waited: () => true, window: async (position, length) => {
    const bytes = await file.window(position, length);
    waited += 10;
    reads.set(path, (reads.get(path) ?? 0) + 1);
    read(path, reads.get(path)!);
    return bytes;
  } }); });
  return Object.assign((path: string) => reads.get(path) ?? 0, { leases: (path: string) => leases.get(path) ?? 0, elapsed: () => waited });
}
/** An open on remote storage: several round trips (open, stat, the path's stat), each slower than a read. */
const OPEN_MS = 100;
const took = (reads: number, opens: number) => reads * 10 + opens * OPEN_MS;
const MIB = 1024 * 1024;

it("backs off a read the reader is too busy for without counting it a failure of the transcript", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("late"));
  let now = Date.now();
  const busy = spyOn(transcriptReader, "read").mockImplementation(() => Promise.reject(new TranscriptBusyError()));
  try {
    for (let round = 0; round < 6; round++) {
      setSystemTime(new Date(now += 60_000));
      expect(await waitCommandHistory(s.path, s.limit(), 60_000)).toMatchObject({ complete: false, through: 0, ends: [] });
    }
    expect(busy.mock.calls.length).toBeGreaterThanOrEqual(6);
    busy.mockRestore();
    setSystemTime(new Date(now += 60_000));
    const read = await waitCommandHistory(s.path, s.limit(), 60_000);
    expect(read).toMatchObject({ complete: true, through: s.limit() });
    expect(read!.ends.map((end) => end.id)).toEqual(["late"]);
  } finally { busy.mockRestore(); setSystemTime(); }
}, 5000);

it("keeps the chunks it read and checked when a read gives up on its stat after a chunk", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("first") + filler.repeat(4));
  const past = Math.floor(Date.now() / 1000) - 60;
  utimesSync(s.path, past, past);
  const chunks = Math.ceil(s.limit() / MIB);
  let windows = 0, failed = false;
  wrapReads((_, work) => (file) => work({ ...file,
    window: async (position, length) => { windows++; return file.window(position, length); },
    stat: async () => { if (windows === 2 && !failed) { failed = true; throw new TranscriptBusyError(); } return file.stat(); } }));
  let now = Date.now();
  try {
    expect(await waitCommandHistory(s.path, s.limit(), 60_000)).toMatchObject({ complete: false });
    expect(failed).toBe(true);
    setSystemTime(new Date(now += 60_000));
    const read = await waitCommandHistory(s.path, s.limit(), 60_000);
    expect(read).toMatchObject({ complete: true, through: s.limit() });
    expect(read!.ends.map((end) => end.id)).toEqual(["first"]);
    expect(windows).toBe(chunks + 1);
  } finally { setSystemTime(); }
}, 5000);

it("lets the event loop run while a slice waits for the disk", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("slow") + filler);
  const held = holdSlices();
  let answered = false;
  const waiting = waitCommandHistory(s.path, s.limit(), 60_000).then((found) => { answered = true; return found; });
  await held.entered;
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(answered).toBe(false);
  expect(commandHistorySize().draining).toBe(true);
  held.release();
  expect((await waiting)!.ends.map((end) => end.id)).toEqual(["slow"]);
}, 5000);

it("queues a session asked for while its slice reads only once", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("slow") + filler.repeat(3));
  const reads = slowReads((_, count) => { if (count === 1) commandHistory(s.path, s.limit()); });
  const waits: number[] = [];
  const waiting = waitCommandHistory(s.path, s.limit(), 60_000);
  release.push(watchCommandHistory(s.path, () => waits.push(commandHistorySize().waiting))!);
  expect((await waiting)!.ends.map((end) => end.id)).toEqual(["slow"]);
  expect(reads(s.path)).toBeGreaterThan(1);
  expect(Math.max(...waits)).toBe(1);
}, 5000);

it("keeps what it read when a slice's stat is older than one a poll took while the slice waited", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("kept") + filler);
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["kept"]);
  appendFileSync(s.path, notice("next"));
  const held = holdSlices();
  commandHistory(s.path, s.limit());
  await held.entered;
  appendFileSync(s.path, notice("later"));
  commandHistory(s.path, s.limit(), false);
  const changed = heard(s.path, () => true);
  held.release();
  await changed;
  expect(commandHistory(s.path, s.limit(), false)!.ends.map((end) => end.id)).toContain("kept");
  expect((await waitCommandHistory(s.path, s.limit()))!.ends.map((end) => end.id)).toEqual(["kept", "next", "later"]);
}, 5000);

it("starts over on a transcript cut short in place while a slice reads it", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("old") + filler.repeat(3));
  slowReads((_, count) => { if (count === 1) writeFileSync(s.path, notice("new")); });
  const read = await waitCommandHistory(s.path, s.limit(), 3000);
  expect(read).toMatchObject({ complete: true, through: s.limit() });
  expect(read!.ends.map((end) => end.id)).toEqual(["new"]);
}, 5000);

it("reads on by whole chunks when every read outlasts a slice, as on slow storage", async () => {
  const s = fixture();
  writeFileSync(s.path, Array.from({ length: 1500 }, (_, index) => notice(`c${index}`) + json({ type: "progress", value: "x".repeat(2048) })).join(""));
  const reads = slowReads(undefined, 0, 0.001);
  const known: number[] = [];
  let probing = true;
  const probe = () => { if (!probing) return; known.push(commandHistory(s.path, s.limit(), false)?.ends.length ?? 0); setImmediate(probe); };
  release.push(() => { probing = false; });
  probe();
  const history = await waitCommandHistory(s.path, s.limit(), 60_000);
  probing = false;
  expect(history).toMatchObject({ complete: true, through: s.limit() });
  expect(history!.ends).toHaveLength(1500);
  expect(reads(s.path)).toBeLessThanOrEqual(Math.ceil(s.limit() / MIB) + 1);
  const heard = known.slice(1).map((ends, index) => ends - known[index]!).filter((more) => more > 0);
  expect(heard.length).toBeGreaterThan(0);
  expect(Math.min(...heard)).toBeGreaterThan(100);
}, 5000);

it("takes in the rest of a window a slice ended in without reading it again", async () => {
  const s = fixture();
  const ids = Array.from({ length: 3000 }, (_, index) => `c${index}`);
  writeFileSync(s.path, ids.map((id) => notice(id) + json({ type: "progress", value: "x".repeat(1024) })).join(""));
  const clock = performance.now.bind(performance);
  let moved = 0;
  const now = spyOn(performance, "now").mockImplementation(() => clock() + (moved += 0.02));
  release.push(() => now.mockRestore());
  let windows = 0;
  wrapReads((_, work) => (file) => work({ ...file, window: (position, length) => { windows++; return file.window(position, length); } }));
  const history = await waitCommandHistory(s.path, s.limit(), 60_000);
  expect(history).toMatchObject({ complete: true, through: s.limit() });
  expect(history!.ends.map((end) => end.id)).toEqual(ids);
  expect(windows).toBeLessThanOrEqual(Math.ceil(s.limit() / MIB) + 1);
}, 5000);

it("starts over on a transcript rewritten and grown while it reads a window ahead", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("a") + filler.repeat(4));
  let rewritten = false;
  wrapReads((_, work) => (file) => work({ ...file, ahead: (position, length) => {
    file.ahead(position, length);
    if (!rewritten) { rewritten = true; writeFileSync(s.path, notice("b") + filler.repeat(5)); }
  } }));
  const read = await waitCommandHistory(s.path, s.limit(), 60_000);
  expect(rewritten).toBe(true);
  expect(read).toMatchObject({ complete: true });
  expect(read!.ends.map((end) => end.id)).toEqual(["b"]);
}, 5000);

it("lets a small session have its turn after each slow read of a large one", async () => {
  const large = fixture();
  writeFileSync(large.path, notice("large") + filler.repeat(8));
  const small = fixture("small");
  writeFileSync(small.path, notice("small"));
  let answered: Promise<number> | undefined;
  const reads = slowReads((path, count) => {
    if (path === large.path && count === 1) answered = waitCommandHistory(small.path, small.limit(), 60_000).then((found) => {
      expect(found!.ends.map((end) => end.id)).toEqual(["small"]);
      return reads(large.path);
    });
  });
  // a read that takes over 50 ms (STALL_MS) lets the others go on beside it, by the real clock: a slow runner is not to be one
  const timer = globalThis.setTimeout;
  using _timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => timer(run, ms === 50 ? 60_000 : ms)) as typeof setTimeout);
  const reading = waitCommandHistory(large.path, large.limit(), 60_000);
  expect((await reading)!.complete).toBe(true);
  expect(reads(large.path)).toBeGreaterThan(8);
  expect(await answered!).toBe(1);
}, 5000);

it("keeps a transcript open across turns while no other session waits", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(8));
  const reads = slowReads(undefined, OPEN_MS);
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.complete).toBe(true);
  expect(reads(s.path)).toBeGreaterThan(8);
  expect(reads.elapsed()).toBeLessThan(took(reads(s.path), 2));
}, 5000);

it("lets go of a transcript it keeps open at the end of the turn another session is asked for in", async () => {
  const large = fixture();
  writeFileSync(large.path, notice("large") + filler.repeat(8));
  const small = fixture("small");
  writeFileSync(small.path, notice("small"));
  let answered: Promise<number> | undefined;
  const reads = slowReads((path, count) => {
    if (path === large.path && count === 3) answered = waitCommandHistory(small.path, small.limit(), 60_000).then((found) => {
      expect(found!.ends.map((end) => end.id)).toEqual(["small"]);
      return reads(large.path);
    });
  });
  expect((await waitCommandHistory(large.path, large.limit(), 60_000))!.complete).toBe(true);
  expect(await answered!).toBeLessThan(reads(large.path));
}, 5000);

it("lets go of a transcript it keeps open well before the read's deadline", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(8));
  let now = Date.now();
  setSystemTime(new Date(now));
  try {
    slowReads((_, count) => { if (count === 2 || count === 4) setSystemTime(new Date(now += 5_000)); });
    expect(await waitCommandHistory(s.path, s.limit(), 60_000)).toMatchObject({ complete: true, through: s.limit() });
  } finally { setSystemTime(); }
}, 5000);

it("lets go of a transcript it keeps open at the end of the turn another reader waits for it in", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(8));
  let other: Promise<number> | undefined;
  const reads = slowReads((_, count) => { if (count === 3) other = transcriptReader.read(s.path, async () => reads(s.path)); });
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.complete).toBe(true);
  expect(await other!).toBe(3);
}, 5000);

it("lets go of a transcript it keeps open at the end of a turn that told a watcher of an end", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("first") + filler.repeat(8));
  let heard = -1;
  const reads = slowReads();
  commandHistory(s.path, s.limit(), false);
  release.push(watchCommandHistory(s.path, () => { if (heard < 0 && commandHistory(s.path, s.limit(), false)!.ends.length > 0) heard = reads(s.path); })!);
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.complete).toBe(true);
  expect(heard).toBe(1);
}, 5000);

it("reads on in the same lease when the session it reads is asked for again", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(8));
  let at = 0;
  const reads = slowReads((_, count) => { at = reads.elapsed(); if (count === 3) commandHistory(s.path, s.limit()); }, OPEN_MS);
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.complete).toBe(true);
  expect(reads(s.path)).toBeGreaterThan(8);
  expect(at).toBe(took(reads(s.path), 1));
}, 5000);

it("gives each turn of a transcript it keeps open a slice of its own", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(16));
  const bytes = readFileSync(s.path);
  let waited = 0;
  const base = performance.now();
  const now = spyOn(performance, "now").mockImplementation(() => base + waited);
  release.push(() => now.mockRestore());
  wrapReads((_, work) => (file) => work({ ...file, stat: async () => file.initial, ahead: () => {}, waited: () => false, window: async (position, length) => {
    waited += 1;
    return bytes.subarray(position, position + length);
  } }));
  const runs: number[] = [];
  let probing = true;
  const probe = () => { runs.push(waited); if (probing) setImmediate(probe); };
  let answered = "no answer yet";
  // a run cut off by the test's timeout (seen on a hosted Windows runner, #5454) says how far the read got
  release.push(() => {
    if (probing) console.error(`the read was cut off: ${waited} of the file's windows read, ${runs.length} event loop turns, the last turns at ${runs.slice(-6).join(", ")}, answer: ${answered}`);
    probing = false;
  });
  probe();
  const evidence = await waitCommandHistory(s.path, s.limit(), 60_000);
  answered = JSON.stringify(evidence && { complete: evidence.complete });
  expect(evidence!.complete).toBe(true);
  probing = false;
  expect(waited).toBeGreaterThan(16);
  const held = runs.slice(1).map((at, index) => at - runs[index]!).filter((ms) => ms > 0);
  expect(Math.max(...held)).toBeLessThanOrEqual(5);
  expect(held.slice(0, -1).every((ms) => ms >= 2)).toBe(true);
}, 5000);

it.skipIf(process.platform !== "linux")("holds the event loop no longer than a slice and the call that ended it when it reads on the event loop", async () => {
  const s = fixture();
  writeFileSync(s.path, Array.from({ length: 6000 }, (_, index) => notice(`c${index}`) + json({ type: "progress", value: "x".repeat(1024) })).join(""));
  let clock = performance.now();
  const statfs = fsp.statfs;
  const local = spyOn(fsp, "statfs").mockImplementation((async (directory: string) => {
    const found = { ...(await statfs(directory)), type: 0x9123683e };
    clock += 2;
    return found;
  }) as typeof statfs);
  const now = spyOn(performance, "now").mockImplementation(() => clock += 0.01);
  const readSync = fs.readSync, fstatSync = fs.fstatSync;
  const reads = spyOn(fs, "readSync").mockImplementation(((...args: Parameters<typeof readSync>) => { clock += 0.5; return readSync(...args); }) as typeof readSync);
  const stats = spyOn(fs, "fstatSync").mockImplementation(((...args: Parameters<typeof fstatSync>) => { clock += 0.5; return fstatSync(...args); }) as typeof fstatSync);
  release.push(() => { local.mockRestore(); now.mockRestore(); reads.mockRestore(); stats.mockRestore(); });
  const runs: number[] = [];
  let probing = true;
  const probe = () => { runs.push(clock); if (probing) setImmediate(probe); };
  release.push(() => { probing = false; });
  probe();
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.complete).toBe(true);
  probing = false;
  expect(reads.mock.calls.length).toBeGreaterThanOrEqual(Math.ceil(s.limit() / MIB));
  const held = runs.slice(1).map((at, index) => at - runs[index]!);
  expect(held.filter((ms) => ms > 4).length).toBeGreaterThan(4);
  expect(Math.max(...held)).toBeLessThanOrEqual(4 + 0.5 + 0.5 + 0.5);
}, 5000);

it("reads one slice for a request nobody watches or waits for", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(9));
  slowReads();
  commandHistory(s.path, s.limit());
  await commandHistorySettled();
  const { through } = commandHistory(s.path, s.limit(), false)!;
  expect(through).toBeGreaterThan(0);
  expect(through).toBeLessThan(s.limit());
  expect(commandHistorySize()).toMatchObject({ draining: false, waiting: 0, timers: 0 });
}, 5000);

it("reads on in one lease for a tracker's watch after it hears the first end", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(9));
  const reads = slowReads();
  commandHistory(s.path, s.limit());
  const done = gate();
  let first: number | null = null;
  release.push(watchCommandHistory(s.path, () => {
    const history = commandHistory(s.path, s.limit(), false)!;
    if (first === null && history.ends.length > 0) first = history.through;
    if (history.complete) done.open();
  })!);
  await done.opened;
  expect(reads(s.path)).toBeGreaterThan(9);
  expect(first).not.toBeNull();
  expect(first!).toBeLessThan(s.limit());
}, 5000);

it("lets go of a transcript it keeps open at the end of the turn it started over in", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("a") + filler.repeat(16));
  expect((await waitCommandHistory(s.path, s.limit(), 60_000))!.ends.map((end) => end.id)).toEqual(["a"]);
  let waited = 0, reads = 0, heard = -1, through = -1;
  const base = performance.now();
  const now = spyOn(performance, "now").mockImplementation(() => base + waited);
  release.push(() => now.mockRestore());
  wrapReads((_, work) => (file) => work({ ...file, window: async (position, length) => {
    const bytes = await file.window(position, length);
    waited += 1;
    reads++;
    return bytes;
  } }));
  release.push(watchCommandHistory(s.path, () => { if (heard < 0) { heard = reads; through = commandHistory(s.path, s.limit(), false)!.through; } })!);
  writeFileSync(s.path, notice("a") + json({ type: "progress", value: "y".repeat(1024) }) + filler.repeat(17));
  const read = await waitCommandHistory(s.path, s.limit(), 60_000);
  expect(read!.ends.map((end) => end.id)).toEqual(["a"]);
  expect(reads).toBeGreaterThan(16);
  expect(heard).toBeGreaterThan(0);
  expect(through).toBeLessThan(s.limit());
}, 5000);

function controlledClock() {
  jest.useFakeTimers();
  release.push(() => jest.useRealTimers());
}

function holdWindows(...paths: string[]) {
  const holds = new Map(paths.map((path) => {
    const entered = gate(), held = gate();
    release.push(held.open);
    return [path, { entered: entered.opened, release: held.open, open: entered.open, held: held.opened }];
  }));
  wrapReads((path, work) => {
    const hold = holds.get(path);
    return hold === undefined ? work : (file) => work({ ...file, waited: () => true, window: async (position, length) => {
      hold.open();
      await hold.held;
      return file.window(position, length);
    } });
  });
  return (path: string) => holds.get(path)!;
}

it("reads another transcript while one transcript's read is stuck on its disk", async () => {
  const a = fixture("a"), b = fixture("b");
  writeFileSync(a.path, notice("a"));
  writeFileSync(b.path, notice("b"));
  const held = holdWindows(a.path)(a.path);
  controlledClock();
  const first = waitCommandHistory(a.path, a.limit(), 60_000);
  await held.entered;
  const other = waitCommandHistory(b.path, b.limit(), 60_000);
  jest.advanceTimersByTime(50);
  const found = await other;
  expect(found).toMatchObject({ complete: true, through: b.limit() });
  expect(found!.ends.map((end) => end.id)).toEqual(["b"]);
  held.release();
  expect(await first).toMatchObject({ complete: true, ends: [{ id: "a" }] });
}, 5000);

it("reads no other session beside a transcript it keeps open that takes its turns, however long it reads", async () => {
  const large = fixture();
  writeFileSync(large.path, notice("large") + filler.repeat(8));
  const small = fixture("small");
  writeFileSync(small.path, notice("small"));
  controlledClock();
  let answered: Promise<unknown> | undefined;
  const open: number[] = [];
  const reads = slowReads((path, count) => {
    if (path === small.path) open.push(transcriptReader.size().active);
    else if (count === 3) {
      setImmediate(() => {
        answered = waitCommandHistory(small.path, small.limit(), 60_000).then(() => reads(large.path));
        jest.advanceTimersByTime(50);
      });
    }
  });
  expect((await waitCommandHistory(large.path, large.limit(), 60_000))!.complete).toBe(true);
  expect(await answered!).toBeLessThan(reads(large.path));
  expect(open).toEqual([1]);
}, 5000);

it("starts no more slices beside stuck ones than the reader has room for", async () => {
  const a = fixture("a"), b = fixture("b"), c = fixture("c");
  for (const s of [a, b, c]) writeFileSync(s.path, notice("done"));
  const holds = holdWindows(a.path, b.path);
  const heldA = holds(a.path), heldB = holds(b.path);
  controlledClock();
  const first = waitCommandHistory(a.path, a.limit(), 60_000);
  await heldA.entered;
  const second = waitCommandHistory(b.path, b.limit(), 60_000);
  jest.advanceTimersByTime(50);
  await heldB.entered;
  const third = waitCommandHistory(c.path, c.limit(), 150);
  jest.advanceTimersByTime(50);
  for (let turn = 0; turn < 3; turn++) await new Promise<void>((resolve) => setImmediate(resolve));
  jest.advanceTimersByTime(100);
  expect(await third).toMatchObject({ complete: false, through: 0 });
  expect(transcriptReader.size()).toMatchObject({ active: transcriptReader.capacity, waiting: 0 });
  heldA.release();
  expect(await first).toMatchObject({ complete: true });
  const after = waitCommandHistory(c.path, c.limit(), 60_000);
  jest.advanceTimersByTime(50);
  expect(await after).toMatchObject({ complete: true });
  heldB.release();
  expect(await second).toMatchObject({ complete: true });
}, 5000);

it("gives up a read stuck in flight once the last server lets go", async () => {
  const a = fixture("a"), b = fixture("b");
  writeFileSync(a.path, notice("a"));
  writeFileSync(b.path, notice("b"));
  const held = holdWindows(a.path)(a.path);
  const hold = holdCommandHistory();
  const first = waitCommandHistory(a.path, a.limit(), 60_000);
  await held.entered;
  hold();
  expect(await first).toBeNull();
  await commandHistorySettled();
  expect(commandHistorySize()).toMatchObject({ draining: false, sessions: 0, waiting: 0 });
  expect(transcriptReader.size().active).toBe(1);
  expect(await waitCommandHistory(b.path, b.limit(), 1000)).toMatchObject({ complete: true, ends: [{ id: "b" }] });
  const again = waitCommandHistory(a.path, a.limit(), 60_000);
  held.release();
  expect(await again).toMatchObject({ complete: true, ends: [{ id: "a" }] });
  await transcriptReader.settled();
  expect(transcriptReader.size()).toEqual({ active: 0, waiting: 0, paths: 0 });
}, 5000);

it("waits out another reader's lease of the transcript, however long, and counts its own time from its lease", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("large") + filler.repeat(8));
  controlledClock();
  const held = gate(), entered = gate();
  const other = transcriptReader.read(s.path, async () => { entered.open(); await held.opened; });
  await entered.opened;
  slowReads((_, count) => { if (count === 3) jest.advanceTimersByTime(5_000); });
  const reading = waitCommandHistory(s.path, s.limit(), 60_000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(transcriptReader.size()).toMatchObject({ active: 1, waiting: 1 });
  jest.advanceTimersByTime(18_000);
  held.open();
  await other;
  expect(await reading).toMatchObject({ complete: true, through: s.limit() });
}, 5000);

it("gives up the wait for the lease of a read let go of meanwhile, and never opens the transcript for it", async () => {
  const s = fixture();
  writeFileSync(s.path, notice("evicted"));
  const held = gate(), entered = gate();
  release.push(held.open);
  const other = transcriptReader.read(s.path, async () => { entered.open(); await held.opened; });
  await entered.opened;
  let leased = 0;
  wrapReads((path, work) => async (file) => { if (path === s.path) leased++; return work(file); });
  commandHistory(s.path, s.limit());
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(transcriptReader.size()).toMatchObject({ active: 1, waiting: 1 });
  for (let index = 0; index < 16; index++) {
    const other = fixture(`other${index}`);
    writeFileSync(other.path, notice(`o${index}`));
    commandHistory(other.path, 0, false);
  }
  expect(transcriptReader.size()).toMatchObject({ active: 1, waiting: 0 });
  await commandHistorySettled();
  held.open();
  await other;
  await transcriptReader.settled();
  expect(leased).toBe(0);
}, 5000);

it("drops a window read across a start over that a request made while the window waited for the disk", async () => {
  const s = fixture();
  const tick = Math.ceil(Date.now() / 1000) + 60;
  writeFileSync(s.path, notice("a") + filler + notice("c") + filler);
  utimesSync(s.path, tick, tick);
  const second = gate(), secondEntered = gate(), rest = gate(), restEntered = gate();
  release.push(second.open, rest.open);
  let held = 0;
  wrapReads((_, work) => (file) => work({ ...file, ahead: () => {}, window: async (position, length) => {
    if (position > 0) {
      if (held++ === 0) { secondEntered.open(); await second.opened; } else { restEntered.open(); await rest.opened; }
    }
    return file.window(position, length);
  } }));
  commandHistory(s.path, s.limit());
  release.push(watchCommandHistory(s.path, () => {})!);
  await secondEntered.opened;
  writeFileSync(s.path, notice("b") + filler + notice("c") + filler);
  utimesSync(s.path, tick, tick);
  expect(commandHistory(s.path, s.limit(), false)!.ends).toEqual([]);
  second.open();
  await restEntered.opened;
  expect(commandHistory(s.path, s.limit(), false)!.ends.map((end) => end.id)).toEqual(["b"]);
  rest.open();
  expect(await waitCommandHistory(s.path, s.limit(), 60_000)).toMatchObject({ complete: true, ends: [{ id: "b" }, { id: "c" }] });
}, 5000);

it("reads another transcript while one on a network filesystem is stuck in its native read", async () => {
  // every transcript on NFS: read through the thread pool, where a read can wait on the network for good
  const statfs = fsp.statfs;
  const network = spyOn(fsp, "statfs").mockImplementation((async (directory: string) => ({ ...(await statfs(directory)), type: 0x6969 })) as typeof statfs);
  release.push(() => network.mockRestore());
  const a = fixture("a"), b = fixture("b");
  writeFileSync(a.path, notice("a"));
  writeFileSync(b.path, notice("b"));
  const entered = gate(), held = gate();
  release.push(held.open);
  const open = fsp.open;
  const opens = spyOn(fsp, "open").mockImplementation((async (...args: Parameters<typeof open>) => {
    const handle = await open(...args);
    if (args[0] === a.path) {
      const read = handle.read.bind(handle) as (...rest: unknown[]) => Promise<unknown>;
      handle.read = (async (...rest: unknown[]) => { entered.open(); await held.opened; return read(...rest); }) as typeof handle.read;
    }
    return handle;
  }) as typeof open);
  release.push(() => opens.mockRestore());
  controlledClock();
  const first = waitCommandHistory(a.path, a.limit(), 60_000);
  await entered.opened;
  const other = waitCommandHistory(b.path, b.limit(), 60_000);
  jest.advanceTimersByTime(50);
  expect(await other).toMatchObject({ complete: true, through: b.limit(), ends: [{ id: "b" }] });
  held.open();
  expect(await first).toMatchObject({ complete: true, ends: [{ id: "a" }] });
}, 5000);

describe("incremental state machine parity and I/O (#5607)", () => {
  const patchAt = (path: string, offset: number, line: string) => {
    const fd = openSync(path, "r+");
    try {
      const data = Buffer.from(line);
      writeSync(fd, data, 0, data.length, offset);
    } finally { closeSync(fd); }
  };

  // A finished history slice re-polls the tracker through `pollAsync` (#5891), so the next slice starts after the
  // settle that used to cover it. A poll this helper starts can lose to a newer one a slice's watch started, so it
  // awaits every outstanding poll, and returns once no poll is running and no history work is queued or running.
  async function settleStatus(tracker: ClaudeSubagentStatus): Promise<void> {
    const polls = new Set<Promise<void>>();
    const spy = spyOn(tracker, "pollAsync").mockImplementation(function (this: ClaudeSubagentStatus, ...args) {
      const poll = ClaudeSubagentStatus.prototype.pollAsync.apply(this, args);
      polls.add(poll);
      void poll.finally(() => polls.delete(poll));
      return poll;
    });
    try {
      for (let round = 0; round < 64; round++) {
        await commandHistorySettled();
        await tracker.pollAsync();
        while (polls.size > 0) await Promise.all([...polls]);
        const size = commandHistorySize();
        if (size.waiting === 0 && !size.draining && polls.size === 0) return;
      }
    } finally { spy.mockRestore(); }
    throw new Error("command history still reading after 64 polls");
  }

  // `base` is the clock the test dates its completions from: a launch dated from a later clock would come after them.
  function makeSubagentTranscript(ids: readonly string[], body: string, mtimeSec: number, base: number) {
    const root = newDir("ovis-history-probe-");
    const dir = join(root, "session", "subagents");
    mkdirSync(dir, { recursive: true });
    const atIso = (step: number) => new Date(base + step * 1000).toISOString();
    writeFileSync(join(dir, "agent-review.meta.json"), json({ description: "review", agentType: "reviewer", toolUseId: "toolu_review" }));
    const agentLines = ids.map((id) => {
      const call = `call_${id}`;
      return json({ type: "assistant", isSidechain: true, timestamp: atIso(1), message: { role: "assistant", content: [{ type: "tool_use", id: call, name: "Bash", input: { command: "bun test" } }] } })
        + json({ type: "user", isSidechain: true, timestamp: atIso(2), message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: "Command running in background" }] }, toolUseResult: { backgroundTaskId: id } });
    }).join("");
    writeFileSync(join(dir, "agent-review.jsonl"), agentLines);
    const path = join(root, "session.jsonl");
    writeFileSync(path, body);
    utimesSync(path, mtimeSec, mtimeSec);
    return { path, atIso };
  }

  it("keeps completed commands over 4 MiB of notices from regressing to running after an append (#5607)", async () => {
    const ids = ["suite", "b", "c", "d", "e"];
    const old = Math.floor(Date.now() / 1000) - 60;
    const base = Date.now() - 60_000;
    const noticeAt = (id: string, pad = 0) => json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(base + 3000).toISOString(),
      content: `<task-notification><task-id>${id}</task-id><status>completed</status><summary>Background command finished</summary></task-notification>`,
      pad: "x".repeat(pad),
    });
    const block = json({ type: "progress", value: "x".repeat(4096) }).repeat(256);
    const body = ids.map((id) => noticeAt(id, 900 * 1024)).join("") + block.repeat(17);
    const { path } = makeSubagentTranscript(ids, body, old, base);
    forgetSubagents();
    const pane = { pane_id: "p", agent: "claude", cwd: "/work", agent_status: "idle", focused: false, revision: 1 } as HerdrPane;
    const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
    let clockNow = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    try {
      await tracker.refresh([pane]);
      await settleStatus(tracker);
      expect(tracker.countOf("p")).toBe(1);
      // One ordinary 41-byte progress append must never drop the oldest completion behind a 4 MiB budget.
      appendFileSync(path, json({ type: "progress", value: "one append" }));
      await settleStatus(tracker);
      expect(tracker.countOf("p")).toBe(1);
      const afterAppend = commandHistory(path, body.length, false)!;
      expect(afterAppend.complete).toBe(true);
      expect(afterAppend.ends.map((end) => end.id)).toEqual(ids);
      expect(wholeClaudeSubagents(path, true, clockNow, null, Infinity, () => clockNow, afterAppend).find((task) => task.id === "suite")?.status).toBe("completed");
      // After quiet verification settles, further checks read 0 bytes and keep all 5 completions.
      clockNow += 6_000;
      commandHistory(path, body.length, true);
      await settleStatus(tracker);
      expect(tracker.countOf("p")).toBe(1);
      let windows = 0;
      wrapReads((_, work) => (file) => work({ ...file, window: (pos, len) => { windows++; return file.window(pos, len); } }));
      clockNow += 61_000;
      commandHistory(path, body.length, true);
      await commandHistorySettled();
      expect(windows).toBe(0);
      expect(commandHistory(path, body.length, false)!.ends.map((end) => end.id)).toEqual(ids);
    } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
  }, 15_000);

  it("detects a middle rewrite plus append on the first quiet verification pass (#5607)", async () => {
    const old = Math.floor(Date.now() / 1000) - 60;
    const base = Date.now() - 60_000;
    const noticeLine = json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(base + 3000).toISOString(),
      content: "<task-notification><task-id>suite</task-id><status>completed</status><summary>Background command finished</summary></task-notification>",
    });
    const missingLine = noticeLine.replace("enqueue", "dequeue");
    const block = json({ type: "progress", value: "x".repeat(4096) }).repeat(256);
    const middle = block.repeat(3);
    const tail = block.repeat(17);
    const body = middle + missingLine + tail;
    const { path } = makeSubagentTranscript(["suite"], body, old, base);
    forgetSubagents();
    const pane = { pane_id: "p", agent: "claude", cwd: "/work", agent_status: "idle", focused: false, revision: 1 } as HerdrPane;
    const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
    let clockNow = Date.now();
    const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    try {
      await tracker.refresh([pane]);
      await settleStatus(tracker);
      expect(tracker.countOf("p")).toBe(2);
      // Rewrite an ignored record at ~3 MiB into a completion and append once, then stop writing.
      patchAt(path, Buffer.byteLength(middle), noticeLine);
      appendFileSync(path, json({ type: "progress", value: "one append" }));
      await settleStatus(tracker);
      // First quiet verification pass (after 5 s) must detect the rewrite immediately, not after rotating spans.
      clockNow += 6_000;
      commandHistory(path, body.length, true);
      await settleStatus(tracker);
      expect(tracker.countOf("p")).toBe(1);
      const history = commandHistory(path, body.length, false)!;
      expect(history.complete).toBe(true);
      expect(history.ends.map((end) => end.id)).toEqual(["suite"]);
    } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
  }, 15_000);

  it("cuts window I/O by >70% in the polling-only control (no elapsed watch timers) (#5607)", async () => {
    const s = fixture("large.jsonl");
    const line = json({ type: "progress", value: "x".repeat(4096) });
    const body = line.repeat(Math.round((21.13 * 1024 * 1024) / line.length));
    const old = Math.floor(Date.now() / 1000) - 60;
    writeFileSync(s.path, body);
    utimesSync(s.path, old, old);
    let clockNow = Date.now();
    using _clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    let windows = 0;
    let bytes = 0;
    wrapReads((_, work) => (file) => work({
      ...file,
      window: async (position, length) => {
        const raw = await file.window(position, length);
        windows++;
        bytes += raw.length;
        return raw;
      },
    }));
    const initial = await waitCommandHistory(s.path, body.length);
    expect(initial).toMatchObject({ complete: true, through: body.length });
    windows = 0;
    bytes = 0;
    release.push(watchCommandHistory(s.path, () => {})!);
    let burstBytes = 0;
    for (let pass = 1; pass <= 35; pass++) {
      clockNow += 5_500;
      appendFileSync(s.path, json({ type: "progress", value: pass }));
      const ev = commandHistory(s.path, body.length, true);
      expect(ev).toMatchObject({ complete: true, ends: [] });
      await commandHistorySettled();
      if (pass === 3) burstBytes = bytes;
    }
    // Within the first 3 passes (< MAX_UNVERIFIED_MS), only appended tail bytes are read.
    expect(burstBytes).toBeLessThan(64 * 1024);
    // Across 35 constant 5.5 s appends (192.5 s), main reads ~739.6 MiB (770 windows);
    // bounded 15 s verification reads <= 220 MiB (~-77%) while still verifying the prefix periodically.
    expect(bytes).toBeGreaterThan(body.length);
    expect(bytes).toBeLessThan(220 * 1024 * 1024);
    expect(windows).toBeLessThan(250);
  }, 15_000);

  // main 601f016d2e, same 35 writes, including timers due before each write.
  for (const [interval, mainBytes, saving] of [
    [5_500, 841_998_794, 10],
    [2_000, 310_210_082, 20],
  ] as const) {
    it(`saves at least ${saving}% of window bytes at ${interval} ms with live watch timers (#5607)`, async () => {
      const s = fixture("large.jsonl");
      const line = json({ type: "progress", value: "x".repeat(4096) });
      const body = line.repeat(Math.round((21.13 * 1024 * 1024) / line.length));
      const old = Math.floor(Date.now() / 1000) - 60;
      writeFileSync(s.path, body);
      utimesSync(s.path, old, old);
      controlledClock();
      let bytes = 0, windows = 0, prefixes = 0;
      wrapReads((_, work) => (file) => work({
        ...file,
        window: async (position, length) => {
          const raw = await file.window(position, length);
          if (position === 0) prefixes++;
          windows++;
          bytes += raw.length;
          return raw;
        },
      }));
      const initial = await waitCommandHistory(s.path, body.length);
      expect(initial).toMatchObject({ complete: true, through: body.length });
      bytes = windows = prefixes = 0;
      release.push(watchCommandHistory(s.path, () => {})!);
      for (let pass = 1; pass <= 35; pass++) {
        for (let elapsed = 0; elapsed < interval; elapsed += 500) {
          jest.advanceTimersByTime(500);
          await commandHistorySettled();
        }
        appendFileSync(s.path, json({ type: "progress", value: pass }));
        const now = Date.now() / 1000;
        utimesSync(s.path, now, now);
        expect(commandHistory(s.path, body.length, true)).toMatchObject({ complete: true, ends: [] });
        await commandHistorySettled();
      }
      // Each 5.5 s gap permits a quiet check; 2 s traffic still needs periodic checks.
      expect(prefixes).toBeGreaterThanOrEqual(interval === 5_500 ? 34 : 4);
      expect(bytes).toBeLessThanOrEqual(mainBytes * (100 - saving) / 100);
      expect(windows).toBeLessThan(interval === 5_500 ? 800 : 300);
    }, 15_000);
  }

  it("matches full-read parity on explicit waits across rewrite+grow, beyond-budget removal, active appends, and racy watches (#5607)", async () => {
    const block = json({ type: "progress", value: "x".repeat(4096) }).repeat(256);
    const tail = block.repeat(17);
    const old = Math.floor(Date.now() / 1000) - 60;
    const noticePad = (id: string, pad = 0) => json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: "2026-10-01T12:00:00.000Z",
      content: `<task-notification><task-id>${id}</task-id><status>completed</status><summary>Background command finished</summary></task-notification>`,
      pad: "x".repeat(pad),
    });
    const missing = noticePad("suite").replace("enqueue", "dequeue");

    // 1) Beyond-budget end removal + append: removing the oldest end behind five 900 KiB notices is detected immediately.
    const extra = Array.from({ length: 5 }, (_, i) => noticePad(`filler${i}`, 900 * 1024)).join("");
    const removed = fixture("beyond-budget.jsonl");
    writeFileSync(removed.path, block + noticePad("suite") + extra + tail);
    utimesSync(removed.path, old, old);
    expect((await waitCommandHistory(removed.path, removed.limit()))!.ends.map((end) => end.id)).toEqual(["suite", "filler0", "filler1", "filler2", "filler3", "filler4"]);
    patchAt(removed.path, Buffer.byteLength(block), missing);
    appendFileSync(removed.path, json({ type: "progress", value: "next" }));
    expect((await waitCommandHistory(removed.path, removed.limit()))!.ends.map((end) => end.id)).toEqual(["filler0", "filler1", "filler2", "filler3", "filler4"]);

    // 2) Active rewrite at offset 0 during continuous appends with explicit waits: caught on pass 1 and stays accurate.
    const active = fixture("active.jsonl");
    writeFileSync(active.path, missing + tail);
    utimesSync(active.path, old, old);
    expect((await waitCommandHistory(active.path, active.limit()))!.ends).toEqual([]);
    for (let pass = 0; pass <= 3; pass++) {
      if (pass === 1) patchAt(active.path, 0, noticePad("suite"));
      appendFileSync(active.path, json({ type: "progress", value: pass }));
      const h = await waitCommandHistory(active.path, active.limit());
      expect(h!.complete).toBe(true);
      expect(h!.ends.map((end) => end.id)).toEqual(pass >= 1 ? ["suite"] : []);
    }

    // 3) Racy initial negative (watch-tick and watch-grow): watch stays armed and catches same-tick or growing rewrites.
    const base = Date.now() - 60_000;
    const noticeAt = json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(base + 3000).toISOString(),
      content: "<task-notification><task-id>suite</task-id><status>completed</status><summary>Background command finished</summary></task-notification>",
    });
    const missingAt = noticeAt.replace("enqueue", "dequeue");
    for (const mode of ["watch-tick", "watch-grow"] as const) {
      let clockNow = Date.now();
      const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
      const tick = Math.floor(clockNow / 1000);
      const { path } = makeSubagentTranscript(["suite"], missingAt + tail, tick, base);
      forgetSubagents();
      const pane = { pane_id: "p", agent: "claude", cwd: "/work", agent_status: "idle", focused: false, revision: 1 } as HerdrPane;
      const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
      try {
        await tracker.refresh([pane]);
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(2);
        expect(commandHistorySize().timers).toBeGreaterThanOrEqual(1);
        patchAt(path, 0, noticeAt);
        if (mode === "watch-grow") appendFileSync(path, json({ type: "progress", value: "next" }));
        else utimesSync(path, tick, tick);
        clockNow += 6_000;
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(1);
      } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
    }
  }, 15_000);

  it("verifies the prefix within a bounded time during continuous appends, partial trailing writes, and repeat quiet rewrites (#5607)", async () => {
    const old = Math.floor(Date.now() / 1000) - 60;
    const base = Date.now() - 60_000;
    const noticeLine = json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(base + 3000).toISOString(),
      content: "<task-notification><task-id>suite</task-id><status>completed</status><summary>Background command finished</summary></task-notification>",
    });
    const missingLine = noticeLine.replace("enqueue", "dequeue");
    const block = json({ type: "progress", value: "x".repeat(4096) }).repeat(256);
    const middle = block.repeat(3);
    const tail = block.repeat(17);
    const body = middle + missingLine + tail;
    const pane = { pane_id: "p", agent: "claude", cwd: "/work", agent_status: "idle", focused: false, revision: 1 } as HerdrPane;

    // 1) Continuous 2 s appends after a mid-file rewrite: must catch within MAX_UNVERIFIED_MS (by pass 10 = 20 s).
    {
      const { path } = makeSubagentTranscript(["suite"], body, old, base);
      forgetSubagents();
      let clockNow = Date.now();
      const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
      const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
      try {
        await tracker.refresh([pane]);
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(2);
        patchAt(path, Buffer.byteLength(middle), noticeLine);
        for (let pass = 1; pass <= 10; pass++) {
          clockNow += 2_000;
          appendFileSync(path, json({ type: "progress", value: pass }));
          await settleStatus(tracker);
        }
        expect(tracker.countOf("p")).toBe(1);
        expect(commandHistory(path, body.length, false)!.ends.map((end) => end.id)).toEqual(["suite"]);
      } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
    }

    // 2) Truncate/refill + streaming partial last line: partial line is doubt and verifies on CHECK_INTERVAL_MS (by pass 4 = 8 s).
    {
      const { path } = makeSubagentTranscript(["suite"], body, old, base);
      forgetSubagents();
      let clockNow = Date.now();
      const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
      const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
      try {
        await tracker.refresh([pane]);
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(2);
        writeFileSync(path, middle + noticeLine + tail);
        for (let pass = 1; pass <= 4; pass++) {
          clockNow += 2_000;
          appendFileSync(path, pass === 1 ? '{"type":"progress","value":"' : "x");
          await settleStatus(tracker);
        }
        expect(tracker.countOf("p")).toBe(1);
      } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
    }

    // 3) Second isolated rewrite + append after a clean quiet check: still caught in 6 s (no multi-step backoff).
    {
      const { path } = makeSubagentTranscript(["suite"], body, old, base);
      forgetSubagents();
      let clockNow = Date.now();
      const clock = spyOn(Date, "now").mockImplementation(() => clockNow);
      const tracker = new ClaudeSubagentStatus({ resolve: async () => ({ path, startedAt: null }), onChange: () => {} });
      try {
        await tracker.refresh([pane]);
        await settleStatus(tracker);
        appendFileSync(path, json({ type: "progress", value: "clean" }));
        await settleStatus(tracker);
        clockNow += 6_000;
        commandHistory(path, body.length, true);
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(2);
        patchAt(path, Buffer.byteLength(middle), noticeLine);
        appendFileSync(path, json({ type: "progress", value: "after-clean" }));
        await settleStatus(tracker);
        clockNow += 6_000;
        commandHistory(path, body.length, true);
        await settleStatus(tracker);
        expect(tracker.countOf("p")).toBe(1);
      } finally { tracker.stop(); clock.mockRestore(); forgetSubagents(); }
    }
  }, 20_000);

  it("checks the scanned prefix within MAX_UNVERIFIED_MS while appends keep a watcher's scan from the end (#5607)", async () => {
    const s = fixture();
    const old = Math.floor(Date.now() / 1000) - 60;
    writeFileSync(s.path, notice("suite").replace("enqueue", "dequeue") + filler.repeat(4));
    utimesSync(s.path, old, old);
    commandHistory(s.path, s.limit(), true);
    const stop = watchCommandHistory(s.path, () => {});
    expect(stop).not.toBeNull();
    release.push(stop!);
    await commandHistorySettled();
    expect(commandHistory(s.path, s.limit(), false)!.ends).toEqual([]);
    // Rewrite the first record into a completion, then append on every read: the scan never reaches the end.
    patchAt(s.path, 0, notice("suite"));
    let clockNow = Date.now();
    using _clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    const timer0 = performance.now(), time0 = clockNow;
    const timing = spyOn(performance, "now").mockImplementation(() => timer0 + (clockNow - time0));
    release.push(() => timing.mockRestore());
    let appends = 0;
    let prefixAt: number | null = null;
    wrapReads((name, work) => (file) => work({
      ...file,
      window: async (position, length) => {
        const raw = await file.window(position, length);
        if (name !== s.path) return raw;
        if (position === 0 && prefixAt === null) prefixAt = appends;
        // 50 ms a read: a slice still ends by its own clock, well before the read's budget cancels it
        if (appends < 700) {
          clockNow += 50;
          appendFileSync(s.path, json({ type: "progress", value: ++appends }));
        }
        return raw;
      },
    }));
    appendFileSync(s.path, json({ type: "progress", value: 0 }));
    // The watcher's poll schedules the history again each time, as the status tracker's does.
    for (let pass = 0; pass < 100 && appends < 700; pass++) {
      commandHistory(s.path, s.limit(), true);
      await commandHistorySettled();
    }
    // The first prefix read starts after 15,000 / 50 suffix reads.
    expect<number | null>(prefixAt).toBe(300);
    for (let pass = 0; pass < 10 && !commandHistory(s.path, s.limit(), false)!.ends.length; pass++) {
      commandHistory(s.path, s.limit(), true);
      await commandHistorySettled();
    }
    expect(commandHistory(s.path, s.limit(), false)!.ends.map((end) => end.id)).toEqual(["suite"]);
  }, 15_000);

  it("reads a long record whole for its watch at the pace of its length, and at once for whoever asks", async () => {
    const s = fixture("long.jsonl");
    const old = Math.floor(Date.now() / 1000) - 60;
    const body = notice("suite").replace("enqueue", "dequeue") + filler.repeat(4);
    writeFileSync(s.path, body);
    utimesSync(s.path, old, old);
    // long from 1 MiB on, and the 3 MiB past that are paid for in a minute
    release.push(paceWholeChecksForTests(MIB, 3 * MIB / 60_000));
    let clockNow = Date.now();
    using _clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    let bytes = 0;
    wrapReads((_, work) => (file) => work({ ...file, window: async (position, length) => { const raw = await file.window(position, length); bytes += raw.length; return raw; } }));
    expect(await waitCommandHistory(s.path, body.length)).toMatchObject({ complete: true, ends: [] });
    release.push(watchCommandHistory(s.path, () => {})!);
    const grown = async (passes: number): Promise<void> => {
      for (let pass = 0; pass < passes; pass++) {
        clockNow += 5_500;
        appendFileSync(s.path, json({ type: "progress", value: pass }));
        commandHistory(s.path, body.length, true);
        await commandHistorySettled();
      }
    };
    // 55 s of growth every 5.5 s: every 15 s it was read whole, three times here
    bytes = 0;
    await grown(10);
    expect(bytes).toBeLessThan(64 * 1024);
    // a completion written into what was read, as the record grows on: the watch finds it once the minute is over
    patchAt(s.path, 0, notice("suite"));
    await grown(2);
    expect(bytes).toBeGreaterThan(body.length);
    expect(bytes).toBeLessThan(2 * body.length);
    for (let pass = 0; pass < 10 && !commandHistory(s.path, body.length, false)!.ends.length; pass++) {
      commandHistory(s.path, body.length, true);
      await commandHistorySettled();
    }
    expect(commandHistory(s.path, body.length, false)!.ends.map((end) => end.id)).toEqual(["suite"]);
    // and whoever asks for the tasks does not wait for the next minute: written over once more, it is read whole at once
    patchAt(s.path, 0, notice("suite", "cancelled"));
    appendFileSync(s.path, json({ type: "progress", value: "one more" }));
    bytes = 0;
    const asked = await waitCommandHistory(s.path, statSync(s.path).size);
    expect(asked!.ends.map((end) => end.status)).toEqual(["cancelled"]);
    expect(bytes).toBeGreaterThan(body.length);
  }, 15_000);

  async function overdueHistory(prefixMiB: number, tailMiB: number) {
    const s = fixture();
    const page = "{}\n".padStart(1024).repeat(1024);
    writeFileSync(s.path, page.repeat(prefixMiB));
    const old = Math.floor(Date.now() / 1000) - 60;
    utimesSync(s.path, old, old);
    const prefix = s.limit();
    expect(await waitCommandHistory(s.path, prefix)).toMatchObject({ complete: true, through: prefix });
    await commandHistorySettled();
    controlledClock();
    const wall = Date.now(), tick = performance.now();
    const perf = spyOn(performance, "now").mockImplementation(() => tick + (Date.now() - wall));
    release.push(() => perf.mockRestore());
    appendFileSync(s.path, notice("tail") + page.repeat(tailMiB));
    commandHistory(s.path, s.limit(), false);
    jest.advanceTimersByTime(15_000);
    return { ...s, prefix };
  }

  it("reads a long record whole at the pace of its last reading, however fast it grows since, and also after the clock was set back", async () => {
    const old = Math.floor(Date.now() / 1000) - 60, body = notice("suite").replace("enqueue", "dequeue") + filler.repeat(4);
    release.push(paceWholeChecksForTests(MIB, 3 * MIB / 60_000));
    let clockNow = Date.now();
    using _clock = spyOn(Date, "now").mockImplementation(() => clockNow);
    // what is appended costs more than the pace: with it counted in, a check would move on for ever
    const more = json({ type: "progress", value: "x".repeat(400 * 1024) });
    // a second one of its kind, once the clock was set back by an hour
    for (const [name, back] of [["fast.jsonl", 0], ["after-the-clock.jsonl", 3_600_000]] as const) {
      const s = fixture(name);
      writeFileSync(s.path, body);
      utimesSync(s.path, old, old);
      // the one before has been read whole just now, and paid for from here on
      clockNow -= back;
      expect(await waitCommandHistory(s.path, body.length)).toMatchObject({ complete: true, ends: [] });
      release.push(watchCommandHistory(s.path, () => {})!);
      // written over and grown before anybody looks: at the same length it would be read anew at once
      patchAt(s.path, 0, notice("suite"));
      let passes = 0;
      do {
        clockNow += 5_500;
        appendFileSync(s.path, more);
        commandHistory(s.path, body.length, true);
        await commandHistorySettled();
      } while (++passes < 40 && !commandHistory(s.path, body.length, false)!.ends.length);
      // its own reading is paid for in a minute, and that of the one before is over with its clock
      expect(passes).toBeGreaterThanOrEqual(10);
      expect(passes).toBeLessThan(16);
    }
  }, 20_000);

  it("reads no more of a record than what came, where it grows while it is read, and all of it where it changes otherwise", async () => {
    for (const grows of [true, false]) {
      const s = fixture(`${grows}.jsonl`);
      writeFileSync(s.path, filler.repeat(4));
      expect(await waitCommandHistory(s.path, s.limit())).toMatchObject({ complete: true, ends: [] });
      await commandHistorySettled();
      const before = s.limit(), firsts: number[] = [];
      let isDone = false;
      const spy = wrapped((file) => ({
        ...file,
        // as an agent that writes several lines a moment apart, and a reader that waits for the disk
        window: async (position: number, length: number) => {
          const raw = await file.window(position, length);
          if (position === 0) firsts.push(position);
          if (grows && !isDone) { isDone = true; appendFileSync(s.path, json({ type: "progress", value: "between" })); }
          return raw;
        },
        stat: async () => { const now = await file.stat(); if (grows || isDone) return now; isDone = true; return { ...now, mtimeMs: now.mtimeMs + 1 }; },
      }));
      release.push(spy);
      appendFileSync(s.path, notice("one"));
      release.push(watchCommandHistory(s.path, () => {})!);
      commandHistory(s.path, s.limit());
      await commandHistorySettled();
      commandHistory(s.path, s.limit());
      await commandHistorySettled();
      expect(isDone).toBe(true);
      if (grows) expect(firsts).toEqual([]);
      // one that changed otherwise begins anew, and nobody listens there any more: a slice that took too long for all of it,
      // as on a slow runner, is gone on with only for whoever waits
      expect((await waitCommandHistory(s.path, before))!.ends.map((end) => end.id)).toEqual(["one"]);
      if (!grows) expect(firsts.length).toBeGreaterThan(0);
      spy();
    }
  });

  it("reads only what came from another program, whether that keeps the record open or opens it for each line", async () => {
    for (const keeps of [true, false]) {
      const s = fixture(`${keeps}.jsonl`), firsts: number[] = [];
      writeFileSync(s.path, filler.repeat(4));
      expect(await waitCommandHistory(s.path, s.limit())).toMatchObject({ complete: true, ends: [] });
      await commandHistorySettled();
      // no check of the whole comes due meanwhile
      const at = Date.now();
      using _clock = spyOn(Date, "now").mockImplementation(() => at);
      const spy = wrapped((file) => ({ ...file, window: (position: number, length: number) => { if (position === 0) firsts.push(position); return file.window(position, length); } }));
      release.push(spy);
      const writer = Bun.spawn([process.execPath, "-e", `const { appendFileSync, openSync } = require("node:fs"), to = ${keeps} ? openSync(process.argv[1], "a") : process.argv[1]; for await (const line of console) { appendFileSync(to, line + "\\n"); console.log("written"); }`, s.path], { stdin: "pipe", stdout: "pipe", stderr: "inherit" });
      release.push(() => writer.kill());
      const answers = writer.stdout.getReader();
      for (const id of ["one", "two", "three"]) {
        const isTold = heard(s.path, () => commandHistory(s.path, s.limit(), false)!.ends.some((end) => end.id === id));
        await writer.stdin.write(notice(id));
        await writer.stdin.flush();
        await answers.read();
        commandHistory(s.path, s.limit());
        await isTold;
      }
      await commandHistorySettled();
      expect([keeps, firsts.length]).toEqual([keeps, 0]);
      spy();
    }
  }, 20_000);

  it("tells an end that was appended to a record over 64 MiB within a moment, also while no whole check of it is due", async () => {
    const s = fixture("longest.jsonl"), last = 16 * MIB;
    // as Claude writes: each end on a line of its own behind what is there
    writeFileSync(s.path, filler.repeat(Math.ceil(66 * MIB / filler.length)));
    const started = await waitCommandHistory(s.path, last);
    expect(started).toMatchObject({ complete: true, ends: [] });
    let bytes = 0;
    wrapReads((_, work) => (file) => work({ ...file, window: async (position, length) => { const raw = await file.window(position, length); bytes += raw.length; return raw; } }));
    for (const id of ["one", "two", "three"]) {
      const isTold = heard(s.path, () => commandHistory(s.path, last, false)!.ends.some((end) => end.id === id));
      appendFileSync(s.path, json({ type: "progress", value: id }) + notice(id));
      commandHistory(s.path, last, true);
      await isTold;
    }
    // for each the end of the record that is asked for is read, as ever, and never all of it
    expect(bytes).toBeLessThan(statSync(s.path).size);
  }, 30_000);

  it("reads an explicit waiter's suffix before an overdue prefix check (#5607)", async () => {
    const s = await overdueHistory(20, 17);
    wrapReads((_, work) => (file) => work({
      ...file,
      window: async (position, length) => {
        const raw = await file.window(position, length);
        if (position < s.prefix) jest.advanceTimersByTime(575);
        return raw;
      },
    }));
    const result = await waitCommandHistory(s.path, s.limit(), 10_000);
    await commandHistorySettled();
    expect(result).toMatchObject({ through: s.limit(), ends: [{ id: "tail" }] });
  });

  it("reserves the next lease for suffix progress after a long check (#5607)", async () => {
    const s = await overdueHistory(2, 0);
    let leases = 0, firstTailLease = 0;
    wrapReads((_, work) => {
      const lease = ++leases;
      // This wrapper runs before read() starts the lease's 10 s budget.
      if (lease > 1 && lease <= 5) jest.advanceTimersByTime(16_000);
      return (file) => work({
        ...file,
        window: async (position, length) => {
          const raw = await file.window(position, length);
          if (position >= s.prefix && !firstTailLease) firstTailLease = lease;
          if (lease <= 5) {
            appendFileSync(s.path, "{}\n");
            jest.advanceTimersByTime(3_000);
          }
          return raw;
        },
      });
    });
    release.push(watchCommandHistory(s.path, () => {})!);
    await commandHistorySettled();
    expect(firstTailLease).toBe(2);
    // what came under the last read is seen by whoever asks next
    commandHistory(s.path, s.limit());
    await commandHistorySettled();
    expect(commandHistory(s.path, s.limit(), false)).toMatchObject({ complete: true, ends: [{ id: "tail" }] });
  });

  it("verifies the prefix on explicit Chat Tasks refresh even while concurrent appends arrive (#5607)", async () => {
    const old = Math.floor(Date.now() / 1000) - 60;
    const base = Date.now() - 60_000;
    const noticeLine = json({
      type: "queue-operation",
      operation: "enqueue",
      timestamp: new Date(base + 3000).toISOString(),
      content: "<task-notification><task-id>suite</task-id><status>completed</status><summary>Background command finished</summary></task-notification>",
    });
    const missingLine = noticeLine.replace("enqueue", "dequeue");
    const block = json({ type: "progress", value: "x".repeat(4096) }).repeat(256);
    const middle = block.repeat(3);
    const tail = block.repeat(17);
    const body = middle + missingLine + tail;
    const { path } = makeSubagentTranscript(["suite"], body, old, base);
    forgetSubagents();
    try {
      const before = (await scanClaudeTasks({ path, live: true, startedAt: null })).find((task) => task.id === "suite")?.status;
      expect(before).toBe("running");
      patchAt(path, Buffer.byteLength(middle), noticeLine);
      appendFileSync(path, json({ type: "progress", value: "first" }));
      let appends = 0;
      let prefixReads = 0;
      wrapReads((name, work) => (file) => work({
        ...file,
        window: async (position, length) => {
          const raw = await file.window(position, length);
          if (name === path && position === 0) prefixReads++;
          if (name === path && position >= body.length && appends < 25) {
            appendFileSync(path, json({ type: "progress", value: ++appends }));
          }
          return raw;
        },
      }));
      const after = (await scanClaudeTasks({ path, live: true, startedAt: null })).find((task) => task.id === "suite")?.status;
      expect(after).toBe("completed");
      expect(prefixReads).toBeGreaterThanOrEqual(1);
      expect(appends).toBeLessThan(5);
    } finally { forgetSubagents(); }
  }, 15_000);

  it("preserves an existing watch verification timer across non-scheduling reads that observe growth (#5607)", async () => {
    const s = fixture();
    const old = Math.floor(Date.now() / 1000) - 60;
    const initial = notice("keep") + filler;
    writeFileSync(s.path, initial);
    utimesSync(s.path, old, old);
    controlledClock();
    const limit = s.limit();
    let notified = 0;
    commandHistory(s.path, limit, true);
    const stop = watchCommandHistory(s.path, () => { notified++; });
    expect(stop).not.toBeNull();
    release.push(stop!);
    await commandHistorySettled();
    // Append once and schedule so the watcher arms its quiet verification timer.
    appendFileSync(s.path, json({ type: "progress", value: "first" }));
    utimesSync(s.path, old + 1, old + 1);
    commandHistory(s.path, limit, true);
    await commandHistorySettled();
    // Rewrite the prefix and append again, then perform a non-scheduling read (schedule=false).
    const rewritten = notice("updated") + filler;
    writeFileSync(s.path, rewritten + json({ type: "progress", value: "first" }) + json({ type: "progress", value: "second" }));
    utimesSync(s.path, old + 2, old + 2);
    commandHistory(s.path, limit, false);
    const beforeAdvance = notified;
    // The existing watch timer must still fire without any further scheduling caller.
    jest.advanceTimersByTime(6_000);
    await commandHistorySettled();
    jest.advanceTimersByTime(6_000);
    await commandHistorySettled();
    expect(notified).toBeGreaterThan(beforeAdvance);
    expect(commandHistory(s.path, limit, false)!.ends.map((end) => end.id)).toEqual(["updated"]);
  }, 10_000);

  it("keeps the end of a command still asked for when more than 5000 others end before the limit", async () => {
    const s = fixture();
    const old = Math.floor(Date.now() / 1000) - 60;
    let body = notice("reused") + notice("asked-for");
    for (let i = 0; i < 6000; i++) body += notice(`other-${i}`);
    writeFileSync(s.path, body);
    utimesSync(s.path, old, old);
    const limit = s.limit();
    // the caller names the commands it has not seen end, as claudeSubagentState does
    commandHistory(s.path, limit, true, new Map([["asked-for", 0], ["reused", Date.parse("2026-10-02T00:00:00Z")]]));
    expect(await waitCommandHistory(s.path, limit, 10_000)).toMatchObject({ complete: true });
    const found = commandHistory(s.path, limit, false, new Map([["asked-for", 0], ["reused", Date.parse("2026-10-02T00:00:00Z")]]));
    expect(found).toMatchObject({ complete: true });
    expect(found!.ends.map((end) => end.id)).toEqual(["asked-for"]);
  }, 15_000);

  it("retains completions inside the requested limit even after >5000 terminal records append past it (#5607)", async () => {
    const s = fixture();
    const old = Math.floor(Date.now() / 1000) - 60;
    writeFileSync(s.path, notice("prefix-keep"));
    utimesSync(s.path, old, old);
    const limit = s.limit();
    expect(await waitCommandHistory(s.path, limit, 10_000)).toMatchObject({ complete: true, ends: [{ id: "prefix-keep" }] });
    // Append 5,010 terminal records past the caller's fixed prefix limit.
    let burst = "";
    for (let i = 0; i < 5010; i++) burst += notice(`tail-${i}`);
    appendFileSync(s.path, burst);
    commandHistory(s.path, limit, true);
    await commandHistorySettled();
    const after = commandHistory(s.path, limit, false, new Map([["prefix-keep", 0]]));
    expect(after).not.toBeNull();
    expect(after!.complete).toBe(true);
    expect(after!.ends.map((end) => end.id)).toEqual(["prefix-keep"]);
  }, 15_000);
});
