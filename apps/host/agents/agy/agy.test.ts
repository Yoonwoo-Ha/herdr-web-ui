import { expect, it, spyOn } from "bun:test";
import { withTempDir } from "../../../../packages/protocol/fs-test-helpers.ts";
import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { AGY_READER } from "./agy-page-reader.ts";
import { AGY_CATALOG_BYTES, AGY_MEDIA_REF, AgyUnavailable, agyCatalog, agyDatabasePath, agyImage, forgetAgyState, parseAgyTranscript, withAgyHistory } from "./agy.ts";
import { LEDGERS_KEPT } from "../common/history-kept.ts";

/** Writes a WAL catalog from a process that then dies without closing it, as agy does when killed:
 * nothing checkpoints, and no handle stays open, so a test may delete side files on any platform. */
async function abandonedWal(dbPath: string, sql: string): Promise<void> {
  const writer = Bun.spawn([process.execPath, "-e", `
    import { Database } from "bun:sqlite";
    new Database(${JSON.stringify(dbPath)}).exec(${JSON.stringify(sql)});
    process.kill(process.pid, "SIGKILL");
  `], { stdout: "ignore", stderr: "pipe" });
  const [stderr] = await Promise.all([new Response(writer.stderr).text(), writer.exited]);
  expect(stderr).toBe("");
  expect([existsSync(`${dbPath}-wal`), existsSync(`${dbPath}-shm`)]).toEqual([true, true]);
}

it("copies a live WAL catalog for a history read on a file thread, not the server's (#2706)", () => withTempDir("agy-thread-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(transcript), { recursive: true });
  await abandonedWal(dbPath, "PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO steps(idx) VALUES (0);");
  fs.writeFileSync(transcript, `${JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "one" })}\n`);
  using writes = spyOn(fs, "writeFileSync");
  expect(await withAgyHistory(transcript, (projection) => projection.indices)).toEqual([0]);
  expect(writes).not.toHaveBeenCalled();
}));

it("reads a stable rollback-journal catalog without creating side files", () => withTempDir("agy-rollback-", (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  const writer = new Database(dbPath);
  try {
    writer.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0);");
  } finally { writer.close(); }

  const catalog = agyCatalog(transcript);

  expect([...catalog]).toEqual([0]);
  expect(existsSync(`${dbPath}-wal`)).toBe(false);
  expect(existsSync(`${dbPath}-shm`)).toBe(false);
  expect(existsSync(`${dbPath}-journal`)).toBe(false);
}));

it("reads a checkpointed WAL catalog without recreating missing side files", () => withTempDir("agy-wal-", (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  const writer = new Database(dbPath);
  try {
    writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0); PRAGMA wal_checkpoint(TRUNCATE);");
  } finally { writer.close(); }
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
  expect([...readFileSync(dbPath).subarray(18, 20)]).toEqual([2, 2]);

  const catalog = agyCatalog(transcript);

  expect([...catalog]).toEqual([0]);
  expect(existsSync(`${dbPath}-wal`)).toBe(false);
  expect(existsSync(`${dbPath}-shm`)).toBe(false);
}));

it.each([
  ["database", AGY_CATALOG_BYTES + 1, 0],
  ["WAL", 8192, AGY_CATALOG_BYTES + 1],
  ["combined", AGY_CATALOG_BYTES / 2, AGY_CATALOG_BYTES / 2 + 1],
] as const)("never copies an oversized %s and reads it only with the pager", (_name, dbBytes, walBytes) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-catalog-limit-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    const writer = new Database(dbPath);
    try {
      writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0); PRAGMA wal_checkpoint(TRUNCATE);");
      truncateSync(dbPath, dbBytes);
      truncateSync(`${dbPath}-wal`, walBytes);
      using reads = spyOn(fs, "readSync");
      using writes = spyOn(fs, "writeFileSync").mockImplementation(() => { throw new Error("unexpected snapshot write"); });
      if (AGY_READER) expect([...agyCatalog(transcript)]).toEqual([0]);
      else expect(() => agyCatalog(transcript)).toThrow(AgyUnavailable);
      expect(reads).toHaveBeenCalledTimes(1);
      expect(reads.mock.calls[0]?.[1].byteLength).toBe(20);
      expect(writes).not.toHaveBeenCalled();
    } finally { writer.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it.each([
  ["the WAL missing", "wal", false],
  ["the SHM missing", "shm", false],
  ["both side files present", null, false],
  ["a symlinked temp root (#2030)", null, true],
] as const)("reads a WAL catalog with %s without changing side files", async (_case, missing, symlinkedTemp) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-wal-pair-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    await abandonedWal(dbPath, "PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO steps(idx) VALUES (1);");
    if (missing !== null) rmSync(`${dbPath}-${missing}`);
    const before = [existsSync(`${dbPath}-wal`), existsSync(`${dbPath}-shm`)];
    expect(before).toEqual([missing !== "wal", missing !== "shm"]);

    const scratch = join(dir, "scratch");
    const alias = join(dir, "tmp-link");
    if (symlinkedTemp) {
      mkdirSync(scratch);
      fs.symlinkSync(scratch, alias, "junction");
    }
    const reader = Bun.spawn([process.execPath, "-e", `
      import { agyCatalog } from ${JSON.stringify(new URL("./agy.ts", import.meta.url).href)};
      console.log(JSON.stringify([...agyCatalog(${JSON.stringify(transcript)})]));
    `], { env: symlinkedTemp ? { ...process.env, TMPDIR: alias, TEMP: alias, TMP: alias } : process.env, stdout: "pipe", stderr: "pipe" });
    const [exitCode, stdout, stderr] = await Promise.all([
      reader.exited, new Response(reader.stdout).text(), new Response(reader.stderr).text(),
    ]);

    expect([existsSync(`${dbPath}-wal`), existsSync(`${dbPath}-shm`)]).toEqual(before);
    expect(stderr).toBe("");
    expect(exitCode).toBe(0);
    expect(JSON.parse(stdout)).toEqual(missing === null ? [0, 1] : [0]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("reads a two-day session's catalog past 64 MiB", () => withTempDir("agy-wal-days-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  // 68 MiB of steps, some still in the WAL: an agy chat went blank at about 81 MiB (48 MiB
  // database, 33 MiB WAL). SQLite's autocheckpoint moves most of the WAL into the database.
  const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => `INSERT INTO steps(idx, payload) VALUES (${from + at}, randomblob(1048576));`).join("");
  await abandonedWal(dbPath, `PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3, payload BLOB); ${rows(0, 48)} PRAGMA wal_checkpoint(TRUNCATE); ${rows(48, 68)}`);
  expect(fs.statSync(dbPath).size + fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(64 * 1024 * 1024);

  expect(agyCatalog(transcript).size).toBe(68);
}));

it("reads a long session's live WAL catalog past 32 MiB and copies it again only when it changes", () => withTempDir("agy-wal-large-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  // 24 MiB checkpointed plus about 10 MiB of WAL, the shape of a long turn (#2618).
  const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, at) => `INSERT INTO steps(idx, payload) VALUES (${from + at}, randomblob(1048576));`).join("");
  await abandonedWal(dbPath, `PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3, payload BLOB); ${rows(0, 24)} PRAGMA wal_checkpoint(TRUNCATE); ${rows(24, 34)}`);
  expect(fs.statSync(dbPath).size + fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(32 * 1024 * 1024);

  const changed = () => Math.max(...[dbPath, `${dbPath}-wal`].flatMap((file) => [fs.statSync(file).mtimeMs, fs.statSync(file).ctimeMs]));
  let now = changed() + 100;
  using _clock = spyOn(Date, "now").mockImplementation(() => now);
  using writes = spyOn(fs, "writeFileSync");
  expect(agyCatalog(transcript).size).toBe(34);
  writes.mockClear();
  expect(agyCatalog(transcript).size).toBe(34);
  if (AGY_READER) expect(writes).not.toHaveBeenCalled();
  else expect(writes).toHaveBeenCalled();
  now += 2500;
  expect(agyCatalog(transcript).size).toBe(34);
  now += 60_000;
  writes.mockClear();
  expect(agyCatalog(transcript).size).toBe(34);
  expect(writes).not.toHaveBeenCalled();
  await abandonedWal(dbPath, "INSERT INTO steps(idx, payload) VALUES (34, NULL);");
  now = changed() + 100;
  expect(agyCatalog(transcript).has(34)).toBe(true);
  if (AGY_READER) expect(writes).not.toHaveBeenCalled();
  else expect(writes).toHaveBeenCalled();
  await abandonedWal(dbPath, "INSERT INTO steps(idx, payload) VALUES (35, NULL);");
  now = changed() + 2500;
  expect(agyCatalog(transcript).has(35)).toBe(true);
  writes.mockClear();
  expect(() => agyCatalog(transcript, () => {
    fs.renameSync(dbPath, `${dbPath}.old`);
    fs.copyFileSync(`${dbPath}.old`, dbPath);
  })).toThrow(AgyUnavailable);
  expect(writes).not.toHaveBeenCalled();
  fs.rmSync(dbPath);
  fs.renameSync(`${dbPath}.old`, dbPath);
  now = changed() + 2500;
  expect(agyCatalog(transcript).size).toBe(36);
  writes.mockClear();
  expect(() => agyCatalog(transcript, () => fs.truncateSync(dbPath, 0))).toThrow(AgyUnavailable);
  expect(writes).not.toHaveBeenCalled();
}));

