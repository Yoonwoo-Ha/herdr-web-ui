import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { surroundings } from "../homes.fixture.ts";
import { agentOf } from "../index.ts";

const root = mkdtempSync(join(tmpdir(), "hermes-past-")), ours = surroundings(["HOME", "USERPROFILE", "HERMES_HOME"]), recorded = (name: string): string => readFileSync(new URL(`../../../apps/host/fixtures/hermes-history/${name}`, import.meta.url), "utf8");
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

/** What Hermes said of each conversation in a store that it made itself: whether its own list has it, and what `hermes --resume` opens for it. */
interface Row { id: string; parent: string | null; listed: boolean; resume_opens: string }
const { rows } = JSON.parse(recorded("evidence.json")) as { rows: Row[] };
const made = ((): Uint8Array => { using store = new Database(":memory:"); store.run(recorded("state.sql").replaceAll(":cwd", "'/shop'")); return store.serialize(); })();
/** The conversations of a folder as the screens list them, where this is the store in the person's own folder. */
let runs = 0;
async function pastOf(store: Database, folder: string): Promise<{ id: string; title: string; at: number }[]> {
  const at = join(root, String(++runs)), records = agentOf("hermes")!.records!;
  mkdirSync(join(at, ".hermes"), { recursive: true });
  writeFileSync(join(at, ".hermes/state.db"), store.serialize());
  ours.give({ HOME: at, USERPROFILE: at });
  const told = await Promise.all((await records.of({ folder, processes: [], session: null, past: true })).map((record) => records.about(record)));
  return told.flatMap((about) => about?.folder === folder ? [{ id: about.resume, title: about.title, at: about.at / 1000 }] : []);
}
/** Those that came from one another: what Hermes says of one does not depend on any other. */
const families = rows.filter(({ parent }) => parent === null).map(({ id }) => { const family = [id]; for (const row of rows) if (row.parent && family.includes(row.parent)) family.push(row.id); return family; });

test("the earlier conversations of a folder are those that Hermes itself lists, each as the one that it opens for it, wherever and with whatever they began (#2001)", async () => {
  expect(families.flat().length).toBe(rows.length);
  const kept = fc.record({ family: fc.constantFrom(...families), folder: fc.constantFrom("/shop", "/shop/api"), later: fc.nat({ max: 5_000_000 }), turned: fc.boolean(), here: fc.constantFrom("cli", "tui"), afar: fc.constantFrom("telegram", "discord", "cron") });
  await fc.assert(fc.asyncProperty(fc.uniqueArray(kept, { minLength: 1, selector: ({ family }) => family[0] }), fc.boolean(), async (kept, isOlder) => {
    using store = Database.deserialize(made);
    const ids = JSON.stringify(kept.flatMap(({ family }) => family));
    store.query("DELETE FROM messages WHERE session_id NOT IN (SELECT value FROM json_each(?))").run(ids);
    store.query("DELETE FROM sessions WHERE id NOT IN (SELECT value FROM json_each(?))").run(ids);
    // what it opens does not depend on when one was used last: `turned`, the first of them is the one used last
    for (const { family, folder, later, turned, here, afar } of kept) store.query("UPDATE sessions SET cwd = ?1, started_at = started_at + ?2, ended_at = ended_at + ?2, last_activity_at = iif(?6, 3600000000 - started_at, last_activity_at + ?2), source = CASE source WHEN 'cli' THEN ?3 WHEN 'telegram' THEN ?4 ELSE source END WHERE id IN (SELECT value FROM json_each(?5))").run(folder, later, here, afar, JSON.stringify(family), Number(turned));
    if (isOlder) for (const name of ["last_activity_at", "created_source", "profile_name"]) store.run(`ALTER TABLE sessions DROP COLUMN ${name}`);
    const opened = [...new Set(kept.flatMap(({ family, folder }) => folder === "/shop" ? rows.filter(({ id, listed }) => listed && family.includes(id)).map(({ resume_opens }) => resume_opens) : []))];
    const known = store.query<{ id: string; title: string; at: number }, [string]>(`SELECT id, coalesce(title, (SELECT content FROM messages WHERE session_id = sessions.id)) AS title, ${isOlder ? "started_at" : "last_activity_at"} AS at FROM sessions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`).all(JSON.stringify(opened));
    const past = await pastOf(store, "/shop"), times = past.map(({ at }) => at);
    expect(times).toEqual(times.toSorted((a, b) => b - a));
    expect(past.sort((a, b) => a.id < b.id ? -1 : 1)).toEqual(known);
  }), { numRuns: 100, examples: [[[{ family: families.find((family) => family.length === 2)!, folder: "/shop", later: 0, turned: false, here: "cli", afar: "telegram" }], false]] });
});

// None of the above was summarized from its beginning. How that goes on stands in Hermes's own code, the same from 0.21.5 to
// 1.1.2: `get_compression_chain` and `resolve_resume_session_id`
test("a conversation that Hermes summarized is in the list once, as the last part of it, whatever a lost connection or a helper left beside the parts (#7820)", async () => {
  const beside = fc.record({ lost: fc.constantFrom(null, "ended", "quiet"), helper: fc.boolean(), words: fc.boolean() });
  await fc.assert(fc.asyncProperty(fc.array(beside, { minLength: 1, maxLength: 5 }), fc.boolean(), async (parts, isBusy) => {
    using store = Database.deserialize(made);
    store.run("DELETE FROM messages; DELETE FROM sessions");
    const add = (id: string, parent: string | null, started: number, active: number, reason: string | null, words = true, by = "cli"): void => {
      store.query("INSERT INTO sessions (id, source, created_source, parent_session_id, cwd, title, started_at, last_activity_at, ended_at, end_reason) VALUES (?, 'cli', ?, ?, '/shop', ?, ?, ?, ?, ?)").run(id, by, parent, id, started, active, reason && active, reason);
      if (words) store.query("INSERT INTO messages (session_id, role, content, timestamp) VALUES (?, 'user', 'Go on', ?)").run(id, started);
    };
    for (const [n, { lost, helper, words }] of parts.entries()) {
      const next = (n + 1) * 1000, isLast = n === parts.length - 1;
      add(`part ${n}`, n > 0 ? `part ${n - 1}` : null, n * 1000, n * 1000 + 900, isLast ? null : "compression");
      if (lost && !isLast) add(`lost ${n}`, `part ${n}`, next + 100, lost === "ended" ? next + 950 : next + 200, lost === "ended" ? "ws_orphan_reap" : null, words);
      if (helper) add(`helper ${n}`, `part ${n}`, next + 300, next + 950, null, true, "subagent");
    }
    // more than are looked at, all newer, in another folder
    if (isBusy) store.run("INSERT INTO sessions (id, source, cwd, title, started_at) WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 45) SELECT 'elsewhere ' || i, 'cli', '/elsewhere', 'Elsewhere', 100000 + i FROM n");
    expect((await pastOf(store, "/shop")).map(({ id }) => id)).toEqual([`part ${parts.length - 1}`]);
  }), { numRuns: 100 });
});
