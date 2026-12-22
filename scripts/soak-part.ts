/**
 * One part of a soak run of main (.github/workflows/soak.yml), each run as CI runs it, under `bun run check` (OVIS_SOAK=1
 * makes every failure a record, scripts/queue-flakes.ts):
 *   bun scripts/soak-part.ts unit | "integration <k>/3" | "browser ui" | "browser <k>/6" | "tui seeds <k>/2" | "zoom card <k>/3"
 * The browser parts split the scripts as ci.yml does, its UI suites read from ci.yml itself. Two parts are the soak's own:
 * - "tui seeds <k>/2" runs the TUI's property tests with SEEDS fresh seeds each (TUI_SEEDED lists each file with the
 *   variable its seed is read from), half the files each; a failing seed is recorded at once, as a record of the file
 *   with the seed, so that the file's one issue gathers every seed that broke it and each can be replayed;
 * - "zoom card <k>/3" runs scripts/composer-draft-demo-regression.ts, whose CSS zoom loop can park Chromium's renderer
 *   (about once in 600 to 1,600 runs on a VM), in four copies at once, the load it was seen under, a third of the
 *   ZOOM_ROUNDS rounds each, each round in a folder of its own so that a later round keeps an earlier one's logs.
 * Those two are split so that each part takes about as long as a browser shard.
 * Output goes straight through, so a record a step prints reaches the job's log even when a later step runs out of time.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { failedTests, flakeRecord, recordLines, reportFlakes, type FlakeRecord } from "./queue-flakes.ts";
import { resourceClock } from "./runner-resources.ts";

export const TUI_SEEDED: readonly { readonly file: string; readonly variable: string }[] = [
  { file: "apps/tui/model/keymap.property.test.ts", variable: "MODEL_SEED" },
  { file: "apps/tui/model/ladder.property.test.ts", variable: "MODEL_SEED" },
  { file: "apps/tui/core/pane.model.test.ts", variable: "OVIS_TUI_MODEL_SEED" },
  { file: "apps/tui/view/paint.test.ts", variable: "PAINT_SEED" },
];
export const ZOOM_SCRIPT = "scripts/composer-draft-demo-regression.ts";
export const ZOOM_COPIES = 4;
export const PARTS = [
  "unit", "integration 1/3", "integration 2/3", "integration 3/3",
  "browser ui", "browser 1/6", "browser 2/6", "browser 3/6", "browser 4/6", "browser 5/6", "browser 6/6",
  "tui seeds 1/2", "tui seeds 2/2", "zoom card 1/3", "zoom card 2/3", "zoom card 3/3",
] as const;

/** The items of `list` that shard `k` of `n` takes: every n-th, starting at the k-th. */
export const shardOf = <T>(list: readonly T[], k: number, n: number): T[] => list.filter((_, index) => index % n === k - 1);
const repo = join(import.meta.dir, "..");

interface Step {
  readonly command: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/** ci.yml's browser-main job's list of UI suites, which the other browser parts leave out. */
export function uiSuites(ciYaml: string): string {
  const ci = Bun.YAML.parse(ciYaml) as { jobs: Record<string, { steps: { name?: string; env?: Record<string, string> }[] }> };
  const list = ci.jobs["browser-main"]?.steps.find((step) => step.env?.["BROWSER_SCRIPTS"])?.env?.["BROWSER_SCRIPTS"];
  if (!list) throw new Error("ci.yml's browser-main job names no BROWSER_SCRIPTS");
  return list;
}

export function stepOf(part: string, ui: string): Step {
  const check = (...command: string[]): string[] => ["bun", "run", "check", ...command];
  const browser = ["run", "--build", "--", "bun", "scripts/ci-browser-parallel.ts"];
  if (part === "unit") return { command: check("run", "--", "bun", "scripts/ci-tests.ts", "unit"), env: {} };
  let match = /^integration ([1-3])\/3$/.exec(part);
  if (match) return { command: check("integration"), env: { INTEGRATION_SHARD: `${match[1]}/3`, HERDR_TEST_SHARDS: "1" } };
  if (part === "browser ui") return { command: check(...browser), env: { BROWSER_SCRIPTS: ui, BROWSER_WORKERS: "2" } };
  match = /^browser ([1-6])\/6$/.exec(part);
  if (match) return { command: check(...browser), env: { BROWSER_BUILD_SHELL: "1", BROWSER_EXCLUDE: ui, BROWSER_SHARD: `${match[1]}/6`, BROWSER_WORKERS: "2" } };
  match = /^tui seeds ([12])\/2$/.exec(part);
  if (match) return { command: check("run", "--", "bun", "scripts/soak-part.ts", "--seeds"), env: { SOAK_SHARD: `${match[1]}/2` } };
  match = /^zoom card ([1-3])\/3$/.exec(part);
  if (match) return { command: check("run", "--build", "--", "bun", "scripts/soak-part.ts", "--zoom"), env: { SOAK_SHARD: `${match[1]}/3` } };
  throw new Error(`No soak part "${part}"`);
}

/** The folder each copy of the zoom card writes each round to: a copy's rounds and the copies all apart. */
export const zoomDir = (base: string, copy: number, round: number): string => join(base, `zoom-${copy}`, `round-${round}`);

const count = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
};