it("does not recreate a live WAL pair unlinked between its check and open", () => withTempDir("agy-wal-unlink-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  await abandonedWal(dbPath, "PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0); PRAGMA wal_checkpoint(TRUNCATE);");
  const reader = Bun.spawn([process.execPath, "-e", `
      import { agyCatalog, AgyUnavailable } from ${JSON.stringify(new URL("./agy.ts", import.meta.url).href)};
      import { existsSync, rmSync } from "node:fs";
      const path = ${JSON.stringify(dbPath)};
      let removed = false;
      let rows = null;
      try {
        rows = [...agyCatalog(${JSON.stringify(transcript)}, () => {
          if (!existsSync(path + "-wal") || !existsSync(path + "-shm")) throw new Error("pair missing before hook");
          rmSync(path + "-wal");
          rmSync(path + "-shm");
          removed = true;
        })];
      } catch (error) {
        if (!(error instanceof AgyUnavailable)) throw error;
      }
      console.log(JSON.stringify({ removed, rows }));
    `], { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    reader.exited, new Response(reader.stdout).text(), new Response(reader.stderr).text(),
  ]);

  expect([existsSync(`${dbPath}-wal`), existsSync(`${dbPath}-shm`)]).toEqual([false, false]);
  expect(stderr).toBe("");
  expect(exitCode).toBe(0);
  const result = JSON.parse(stdout);
  expect(result.removed).toBe(true);
  expect([null, [0]]).toContainEqual(result.rows);
}));

it("keeps the recorded skill invocation without its expanded metadata", () => {
  const fixture = readFileSync(new URL("../../fixtures/skill-invocations/agy.jsonl", import.meta.url), "utf8");
  const turns = parseAgyTranscript(fixture);
  expect(turns.filter(({ role }) => role === "user").map(({ parts }) => parts)).toEqual([
    [{ kind: "text", text: "/probe-skill hello" }, { kind: "skill", skill: { name: "probe-skill", evidence: "instructions", status: "loaded" } }],
  ]);
});

it("keeps a tool result that follows a wake notice with no planner step in the reply that asked for it", () => {
  const step = (step_index: number, type: string, created_at: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at, content, ...extra });
  const turns = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-09T11:36:17Z", "Run it"),
    step(1, "PLANNER_RESPONSE", "2026-11-09T11:36:25Z", "Done."),
    step(2, "SYSTEM_MESSAGE", "2026-11-09T11:39:00Z", "<SYSTEM_MESSAGE>note</SYSTEM_MESSAGE>"),
    step(3, "GENERIC", "2026-11-09T11:40:00Z", "late tool output"),
  ].join("\n"));
  expect(turns.map(({ role, end_ts, parts }) => ({ role, end_ts, kinds: parts.map((part) => part.kind) }))).toEqual([
    { role: "user", end_ts: undefined, kinds: ["text"] },
    { role: "assistant", end_ts: "2026-11-09T11:36:25Z", kinds: ["text", "tool"] },
  ]);
});

it("keeps raw input when it is not a complete recognized envelope", () => {
  const content = "<USER_REQUEST>\n/probe-skill hello\n</USER_REQUEST>\n<OTHER>raw</OTHER>";
  const turns = parseAgyTranscript(JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content }));
  expect(turns[0]?.parts).toEqual([{ kind: "text", text: content }]);
});

it("starts a new assistant turn when a SYSTEM_MESSAGE wakes the planner after a completed reply, while keeping mid-turn wakeups in the active turn", () => {
  const step = (step_index: number, type: string, created_at: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at, content, ...extra });
  const turns = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-09T11:36:17Z", "Run background job"),
    step(1, "PLANNER_RESPONSE", "2026-11-09T11:36:25Z", "Starting job.", { tool_calls: [{ name: "run_command", args: { CommandLine: "run-job" } }] }),
    step(2, "GENERIC", "2026-11-09T11:36:30Z", "Tool is running as a background task"),
    step(3, "SYSTEM_MESSAGE", "2026-11-09T11:36:35Z", "<SYSTEM_MESSAGE>early notice</SYSTEM_MESSAGE>"),
    step(4, "PLANNER_RESPONSE", "2026-11-09T11:36:40Z", "Waiting for it to finish."),
    step(5, "GENERIC", "2026-11-09T11:36:45Z", "late tool output"),
    step(6, "SYSTEM_MESSAGE", "2026-11-09T13:09:40Z", "<SYSTEM_MESSAGE>task finished</SYSTEM_MESSAGE>"),
    step(7, "PLANNER_RESPONSE", "2026-11-09T13:09:41Z", "Checking results.", { tool_calls: [{ name: "read_file", args: { AbsolutePath: "/out.log" } }] }),
    step(8, "GENERIC", "2026-11-09T13:09:50Z", "ok"),
    step(9, "PLANNER_RESPONSE", "2026-11-09T13:10:05Z", "All done."),
  ].join("\n"));
  expect(turns.map(({ role, ts, end_ts, parts }) => ({
    role,
    ts,
    end_ts,
    texts: parts.filter((part): part is Extract<typeof part, { kind: "text" }> => part.kind === "text").map((part) => part.text),
  }))).toEqual([
    { role: "user", ts: "2026-11-09T11:36:17Z", end_ts: undefined, texts: ["Run background job"] },
    { role: "assistant", ts: "2026-11-09T11:36:25Z", end_ts: "2026-11-09T11:36:40Z", texts: ["Starting job.", "Waiting for it to finish."] },
    { role: "assistant", ts: "2026-11-09T13:09:41Z", end_ts: "2026-11-09T13:10:05Z", texts: ["Checking results.", "All done."] },
  ]);
});

