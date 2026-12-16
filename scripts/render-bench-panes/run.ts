// The render bench at 1, 15 and 50 panes: `--base <tree>` measures that tree and this one in
// the same job, interleaved, and gates on gate.ts's rules; `--record` measures this tree alone and prints a new
// baseline.json. Headless Chrome, 1920x1080; busy share = CDP TaskDuration over wall time while panes stream.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type Browser } from "playwright-core";
import { appContext } from "../app-context.ts";
import { chromePath } from "../chrome-path.ts";
import {
  baselineNote, confirmed, PROTOCOL, creep, EXIT, exitCode, judgeRow, median, needsConfirm, ROUNDS, ROWS, runnerDrift, table,
  type Baseline, type Fingerprint, type RowRuns, type RowVerdict, type Sample, type Side,
} from "./gate.ts";

interface Bench {
  setup(panes: number): Promise<void>;
  stream(seconds: number, stride: number): Promise<{ writesPct: number; framesPct: number; drainMs: number; rendererKind: string }>;
}
type BenchWindow = { renderBench?: Bench };

const { values } = parseArgs({
  options: {
    base: { type: "string" },
    record: { type: "boolean", default: false },
    main: { type: "boolean", default: false },
    out: { type: "string" },
    seconds: { type: "string", default: "5" },
  },
});
const SECONDS = Number(values.seconds);
const here = resolve(import.meta.dir, "../..");
if (!values.record && !values.base) throw new Error("Usage: bun scripts/render-bench-panes/run.ts --base <base tree> [--main] [--out file] | --record");

function wasmOf(root: string): string {
  const path = join(root, "packages/ghostty-wasm/ghostty-vt.wasm");
  if (!existsSync(path)) throw new Error(`no ghostty-vt.wasm in ${root}`);
  return path;
}

