import { constants, Database } from "bun:sqlite";
import { afterAll, expect, spyOn, test } from "bun:test";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fc } from "../protocol/property.test-helpers.ts";
import type { Records } from "./agent.ts";
import { AGENTS } from "./index.ts";

const SHOP = "/shop", root = realpathSync(mkdtempSync(join(tmpdir(), "stores-")));
/** Every variable that leads one of them to another store than the usual one. */
const NAMES = ["HOME", "USERPROFILE", "CODEX_HOME", "HERMES_HOME", "XDG_DATA_HOME", "OPENCODE_DB", "ANTIGRAVITY_APP_DATA_DIR", "DEVIN_SESSIONS_DIR"], before = NAMES.map((name) => process.env[name]);
afterAll(() => {
  for (const [at, name] of NAMES.entries()) if (before[at] === undefined) delete process.env[name]; else process.env[name] = before[at];
  for (const folder of foldersIn(root)) chmodSync(folder, 0o755);
  rmSync(root, { recursive: true, force: true });
});
const foldersIn = (folder: string): string[] => [folder, ...readdirSync(folder, { withFileTypes: true }).flatMap((entry) => entry.isDirectory() ? foldersIn(join(folder, entry.name)) : [])];
/** All there is in a folder, each file with its size and when it was written. The index of a log is anybody's to write. */
const all = (folder: string): string[] => readdirSync(folder, { recursive: true }).map(String).sort().map((name) => {
  const { size, mtimeNs } = statSync(join(folder, name), { bigint: true });
  return name.endsWith("-shm") ? name : `${name} ${size} ${mtimeNs}`;
});
const put = (path: string, ...lines: object[]): void => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, lines.map((line) => `${JSON.stringify(line)}\n`).join("")); };

