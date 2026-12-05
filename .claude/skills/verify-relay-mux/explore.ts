import { type Scenario, type Step } from "./application.ts";
import { Violation } from "./oracle.ts";
import { Pair } from "./pair.ts";
import { MuxEngine } from "../../../shared/relay-mux-engine.ts";

export interface Bound { readonly scenario: Scenario; readonly deviations: number }
const key = (step: Step) => `${step.side}: ${step.label}`;
// A local event can append to the other inbox, never change its already enabled head.
// The single timeout budget is shared. Treat ticks as dependent with everything.
const independent = (a: Step, b: Step) => a.side !== b.side && a.label !== "fire close deadline" && b.label !== "fire close deadline";

export async function explore(bound: Bound, Class = MuxEngine) {
  const started = performance.now();
  const pending: string[][] = [[]];
  let executions = 0, depth = 0, finishes = 0, slept = 0;
  let broken: { rule: Violation["rule"]; why: string; path: string[] } | undefined;
  while (pending.length && !broken) {
    const prefix = pending.pop();
    if (!prefix) throw new Error("missing schedule");
    const path: string[] = [];
    const setupPath = ["authenticate pair and open stream(s)"];
    const pair = new Pair(Class, bound.scenario);
    let sleep: Step[] = [];
    let deviations = 0;
    executions++;
    try {
      await pair.settle();
      for (let setup = 0; ; setup++) {
        const step = pair.choices(true)[0];
        if (!step) break;
        if (setup >= 32) throw new Error("setup did not quiesce");
        setupPath.push(key(step));
        step.run();
        await pair.settle();
      }
      for (;;) {
        if (path.length > 1024) throw new Error("execution exceeded the harness guard");
        const choices = pair.choices(false);
        if (!choices.length) { pair.finish(); finishes++; break; }
        const free = deviations < bound.deviations;
        const awake = free ? choices.filter(step => !sleep.some(s => key(s) === key(step))) : choices.slice(0, 1);
        if (!awake.length) { slept++; break; }
        const replay = prefix[path.length];
        const next = replay === undefined ? awake[0] : awake.find(step => key(step) === replay);
        if (!next) throw new Error(`non-deterministic replay: ${replay} after ${path.join(", ")}`);
        if (replay === undefined && free) {
          for (const alternative of awake.slice(1).reverse()) pending.push([...path, key(alternative)]);
        }
        if (next !== choices[0]) deviations++;
        // Commuting steps can change the number of deviations. Reduce only unbounded orders.
        if (bound.deviations === Infinity) sleep = [...sleep, ...awake.slice(0, awake.indexOf(next))].filter(s => independent(s, next));
        path.push(key(next));
        depth = Math.max(depth, path.length);
        next.run();
        await pair.settle();
      }
    } catch (error) {
      const trace = [...setupPath, ...path];
      if (!(error instanceof Violation)) throw new Error(`after ${trace.join(" -> ")}`, { cause: error });
      broken = { rule: error.rule, why: error.message, path: trace };
    }
  }
  if (!broken && !finishes) throw new Error("search reached no completed schedule");
  return { executions, finishes, slept, depth, broken, ms: performance.now() - started };
}