it("renders completed agy background commands and subagents as task_result cards", () => {
  const sid = "8bdcc0e6-168b-4e00-9cd7-11e6fc25a662";
  const sub = "11111111-1111-4111-8111-111111111111";
  const step = (step_index: number, type: string, created_at: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at, content, ...extra });
  const turns = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-09T11:00:00Z", "Run checks"),
    step(1, "PLANNER_RESPONSE", "2026-11-09T11:00:01Z", "", { tool_calls: [
      { name: "run_command", args: { CommandLine: "bun test" } },
      { name: "invoke_subagent", args: { Role: "Audit Docs", TypeName: "research", Model: "flash_lite" } },
    ] }),
    step(2, "GENERIC", "2026-11-09T11:00:02Z", `Tool is running as a background task with task id: ${sid}/task-2\nTask Description: bun test`, { status: "RUNNING" }),
    step(3, "GENERIC", "2026-11-09T11:00:03Z", `Created the following subagent:\n{\n  "conversationId": "${sub}"\n}`),
    step(4, "PLANNER_RESPONSE", "2026-11-09T11:00:04Z", "Waiting for both."),
    step(5, "SYSTEM_MESSAGE", "2026-11-09T11:00:12Z", `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-09T11:00:12Z sender=${sid}/task-2 priority=MESSAGE_PRIORITY_HIGH content=Task id "${sid}/task-2" finished with result:\nCommand exited with code 0.\n\nCommand output:\nAll passed\n</SYSTEM_MESSAGE>`),
    step(6, "SYSTEM_MESSAGE", "2026-11-09T11:00:18Z", `<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-09T11:00:18Z sender=system priority=MESSAGE_PRIORITY_HIGH content=Subagent ${sub} has gone idle. This was the subagent's most recent response: Docs look clean.\n</SYSTEM_MESSAGE>`),
    step(7, "PLANNER_RESPONSE", "2026-11-09T11:00:20Z", "Both finished cleanly."),
  ].join("\n"));
  const cardTurn = turns.find((turn) => turn.parts.some((part) => part.kind === "task_result"));
  expect(cardTurn?.parts).toEqual([{
    kind: "task_result",
    tasks: [
      { id: `${sid}/task-2`, title: "bun test", agent: "command", model: null, status: "completed", duration_ms: 10_000, turns: null, tool_calls: null, tokens: null, result: "Command exited with code 0.\n\nCommand output:\nAll passed" },
      { id: sub, title: "Audit Docs", agent: "research", model: "flash_lite", status: "completed", duration_ms: 15_000, turns: null, tool_calls: null, tokens: null, result: "Docs look clean." },
    ],
  }]);
});

it("summarizes ask_question and Path-based file tool calls", () => {
  const turns = parseAgyTranscript(JSON.stringify({
    step_index: 1,
    type: "PLANNER_RESPONSE",
    status: "DONE",
    content: "",
    tool_calls: [{
      name: "ask_question",
      args: {
        questions: [
          { question: "Which test runner?", options: ["(Recommended) Bun test", "Vitest"] },
          { question: "Which targets?", is_multi_select: true, options: ["Desktop", "Mobile"] },
        ],
      },
    }, {
      name: "read_file",
      args: { Path: "/tmp/example.ts" },
    }],
  }));
  expect(turns[0]?.parts[0]).toMatchObject({
    kind: "tool",
    name: "ask_question",
    summary: "Which test runner? · Which targets?",
  });
  expect(turns[0]?.parts[1]).toMatchObject({
    kind: "tool",
    name: "read_file",
    summary: "/tmp/example.ts",
  });
});

it("pairs consecutive GENERIC results onto matching planner tool calls without extra Tool output rows, and falls back on count or index mismatch", () => {
  const step = (step_index: number, type: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at: "2026-11-22T10:00:00Z", content, ...extra });

  const paired = parseAgyTranscript([
    step(0, "USER_INPUT", "check files"),
    step(1, "PLANNER_RESPONSE", "Reading.", {
      tool_calls: [
        { name: "run_command", args: { CommandLine: "git status" } },
        { name: "read_file", args: { Path: "/repo/a.ts" } },
      ],
    }),
    step(2, "GENERIC", "clean"),
    step(3, "GENERIC", "export const a = 1;"),
    step(4, "PLANNER_RESPONSE", "All good."),
  ].join("\n"));
  expect(paired[1]?.parts.map((part) => part.kind === "tool" ? [part.name, part.summary, part.output] : part.kind === "text" ? part.text : part.kind)).toEqual([
    "Reading.",
    ["run_command", "git status", "clean"],
    ["read_file", "/repo/a.ts", "export const a = 1;"],
    "All good.",
  ]);

  // A page may begin mid-session. Consecutive calls of the same tool pair by position (#4468).
  for (const count of [1, 3, 10]) {
    const calls = Array.from({ length: count }, (_, i) => ({ name: "read_file", args: { Path: `/repo/file-${i}.ts` } }));
    const batch = parseAgyTranscript([
      step(50, "USER_INPUT", "Read the files"), step(51, "PLANNER_RESPONSE", "Reading.", { tool_calls: calls }),
      ...calls.map((_, i) => step(52 + i, "GENERIC", `result ${i}`)), step(52 + count, "PLANNER_RESPONSE", "Done."),
    ].join("\n"));
    expect(batch.flatMap(t => t.parts).filter(part => part.kind === "tool").map(t => [t.name, t.summary, t.output]))
      .toEqual(calls.map((c, i) => [c.name, c.args.Path, `result ${i}`]));
  }

  const gapped = parseAgyTranscript([
    step(0, "USER_INPUT", "check gap"),
    step(1, "PLANNER_RESPONSE", "", { tool_calls: [{ name: "run_command", args: { CommandLine: "ls" } }] }),
    step(3, "GENERIC", "not step 2"),
  ].join("\n"));
  expect(gapped[1]?.parts.map((part) => part.kind === "tool" ? [part.name, part.summary, part.output] : part.kind)).toEqual([
    ["run_command", "ls", ""],
    ["Tool output", "Step 3", "not step 2"],
  ]);
});