/** A part's shard, SOAK_SHARD `<k>/<n>` (stepOf sets it): the whole when it is not set, an error when it names no shard. */
export function shardFrom(value: string | undefined): { k: number; n: number } {
  if (value === undefined || value === "") return { k: 1, n: 1 };
  const match = /^([1-9])\/([1-9])$/.exec(value);
  const [k, n] = match ? [Number(match[1]), Number(match[2])] : [0, 0];
  if (!match || k > n) throw new Error(`SOAK_SHARD ${JSON.stringify(value)} names no shard: <k>/<n>, 1 <= k <= n <= 9`);
  return { k, n };
}
const shard = (): { k: number; n: number } => shardFrom(process.env["SOAK_SHARD"]);

/** A child's exit, its output passed straight through. */
async function passThrough(command: readonly string[], env: Record<string, string | undefined>): Promise<number> {
  return Bun.spawn([...command], { cwd: repo, env, stdin: "ignore", stdout: "inherit", stderr: "inherit" }).exited;
}

/** A seeded file run's record when it failed: the file, the tests that failed, and the seed that made them. */
export function seedRecord(file: string, variable: string, seed: string, output: string, env: Record<string, string | undefined>, resources: Parameters<typeof flakeRecord>[4]): FlakeRecord {
  // not run again: whether the same seed fails twice is the replay's to say
  return { ...flakeRecord("unit", file, failedTests(output), env, resources, "not-rerun"), seed: `${variable}=${seed}` };
}

/** Each seeded file under SEEDS fresh seeds, as the unit runner runs a file; a failure is printed as a record at once. */
async function seeds(): Promise<number> {
  const total = count(process.env["SEEDS"], 20);
  const records: FlakeRecord[] = [];
  const { k, n } = shard();
  for (const { file, variable } of shardOf(TUI_SEEDED, k, n)) {
    for (let index = 0; index < total; index++) {
      const seed = String(1 + Math.floor(Math.random() * 2 ** 31));
      const clock = resourceClock();
      const child = Bun.spawn([process.execPath, "test", "--timeout", "60000", `./${file}`], {
        cwd: repo, env: { ...process.env, HERDR_TEST_MODE: "unit", [variable]: seed }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
      });
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      console.log(`${file} ${variable}=${seed}: ${code === 0 ? "passed" : "FAILED"}`);
      if (code === 0) continue;
      process.stdout.write(out + err);
      const record = seedRecord(file, variable, seed, out + err, process.env, clock.since());
      records.push(record);
      // in the log now, so that the ledger reads it even if a later seed runs the job out of time
      if (process.env["GITHUB_ACTIONS"]) for (const line of recordLines(record)) console.log(line);
    }
  }
  reportFlakes("unit", records);
  return records.length > 0 ? 1 : 0;
}

/** The zoom card's `rounds` in ZOOM_COPIES lanes at once, each round through `run` with its folder; how many failed. */
export async function zoomLanes(rounds: readonly number[], base: string, run: (checkDir: string) => Promise<number>): Promise<number> {
  const lane = async (copy: number): Promise<number> => {
    let failed = 0;
    for (const round of rounds) {
      const code = await run(zoomDir(base, copy, round));
      console.log(`zoom card, copy ${copy}, round ${round}: ${code === 0 ? "passed" : "FAILED"}`);
      if (code !== 0) failed++;
    }
    return failed;
  };
  return (await settleAll(Array.from({ length: ZOOM_COPIES }, (_, copy) => lane(copy + 1)))).reduce((sum, value) => sum + value, 0);
}

/** Every promise's value once all have settled; the first rejection only after the rest have settled too (the build they share outlives them all). */
export async function settleAll<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  const settled = await Promise.allSettled(promises);
  const rejected = settled.find((one): one is PromiseRejectedResult => one.status === "rejected");
  if (rejected) throw rejected.reason;
  return settled.map((one) => (one as PromiseFulfilledResult<T>).value);
}

async function zoom(): Promise<number> {
  const { k, n } = shard();
  // this shard's rounds of ZOOM_ROUNDS, numbered as in the whole, so that each part's folders and lines name their round
  const rounds = shardOf(Array.from({ length: count(process.env["ZOOM_ROUNDS"], 10) }, (_, index) => index + 1), k, n);
  if (rounds.length === 0) {
    console.log("zoom card: this shard has no rounds");
    return 0;
  }
  // one demo build for every copy and round: four copies building it at once meet in Vite's build lock
  // ("Found another Vite build process"), and each copy then fails before the card runs
  const demo = mkdtempSync(join(tmpdir(), "ovis-soak-demo-"));
  try {
    const built = await passThrough(["bun", "scripts/demo-build.ts", demo], process.env);
    if (built !== 0) throw new Error(`the demo did not build (exit ${built})`);
    const failed = await zoomLanes(rounds, process.env["CHECK_DIR"] || join(repo, ".ci"), (checkDir) =>
      passThrough(["bun", "scripts/ci-browser-parallel.ts"], { ...process.env, CHECK_DIR: checkDir, BROWSER_SCRIPTS: ZOOM_SCRIPT, BROWSER_WORKERS: "1", HERDR_DEMO_BUILD: demo }));
    console.log(`zoom card: ${failed} of ${rounds.length * ZOOM_COPIES} runs failed`);
    return failed > 0 ? 1 : 0;
  } finally {
    rmSync(demo, { recursive: true, force: true });
  }
}

async function main(): Promise<number> {
  const part = process.argv[2];
  if (part === "--seeds") return seeds();
  if (part === "--zoom") return zoom();
  if (!part) throw new Error("Usage: bun scripts/soak-part.ts <part>");
  const step = stepOf(part, uiSuites(await Bun.file(join(repo, ".github/workflows/ci.yml")).text()));
  return passThrough(step.command, { ...process.env, ...step.env });
}

if (import.meta.main) {
  main().then((code) => { process.exitCode = code; }, (error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
