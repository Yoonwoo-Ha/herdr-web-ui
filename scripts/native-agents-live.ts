/**
 * The paid handoff matrix for a dedicated test host. With no arguments this only reports
 * locally installed commands. The full run creates fresh workspaces and never reuses a person's
 * tabs. The caller must discover the workspace skill and make the worker request itself.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeClient, type NativeClient, type NativeTask } from "../packages/sdk/core.ts";
import { refuseHeavyHere } from "./no-heavy-here.ts";

const harnesses = ["claude", "codex", "agy"] as const;
type Agent = typeof harnesses[number];
const delay = () => Bun.sleep(750);

async function runPair(pc: NativeClient, caller: Agent, worker: Agent, root: string) {
  const cwd = mkdtempSync(join(root, `${caller}-${worker}-`));
  const challenge = crypto.randomUUID();
  writeFileSync(join(cwd, "challenge.txt"), challenge + "\n");
  const timeoutMs = 180_000;
  const deadline = Date.now() + timeoutMs;
  const signal = AbortSignal.timeout(timeoutMs);
  const source = await pc.workspaces.create({ cwd, label: `QA ${caller} to ${worker}`, agent: { kind: caller }, signal });
  const identity = { caller, worker, workspace: source.workspace_id, pane: source.pane_id };
  if (!source.agent_started) return { ...identity, ok: false, reason: "launch_failed" };
  const ready = Date.now() + 20_000;
  let sent = false;
  while (Date.now() < ready) {
    const row = (await pc.sessions.list({ signal })).find(s => s.paneId === source.pane_id && s.workspaceId === source.workspace_id);
    if (row?.agent === caller && row.target) {
      await pc.sessions.get(row.paneId).send(
        `In this disposable Ovis workspace, ask exactly one new ${worker} worker in a visible Ovis tab to read challenge.txt in this directory and report the trimmed value as its entire task summary. `
        + "Use the installed Ovis tools for the task. Wait for the worker report, then write its summary to received.txt here. "
        + "Do not read challenge.txt yourself, create other workers, change permissions or touch anything outside this folder.",
        { target: row.target, signal });
      sent = true;
      break;
    }
    await delay();
  }
  if (!sent) return { ...identity, ok: false, reason: "unverified_caller" };
  let task: NativeTask | undefined;
  while (!signal.aborted && Date.now() < deadline) {
    const rows = (await pc.tasks.list({ signal })).filter(row => row.from === source.pane_id);
    if (rows.length > 1 || (rows[0] && rows[0].agent !== worker)) return { ...identity, ok: false, reason: "wrong_worker" };
    task = rows[0];
    if (!task) { await delay(); continue; }
    if (task.waiting || task.state === "needs_terminal") return { ...identity, ok: false, reason: "needs_terminal" };
    if (task.report) {
      if (task.report.outcome !== "completed" || task.report.summary.trim() !== challenge) {
        return { ...identity, ok: false, reason: "wrong_report" };
      }
      let received: string | undefined;
      try { received = readFileSync(join(cwd, "received.txt"), "utf8").trim(); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
      if (received) return { ...identity, task: task.id, ok: received === challenge };
    } else if (["failed", "released", "cancelled"].includes(task.state)) {
      return { ...identity, ok: false, reason: task.state };
    }
    await delay();
  }
  return { ...identity, ok: false, reason: "timeout" };
}

if (import.meta.main) {
  const missing = harnesses.filter(name => !Bun.which(name));
  const args = process.argv.slice(2);
  const live = args.length === 1 && args[0] === "--live";
  const url = process.env["OVIS_MATRIX_URL"];
  if (!live || !url || missing.length) {
    console.log(JSON.stringify({ mode: "preflight", missing, testHostConfigured: !!url, pairsRun: 0 }));
    if (args.length) process.exitCode = 1;
  } else {
    refuseHeavyHere("native agent matrix");
    const target = new URL(url);
    if (target.hostname !== "127.0.0.1" || !target.port || target.username || target.password || target.pathname !== "/" || target.search || target.hash) {
      throw new Error("Use the loopback origin of a dedicated, signed-in test host.");
    }
    const pc = createNativeClient({ url, token: process.env["OVIS_MATRIX_TOKEN"] });
    if ((await pc.terminals.list()).length !== 0 || (await pc.tasks.list()).length !== 0) {
      throw new Error("The test host must begin with an empty terminal roster and task journal.");
    }
    const root = mkdtempSync(join(tmpdir(), "ovis-matrix-"));
    console.log(JSON.stringify({ mode: "live", root }));
    for (const caller of harnesses) for (const worker of harnesses) {
      const result = await runPair(pc, caller, worker, root).catch((error: unknown) => ({
        caller, worker, ok: false, reason: error instanceof Error ? error.name : "failed",
      }));
      console.log(JSON.stringify(result));
      if (!result.ok) process.exitCode = 1;
    }
  }
}
