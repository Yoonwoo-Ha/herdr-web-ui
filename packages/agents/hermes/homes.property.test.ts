import { Database } from "bun:sqlite";
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { beside, surroundings } from "../homes.fixture.ts";
import { agentOf } from "../index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "hermes-homes-"))), ours = surroundings(["HOME", "USERPROFILE", "HERMES_HOME"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

const PROFILES = ["default", "work", "play"], tables = readFileSync(new URL("../../../apps/host/fixtures/hermes-history/state.sql", import.meta.url), "utf8").split("\n").filter((line) => line.startsWith("CREATE TABLE"));
/** By the profile, a store with one conversation. A Hermes from before August 2026 did not note when one was used last. */
const storesOf = (isOlder: boolean): Map<string, Uint8Array> => new Map(PROFILES.map((profile) => {
  using store = new Database(":memory:");
  for (const table of tables) store.run(table);
  store.query("INSERT INTO sessions (id, source, cwd, title, started_at) VALUES (?, 'cli', '/shop', 'The cart', 1798700000)").run(`of-${profile}`);
  if (isOlder) store.run("ALTER TABLE sessions DROP COLUMN last_activity_at");
  return [profile, store.serialize()];
}));
const stores = { now: storesOf(false), older: storesOf(true) };

test.skipIf(process.platform !== "linux")("a Hermes has the conversation that herdr names and the skills of the folder it runs with, which its command's profile, HERMES_HOME or the profile chosen for good leads to (#8881)", async () => {
  const hermes = agentOf("hermes")!, records = hermes.records!, maybe = (some: string[]) => fc.constantFrom(undefined, ...some);
  const spelled = fc.constantFrom((name: string) => ["-p", name], (name: string) => ["--profile", ` ${name.toUpperCase()} `], (name: string) => [`--profile=${name}`]);
  // a word that names no profile there is means something else, as one behind `--` does
  const command = fc.record({ profile: maybe([...PROFILES, "8080"]), spelled, before: fc.subarray(["--cli", "--resume=of-old"]), after: fc.constantFrom([], ["-c"], ["--yolo", "--", "-p", "play"]) });
  const chosen = maybe([...PROFILES, "gone"]), choice = fc.tuple(chosen, chosen, fc.boolean()).map(([first, second, stays]) => ({ chosen: first, since: stays ? first : second }));
  let runs = 0;
  await fc.assert(fc.asyncProperty(command, fc.boolean(), maybe(["work", "play"]), choice, fc.constantFrom("now", "older"), async ({ profile, spelled, before, after }, isMoved, given, { chosen, since }, age) => {
    const at = join(root, String(++runs)), all = join(at, isMoved ? "moved" : "home/.hermes"), folderOf = (name: string): string => name === "default" ? all : join(all, "profiles", name), storeOf = (name: string): string => join(folderOf(name), "state.db");
    for (const name of PROFILES) {
      mkdirSync(join(folderOf(name), "skills", `in-${name}`), { recursive: true });
      writeFileSync(join(folderOf(name), "skills", `in-${name}`, "SKILL.md"), `---\nname: in-${name}\ndescription: Only there\n---\n`);
      writeFileSync(storeOf(name), stores[age].get(name)!);
    }
    if (since) writeFileSync(join(all, "active_profile"), `${since}\n`);
    // in this order Hermes itself decides as it starts, and it stays there when somebody chooses another one later
    const first = (...names: (string | undefined)[]): string => names.find((name) => name && PROFILES.includes(name)) ?? "default", own = first(profile, given, chosen), next = first(given, since), env: Record<string, string> = { HOME: join(at, "home"), ...given ? { HERMES_HOME: folderOf(given) } : isMoved && { HERMES_HOME: all } };
    ours.give({ HOME: join(at, "home") });
    await beside(env, async (pid) => {
      const processes = [{ pid, argv: ["python3", "/home/someone/.local/bin/hermes", ...before, ...profile ? spelled(profile) : [], ...after] }], told = (value: string) => records.reported!({ folder: "/shop", session: value, processes }, { agent: "hermes", source: "herdr:hermes", kind: "id", value });
      const record = await told(`of-${own}`), menuOf = async (record?: string) => (await hermes.commands!("/shop", processes, record)).flatMap(({ name }) => name.startsWith("in-") ? [name] : []);
      expect(record).toBe(`${storeOf(own)}#of-${own}`);
      // with its conversation the folder is known, also after somebody has chosen another profile
      expect(await menuOf(record as string)).toEqual([`in-${own}`]);
      const found = await records.of({ folder: "/shop", session: null, processes });
      // where another one was chosen since, only the one of all may still be meant without a name
      if (chosen !== since) { if (own === "default") expect(found).toContain(`${storeOf(own)}#of-${own}`); return; }
      expect(found[0]).toBe(`${storeOf(own)}#of-${own}`);
      // one that nobody has said anything in yet stands in no store
      expect(await told("of-now")).toEqual({ begun: `${storeOf(own)}#of-now` });
      expect(await menuOf()).toEqual([`in-${own}`]);
    });
    // one that is started again is given what this server has
    ours.give(env);
    expect(await records.of({ folder: "/shop", session: null, processes: [], past: true })).toEqual([`${storeOf(next)}#of-${next}`]);
  }), { numRuns: 100, examples: [[{ profile: undefined, spelled: (name) => ["-p", name], before: [], after: [] }, true, undefined, { chosen: undefined, since: undefined }, "now"], [{ profile: undefined, spelled: (name) => ["-p", name], before: [], after: [] }, false, undefined, { chosen: undefined, since: "work" }, "now"]] });
});