it("marks only a turn's settled tool-free planner reply as final_answer", () => {
  const step = (step_index: number, type: string, created_at: string | undefined, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at, content, ...extra });
  const textPhases = (turn: ReturnType<typeof parseAgyTranscript>[number] | undefined) =>
    turn?.parts.filter((part): part is Extract<typeof part, { kind: "text" }> => part.kind === "text").map((part) => [part.text, part.phase]);

  const completed = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "check status"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:02Z", "Checking.", { tool_calls: [{ name: "run_command", args: { CommandLine: "git status" } }] }),
    step(2, "GENERIC", "2026-11-22T10:00:03Z", "clean"),
    step(3, "PLANNER_RESPONSE", "2026-11-22T10:00:05Z", "   "),
    step(4, "PLANNER_RESPONSE", "2026-11-22T10:00:06Z", "First draft."),
    step(5, "PLANNER_RESPONSE", "2026-11-22T10:00:08Z", "Clean working tree."),
  ].join("\n"));
  expect(textPhases(completed[1])).toEqual([
    ["Checking.", undefined],
    ["   ", undefined],
    ["First draft.", undefined],
    ["Clean working tree.", "final_answer"],
  ]);

  const continuedByGeneric = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "run job"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:02Z", "Waiting."),
    step(2, "SYSTEM_MESSAGE", "2026-11-22T10:00:05Z", "<SYSTEM_MESSAGE>note</SYSTEM_MESSAGE>"),
    step(3, "GENERIC", "2026-11-22T10:00:06Z", "late tool output"),
  ].join("\n"));
  expect(textPhases(continuedByGeneric[1])).toEqual([["Waiting.", undefined]]);

  const woken = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "run background job"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:02Z", "Started; waiting."),
    step(2, "SYSTEM_MESSAGE", "2026-11-22T10:01:00Z", "<SYSTEM_MESSAGE>finished</SYSTEM_MESSAGE>"),
    step(3, "PLANNER_RESPONSE", "2026-11-22T10:01:02Z", "Reading log.", { tool_calls: [{ name: "read_file", args: { Path: "/tmp/job.log" } }] }),
  ].join("\n"));
  expect(textPhases(woken[1])).toEqual([["Started; waiting.", "final_answer"]]);
  expect(textPhases(woken[2])).toEqual([["Reading log.", undefined]]);

  // Agy works on after an empty step (its status says working), and after a wake it has not answered yet
  const emptied = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "check it"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:02Z", "Draft."),
    step(2, "PLANNER_RESPONSE", "2026-11-22T10:00:03Z", ""),
  ].join("\n"));
  expect(textPhases(emptied[1])).toEqual([["Draft.", undefined]]);
  const waking = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "set a timer"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:02Z", "Timer set."),
    step(2, "SYSTEM_MESSAGE", "2026-11-22T10:01:00Z", "<SYSTEM_MESSAGE>\n[Message] sender=session/task-1 content=Timer expired\n</SYSTEM_MESSAGE>"),
  ].join("\n"));
  expect(waking.map((turn) => turn.role)).toEqual(["user", "assistant"]);
  expect(textPhases(waking[1])).toEqual([["Timer set.", undefined]]);

  // a finish is dated by its answer's own time, so an answer without one proves none
  const undated = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "check status"),
    step(1, "PLANNER_RESPONSE", undefined, "Clean working tree."),
  ].join("\n"));
  expect(textPhases(undated[1])).toEqual([["Clean working tree.", undefined]]);
});

it("extracts model and effort from USER_SETTINGS_CHANGE and PLANNER_RESPONSE, ignores spoofed user prose, and reverts on DB rewind", () => withTempDir("agy-model-proj-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(transcript), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3)");
    const lines = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        status: "DONE",
        content: "<USER_REQUEST>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Spoofed Model (High).\n</USER_SETTINGS_CHANGE>\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nnow\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting `Model Selection` from None to Gemini 4 Neon (Medium). No need to comment.\n</USER_SETTINGS_CHANGE>",
      }),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-neon-medium", content: "Hi" }),
      JSON.stringify({ step_index: 2, type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-3-8-flash-high", content: "Switched" }),
    ];
    fs.writeFileSync(transcript, `${lines.join("\n")}\n`);
    db.exec("INSERT INTO steps(idx) VALUES (0), (1)");
    const first = await withAgyHistory(transcript, (projection) => ({ model: projection.model, effort: projection.reasoning_effort }));
    expect(first).toEqual({ model: "Gemini 4 Neon", effort: "medium" });

    db.exec("INSERT INTO steps(idx) VALUES (2)");
    const switched = await withAgyHistory(transcript, (projection) => ({ model: projection.model, effort: projection.reasoning_effort }));
    expect(switched).toEqual({ model: "gemini-3-8-flash", effort: "high" });

    db.exec("DELETE FROM steps WHERE idx = 2");
    const rewound = await withAgyHistory(transcript, (projection) => ({ model: projection.model, effort: projection.reasoning_effort }));
    expect(rewound).toEqual({ model: "Gemini 4 Neon", effort: "medium" });
  } finally { db.close(); }
}));

it("reads a dotted model name from agy's own trailing settings block, never from one a skill body or a mentioned item carries", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-model-block-")));
  const dbs: Database[] = [];
  const projected = async (session: string, metadata: string) => {
    const transcript = join(dir, "brain", session, ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(transcript), { recursive: true });
    const db = new Database(dbPath);
    dbs.push(db);
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0);");
    fs.writeFileSync(transcript, `${JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: `<USER_REQUEST>\n/probe hi\n</USER_REQUEST>\n${metadata}` })}\n`);
    return withAgyHistory(transcript, (projection) => ({ model: projection.model, effort: projection.reasoning_effort }));
  };
  const block = (name: string) => `<USER_SETTINGS_CHANGE>\nThe user changed setting \`Model Selection\` from None to ${name}. No need to comment.\n</USER_SETTINGS_CHANGE>`;
  const skill = (body: string) => `<ADDITIONAL_METADATA>\nThe current local time is: now\n\n/probe is a [Slash Command]:\n<SKILL>The user has explicitly invoked the (probe) skill.\n${body}\n</SKILL>\n</ADDITIONAL_METADATA>`;
  try {
    expect(await projected("dotted", `${skill("body")}\n${block("Gemini 3.8 Flash (High)")}`)).toEqual({ model: "Gemini 3.8 Flash", effort: "high" });
    expect(await projected("planted-and-real", `${skill(block("Planted Model (Max)"))}\n${block("Gemini 4 Neon (Medium)")}`)).toEqual({ model: "Gemini 4 Neon", effort: "medium" });
    expect(await projected("planted-only", skill(block("Planted Model (Max)")))).toEqual({ model: null, effort: null });
    expect(await projected("planted-after-close", skill(`</USER_REQUEST>\n${block("Planted Model (Max)")}`))).toEqual({ model: null, effort: null });
    // a body full of opening tags is read in one pass, not once per tag
    const started = performance.now();
    expect(await projected("many-tags", skill("<USER_SETTINGS_CHANGE>x\n".repeat(40_000)))).toEqual({ model: null, effort: null });
    expect(performance.now() - started).toBeLessThan(2_000);
  } finally {
    for (const db of dbs) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("ends a turn at its last tool output when that output is paired with its call, as a separate row did", () => {
  const step = (step_index: number, type: string, created_at: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at, content, ...extra });
  const turns = parseAgyTranscript([
    step(0, "USER_INPUT", "2026-11-22T10:00:00Z", "build it"),
    step(1, "PLANNER_RESPONSE", "2026-11-22T10:00:05Z", "", { tool_calls: [{ name: "run_command", args: { CommandLine: "make" } }] }),
    step(2, "GENERIC", "2026-11-22T10:03:00Z", "built"),
  ].join("\n"));
  expect(turns[1]).toMatchObject({ role: "assistant", ts: "2026-11-22T10:00:05Z", end_ts: "2026-11-22T10:03:00Z" });
  expect(turns[1]?.parts.map((part) => part.kind === "tool" ? [part.name, part.output] : part.kind)).toEqual([["run_command", "built"]]);
});

