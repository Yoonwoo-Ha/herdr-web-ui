import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { startStatusCollector } from "../../../apps/host/herdr-host/collector.ts";
import { FakeHerdr, type Bounds } from "./herdr.ts";
import type { Rule } from "./observations.ts";

const edits = {
  "COL-1": ["handlers.onStatus(parsed.paneId, parsed.status, parsed.agent, undefined, parsed.time);", ""],
  "COL-2": ["if (newerThan(pane.pane_id, askedAt) || before === undefined", "if (before === undefined"],
  "COL-3": ["if (sameSet) {", "if (sameSet || paneIds.length > 1) {"],
  "COL-4": ["else if (gap) replayFor = generation;", "else if (gap) replayFor = null;"],
  "COL-6": ["if (retired.has(parsed.paneId)) return;", ""],
  "COL-5": ["if (started || !refused) recovering = true;", "if (!started && !refused) recovering = true;"],
} satisfies Record<Rule, [string, string]>;

export async function withCollector<T>(variant: Rule | undefined, run: (start: typeof startStatusCollector) => Promise<T>) {
  if (!variant) return run(startStatusCollector);
  const original = resolve(import.meta.dir, "../../../apps/host/herdr-host/collector.ts");
  const source = readFileSync(original, "utf8");
  const [from, to] = edits[variant];
  if (source.split(from).length !== 2) throw new Error(`${variant}: expected one mutation site in apps/host/herdr-host/collector.ts; review the guard`);
  mkdirSync(tmpdir(), { recursive: true });
  const dir = mkdtempSync(join(tmpdir(), "verify-status-collector-"));
  try {
    const file = join(dir, "collector.ts");
    writeFileSync(file, source.replace(from, to).replace(/from "(\.\.?\/[^"]+)"/g,
      (_, path: string) => `from ${JSON.stringify(resolve(dirname(original), path))}`));
    const copy: typeof import("../../../apps/host/herdr-host/collector.ts") = await import(file);
    return await run(copy.startStatusCollector);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export interface Run extends Bounds {
  readonly name: string;
  readonly variant?: Rule;
  readonly rules: readonly Rule[];
  readonly expect?: Rule;
}

export async function explore(config: Run) {
  return withCollector(config.variant, async start => {
    const began = performance.now();
    let executions = 0;
    let excluded = 0;
    let depth = 0;
    let prefix: number[] = [];
    let witness: { rule: Rule; why: string; path: string[] } | undefined;
    // A refused batch logs once in production; don't print it millions of times. Other errors
    // still go to stderr. Only the CLI (including the subprocess smoke test) invokes this.
    const log = console.error;
    console.error = (...args) => {
      if (args[0] !== "herdr events: pane_not_found: collector explorer refusal") log(...args);
    };
    try {
      for (;;) {
        const fake = new FakeHerdr(config);
        const restore = fake.clock.install();
        const path: string[] = [];
        const indices: number[] = [];
        let fork = -1;
        let collector: ReturnType<typeof start> | undefined;
        try {
          collector = start(fake.seen.handlers, fake.deps);
          fake.startLifecycle();
          for (;;) {
            const choices = fake.choices();
            if (fake.seen.invalid) throw new Error(`${fake.seen.invalid}: ${path.join(" -> ")}`);
            for (const rule of config.rules) {
              const why = fake.seen.failures.get(rule);
              if (why) { witness = { rule, why, path }; break; }
            }
            if (witness || !choices.length) break;
            // This is a circuit breaker, not silent depth truncation.
            if (path.length >= 80) throw new Error(`non-quiescent schedule: ${path.join(" -> ")}`);
            const at = path.length;
            const i = prefix[at] ?? 0;
            const step = choices[i];
            if (!step) throw new Error("non-deterministic schedule replay");
            if (i + 1 < choices.length) fork = at;
            indices.push(i);
            path.push(step.label);
            fake.seen.step++;
            step.run();
            // Leave the task entirely: all promise reactions of this input, including finally
            // starting another reconcile, finish before another wire action is enabled.
            await new Promise<void>(resolve => setImmediate(resolve));
          }
        } finally {
          try { collector?.stop(); } finally { restore(); }
        }
        executions++;
        if (fake.refusalOutsideBound) excluded++;
        depth = Math.max(depth, path.length);
        if (witness || fork < 0) break;
        prefix = indices.slice(0, fork + 1);
        prefix[fork] = (indices[fork] ?? 0) + 1;
      }
    } finally { console.error = log; }
    if (!witness && executions === excluded) throw new Error("no complete in-bound execution");
    return { executions, excluded, depth, seconds: (performance.now() - began) / 1000, witness };
  });
}
