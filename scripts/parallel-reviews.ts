/** Run from an Ovis checkout. Without --live this only prints a plan and its retry keys. */
import { createOvisClient, isLoopbackHostname, isOvisError, taskNeedsAttention, toSafeErrorPayload, type TasksApi } from "../packages/sdk/index.ts";

const USAGE = "Use bun scripts/parallel-reviews.ts [codex|claude|agy] [--fap] [--live UUID]";
const surfaces = { codex: "exec", claude: "print", agy: "default" } as const;
const reviews = [
  { area: "host", path: "apps/host", focus: "request handling and recovery" },
  { area: "web", path: "apps/web/src", focus: "UI state and error handling" },
] as const;

export function reviewPlan(args: readonly string[]) {
  const words = [...args];
  const agent = words[0]?.startsWith("--") || !words.length ? "codex" : words.shift();
  const background = words[0] === "--fap";
  if (background) words.shift();
  const live = words[0] === "--live";
  const runId = live ? words[1]?.toLowerCase() : crypto.randomUUID();
  if ((agent !== "codex" && agent !== "claude" && agent !== "agy") || words.length !== (live ? 2 : 0)
    || !runId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(runId)) {
    throw new Error(USAGE);
  }
  const tasks = reviews.map(({ area, path, focus }) => {
    const common = {
      key: `${runId}-${area}`, label: `Review ${area} ${runId.slice(0, 8)}`,
      prompt: `Review the current diff under ${path} for regressions in ${focus}. Do not edit, change permissions or delegate. Report concrete findings with file and line, or say no findings. Mention anything you could not verify.`,
    };
    return background
      ? { ...common, agent, backend: "fap", permission: "read-only", surface: surfaces[agent] } as const
      : { ...common, agent, backend: "native" } as const;
  });
  return { live, runId, tasks };
}

type Plan = ReturnType<typeof reviewPlan>;

/** The two scopes are independent. Keep one result even when the other request loses its reply. */
export async function collectReviews(tasks: Pick<TasksApi, "start" | "wait">, from: string, plan: Plan,
  onStart: (key: string, id: string) => void) {
  if (!plan.live || plan.tasks.length !== reviews.length) throw new Error("Expected a live plan for two reviews.");
  return Promise.all(plan.tasks.map(async input => {
    let id: string | undefined;
    try {
      const started = await tasks.start({ ...input, from, signal: AbortSignal.timeout(30_000) });
      id = started.id;
      onStart(input.key, id);
      const task = taskNeedsAttention(started) ? started : await tasks.wait(id, { waitMs: 60_000, signal: AbortSignal.timeout(70_000) });
      return { key: input.key, id, task };
    } catch (error) {
      return { key: input.key, id, error: isOvisError(error) ? toSafeErrorPayload(error).code : "outcome_unknown" };
    }
  }));
}

export function reviewClient(background = false) {
  const url = new URL(process.env["OVIS_URL"] ?? "");
  if (!isLoopbackHostname(url.hostname) || !["http:", "https:"].includes(url.protocol) || url.username || url.password
    || url.pathname !== "/" || url.search || url.hash) throw new Error("Set OVIS_URL to this terminal's loopback Ovis origin.");
  const token = process.env["OVIS_TOKEN"];
  return createOvisClient({
    url: url.origin, ...(token ? { token } : { deviceToken: process.env["OVIS_DEVICE_TOKEN"] }),
    fapMode: background ? "operate" : "read",
  });
}

async function main() {
  const plan = reviewPlan(process.argv.slice(2));
  console.log(JSON.stringify(plan));
  if (!plan.live) return;
  const client = reviewClient(plan.tasks[0]?.backend === "fap");
  try {
    const own = await client.sessions.self({
      terminalId: process.env["HC_TERMINAL_ID"] || undefined, paneId: process.env["HERDR_PANE_ID"] || undefined,
      cwd: process.cwd(), signal: AbortSignal.timeout(10_000),
    });
    const results = await collectReviews(client.tasks, own.paneId, plan, (key, id) => console.log(JSON.stringify({ key, id })));
    console.log(JSON.stringify(results));
    if (results.some(row => row.task?.report?.outcome !== "completed")) process.exitCode = 1;
  } finally { await client.close(); }
}

if (import.meta.main) {
  try { await main(); } catch (error) {
    console.error(isOvisError(error) ? toSafeErrorPayload(error).code
      : error instanceof Error && error.message === USAGE ? USAGE
      : "Check OVIS_URL and the current Ovis pane. Inspect tasks.list before retrying.");
    process.exitCode = 1;
  }
}
