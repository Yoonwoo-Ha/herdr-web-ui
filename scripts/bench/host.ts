/** Run `bun scripts/bench/host.ts [base checkout]` to time session reads and tab creation in a Git workspace. */
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { testGitEnv } from "../test-git.ts";
import { withLiveStack, type LiveStack, type Snapshot } from "./live-stack.ts";
import { hostCpuMs, runningNow } from "./machine.ts";
import { round, summarize } from "./stats.ts";

const TABS = 32;
const ROUNDS = 7;
const SAMPLES = 25;

async function workspace(stack: LiveStack, side: string) {
  const cwd = join(stack.home, "project");
  const init = Bun.spawnSync(["git", "init", "-q", cwd], { env: testGitEnv() });
  assert.equal(init.exitCode, 0, init.stderr.toString());
  const first = await stack.post<{ workspace_id: string; pane_id: string }>("/api/workspace/create", { cwd, label: "bench", agent: null });
  assert.ok(first.pane_id && first.workspace_id);
  const panes = new Set([first.pane_id]);
  const open = async () => {
    const start = performance.now();
    const { pane_id } = await stack.post<{ pane_id: string }>("/api/tab/create", { cwd, workspace_id: first.workspace_id, agent: null });
    const elapsed = performance.now() - start;
    assert.ok(pane_id && !panes.has(pane_id));
    panes.add(pane_id);
    return elapsed;
  };
  function check(snapshot: Snapshot) {
    assert.equal(snapshot.tabs.length, panes.size);
    assert.equal(snapshot.panes.length, panes.size);
    assert.deepEqual(new Set(snapshot.panes.map(pane => pane.pane_id)), panes);
    assert.ok(snapshot.panes.every(pane => pane.workspace_id === first.workspace_id));
    const workspace = snapshot.workspaces.find(ws => ws.workspace_id === first.workspace_id);
    assert.ok(workspace && "worktree" in workspace && workspace.worktree, "the host recognized the Git checkout");
  }
  while (panes.size < TABS) await open();
  for (let i = 0; i < 10; i++) check(await stack.snapshot());

  return {
    async reads(readers: number, run: number) {
      const samples: number[] = [];
      const busy = runningNow();
      const before = hostCpuMs(stack.hostPid);
      for (let i = 0; i < SAMPLES; i++) {
        const start = performance.now();
        const results = await Promise.all(Array.from({ length: readers }, () => stack.snapshot()));
        samples.push(performance.now() - start);
        for (const snapshot of results) check(snapshot);
      }
      const after = hostCpuMs(stack.hostPid);
      const cpuMs = before === null || after === null || after < before ? null : round((after - before) / SAMPLES);
      console.log("SESSION", JSON.stringify({ side, run, readers, tabs: panes.size, busy, cpuMs, elapsedMs: summarize(samples) }));
    },
    async create(run: number) {
      const busy = runningNow();
      const elapsedMs = round(await open());
      check(await stack.snapshot());
      console.log("TAB", JSON.stringify({ side, run, tabsBefore: panes.size - 1, busy, elapsedMs }));
    },
  };
}

await withLiveStack("host", async candidate => {
  async function compare(base?: LiveStack) {
    const sides = [await workspace(candidate, "candidate")];
    if (base) sides.unshift(await workspace(base, "base"));
    for (const readers of [1, 8, 24]) {
      for (let run = 0; run < ROUNDS; run++) {
        for (const side of sides) await side.reads(readers, run);
        sides.reverse();
      }
    }
    for (let run = 0; run < TABS; run++) {
      for (const side of sides) await side.create(run);
      sides.reverse();
    }
  }
  const base = process.argv[2];
  if (base) await withLiveStack("host-base", compare, resolve(base));
  else await compare();
});
