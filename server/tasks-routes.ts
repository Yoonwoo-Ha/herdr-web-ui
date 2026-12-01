/**
 * GET /api/pane/omo-tasks: an OmO pane's background tasks and workflows, or a Claude Code,
 * OpenCode, pi (`pi-subagents`) or agy pane's background tasks and subagents, read through the trackers the server core owns. The dispatcher in index.ts runs the
 * access gate first.
 */
import { type ClaudeSubagentStatus, within } from "./claude-subagents.ts";
import { scanClaudeTasks } from "./claude-task-scan.ts";
import { paneGet } from "./herdr/client.ts";
import { badRequest, jsonResponse, setRequestRoute } from "./http.ts";
import { processAlive, type OmoStatus } from "./omo-status.ts";
import { omoRuns, omoTasks } from "./omo-tasks.ts";
import type { OpencodeSubagentStatus } from "./opencode-subagents.ts";
import type { AgentTaskStatus } from "./agent-tasks.ts";

export type TaskTrackers = {
  omo: Pick<OmoStatus, "sessionOf"> & Partial<Pick<OmoStatus, "jobsOf">>;
  claudeAgents: Pick<ClaudeSubagentStatus, "sessionOf" | "ensure">;
  opencodeAgents: Pick<OpencodeSubagentStatus, "sessionOf" | "ensure" | "tasksOf" | "beginRead">;
  taskAgents?: Pick<AgentTaskStatus, "track"> & Partial<Pick<AgentTaskStatus, "tasksOf" | "piTasksOf">>;
  gjc?: Pick<OmoStatus, "runs" | "detachedOf">;
};

export async function handleTasksRequest(request: Request, url: URL, pathname: string, { omo, claudeAgents, opencodeAgents, taskAgents, gjc }: TaskTrackers): Promise<Response | null> {
  if (pathname === "/api/pane/omo-tasks") {
    setRequestRoute(pathname);
    if (request.method !== "GET") return badRequest("method_not_allowed", "use GET");
    const paneId = url.searchParams.get("pane_id");
    if (!paneId) return badRequest("missing_pane_id", "pane_id query parameter is required");
    const server_time = new Date().toISOString();
    // a GJC pane's background jobs and detached subagents, the ones its background count is read from, unless the pane
    // runs OmO, Claude Code or OpenCode now and GJC has yet to let it go
    if (gjc?.runs(paneId) && omo.sessionOf(paneId) === null && claudeAgents.sessionOf(paneId)?.live !== true && opencodeAgents.sessionOf(paneId)?.live !== true) return jsonResponse({ tasks: gjc.detachedOf(paneId), runs: [], server_time });
    // Its transcript is found here if the background lookup has not got to it yet
    // (for a second at most: a slow herdr answers with what is known, and the next ask has the rest)
    const readTasks = () => taskAgents?.tasksOf?.(paneId) ?? taskAgents?.piTasksOf?.(paneId) ?? null;
    let listed = readTasks();
    if (omo.sessionOf(paneId) === null && claudeAgents.sessionOf(paneId) === null && opencodeAgents.sessionOf(paneId) === null && listed === null) {
      await within(1000, (async () => {
        const begun = opencodeAgents.beginRead();
        const pane = await paneGet(paneId);
        opencodeAgents.ensure(pane, begun);
        await claudeAgents.ensure(pane);
        if (pane.agent === "pi" || pane.agent === "agy") await taskAgents?.track(pane);
      })());
      listed = readTasks();
    }
    for (let tries = 0; tries < 3; tries++) {
      const session = omo.sessionOf(paneId);
      if (session !== null) {
        const tasks = [...omoTasks(session.cwd, session.sessionId, processAlive), ...(omo.jobsOf?.(paneId) ?? [])];
        const running = tasks.filter((task) => task.status === "running");
        return jsonResponse({ tasks: [...running, ...tasks.filter((task) => task.status !== "running")], runs: omoRuns(session.cwd, session.sessionId), server_time });
      }
      // a pane that runs Claude Code or OpenCode now answers for that, whatever pi or agy ran in it before
      if (listed !== null && claudeAgents.sessionOf(paneId)?.live !== true && opencodeAgents.sessionOf(paneId)?.live !== true) return jsonResponse({ tasks: listed, runs: [], server_time });
      // an OpenCode pane's subagents are its child sessions; of a pane that ran both, the one it runs now
      const opencode = opencodeAgents.sessionOf(paneId);
      if (opencode === null || (!opencode.live && claudeAgents.sessionOf(paneId)?.live === true)) {
        const claude = claudeAgents.sessionOf(paneId);
        if (claude === null) return jsonResponse({ tasks: [], runs: [], server_time });
        const tasks = await scanClaudeTasks(claude, request.signal);
        const current = claudeAgents.sessionOf(paneId);
        const codeNow = opencodeAgents.sessionOf(paneId);
        const same = current !== null && current.path === claude.path && current.live === claude.live
          && current.startedAt === claude.startedAt && current.read === claude.read;
        if (same && omo.sessionOf(paneId) === null && (codeNow === null || (!codeNow.live && current.live))) {
          return jsonResponse({ tasks, runs: [], server_time });
        }
        continue;
      }
      const read = await opencodeAgents.tasksOf(paneId);
      const bound = read?.read ?? opencode;
      const current = opencodeAgents.sessionOf(paneId);
      const same = current !== null && current.path === bound.path && current.session === bound.session && current.live === bound.live;
      if (same && omo.sessionOf(paneId) === null && (current.live || claudeAgents.sessionOf(paneId)?.live !== true)) {
        return jsonResponse({ tasks: read?.tasks ?? [], runs: [], server_time, ...(read !== null && read.unlisted > 0 ? { more_running: read.unlisted } : {}) });
      }
    }
    return jsonResponse({ tasks: [], runs: [], server_time });
  }
  return null;
}
