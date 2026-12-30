import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beside, surroundings } from "../../../../packages/agents/homes.fixture.ts";
import { agentOf } from "../../../../packages/agents/index.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { hermesLauncherArgv } from "../../fixtures/hermes-installed-launcher.ts";
import { listSessions } from "../../panes/session-history.ts";
import { defaultHermesHome, hermesDbPath, processHermesHome } from "./hermes.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "hermes-stores-"))), ours = surroundings(["HOME", "USERPROFILE", "HERMES_HOME"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

const tables = readFileSync(new URL("../../fixtures/hermes-history/state.sql", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("CREATE TABLE"));
const says = (store: Database, id: string): void => { store.query("INSERT INTO sessions (id, source, cwd, title, started_at) VALUES (?, 'cli', '/shop', 'The cart', 1798700000)").run(id); };
const store = ((): Uint8Array => {
  using store = new Database(":memory:");
  for (const table of tables) store.run(table);
  says(store, "one");
  return store.serialize();
})();

test.skipIf(process.platform !== "linux")("the chat reads the store of a Hermes that its pane is held to, by HERMES_HOME or by the profile that its launcher is given (#8857)", async () => {
  const name = fc.constantFrom("work", "Play", "default", "missing"), option = fc.constantFrom(["--cli"], ["--resume", "one"], ["--resume=one"], ["-r", "one"]);
  // the terminal's own look goes by HERMES_HOME alone where there is one, and Hermes by the profile of its command all the same
  const how = fc.oneof(fc.record({ moved: fc.constantFrom("", "home/.hermes", "home/.hermes/profiles/work", "moved") }), fc.record({ profile: fc.tuple(name, fc.boolean()).map(([name, joined]) => joined ? [`--profile=${name}`] : ["-p", name]) }), fc.constant({}));
  let runs = 0;
  await fc.assert(fc.asyncProperty(how, fc.array(option, { maxLength: 2 }), async (how, options) => {
    const at = join(root, String(++runs)), home = join(at, "home"), { moved, profile = [] } = how as { moved?: string; profile?: string[] };
    for (const folder of ["home/.hermes", "home/.hermes/profiles/work", "home/.hermes/profiles/play", "moved"]) { mkdirSync(join(at, folder), { recursive: true }); writeFileSync(join(at, folder, "state.db"), store); }
    ours.give({ HOME: home });
    await beside({ HOME: home, ...moved !== undefined && { HERMES_HOME: moved && join(at, moved) } }, async (pid) => {
      const argv = [...hermesLauncherArgv, ...options.flat(), ...profile], held = hermesDbPath(await processHermesHome(pid, argv) ?? defaultHermesHome());
      expect((await agentOf("hermes")!.records!.of({ folder: "/shop", session: null, processes: [{ pid, argv }] }))[0]).toBe(`${held}#one`);
    });
  }), { numRuns: 100, examples: [[{ profile: ["-p", "work"] }, [["--cli"]]]] });
});

test.skipIf(process.platform === "win32")("the list has the conversations that the earlier screens list, and leaves as little beside Hermes's database, however that was left (#1499)", async () => {
  // Hermes has ended, has it open or was killed; or the index of its log is gone, and neither of the two tells what stands in that log alone
  const left = fc.constantFrom("ended", "open", "killed", "no index");
  let runs = 0;
  await fc.assert(fc.asyncProperty(left, fc.nat({ max: 3 }), fc.nat({ max: 3 }), async (left, before, last) => {
    const at = join(root, `left-${++runs}`), made = join(at, "made"), homes = ["new", "earlier"].map((name) => join(at, name)), stores = homes.map((home) => join(home, ".hermes/state.db"));
    mkdirSync(at);
    const hermes = new Database(made);
    for (const pragma of ["journal_mode = WAL", "synchronous = OFF", "wal_autocheckpoint = 0"]) hermes.run(`PRAGMA ${pragma}`);
    for (const table of tables) hermes.run(table);
    hermes.run("INSERT INTO schema_version (version) VALUES (31)");
    for (let n = 0; n < before; n++) says(hermes, `before-${n}`);
    hermes.run("PRAGMA wal_checkpoint(TRUNCATE)");
    for (let n = 0; n < last; n++) says(hermes, `last-${n}`);
    if (left === "ended") hermes.close();
    for (const store of stores) { mkdirSync(join(store, ".."), { recursive: true }); for (const end of ["", ...left === "ended" ? [] : left === "no index" ? ["-wal"] : ["-wal", "-shm"]]) cpSync(made + end, store + end); }
    if (left !== "ended") hermes.close();
    const open = left === "open" ? stores.map((store) => { const one = new Database(store); one.query("SELECT count(*) FROM sessions").get(); return one; }) : [];
    try {
      ours.give({ HOME: homes[0]!, USERPROFILE: homes[0]! });
      const listed = (await agentOf("hermes")!.records!.of({ folder: "/shop", session: null, processes: [], past: true })).map((record) => record.slice(record.lastIndexOf("#") + 1)), earlier = listSessions("hermes", "/shop", { home: homes[1]!, env: {} }).map(({ id }) => id);
      expect(listed.sort()).toEqual(earlier.sort());
      expect(listed.length).toBe(before + (left === "no index" ? 0 : last));
      const beside = stores.map((store) => readdirSync(join(store, "..")).sort());
      expect(beside[0]).toEqual(beside[1]!);
    } finally { for (const one of open) one.close(); }
  }), { numRuns: 60, examples: [["no index", 1, 2], ["killed", 1, 2], ["ended", 2, 1]] });
});
