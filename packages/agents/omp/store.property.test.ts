import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fc } from "../../protocol/property.test-helpers.ts";
import { beside, surroundings } from "../homes.fixture.ts";
import { agentOf } from "../index.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "omp-store-"))), ours = surroundings(["HOME", "USERPROFILE", "PI_CONFIG_DIR", "OMP_PROFILE", "PI_PROFILE", "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "XDG_DATA_HOME", "XDG_STATE_HOME"]);
afterAll(() => { ours.done(); rmSync(root, { recursive: true, force: true }); });

/** What a real omp 18.8.7 did with each command line and each surroundings that move its store: where it wrote its conversation. */
interface Case { name: string; args: string[]; env: Record<string, string>; mkdirs: string[]; observed: { sessions: string | null; depth: number | null; cwd: string } }
const { cases, provenance } = JSON.parse(readFileSync(new URL("../../../apps/host/fixtures/omp-18.8.7-store-layouts.json", import.meta.url), "utf8")) as { cases: Case[]; provenance: { start: string } };
const known = cases.filter(({ observed }) => observed.sessions !== null);

test.skipIf(process.platform !== "linux")("the conversations of an omp are looked for where omp keeps them, whatever moves its store: by its command, its surroundings, or a folder that is there (#3832)", async () => {
  expect(known.length).toBe(cases.length - 2);
  let runs = 0;
  await fc.assert(fc.asyncProperty(fc.constantFrom(...known), fc.boolean(), async ({ args, env, mkdirs, observed }, resumes) => {
    const at = join(root, String(++runs)), here = <Value>(value: Value): Value => JSON.parse(JSON.stringify(value).replaceAll("$CASE", at)) as Value, folder = here(provenance.start), given = { HOME: join(at, "home"), ...here(env) };
    for (const each of [folder, ...here(mkdirs)]) mkdirSync(each, { recursive: true });
    const put = (sessions: string, depth: number | null, id: string): string => {
      // as omp names a folder: from the home folder on, `/` as `-`
      const place = depth === 1 ? sessions : join(sessions, "-project");
      mkdirSync(place, { recursive: true });
      const path = join(place, `2026-12-30T10-00-00-000Z_${id}.jsonl`);
      writeFileSync(path, [{ type: "session", version: 3, id, timestamp: "2026-12-30T10:00:00.000Z", cwd: folder }, { type: "message", id: "a", parentId: null, timestamp: "2026-12-30T10:00:01.000Z", message: { role: "user", content: `The order ${id}` } }].map((line) => `${JSON.stringify(line)}\n`).join(""));
      return path;
    };
    // what any other omp of this person has written
    const others = [...new Set(known.flatMap(({ observed }) => here(observed.sessions!)))].filter((other) => other !== here(observed.sessions) && !other.startsWith(join(at, "xdg-data", "omp")));
    for (const [n, other] of others.entries()) put(other, 2, `other-${n}`);
    const own = put(here(observed.sessions!), observed.depth, "own"), records = agentOf("omp")!.records!;
    // the list of earlier conversations goes by what this server was given: a new omp is given the same
    if (args.length === 0) {
      ours.give(given);
      expect((await records.of({ folder, processes: [], session: null, past: true })).map((path) => basename(path))).toEqual([basename(own)]);
      expect(await records.about(own)).toMatchObject({ resume: "own", folder, title: "The order own" });
    }
    // and a pane by what its omp was given
    ours.give({ HOME: join(at, "home") });
    await beside(given, async (pid) => {
      const running = { folder, session: null, processes: [{ pid, argv: ["omp", ...resumes ? ["--resume", "own"] : [], ...here(args)] }] }, told = (value: string) => records.reported!(running, { agent: "omp", source: "herdr:omp", kind: "path", value });
      expect(await records.of(running)).toEqual([own]);
      expect(await told(own)).toBe(own);
      if (others[0]) expect(await told(join(others[0], "-project", "2026-12-30T10-00-00-000Z_other-0.jsonl"))).toBeNull();
    });
  }), { numRuns: known.length * 2, examples: known.map((one) => [one, false]) });
}, 30_000);