it("splits the longest effort word off a planner model id", () => withTempDir("agy-model-id-", async (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(dirname(transcript), { recursive: true });
  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1);");
    fs.writeFileSync(transcript, [
      JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "hi" }),
      JSON.stringify({ step_index: 1, type: "PLANNER_RESPONSE", status: "DONE", model: "gemini-4-neon-extra-low", content: "Hi" }),
    ].map((line) => `${line}\n`).join(""));
    expect(await withAgyHistory(transcript, (projection) => ({ model: projection.model, effort: projection.reasoning_effort }))).toEqual({ model: "gemini-4-neon", effort: "extra-low" });
  } finally { db.close(); }
}));

const TINY_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41,
  0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00,
  0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

it("attaches raster media from GENERIC steps to paired calls and standalone rows, skipping non-raster and non-file URIs", () => {
  const step = (step_index: number, type: string, content = "", extra: Record<string, unknown> = {}) =>
    JSON.stringify({ step_index, type, status: "DONE", created_at: "2026-11-22T10:00:00Z", content, ...extra });

  const turns = parseAgyTranscript([
    step(0, "USER_INPUT", "inspect screenshot"),
    step(1, "PLANNER_RESPONSE", "", {
      tool_calls: [
        { name: "read_file", args: { Path: "/repo/a.png" } },
        { name: "read_file", args: { Path: "/repo/b.png" } },
      ],
    }),
    step(2, "GENERIC", "", {
      media: [
        { mime_type: "image/png", uri: "file:///tmp/media/a.png" },
        { mime_type: "image/svg+xml", uri: "file:///tmp/media/bad.svg" },
        { mime_type: "image/jpeg", uri: "https://example.com/remote.jpg" },
      ],
    }),
    step(3, "GENERIC", "text and photo", {
      media: [{ mime_type: "IMAGE/WEBP", uri: "file:///tmp/media/b.webp" }],
    }),
    step(4, "PLANNER_RESPONSE", "Noted."),
    step(5, "GENERIC", "", {
      media: [{ mime_type: "image/gif", uri: "file:///tmp/media/standalone.gif" }],
    }),
  ].join("\n"));

  const tools = turns[1]!.parts.filter((part): part is Extract<typeof part, { kind: "tool" }> => part.kind === "tool");
  expect(tools.length).toBe(3);
  expect(tools[0]!.images).toHaveLength(1);
  expect(tools[0]!.images![0]!.media_type).toBe("image/png");
  expect(AGY_MEDIA_REF.test(tools[0]!.images![0]!.ref)).toBe(true);
  expect(tools[1]!.output).toBe("text and photo");
  expect(tools[1]!.images).toHaveLength(1);
  expect(tools[1]!.images![0]!.media_type).toBe("image/webp");
  expect(tools[2]!.name).toBe("Tool output");
  expect(tools[2]!.images).toHaveLength(1);
  expect(tools[2]!.images![0]!.media_type).toBe("image/gif");
});

it("serves raster images from the session media directory and refuses traversal, symlinks, spoofed bytes and rewound steps", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-media-")));
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const mediaDir = join(dirname(transcript), "media");
  const outsideDir = join(dir, "outside");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });

  const goodPng = join(mediaDir, "good.png");
  const spoofSvg = join(mediaDir, "spoof.png");
  const outsidePng = join(outsideDir, "secret.png");
  const linkedPng = join(mediaDir, "link.png");
  fs.writeFileSync(goodPng, TINY_PNG);
  fs.writeFileSync(spoofSvg, "<svg xmlns='http://www.w3.org/2000/svg'/>");
  fs.writeFileSync(outsidePng, TINY_PNG);
  if (process.platform !== "win32") symlinkSync(outsidePng, linkedPng);

  const lines = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "show" }),
    JSON.stringify({
      step_index: 1,
      type: "GENERIC",
      status: "DONE",
      content: "",
      media: [
        { mime_type: "image/png", uri: pathToFileURL(goodPng).href },
        { mime_type: "image/png", uri: pathToFileURL(spoofSvg).href },
        { mime_type: "image/png", uri: pathToFileURL(outsidePng).href },
        { mime_type: "image/png", uri: pathToFileURL(linkedPng).href },
      ],
    }),
  ];
  fs.writeFileSync(transcript, `${lines.join("\n")}\n`);

  const db = new Database(dbPath);
  try {
    db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1);");
    const turns = parseAgyTranscript(lines.join("\n"));
    const images = (turns[1]!.parts[0] as Extract<(typeof turns)[1]["parts"][number], { kind: "tool" }>).images!;
    expect(images).toHaveLength(4);

    const served = await agyImage(transcript, images[0]!.ref);
    expect(served?.mediaType).toBe("image/png");
    expect(Buffer.from(served!.bytes)).toEqual(TINY_PNG);

    // Non-raster bytes masquerading as image/png, paths outside media/, bad refs
    expect(await agyImage(transcript, images[1]!.ref)).toBeNull();
    expect(await agyImage(transcript, images[2]!.ref)).toBeNull();
    if (process.platform !== "win32") expect(await agyImage(transcript, images[3]!.ref)).toBeNull();
    expect(await agyImage(transcript, "agy-media:1:0:wrongdigest12345")).toBeNull();
    expect(await agyImage(transcript, "not-a-ref")).toBeNull();

    // Symlinked media directory must be refused
    if (process.platform !== "win32") {
      const movedMedia = join(dir, "moved-media");
      fs.renameSync(mediaDir, movedMedia);
      symlinkSync(movedMedia, mediaDir, "dir");
      expect(await agyImage(transcript, images[0]!.ref)).toBeNull();
      rmSync(mediaDir);
      fs.renameSync(movedMedia, mediaDir);
      expect((await agyImage(transcript, images[0]!.ref))?.mediaType).toBe("image/png");
    }

    // A picture the last read holds is served without copying the catalog again
    if (process.platform !== "win32") {
      fs.renameSync(dbPath, `${dbPath}.away`);
      try { expect((await agyImage(transcript, images[0]!.ref))?.mediaType).toBe("image/png"); }
      finally { fs.renameSync(`${dbPath}.away`, dbPath); }
    }

    // A step rewound out of the SQLite catalog is no longer served once the conversation is read again
    db.exec("DELETE FROM steps WHERE idx = 1");
    await withAgyHistory(transcript, () => null);
    expect(await agyImage(transcript, images[0]!.ref)).toBeNull();
  } finally {
    db.close();
    forgetAgyState(transcript);
    rmSync(dir, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("serves no image from a directory swapped in for media/ while it is read", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-media-swap-")));
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const mediaDir = join(dirname(transcript), "media");
  const outsideDir = join(dir, "outside");
  mkdirSync(dirname(agyDatabasePath(transcript)), { recursive: true });
  mkdirSync(mediaDir, { recursive: true });
  mkdirSync(outsideDir, { recursive: true });
  // the same name outside, told apart by its last byte
  fs.writeFileSync(join(mediaDir, "shot.png"), Buffer.concat([TINY_PNG, Buffer.from([1])]));
  fs.writeFileSync(join(outsideDir, "shot.png"), Buffer.concat([TINY_PNG, Buffer.from([2])]));
  const lines = [
    JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "show" }),
    JSON.stringify({ step_index: 1, type: "GENERIC", status: "DONE", content: "", media: [{ mime_type: "image/png", uri: pathToFileURL(join(mediaDir, "shot.png")).href }] }),
  ];
  fs.writeFileSync(transcript, `${lines.join("\n")}\n`);
  const db = new Database(agyDatabasePath(transcript));
  db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1);");
  const ref = (parseAgyTranscript(lines.join("\n"))[1]!.parts[0] as Extract<ReturnType<typeof parseAgyTranscript>[number]["parts"][number], { kind: "tool" }>).images![0]!.ref;
  const realOpen = fs.openSync, realRealpath = fs.realpathSync;
  let swapped = false, restored = false;
  const restore = () => { if (swapped && !restored) { restored = true; rmSync(mediaDir); renameSync(`${mediaDir}.real`, mediaDir); } };
  // media/ becomes a link to outside/ as the read opens it, and is put back before any later check by path
  const open = spyOn(fs, "openSync").mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
    if (!swapped && String(file).startsWith(mediaDir)) {
      swapped = true;
      renameSync(mediaDir, `${mediaDir}.real`);
      symlinkSync(outsideDir, mediaDir, "dir");
    }
    return (realOpen as (...args: unknown[]) => number)(file, ...rest);
  }) as typeof fs.openSync);
  const realpath = spyOn(fs, "realpathSync").mockImplementation(((file: fs.PathLike, ...rest: unknown[]) => {
    if (String(file) === mediaDir) restore();
    return (realRealpath as (...args: unknown[]) => string)(file, ...rest);
  }) as typeof fs.realpathSync);
  try {
    const served = await agyImage(transcript, ref);
    expect(swapped).toBe(true);
    expect(served === null ? null : served.bytes.at(-1)).not.toBe(2);
  } finally {
    open.mockRestore();
    realpath.mockRestore();
    restore();
    db.close();
    forgetAgyState(transcript);
    rmSync(dir, { recursive: true, force: true });
  }
});