async function serveTree(root: string, scratch: string) {
  const dir = join(scratch, Bun.hash(root).toString(16));
  const built = await Bun.build({ entrypoints: [join(root, "scripts/render-bench-panes/page.html")], outdir: dir, target: "browser" });
  if (!built.success) throw new AggregateError(built.logs, `the bench page of ${root} did not build`);
  const wasm = Bun.file(wasmOf(root));
  const server = Bun.serve({
    port: 0, hostname: "127.0.0.1",
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (path.endsWith("ghostty-vt.wasm")) return new Response(wasm, { headers: { "content-type": "application/wasm" } });
      const file = Bun.file(join(dir, path === "/" ? "page.html" : path.slice(1)));
      return (await file.exists()) ? new Response(file) : new Response("not found", { status: 404 });
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, stop: () => server.stop(true) };
}

async function measure(browser: Browser, origin: string, panes: number, stride: number): Promise<Sample> {
  const context = await appContext(browser, { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  try {
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    // a terminal whose engine stopped drops writes until it restarts: the page still counts them, so that run failed
    page.on("console", (message) => { if (message.type() === "warning" && message.text().includes("libghostty")) errors.push(message.text()); });
    await page.goto(`${origin}/`);
    await page.waitForFunction(() => (window as BenchWindow).renderBench !== undefined, undefined, { timeout: 30_000 });
    await page.evaluate((count) => (window as BenchWindow).renderBench!.setup(count), panes);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const metrics = async () => new Map((await cdp.send("Performance.getMetrics")).metrics.map((metric) => [metric.name, metric.value]));
    const before = await metrics();
    const result = await page.evaluate(([seconds, every]) => (window as BenchWindow).renderBench!.stream(seconds, every), [SECONDS, stride] as const);
    const after = await metrics();
    if (errors.length > 0) throw new Error(errors.join("; "));
    const delta = (name: string) => after.get(name)! - before.get(name)!;
    return { rendererKind: result.rendererKind, busyPct: (100 * delta("TaskDuration")) / delta("Timestamp"), writesPct: result.writesPct, framesPct: result.framesPct, drainMs: result.drainMs };
  } finally {
    await context.close();
  }
}

const sceneOf = (scene: string) => {
  const [panes, stride = "1"] = scene.split("/");
  return { panes: Number(panes), stride: Number(stride) };
};

// `candidateFirst`: the confirm pass starts with the other side, so neither side always runs first
async function runScene(browser: Browser, scene: string, origins: { base?: string; candidate: string }, candidateFirst = false): Promise<RowRuns> {
  const { panes, stride } = sceneOf(scene);
  const sides = { base: { samples: [] as Sample[], failures: 0 }, candidate: { samples: [] as Sample[], failures: 0 } };
  for (let round = 1; round <= ROUNDS; round++) {
    const order = (candidateFirst ? ["candidate", "base"] as const : ["base", "candidate"] as const).filter((side) => origins[side] !== undefined);
    if (round % 2 === 0) order.reverse();
    for (const side of order) {
      try {
        sides[side].samples.push(await measure(browser, origins[side]!, panes, stride));
      } catch (error) {
        console.warn(`render bench: ${scene} ${side} round ${round} failed:`, error);
        sides[side].failures++;
      }
    }
  }
  return { scene, base: sides.base, candidate: sides.candidate };
}

const scratch = mkdtempSync(join(tmpdir(), "ovis-render-bench-"));
const servers: { stop(): Promise<void> }[] = [];
let code: number = EXIT.pass;
try {
  const candidate = await serveTree(here, scratch);
  servers.push(candidate);
  const base = values.base ? await serveTree(resolve(values.base), scratch) : undefined;
  if (base) servers.push(base);
  const browser = await chromium.launch({ executablePath: chromePath(), headless: true, args: ["--no-sandbox"] });
  try {
    const fingerprint: Fingerprint = { cpu: cpus()[0]?.model ?? "unknown", cpus: cpus().length, chromeMajor: Number.parseInt(browser.version(), 10) };
    const origins = { candidate: candidate.origin, ...(base ? { base: base.origin } : {}) };
    const runs: RowRuns[] = [];
    for (const row of ROWS) runs.push(await runScene(browser, row.scene, origins));
    const busyOf = (side: Side) => median(side.samples.map((sample) => sample.busyPct));
    if (values.record) {
      const incomplete = runs.filter((row) => row.candidate.failures > 0 || row.candidate.samples.length !== ROUNDS);
      if (incomplete.length > 0) throw new Error(`no baseline: ${incomplete.map((row) => row.scene).join(", ")} had failed rounds`);
      const record: Baseline = { protocol: PROTOCOL, fingerprint, busyPct: Object.fromEntries(runs.map((row) => [row.scene, Number(busyOf(row.candidate)?.toFixed(1))])) };
      console.log(JSON.stringify({ ...record, chrome: browser.version(), recorded: new Date().toISOString().slice(0, 10) }, null, 2));
    } else {
      const verdicts: RowVerdict[] = [];
      const confirms: RowRuns[] = [];
      for (const [i, row] of ROWS.entries()) {
        const first = judgeRow(row, runs[i]!);
        if (!needsConfirm(first)) { verdicts.push(first); continue; }
        const again = await runScene(browser, row.scene, origins, true);
        confirms.push(again);
        verdicts.push(confirmed(first, judgeRow(row, again)));
      }
      const baseline: Baseline = JSON.parse(readFileSync(join(import.meta.dir, "baseline.json"), "utf8"));
      const baseMedians = Object.fromEntries(runs.map((row) => [row.scene, busyOf(row.base)]));
      const drift = runnerDrift(baseline, fingerprint, baseMedians);
      let crept = values.main ? creep(baseline, fingerprint, baseMedians, Object.fromEntries(runs.map((row) => [row.scene, busyOf(row.candidate)]))) : [];
      if (crept.length > 0) {
        // creep counts only when a second measurement of those rows shows it again
        const again: RowRuns[] = [];
        for (const scene of crept.map((line) => line.split(":")[0]!)) again.push(await runScene(browser, scene, origins, true));
        confirms.push(...again);
        // a second measurement with failed or missing rounds confirms nothing: that row is inconclusive instead
        const complete = again.filter((row) => [row.base, row.candidate].every((side) => side.failures === 0 && side.samples.length === ROUNDS));
        for (const row of again) if (!complete.includes(row)) drift.push(`${row.scene}: creep not confirmed, the second measurement was incomplete`);
        const twice = creep(baseline, fingerprint, Object.fromEntries(complete.map((row) => [row.scene, busyOf(row.base)])), Object.fromEntries(complete.map((row) => [row.scene, busyOf(row.candidate)])));
        crept = crept.filter((line) => twice.some((other) => other.split(":")[0] === line.split(":")[0]));
      }
      code = exitCode(verdicts, values.main);
      if (code === EXIT.pass && crept.length > 0) code = EXIT.regression;
      if (code === EXIT.pass && values.main && drift.length > 0) code = EXIT.inconclusive;
      const renderers = new Set([...runs, ...confirms].flatMap(({ base, candidate }) =>
        [...base.samples, ...candidate.samples].map((sample) => sample.rendererKind)));
      const report = [
        `## Terminal rendering at 1, 15 and 50 panes (${[...renderers].join(", ") || "unknown"}, base vs candidate)`, "", table(verdicts), "",
        `Runner: ${fingerprint.cpu}, ${fingerprint.cpus} CPUs, Chrome ${browser.version()}. ${baselineNote(baseline, fingerprint)}`,
        ...(drift.length ? ["", `Runner drift against baseline.json: ${drift.join("; ")}.`] : []),
        ...(crept.length ? ["", `Creep on main against baseline.json: ${crept.join("; ")}.`] : []),
        "", `Exit ${code}.`, "",
      ].join("\n");
      console.log(report);
      const summary = process.env["GITHUB_STEP_SUMMARY"];
      if (summary) appendFileSync(summary, report);
      if (values.out) writeFileSync(values.out, JSON.stringify({ fingerprint, runs, confirms, verdicts, drift, crept, code }, null, 2));
    }
  } finally {
    await browser.close();
  }
} finally {
  for (const server of servers) await server.stop();
  rmSync(scratch, { recursive: true, force: true });
}
process.exitCode = code;
