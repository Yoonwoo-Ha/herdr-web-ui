// bun scripts/bench/toolchain.ts <base commit> <pinned Linux x64 herdr-core tar.gz> [guard checkout [--cpu]]
// Both variants see the same checkout, dependencies and warm filesystem cache.
// Only run with a trusted base. The installers execute its pinned hc --version.
import { strict as assert } from "node:assert";
import { appendFileSync, copyFileSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Installer from "../../apps/host/herdr-core/install.ts";
import { refuseHeavyHere } from "../no-heavy-here.ts";
import { readMachine, repo, runningNow } from "./machine.ts";
import { median, round } from "./stats.ts";

refuseHeavyHere("the toolchain benchmark");
const [revision, archive, guardTree, mode] = process.argv.slice(2);
assert(mode === undefined || mode === "--cpu");
assert(revision && /^[a-f0-9]{40}$/.test(revision) && archive, "give a full base SHA and the pinned archive");
assert.equal(process.platform, "linux");
assert.equal(process.arch, "x64");
const bytes = readFileSync(archive);
const digest = (data: Uint8Array) => Bun.SHA256.hash(data, "hex");
const scratch = mkdtempSync(join(tmpdir(), "ovis-toolchain-"));
const install = "apps/host/herdr-core/install";
const guard = "apps/host/runtime-types.conventions";
const worker = "scripts/workspace-imports.ts";

function run(cwd: string, cmd: string[]) {
  const result = Bun.spawnSync(cmd, { cwd, env: { ...process.env, HERDR_TEST_MODE: "unit" }, timeout: 90_000 });
  const output = result.stdout.toString() + result.stderr.toString();
  assert.equal(result.exitCode, 0, output);
  return { output, cpuMs: round(Number(result.resourceUsage.cpuTime.total) / 1000) };
}

type Side = "A" | "B";
type Timing = { ms: number; cpuMs?: number };
type Sample = Timing & { busy: number | null };

async function measure(name: string, sample: (side: Side) => Promise<Timing>, pairs: number) {
  const take = async (side: Side): Promise<Sample> => {
    const busy = runningNow();
    const { ms, ...usage } = await sample(side);
    assert(Number.isFinite(ms) && ms > 0);
    return { ms: round(ms), busy, ...usage };
  };
  const warmup = [await take("A"), await take("B")];
  const rows = [];
  for (let pair = 0; pair < pairs; pair++) {
    const order = pair % 2 === 0 ? "AB" : "BA";
    const a = await take(order === "AB" ? "A" : "B");
    const b = await take(order === "AB" ? "B" : "A");
    rows.push({ order, A: order === "AB" ? a : b, B: order === "AB" ? b : a });
  }
  const changes = rows.map(({ A, B }) => 100 * (B.ms / A.ms - 1));
  const result = {
    name, warmup, rows,
    baseMs: round(median(rows.map(({ A }) => A.ms))),
    candidateMs: round(median(rows.map(({ B }) => B.ms))),
    pairedPercent: round(median(changes)), faster: changes.filter((value) => value < 0).length,
  };
  console.log(JSON.stringify(result));
}

try {
  run(repo, ["git", "clone", "--quiet", "--shared", "--no-checkout", repo, scratch]);
  run(scratch, ["git", "checkout", "--quiet", "--detach", revision]);
  for (const file of ["bun.lock", "package.json"]) assert.deepEqual(readFileSync(join(scratch, file)), readFileSync(join(repo, file)));
  symlinkSync(join(repo, "node_modules"), join(scratch, "node_modules"), "dir");
  copyFileSync(join(repo, install + ".ts"), join(scratch, install + ".candidate.ts"));
  const installers: Record<Side, typeof Installer> = {
    A: await import(pathToFileURL(join(scratch, install + ".ts")).href),
    B: await import(pathToFileURL(join(scratch, install + ".candidate.ts")).href),
  };
  assert.deepEqual(installers.A.HC_RELEASE, installers.B.HC_RELEASE);
  assert.equal(digest(bytes), installers.A.hcInstallTarget()!.sha256);
  const inputs: Record<string, string> = { [install + ".ts"]: digest(readFileSync(join(repo, install + ".ts"))) };
  if (guardTree) {
    const test = guard + ".test.ts";
    for (const file of [test, worker]) inputs[file] = digest(readFileSync(join(guardTree, file)));
    assert.notEqual(inputs[test], digest(readFileSync(join(scratch, test))), "guard candidate matches base");
    copyFileSync(join(guardTree, test), join(scratch, guard + ".candidate.test.ts"));
    // Both tests use the same import walker. Only the candidate invokes the worker pool.
    copyFileSync(join(guardTree, worker), join(scratch, worker));
  }
  console.log(JSON.stringify({
    base: revision, machine: readMachine(), cpus: availableParallelism(), revision: Bun.revision,
    archive: digest(bytes), inputs,
  }));

  let binary: string | undefined;
  const serve = Object.assign(async () => new Response(bytes), { preconnect: fetch.preconnect });
  const installHc = async (side: Side) => {
    const home = mkdtempSync(join(scratch, "home-"));
    try {
      const start = performance.now();
      const installed = await installers[side].installHc({ home, env: { PATH: "/nonexistent" }, fetch: serve });
      const ms = performance.now() - start;
      const hash = digest(readFileSync(installed.path));
      binary ??= hash;
      assert.equal(hash, binary);
      assert.equal(lstatSync(installed.path).mode & 0o777, 0o755);
      installed.undo();
      assert.deepEqual(readdirSync(join(home, ".local/bin")), []);
      return { ms };
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  };
  if (mode !== "--cpu") {
    await measure("install A/A", () => installHc("A"), 12);
    await measure("install", installHc, 24);
    console.log(JSON.stringify({ binary }));
  }

  if (guardTree) await measureGuard();
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

async function measureGuard(): Promise<void> {
  const fixture = "scripts/bench/imports.fixture.ts";
  copyFileSync(join(repo, fixture), join(scratch, fixture));
  console.log(run(scratch, [process.execPath, fixture]).output.trim());
  const check = (side: Side) => {
    const test = guard + (side === "A" ? "" : ".candidate") + ".test.ts";
    const start = performance.now();
    const { output, cpuMs } = run(scratch, [process.execPath, "test", "./" + test, "-t", "imports .* only from", "--timeout", "60000"]);
    const ms = performance.now() - start;
    assert.match(output, /\b1 pass\b/);
    assert.match(output, /\b0 fail\b/);
    return Promise.resolve(mode === "--cpu" ? { ms, cpuMs } : { ms });
  };
  if (mode === "--cpu") {
    // Child CPU accounting depends on reaping descendants. Join the main parser in both
    // tests, just as the worker shards already do. Only alter these temporary copies.
    for (const suffix of [".test.ts", ".candidate.test.ts"]) {
      appendFileSync(join(scratch, guard + suffix), `
import { afterAll } from "bun:test";
import { closeTsApi } from "../../scripts/ts-api.ts";
afterAll(() => closeTsApi());
`);
    }
    await measure("guard with explicit parser shutdown", check, 8);
  } else {
    await measure("guard A/A", () => check("A"), 6);
    await measure("guard", check, 12);
  }
}