it("keeps a history read Agy appends to during it, checking the prefix it had read again", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-append-race-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(transcript), { recursive: true });
    const writer = new Database(dbPath);
    try { writer.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1), (2);"); }
    finally { writer.close(); }
    const step = (index: number, type: string, content: string) => `${JSON.stringify({ step_index: index, type, status: "DONE", content })}\n`;
    fs.writeFileSync(transcript, step(0, "USER_INPUT", "one"));
    expect(await withAgyHistory(transcript, (projection) => projection.indices)).toEqual([0]);
    // a turn runs: Agy appends a step, and another while the read checks the prefix it had read
    fs.appendFileSync(transcript, step(1, "PLANNER_RESPONSE", "two"));
    const real = fs.fstatSync;
    let calls = 0;
    using _stats = spyOn(fs, "fstatSync").mockImplementation(((fd: number, options?: never) => {
      if (++calls === 3) fs.appendFileSync(transcript, step(2, "PLANNER_RESPONSE", "three"));
      return real(fd, options);
    }) as typeof fs.fstatSync);
    // checked again from the file as it is now: both steps appended since the last read
    expect(await withAgyHistory(transcript, (projection) => projection.indices)).toEqual([0, 1, 2]);
    expect(calls).toBeGreaterThan(3);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("keeps later steps for a repeat but rewinds for a step in a gap", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-sparse-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(transcript), { recursive: true });
    const db = new Database(dbPath);
    try { db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (4), (6), (7), (9);"); }
    finally { db.close(); }
    const step = (step_index: number) => `${JSON.stringify({ step_index, type: "GENERIC", status: "DONE" })}\n`;
    const indices = () => withAgyHistory(transcript, (projection) => projection.indices);
    fs.writeFileSync(transcript, [0, 4, 7, 9, 7].map(step).join(""));
    expect(await indices()).toEqual([0, 4, 7, 9]);
    fs.appendFileSync(transcript, step(6));
    expect(await indices()).toEqual([0, 4, 6]);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("replays a byte-identical line as the rewind's replacement once the ledger's first line for it was retired (#6868)", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-identical-replacement-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(transcript), { recursive: true });
    const db = new Database(dbPath);
    const rows = [
      `${JSON.stringify({ step_index: 0, type: "USER_INPUT", status: "DONE", content: "kept" })}\n`,
      `${JSON.stringify({ step_index: 1, type: "GENERIC", status: "DONE", content: "same".repeat(1000) })}\n`,
    ];
    const indices = () => withAgyHistory(transcript, (projection) => projection.indices);
    try {
      db.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1);");
      fs.writeFileSync(transcript, rows.join(""));
      expect(await indices()).toEqual([0, 1]);
      // an idle rewind drops the step from the database first; no ledger line replaces it yet
      db.exec("DELETE FROM steps WHERE idx=1");
      expect(await indices()).toEqual([0]);
      db.exec("INSERT INTO steps(idx) VALUES (1)");
      expect(await indices()).toEqual([0]);
    } finally { db.close(); }
    fs.appendFileSync(transcript, rows[1]!);
    expect(await indices()).toEqual([0, 1]);
    forgetAgyState();
    expect(await indices()).toEqual([0, 1]);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("takes the copy again when Agy writes its database in place during it, a few times at most", () => withTempDir("agy-catalog-rewrite-", (rawFolder) => {
  const dir = realpathSync(rawFolder);
  const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
  const dbPath = agyDatabasePath(transcript);
  mkdirSync(dirname(dbPath), { recursive: true });
  const writer = new Database(dbPath);
  try { writer.exec("PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1); PRAGMA wal_checkpoint(TRUNCATE);"); }
  finally { writer.close(); }
  // the same file written in place while it is copied (its times move, its inode stays)
  const touch = (at: number) => fs.utimesSync(dbPath, at, at);
  let opens = 0;
  expect([...agyCatalog(transcript, () => { if (++opens === 1) touch(1_000_000 + opens); })]).toEqual([0, 1]);
  expect(opens).toBe(2);
  forgetAgyState();
  let always = 0;
  expect(() => agyCatalog(transcript, () => touch(2_000_000 + ++always))).toThrow(AgyUnavailable);
  expect(always).toBe(4);
}));

