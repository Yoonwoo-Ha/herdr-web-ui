import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { surroundings } from "../../../../packages/agents/homes.fixture.ts";
import { agentOf } from "../../../../packages/agents/index.ts";
import { fc } from "../../../../packages/protocol/property.test-helpers.ts";
import { ompStoreLayout } from "./omp.ts";

const NAMES = ["HOME", "OMP_PROFILE", "PI_PROFILE", "PI_CONFIG_DIR", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_DATA_HOME"], root = realpathSync(mkdtempSync(join(tmpdir(), "omp-stores-"))), ours = surroundings(NAMES);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

test.skipIf(process.platform === "win32")("the chat reads the store of an omp that its pane is held to, whatever its command, its surroundings and the folders that are there make of it (#3832)", async () => {
  const profile = fc.constantFrom("work", "default", " work ", "other"), folder = fc.constantFrom("$AT/moved", "$AT/home/.omp/agent", "$AT/home/.omp/agent/", "$AT/home/.omp/profiles/work/agent", "$AT/home/.alt/profiles/other/agent"), sessions = fc.constantFrom("$AT/own", "$AT/home/.omp/agent/sessions");
  const option = (name: string, some: fc.Arbitrary<string>) => fc.tuple(some, fc.boolean()).map(([value, joined]) => joined ? [`${name}=${value}`] : [name, value]), or = (some: fc.Arbitrary<string>) => fc.oneof(fc.constant(""), { arbitrary: some, weight: 3 });
  const command = fc.array(fc.oneof(option("--profile", profile), option("--session-dir", sessions), fc.constantFrom(["--model", "anthropic/claude"], ["--resume", "own"], ["--"], ["fix the cart"])), { maxLength: 4 }).map((words) => words.flat());
  const settings = fc.record({ OMP_PROFILE: or(profile), PI_PROFILE: or(profile), PI_CONFIG_DIR: or(fc.constant(".alt")), PI_CODING_AGENT_DIR: or(folder), PI_CODING_AGENT_SESSION_DIR: or(sessions), XDG_DATA_HOME: or(fc.constant("$AT/data")) }, { requiredKeys: [] });
  let runs = 0;
  await fc.assert(fc.asyncProperty(command, settings, fc.subarray(["omp", "omp/profiles/work", "omp/profiles/other"]), async (words, env, there) => {
    const at = join(root, String(++runs)), here = (text: string): string => text.replaceAll("$AT", at), argv = ["omp", ...words.map(here)], shop = join(at, "shop");
    const given = Object.fromEntries([["HOME", join(at, "home")], ...Object.entries(env).map(([name, value]) => [name, here(value)])]) as Record<string, string>;
    ours.give(given);
    for (const each of there) mkdirSync(join(at, "data", each), { recursive: true });
    const held = ompStoreLayout(argv, Object.entries(given).map(([name, value]) => `${name}=${value}`))!;
    const own = join(held.sessions, ...held.depth === 2 ? ["-shop"] : [], "2026-12-30T10-00-00-000Z_own.jsonl");
    mkdirSync(join(own, ".."), { recursive: true });
    writeFileSync(own, `${JSON.stringify({ type: "session", version: 3, id: "own", timestamp: "2026-12-30T10:00:00.000Z", cwd: shop })}\n`);
    // nobody has such a number: it is as if this process had started it
    expect(await agentOf("omp")!.records!.of({ folder: shop, session: null, processes: [{ pid: 2 ** 30, argv }] })).toEqual([own]);
  }), { examples: [
    [[], { XDG_DATA_HOME: "$AT/data" }, ["omp"]], [[], { OMP_PROFILE: "", PI_PROFILE: "work" }, []],
    // an omp with a profile tells those that it starts the folder of that, which is no other place for the usual one
    [[], { OMP_PROFILE: "default", PI_PROFILE: "work", PI_CODING_AGENT_DIR: "$AT/home/.omp/profiles/work/agent" }, []],
  ] });
});