/** The least of an agent's database that is read, and how its program writes a conversation there: `home` is where `given` leads. */
interface Kept { given: string; at: string; tables: readonly string[]; says: (store: Database, home: string, n: number) => void }
const id = (n: number): string => `01a2a8d5-814c-7e90-9128-${String(n).padStart(12, "0")}`, title = (n: number): string => `Order ${n}`;
const KEPT: Readonly<Record<string, Kept>> = {
  codex: {
    given: "CODEX_HOME", at: "state_5.sqlite", tables: ["threads (id TEXT PRIMARY KEY, rollout_path TEXT, cwd TEXT, title TEXT, source TEXT, archived INTEGER, updated_at INTEGER)"],
    says(store, home, n) {
      const path = join(home, `sessions/2026/12/30/rollout-2026-12-30T10-00-00-${id(n)}.jsonl`);
      put(path, { timestamp: "2026-12-30T10:00:00.000Z", type: "session_meta", payload: { id: id(n), cwd: SHOP, source: "cli" } });
      store.run("INSERT INTO threads VALUES (?, ?, ?, ?, 'cli', 0, ?)", [id(n), path, SHOP, title(n), n]);
    },
  },
  hermes: {
    given: "HERMES_HOME", at: "state.db", tables: [
      "sessions (id TEXT PRIMARY KEY, source TEXT, model_config TEXT, session_key TEXT, parent_session_id TEXT, started_at REAL, ended_at REAL, end_reason TEXT, last_activity_at REAL, cwd TEXT, title TEXT)",
      "messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_call_id TEXT, tool_calls TEXT, timestamp REAL, active INTEGER DEFAULT 1, compacted INTEGER DEFAULT 0)",
    ],
    says(store, _, n) {
      store.run("INSERT INTO sessions (id, source, started_at, cwd, title) VALUES (?, 'cli', ?, ?, ?)", [id(n), n, SHOP, title(n)]);
      store.run("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', 'build it', ?)", [id(n), n]);
    },
  },
  opencode: {
    given: "XDG_DATA_HOME", at: "opencode/opencode.db", tables: ["session_v2 (id TEXT, revert TEXT, directory TEXT, parent_id TEXT, title TEXT, time_updated INTEGER)", "session_message (id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT)"],
    says(store, _, n) {
      store.run("INSERT INTO session_v2 VALUES (?, NULL, ?, NULL, ?, ?)", [`ses_${n}`, SHOP, title(n), n]);
      store.run("INSERT INTO session_message VALUES (?, ?, 'user', 1, ?)", [`msg_${n}`, `ses_${n}`, JSON.stringify({ text: "build it" })]);
    },
  },
  agy: {
    given: "ANTIGRAVITY_APP_DATA_DIR", at: "conversation_summaries.db", tables: ["conversation_summaries (conversation_id TEXT, parent_conversation_id TEXT DEFAULT '', nesting_depth INTEGER DEFAULT 0, workspace_uris TEXT, title TEXT)"],
    says(store, home, n) {
      put(join(home, "brain", id(n), ".system_generated/logs/transcript_full.jsonl"), { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", status: "DONE", content: "<USER_REQUEST>\nbuild it\n</USER_REQUEST>" });
      store.run("INSERT INTO conversation_summaries (conversation_id, workspace_uris, title) VALUES (?, ?, ?)", [id(n), JSON.stringify([pathToFileURL(SHOP).href]), title(n)]);
    },
  },
  devin: {
    given: "DEVIN_SESSIONS_DIR", at: "cli/sessions.db", tables: [
      "sessions (id TEXT PRIMARY KEY, working_directory TEXT, last_activity_at INTEGER, title TEXT, main_chain_id INTEGER, workspace_dirs TEXT, hidden INTEGER DEFAULT 0)",
      "message_nodes (session_id TEXT, node_id INTEGER, parent_node_id INTEGER, chat_message TEXT, metadata TEXT)", "subagent_heads (session_id TEXT, agent_id TEXT, chain_node_id INTEGER)",
    ],
    says(store, _, n) {
      store.run("INSERT INTO sessions (id, working_directory, last_activity_at, title, main_chain_id) VALUES (?, ?, ?, ?, 0)", [`fox-${n}`, SHOP, n, title(n)]);
      store.run("INSERT INTO message_nodes VALUES (?, 0, NULL, ?, NULL)", [`fox-${n}`, JSON.stringify({ message_id: "m0", role: "user", content: "build it", metadata: { created_at: "2026-12-30T10:00:00.000Z", telemetry: { source: "user" }, extensions: { "chisel/client-message-id": "c" } } })]);
    },
  },
  muse: {
    given: "XDG_DATA_HOME", at: "muse/session-index.db", tables: ["sessions (session_id TEXT, session_log_path TEXT, updated_at_us INTEGER, workspace_root TEXT, session_name TEXT, effective_long_title TEXT)"],
    says(store, home, n) {
      const path = join(home, "muse/sessions/2026/12/30", id(n), "session.jsonl");
      mkdirSync(dirname(path), { recursive: true });
      cpSync(join(import.meta.dir, "muse/recordings/1.5.5-talk.jsonl"), path);
      store.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, NULL)", [id(n), path, n, SHOP, title(n)]);
    },
  },
};
const recordsOf = (agent: string): Records => AGENTS.find((one) => one.id === agent)!.records!;

/** What the list of earlier conversations of a folder reads of an agent, and then the chat of each: their names. */
async function listed(records: Records): Promise<string[]> {
  const found = await records.of({ folder: SHOP, processes: [], session: null, past: true });
  return (await Promise.all(found.map(async (record) => {
    await Promise.all([records.mark(record), records.read(record), records.first?.(record)]);
    return (await records.about(record))?.title ?? [];
  }))).flat().sort();
}

/**
 * Who has the store: its program has ended, and took the log along; it has it open; it was killed, and both files of the log
 * are left; or the index of the log is missing, as after a crash of the PC or in a copy that was put back: nobody can read what
 * stands in the log alone without making one.
 */
const HOLDS = ["ended", "open", "killed", "no index"] as const;
const place = fc.string({ unit: fc.constantFrom("a", " ", "%", "#", "?", "&", "+", "'", "é", "한", "%41"), minLength: 1, maxLength: 6 }).map((name) => `${name}s`);

/** As a program opens its store that brings its own SQLite: it takes the log along as it ends, where Apple's leaves it there. */
const opened = (path: string): Database => { const store = new Database(path); store.fileControl(constants.SQLITE_FCNTL_PERSIST_WAL, 0); return store; };
/** Its program opens the store, and ends as it should. */
function visit(path: string): void { const program = opened(path); program.query("SELECT count(*) FROM sqlite_master").all(); program.close(); }

let runs = 0;
test.skipIf(process.platform === "win32")("whatever is read of an agent's own database leaves nothing beside it, and tells all that its program wrote, also where nobody may write (#1499, #2446)", async () => {
  const mayAll = process.getuid?.() === 0;
  await fc.assert(fc.asyncProperty(fc.constantFrom(...Object.keys(KEPT)), fc.boolean(), fc.constantFrom(...HOLDS), fc.boolean(), fc.boolean(), fc.nat(2), fc.nat(2), place, async (agent, logs, holds, linked, closed, more, last, name) => {
    const kept = KEPT[agent]!, folder = join(root, `${++runs}`), home = join(folder, name), path = join(home, kept.at), real = linked ? join(folder, "elsewhere", basename(path)) : path, made = join(folder, "made");
    for (const each of [dirname(path), dirname(real)]) mkdirSync(each, { recursive: true });
    const writes = new Database(made);
    for (const words of [`journal_mode = ${logs ? "WAL" : "DELETE"}`, "synchronous = OFF", "wal_autocheckpoint = 0"]) writes.run(`PRAGMA ${words}`);
    for (const table of kept.tables) writes.run(`CREATE TABLE ${table}`);
    const says = (from: number, to: number): void => { for (let n = from; n < to; n++) kept.says(writes, home, n); };
    says(0, 1 + more);
    writes.run("PRAGMA wal_checkpoint(TRUNCATE)");
    // the last ones stand in the log alone, until its program ends
    says(1 + more, 1 + more + last);
    if (holds === "ended") writes.close();
    for (const end of ["", ...!logs || holds === "ended" ? [] : holds === "no index" ? ["-wal"] : ["-wal", "-shm"]]) cpSync(made + end, real + end);
    if (holds !== "ended") writes.close();
    if (linked) symlinkSync(real, path);
    const program = holds === "open" ? new Database(real) : null;
    program?.query("SELECT count(*) FROM sqlite_master").all();
    if (closed && !mayAll) chmodSync(dirname(real), 0o555);
    for (const each of NAMES) delete process.env[each];
    process.env["HOME"] = folder;
    process.env[kept.given] = home;
    try {
      const stood = all(folder);
      const told = (many: number): string[] => Array.from({ length: many }, (_, n) => title(n));
      expect(await listed(recordsOf(agent))).toEqual(told(1 + more + (logs && holds === "no index" ? 0 : last)));
      expect(all(folder)).toEqual(stood);
      // nothing of it is lost: its program finds the log as it was left, and then they are told too
      if (holds !== "no index" || (closed && !mayAll)) return;
      visit(real);
      expect(await listed(recordsOf(agent))).toEqual(told(1 + more + last));
    } finally { program?.close(); }
  }), { numRuns: 80, examples: Object.keys(KEPT).flatMap((agent) => [[agent, true, "ended", false, false, 1, 0, "home"], [agent, true, "ended", false, true, 1, 0, "home"], [agent, true, "open", true, false, 0, 1, "home"]]) });
});

test("no agent's folder opens a database by itself: how that is done stands in one place (#1499, #2446)", () => {
  const opens = [...new Bun.Glob("**/*.ts").scanSync({ cwd: import.meta.dir })].filter((name) => !/\.test\.ts$/.test(name) && /\bnew Database\(/.test(readFileSync(join(import.meta.dir, name), "utf8")));
  expect(opens).toEqual(["stores.ts"]);
});

test.skipIf(process.platform === "win32")("a conversation is told whole and as it stood at one time, whenever its program comes, writes or leaves while it is read, and what that leaves beside the store goes with the program's next visit (#1499, #2446)", async () => {
  const long = "a line of the order that nobody reads to its end ".repeat(40), words = (time: string, n: number): string => `${time} ${n} ${long}`, mayAll = process.getuid?.() === 0;
  // `was`: it has the store open all the time, and what it said last stands in its log alone; else it comes. `says`: all of it has other
  // words then, in the log, in their place in the file or elsewhere in that. `shut`: nobody can make a file there from then on, as SQLite on a
  // Mac makes none for whoever only reads
  const meanwhile = fc.record({ was: fc.boolean(), says: fc.constantFrom(null, "in the log", "in place", "elsewhere"), leaves: fc.boolean(), shut: fc.boolean() });
  await fc.assert(fc.asyncProperty(fc.constantFrom("hermes", "opencode"), fc.integer({ min: 1, max: 60 }), fc.integer({ min: 1, max: 14 }), meanwhile, async (agent, many, when, { was, says, leaves, shut }) => {
    const kept = KEPT[agent]!, home = join(root, `${++runs}`), path = join(home, kept.at), folder = dirname(path), record = `${path}#one`;
    mkdirSync(folder, { recursive: true });
    const opens = (): Database => { const store = opened(path); for (const pragma of ["journal_mode = WAL", "synchronous = OFF", "wal_autocheckpoint = 0"]) store.run(`PRAGMA ${pragma}`); return store; };
    const changes = (store: Database, from: string, to: string): void => { store.run(agent === "hermes" ? "UPDATE messages SET content = replace(content, ?, ?)" : "UPDATE session_message SET data = replace(data, ?, ?)", [from, to]); };
    const writes = (store: Database, time: string): void => {
      store.transaction(() => {
        for (const table of kept.tables) { store.run(`CREATE TABLE IF NOT EXISTS ${table}`); store.run(`DELETE FROM ${table.split(" ")[0]!}`); }
        store.run(`CREATE TABLE ${time} AS SELECT * FROM sqlite_master`);
        store.run(agent === "hermes" ? "INSERT INTO sessions (id, source, started_at, cwd) VALUES ('one', 'cli', 1, '/shop')" : "INSERT INTO session_v2 VALUES ('one', NULL, '/shop', NULL, NULL, 1)");
        // every other row is nothing that a person sees: so a page takes more than one look
        for (let n = 1; n <= many; n++) for (const [at, isSeen] of [[2 * n - 1, false], [2 * n, true]] as const) if (agent === "hermes") store.run("INSERT INTO messages (id, session_id, role, content, timestamp) VALUES (?, 'one', ?, ?, 1)", [at, isSeen ? "user" : "system", words(time, n)]);
          else store.run("INSERT INTO session_message VALUES (?, 'one', ?, ?, ?)", [`msg_${at}`, isSeen ? "user" : "system", at, JSON.stringify({ text: words(time, n) })]);
      })();
    };
    let program: Database | null = opens(), asked = 0;
    const file = (): void => { program!.run("PRAGMA wal_checkpoint(TRUNCATE)"); };
    writes(program, "before");
    file();
    if (was) changes(program, "before", "during"); else { program.close(); program = null; }
    // long ago: what is written within one tick of the clock looks as if nothing was
    utimesSync(path, 1, 1);
    const passes = (): void => {
      if (++asked !== when) return;
      program ??= opens();
      if (says === "elsewhere") writes(program, "latest"); else if (says) changes(program, was ? "during" : "before", "latest");
      if (says && says !== "in the log") file();
      if (leaves) { program.close(); program = null; }
      if (shut && !mayAll) chmodSync(folder, 0o555);
    };
    // it may happen before each question is made, and before each time that it is asked
    type Asked = Record<"all" | "get" | "values", (...given: unknown[]) => unknown>;
    const query = Reflect.get(Database.prototype, "query") as (this: Database, sql: string) => Asked, asks = spyOn(Database.prototype, "query").mockImplementation(function (this: Database, sql: string) {
      passes();
      const question = query.call(this, sql), ask = (how: keyof Asked) => (...given: unknown[]) => { passes(); return question[how](...given); };
      return { all: ask("all"), get: ask("get"), values: ask("values") };
    } as never);
    let told: string[];
    try { told = (await recordsOf(agent).read(record))!.entries.map((entry) => "text" in entry ? entry.text : ""); } finally { asks.mockRestore(); chmodSync(folder, 0o755); }
    const time = asked >= when && says && told[0]?.startsWith("latest") ? "latest" : was ? "during" : "before";
    expect(told).toEqual(Array.from({ length: many }, (_, n) => words(time, n + 1).trim()).slice(-told.length));
    expect(told.length).toBeGreaterThanOrEqual(Math.min(many, 40));
    (program as Database | null)?.close();
    const names = (): string[] => readdirSync(folder).sort(), own = basename(path);
    // of one that was there both files may stay: it cannot take them along while somebody reads, and SQLite makes them anew for whoever reads just after
    expect(was && leaves ? [[own], [own, `${own}-shm`, `${own}-wal`]] : [[own]]).toContainEqual(names());
    visit(path);
    expect(names()).toEqual([own]);
  }), { numRuns: 120, examples: [
    ["hermes", 60, 1, { was: false, says: "elsewhere", leaves: true, shut: false }], ["hermes", 60, 3, { was: false, says: "in place", leaves: true, shut: false }],
    ["hermes", 3, 1, { was: true, says: null, leaves: true, shut: false }], ["hermes", 3, 1, { was: true, says: null, leaves: true, shut: true }], ["opencode", 60, 12, { was: true, says: "in the log", leaves: false, shut: false }],
  ] });
});