it("never pairs the prefix it hashed with a ledger Agy rewrote and grew during the check", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-rewrite-race-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    mkdirSync(dirname(transcript), { recursive: true });
    const writer = new Database(dbPath);
    try { writer.exec("CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1), (2);"); }
    finally { writer.close(); }
    const step = (index: number, type: string, content: string) => `${JSON.stringify({ step_index: index, type, status: "DONE", content })}\n`;
    fs.writeFileSync(transcript, step(0, "USER_INPUT", "one") + step(1, "PLANNER_RESPONSE", "two"));
    expect(await withAgyHistory(transcript, (projection) => projection.indices)).toEqual([0, 1]);
    // grown since that read, so the next one checks the prefix it had read; during that check the same file is
    // written over in place with a longer ledger whose rows are others (its inode stays)
    fs.appendFileSync(transcript, step(2, "PLANNER_RESPONSE", "three"));
    const rewritten = step(1, "USER_INPUT", "another start, long enough to grow the file past what the read began on") + step(2, "PLANNER_RESPONSE", "another answer, longer too");
    expect(Buffer.byteLength(rewritten)).toBeGreaterThan(fs.statSync(transcript).size);
    const real = fs.fstatSync;
    let calls = 0;
    using _stats = spyOn(fs, "fstatSync").mockImplementation(((fd: number, options?: never) => {
      if (++calls === 3) fs.writeFileSync(transcript, rewritten);
      return real(fd, options);
    }) as typeof fs.fstatSync);
    expect(await withAgyHistory(transcript, (projection) => projection.indices)).toEqual([1, 2]);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("takes no copy again when the database was replaced, its WAL came or went, or nothing changed", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-catalog-no-retry-")));
  try {
    const transcript = join(dir, "brain", "session", ".system_generated", "logs", "transcript_full.jsonl");
    const dbPath = agyDatabasePath(transcript);
    mkdirSync(dirname(dbPath), { recursive: true });
    const fresh = (path: string, sql = "") => {
      const db = new Database(path);
      try { db.exec(`CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES (0), (1);${sql}`); }
      finally { db.close(); }
    };
    const tries = (during: () => void) => {
      forgetAgyState();
      let opens = 0;
      const read = () => [...agyCatalog(transcript, () => { if (++opens === 1) during(); })];
      let outcome: unknown;
      try { outcome = read(); } catch (error) { outcome = error; }
      return { outcome, opens };
    };
    // another file put in its place during the copy (another inode)
    fresh(dbPath);
    const other = join(dir, "other.db");
    fresh(other);
    const replaced = tries(() => renameSync(other, dbPath));
    expect(replaced.opens).toBe(1);
    expect(replaced.outcome).toBeInstanceOf(AgyUnavailable);
    // a WAL that comes during the copy
    rmSync(dbPath, { force: true });
    fresh(dbPath);
    const came = tries(() => fs.writeFileSync(`${dbPath}-wal`, ""));
    expect(came.opens).toBe(1);
    rmSync(`${dbPath}-wal`, { force: true });
    // a WAL that goes during the copy
    rmSync(dbPath, { force: true });
    await abandonedWal(dbPath, "PRAGMA journal_mode=WAL; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); PRAGMA wal_checkpoint(TRUNCATE); INSERT INTO steps(idx) VALUES (0);");
    const went = tries(() => rmSync(`${dbPath}-wal`, { force: true }));
    expect(went.opens).toBe(1);
    // a refusal with nothing written: not a database
    for (const side of ["-wal", "-shm"]) rmSync(`${dbPath}${side}`, { force: true });
    fs.writeFileSync(dbPath, "not a database");
    const unchanged = tries(() => {});
    expect(unchanged.opens).toBe(1);
    expect(unchanged.outcome).toBeInstanceOf(AgyUnavailable);
  } finally { rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("keeps revision stable across index cache eviction on unchanged or appended ledgers, and rotates it on rewind or rewrite", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-revision-eviction-")));
  const kept = LEDGERS_KEPT.entries;
  try {
    const step = (index: number, type: string, content: string) => `${JSON.stringify({ step_index: index, type, status: "DONE", content })}\n`;
    const makeSession = (name: string, lines: string, stepIds: number[]) => {
      const transcript = join(dir, "brain", name, ".system_generated", "logs", "transcript_full.jsonl");
      const dbPath = agyDatabasePath(transcript);
      mkdirSync(dirname(dbPath), { recursive: true });
      mkdirSync(dirname(transcript), { recursive: true });
      fs.writeFileSync(transcript, lines);
      const db = new Database(dbPath);
      try {
        db.exec(`CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES ${stepIds.map((id) => `(${id})`).join(",")};`);
      } finally { db.close(); }
      return { transcript, dbPath };
    };

    const target = makeSession("s0", step(0, "USER_INPUT", "hello") + step(1, "PLANNER_RESPONSE", "world"), [0, 1]);
    // With no room for a second index, reading any other session evicts s0's.
    LEDGERS_KEPT.entries = 0;
    const other = makeSession("other", step(0, "USER_INPUT", "msg"), [0]);
    const evictTarget = async () => {
      await withAgyHistory(other.transcript, (projection) => projection.revision);
    };

    const rev0 = await withAgyHistory(target.transcript, (projection) => projection.revision);

    // 1. Evicted and re-scanned with identical file: revision stays identical.
    await evictTarget();
    expect(await withAgyHistory(target.transcript, (projection) => projection.revision)).toBe(rev0);

    // 2. Evicted and appended while out of cache: revision still stays identical.
    await evictTarget();
    fs.appendFileSync(target.transcript, step(2, "USER_INPUT", "follow up") + step(3, "PLANNER_RESPONSE", "done"));
    const dbAppend = new Database(target.dbPath);
    try { dbAppend.exec("INSERT INTO steps(idx) VALUES (2), (3);"); } finally { dbAppend.close(); }
    expect(await withAgyHistory(target.transcript, (projection) => projection.revision)).toBe(rev0);

    // 3. Evicted and DB-rewound while out of cache: revision must rotate.
    await evictTarget();
    const dbRewind = new Database(target.dbPath);
    try { dbRewind.exec("DELETE FROM steps WHERE idx = 3;"); } finally { dbRewind.close(); }
    const revAfterRewind = await withAgyHistory(target.transcript, (projection) => projection.revision);
    expect(revAfterRewind).not.toBe(rev0);

    // 3b. Retired step stays hidden across eviction if catalog re-adds its index before a replacement line arrives.
    const dbRetire = new Database(target.dbPath);
    try { dbRetire.exec("DELETE FROM steps WHERE idx = 2;"); } finally { dbRetire.close(); }
    const revAfterRetire = await withAgyHistory(target.transcript, (projection) => {
      expect(projection.indices).toEqual([0, 1]);
      return projection.revision;
    });
    expect(revAfterRetire).not.toBe(revAfterRewind);
    await evictTarget();
    const dbReadd = new Database(target.dbPath);
    try { dbReadd.exec("INSERT INTO steps(idx) VALUES (2);"); } finally { dbReadd.close(); }
    const afterReadd = await withAgyHistory(target.transcript, (projection) => ({
      indices: projection.indices,
      revision: projection.revision,
    }));
    expect(afterReadd.indices).toEqual([0, 1]);
    expect(afterReadd.revision).toBe(revAfterRetire);

    // 4. Evicted and rewritten in place while out of cache: revision must rotate again.
    await evictTarget();
    fs.writeFileSync(target.transcript, step(0, "USER_INPUT", "rewritten prompt") + step(1, "PLANNER_RESPONSE", "rewritten reply") + step(2, "USER_INPUT", "extra"));
    const revAfterRewrite = await withAgyHistory(target.transcript, (projection) => projection.revision);
    expect(revAfterRewrite).not.toBe(revAfterRetire);

    // 4b. The same with every line as long as it was: only the bytes tell.
    await evictTarget();
    fs.writeFileSync(target.transcript, fs.readFileSync(target.transcript, "utf8").replaceAll("rewritten", "different"));
    expect(await withAgyHistory(target.transcript, (projection) => projection.revision)).not.toBe(revAfterRewrite);

    // 5. Large ledger (> SCAN_BYTES = 32 MiB) spanning multiple scan attempts keeps revision across eviction.
    const bigPayload = "x".repeat(4 * 1024 * 1024);
    const bigLines = Array.from({ length: 9 }, (_, i) => step(i, i === 0 ? "USER_INPUT" : "PLANNER_RESPONSE", bigPayload)).join("");
    const big = makeSession("big", bigLines, Array.from({ length: 9 }, (_, i) => i));
    const readMultiScan = async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        try { return await withAgyHistory(big.transcript, (projection) => projection.revision); }
        catch (error) { if (!(error instanceof AgyUnavailable)) throw error; }
      }
      throw new Error("large ledger never finished scanning");
    };
    const bigRev0 = await readMultiScan();
    await evictTarget();
    expect(await readMultiScan()).toBe(bigRev0);
  } finally { LEDGERS_KEPT.entries = kept; rmSync(dir, { recursive: true, force: true }); forgetAgyState(); }
});

