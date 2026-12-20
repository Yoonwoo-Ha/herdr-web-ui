/** Two named PCs, one visible reviewer each. A lost launch response is never replayed. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isAgentAtRest, isAgentBusy } from "../packages/protocol/agent-status.ts";
import { assertValidMachineId, type MachineClient } from "../packages/sdk/index.ts";
import { reviewClient, reviewPlan } from "./parallel-reviews.ts";

const USAGE = "Use bun scripts/remote-reviews.ts AGENT HOST_PC HOST_WORKSPACE WEB_PC WEB_WORKSPACE [--live UUID|--read UUID]";

export function remotePlan(args: readonly string[]) {
  const [agent, first, host, second, web, action, id] = args;
  if ((args.length !== 5 && args.length !== 7) || !agent || agent.startsWith("--")
    || !first || !host?.trim() || !second || !web?.trim() || first === second
    || [first, second].some(pc => assertValidMachineId(pc) === "local")
    || (args.length === 7 && (!id || (action !== "--live" && action !== "--read")))) throw new Error(USAGE);
  const { runId, tasks } = reviewPlan(action && id ? [agent, "--live", id] : [agent]);
  const targets = tasks.map(({ agent, label, prompt, key }, i) => ({
    machineId: i === 0 ? first : second, workspaceId: i === 0 ? host : web,
    agent, label, prompt: `Review ${key}. ${prompt}`,
  }));
  return { action, runId, targets };
}

type Plan = ReturnType<typeof remotePlan>;
type Destination = Plan["targets"][number];
type PC = Pick<MachineClient, "id"> & {
  workspaces: Pick<MachineClient["workspaces"], "list">;
  sessions: Pick<MachineClient["sessions"], "spawn" | "list"> & {
    get(paneId: string): Pick<ReturnType<MachineClient["sessions"]["get"]>, "read">;
  };
};

interface Receipt {
  paneId: string;
  terminalId: string;
  binding: string;
}

/** Only a reply to this exact request from the same verified recipient is a candidate for review. */
async function readReview(pc: PC, destination: Destination, receipt: Receipt, signal: AbortSignal) {
  const { paneId, terminalId, binding } = receipt;
  const selected = async () => {
    const rows = (await pc.sessions.list({ signal })).filter(row => row.paneId === paneId);
    const row = rows[0];
    return rows.length === 1 && row?.terminalId === terminalId && row.workspaceId === destination.workspaceId
      && row.agent === destination.agent && row.target?.machineId === pc.id && row.target.paneId === paneId
      && binding && row.target.binding === binding ? row.displayStatus ?? row.status : undefined;
  };
  const status = await selected();
  if (!isAgentAtRest(status)) return { state: isAgentBusy(status) ? status : status === "waiting" ? "working" : "needs_terminal" };
  const page = await pc.sessions.get(paneId).read({ prompts: 2, signal });
  const after = await selected();
  if (!isAgentAtRest(after) || page.source !== `${destination.agent}-transcript`) return { state: "needs_terminal" };
  const user = page.turns.findLastIndex(turn => turn.role === "user");
  const parts = page.turns[user]?.parts;
  if (parts?.length !== 1 || parts[0]?.kind !== "text" || parts[0].text !== destination.prompt) return { state: "needs_terminal" };
  const reply = page.turns.at(-1);
  if (reply?.role !== "assistant") return { state: "needs_terminal" };
  const text = reply.parts.at(-1);
  if (text?.kind !== "text" || text.failed || text.phase === "commentary" || !text.text.trim()) return { state: "needs_terminal" };
  // Claude can record a single answer in several blocks. Earlier unmarked text may describe work in progress.
  const answer = reply.parts.flatMap(part =>
    part.kind === "text" && part.phase === "final_answer" && !part.failed ? [part.text] : []);
  return { state: "reply", text: text.phase === "final_answer" ? answer.join("\n") : text.text };
}

export async function runRemoteReviews(plan: Plan, machine: (id: string) => PC, origin: string, root: string) {
  if (!plan.action || plan.targets.length !== 2) throw new Error(USAGE);
  const dir = join(root, plan.runId);
  const marker = join(dir, "request.json");
  const request = JSON.stringify({ origin, targets: plan.targets });
  const writing = plan.action === "--live";
  if (writing) {
    // sessions.spawn has no idempotency key. Reserve the run before contacting either PC.
    mkdirSync(root, { recursive: true, mode: 0o700 });
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(marker, request, { mode: 0o600, flag: "wx" });
  } else if (readFileSync(marker, "utf8") !== request) throw new Error("The host or assignment changed.");
  return Promise.all(plan.targets.map(async (target, index) => {
    const { machineId, ...input } = target;
    const identity = { machineId, workspaceId: target.workspaceId };
    const path = join(dir, `worker-${index}.json`);
    const signal = AbortSignal.timeout(60_000);
    try {
      const pc = machine(machineId);
      if (pc.id !== machineId || pc.id === "local") return { ...identity, state: "wrong_pc" };
      if (!writing) {
        const receipt = JSON.parse(readFileSync(path, "utf8")) as Receipt;
        return { ...identity, paneId: receipt.paneId, ...await readReview(pc, target, receipt, signal) };
      }
      const matches = (await pc.workspaces.list({ signal })).filter(row => row.workspace_id === target.workspaceId);
      if (matches.length !== 1) return { ...identity, state: "workspace_unconfirmed" };
      const opened = await pc.sessions.spawn({ ...input, signal });
      const { paneId, terminalId, target: selected } = opened;
      if (!selected || !opened.receipt?.ok || opened.reason || selected.machineId !== machineId || selected.paneId !== paneId
        || opened.machineId !== machineId || opened.workspaceId !== target.workspaceId || opened.agent !== target.agent) {
        return { ...identity, paneId, state: "needs_terminal" };
      }
      writeFileSync(path, JSON.stringify({ paneId, terminalId, binding: selected.binding }), { mode: 0o600, flag: "wx" });
      return { ...identity, paneId, state: "submitted" };
    } catch {
      return { ...identity, state: "unconfirmed" };
    }
  }));
}

async function main() {
  const plan = remotePlan(process.argv.slice(2));
  console.log(JSON.stringify(plan));
  if (!plan.action) return;
  const client = reviewClient();
  try {
    if (!client.transport.baseUrl) throw new Error(USAGE);
    const results = await runRemoteReviews(plan, id => client.machine(id), client.transport.baseUrl, join(homedir(), ".local", "state", "ovis", "remote-reviews"));
    console.log(JSON.stringify(results));
    if (results.some(row => row.state !== (plan.action === "--live" ? "submitted" : "reply"))) process.exitCode = 1;
  } finally { await client.close(); }
}

if (import.meta.main) {
  try { await main(); } catch {
    console.error(USAGE);
    console.error("Check OVIS_URL and the original run ID. Inspect the named PCs before any new launch.");
    process.exitCode = 1;
  }
}
