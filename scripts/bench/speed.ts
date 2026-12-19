// Speed: how long the things a person does all day take, on a herdr-core and host of this run's own, in headless
// Chromium, once with each terminal renderer. With a base tree (OVIS_BENCH_BASE_TREE, run.ts's --base) both trees are
// up at once and take turns sample by sample (base, this, this, base, ...) to reduce ordering bias.
// Each pair compares the two run medians. The sides can still see different load.
import type { Browser } from "playwright-core";
import { launchBrowser } from "../browser-page.ts";
import { RENDERERS, type DimensionResult, type Gap, type Pair, type Renderer } from "./definition.ts";
import { dimensionOptions, printDimension } from "./dimension.ts";
import { repo, runningNow, steadyPair } from "./machine.ts";
import { coldPaint, flood, gpuOf, newTab, tabSwitch, TABS_MANY, typingEcho, WARMUP, withScene, type Action, type Sampler, type Scene } from "./speed-scene.ts";
import { median, summarize, type Summary } from "./stats.ts";

/** The actions in the order they are measured. The last one opens the many tabs first. */
const ACTIONS: readonly Action[] = [newTab("new_tab_2"), tabSwitch, typingEcho, coldPaint, flood, newTab("new_tab_22", TABS_MANY)];
const NAMES = ["new_tab_2", "tab_switch", "typing_echo", "cold_first_paint", "flood_browser_cpu", "flood_host_cpu", "new_tab_22"] as const;

type Side = "base" | "candidate";
/** One side's samples of a metric, and the tasks running on the machine as each of them began. */
interface Taken { readonly samples: number[]; readonly busy: number[] }

async function takeTurns(scenes: Readonly<Partial<Record<Side, Scene>>> & { readonly candidate: Scene }): Promise<Record<Side, Map<string, Taken>>> {
  const taken: Record<Side, Map<string, Taken>> = { base: new Map(), candidate: new Map() };
  const sides: Side[] = scenes.base === undefined ? ["candidate"] : ["base", "candidate"];
  for (const action of ACTIONS) {
    const samplers = new Map<Side, Sampler>();
    for (const side of sides) samplers.set(side, await action(scenes[side]!));
    const { rounds, warmup } = samplers.get("candidate")!;
    const metrics = new Set<string>();
    for (let round = 0; round < rounds; round++) {
      // who goes first swaps at every round, so neither side always follows the other's work
      for (const side of round % 2 === 0 ? sides : [...sides].reverse()) {
        const busy = runningNow();
        const sample = await samplers.get(side)!.sample(round);
        if (round < warmup) continue;
        for (const [name, value] of Object.entries(sample)) {
          if (!Number.isFinite(value) || value < 0) throw new Error(`${name}: invalid measurement ${value}`);
          metrics.add(name);
          const entry = taken[side].get(name) ?? { samples: [], busy: [] };
          entry.samples.push(value);
          if (busy !== null) entry.busy.push(busy);
          taken[side].set(name, entry);
        }
      }
    }
    for (const sampler of samplers.values()) await sampler.finish();
    for (const name of metrics) {
      for (const side of sides) {
        if (taken[side].get(name)?.samples.length !== rounds - warmup) throw new Error(`${name}: incomplete samples on ${side}`);
      }
    }
  }
  return taken;
}

const busyOf = (taken: Taken): number | null => taken.busy.length !== taken.samples.length ? null : median(taken.busy);

async function measure(browser: Browser, renderer: Renderer, runs: number, base: string | null): Promise<DimensionResult> {
  const id = (name: string): string => `speed.${name}.${renderer}`;
  const none = (reason: string): DimensionResult => ({ metrics: {}, unmeasured: NAMES.map((name) => ({ id: id(name), reason })) });
  return withScene({ browser, tree: repo, label: `speed-${renderer}`, renderer, runs }, async (candidate) => {
    if ("reason" in candidate) return none(candidate.reason);
    const report = async (baseScene?: Scene): Promise<DimensionResult> => {
      const taken = await takeTurns({ candidate, ...(baseScene === undefined ? {} : { base: baseScene }) });
      const metrics: Record<string, Summary> = {};
      const paired: Record<string, Pair> = {};
      const unmeasured: Gap[] = [];
      for (const name of NAMES) {
        const mine = taken.candidate.get(name);
        const theirs = taken.base.get(name);
        if (mine === undefined) {
          unmeasured.push({ id: id(name), reason: "this system has no /proc to read the host's CPU time from" });
          continue;
        }
        const after = summarize(mine.samples);
        metrics[id(name)] = after;
        if (theirs === undefined) continue;
        const before = summarize(theirs.samples);
        const busy = { base: busyOf(theirs), candidate: busyOf(mine) };
        paired[id(name)] = {
          base: before, candidate: after, busy, steady: steadyPair(busy.base, busy.candidate),
          difference: Math.round((after.median - before.median) * 100) / 100,
          percent: before.median === 0 ? null : Math.round((1000 * (after.median - before.median)) / before.median) / 10,
        };
      }
      const details = { renderer, gpu: await gpuOf(candidate.page), chromium: browser.version(), tabs: TABS_MANY, warmup: WARMUP, runs, base, ptyHost: candidate.stack.ptyHost() };
      return { metrics, unmeasured, ...(base === null ? {} : { paired }), details };
    };
    if (base === null) return report();
    return withScene({ browser, tree: base, label: `speed-${renderer}-base`, renderer, runs }, async (baseScene) => {
      if ("reason" in baseScene) return none(`the base tree: ${baseScene.reason}`);
      const [mine, theirs] = [candidate.stack.ptyHost(), baseScene.stack.ptyHost()];
      if (mine === theirs) return report(baseScene);
      // one host on the Rust PTY host and the other mirroring herdr's terminals are two terminal paths, not two trees
      const reason = `this tree ${mine ? "runs" : "does not run"} the Rust PTY host and the base tree ${theirs ? "does" : "does not"}: install it in both (bun scripts/pty-sidecar.ts install) or in neither`;
      return { metrics: {}, unmeasured: [], failed: NAMES.map((name) => ({ id: id(name), reason })) };
    });
  });
}

if (import.meta.main) {
  const { runs, base } = dimensionOptions();
  const browser = await launchBrowser(["--no-sandbox", "--enable-unsafe-swiftshader"]);
  try {
    const parts: DimensionResult[] = [];
    for (const renderer of RENDERERS) parts.push(await measure(browser, renderer, runs, base));
    const failed = parts.flatMap((part) => part.failed ?? []);
    printDimension({
      metrics: Object.assign({}, ...parts.map((part) => part.metrics)) as DimensionResult["metrics"],
      unmeasured: parts.flatMap((part) => part.unmeasured),
      ...(failed.length > 0 ? { failed } : {}),
      ...(base === null ? {} : { paired: Object.assign({}, ...parts.map((part) => part.paired)) as NonNullable<DimensionResult["paired"]> }),
      details: parts.map((part) => part.details),
    });
  } finally {
    await browser.close();
    console.error("[bench] CLEANUP speed: browser closed");
  }
}