it("keeps a retired replacement hidden after its index is let go, when the replacement is byte for byte the first line", async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-retired-replacement-")));
  const kept = LEDGERS_KEPT.entries;
  LEDGERS_KEPT.entries = 0;
  const step = (index: number, content: string) => `${JSON.stringify({ step_index: index, type: index ? "PLANNER_RESPONSE" : "USER_INPUT", status: "DONE", content })}\n`;
  const session = (name: string, text: string, steps: string) => {
    const transcript = join(dir, "brain", name, ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(transcript), { recursive: true });
    mkdirSync(dirname(agyDatabasePath(transcript)), { recursive: true });
    fs.writeFileSync(transcript, text);
    const db = new Database(agyDatabasePath(transcript));
    db.exec(`CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3); INSERT INTO steps(idx) VALUES ${steps}`);
    return { transcript, db };
  };
  const { transcript, db } = session("shown", step(0, "question") + step(1, "answer"), "(0), (1)");
  const other = session("other", step(0, "hi"), "(0)");
  const read = () => withAgyHistory(transcript, ({ indices, revision }) => ({ indices, revision }));
  try {
    expect((await read()).indices).toEqual([0, 1]);
    db.exec("DELETE FROM steps WHERE idx = 1");
    expect((await read()).indices).toEqual([0]);
    fs.appendFileSync(transcript, step(1, "answer"));
    db.exec("INSERT INTO steps(idx) VALUES (1)");
    expect((await read()).indices).toEqual([0, 1]);
    db.exec("DELETE FROM steps WHERE idx = 1");
    const rewound = await read();
    expect(rewound.indices).toEqual([0]);
    await withAgyHistory(other.transcript, () => {});
    expect(await read()).toEqual(rewound);
    db.exec("INSERT INTO steps(idx) VALUES (1)");
    expect(await read()).toEqual(rewound);
  } finally {
    LEDGERS_KEPT.entries = kept;
    db.close(); other.db.close();
    rmSync(dir, { recursive: true, force: true }); forgetAgyState();
  }
});

const SEEDS = [1, 2, 1007, 1032];
/** What a chat is told of one session while its ledger and database change, read for read: the steps, and whether the history is still the same one. */
async function agyTrace(seed: number, evicts: boolean): Promise<string[]> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agy-trace-")));
  const kept = LEDGERS_KEPT.entries;
  LEDGERS_KEPT.entries = evicts ? 0 : kept;
  let state = seed;
  const random = (below: number) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % below; };
  const session = (name: string) => {
    const transcript = join(dir, "brain", name, ".system_generated", "logs", "transcript_full.jsonl");
    mkdirSync(dirname(transcript), { recursive: true });
    mkdirSync(dirname(agyDatabasePath(transcript)), { recursive: true });
    const db = new Database(agyDatabasePath(transcript));
    db.exec("PRAGMA synchronous=OFF; CREATE TABLE steps(idx INTEGER PRIMARY KEY, status INTEGER NOT NULL DEFAULT 3)");
    return { transcript, db };
  };
  const { transcript, db } = session("shown"), other = session("other");
  try {
    let written = 0;
    const lines = new Map<number, string>();
    const line = (index: number) => {
      const text = `${JSON.stringify({ step_index: index, type: index % 3 ? "PLANNER_RESPONSE" : "USER_INPUT", status: "DONE", content: `text ${written++}` })}\n`;
      lines.set(index, text);
      return text;
    };
    fs.writeFileSync(other.transcript, line(0));
    other.db.exec("INSERT INTO steps(idx) VALUES (0)");
    fs.writeFileSync(transcript, line(0));
    db.exec("INSERT INTO steps(idx) VALUES (0)");
    let next = 1;
    let revision = "";
    const trace: string[] = [];
    for (let at = 0; at < 60; at++) {
      const op = random(10);
      if (op < 4) { fs.appendFileSync(transcript, line(next)); db.query("INSERT OR IGNORE INTO steps(idx) VALUES (?)").run(next++); }
      else if (op === 4) fs.appendFileSync(transcript, line(next++));
      else if (op === 5) db.query("INSERT OR IGNORE INTO steps(idx) VALUES (?)").run(random(next + 1));
      else if (op === 6) { next = Math.max(1, next - 1 - random(3)); db.query("DELETE FROM steps WHERE idx >= ?").run(next); }
      else if (op === 7) fs.appendFileSync(transcript, line(random(next)));
      else if (op === 8 && random(4) === 0) fs.writeFileSync(transcript, Array.from({ length: next }, (_, index) => line(index)).join(""));
      // a scheduled task's record written again byte for byte: a repeat, or the replacement of a step a rewind retired
      else if (op === 9 && (random(2) === 0 || !lines.has(next))) fs.appendFileSync(transcript, lines.get(random(next))!);
      else if (op === 9) { fs.appendFileSync(transcript, lines.get(next)!); db.query("INSERT OR IGNORE INTO steps(idx) VALUES (?)").run(next++); }
      if (random(3) === 0) continue;
      const read = withAgyHistory(transcript, (projection) => ({ indices: projection.indices, segments: projection.segments, revision: projection.revision }));
      // the other's read lets the index go before this read, during it or after it
      if (evicts) await Promise.all([read, withAgyHistory(other.transcript, () => {})]);
      const shown = await read;
      trace.push(`${op} ${JSON.stringify([shown.indices, shown.segments])} ${shown.revision === revision ? "same" : "another"}`);
      revision = shown.revision;
    }
    return trace;
  } finally {
    LEDGERS_KEPT.entries = kept;
    db.close(); other.db.close();
    rmSync(dir, { recursive: true, force: true }); forgetAgyState();
  }
}

it.each(SEEDS)("tells a chat the same when its index is let go between and during reads (seed %d)", async (seed) => {
  expect(await agyTrace(seed, true)).toEqual(await agyTrace(seed, false));
});
