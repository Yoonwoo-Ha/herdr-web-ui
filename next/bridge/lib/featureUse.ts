/**
 * The features whose use is a request to this page's own server, for the anonymous counts (usageCounters.ts): one word per
 * request, told once the server did what was asked. A refused request is no use, and neither is one for another PC, whose
 * paths begin with /api/machines/. A feature that asks the server nothing counts itself where it is pressed.
 *
 * It imports none of the counters, which reach the server through the fetch that calls this.
 */
import type { TelemetryCounter } from "../../../packages/protocol/telemetry.ts";

/** POST to each path; `:id` stands for one segment. */
export const FEATURE_REQUESTS: Readonly<Record<string, TelemetryCounter>> = {
  "/api/agent-catalog/install": "agent_install",
  "/api/agent-skills": "agent_skills",
  "/api/asks/answer": "agent_ask_answer",
  "/api/browser-panels/:id/control/input": "browser_takeover",
  "/api/machines/runtime/move-all": "runtime_move",
  "/api/pane/model": "model_change",
  "/api/plugin/action": "plugin_action",
  "/api/runtime/move": "runtime_move",
  "/api/sessions/resume": "session_resume",
  "/api/workspace/clone": "github_start",
  "/api/workspace/pr/merge": "pr_merge",
  "/api/worktree/create": "worktree_create",
  "/api/worktree/open": "worktree_open",
  "/api/worktree/remove": "worktree_remove",
};

let tell: ((name: TelemetryCounter) => void) | null = null;
export function onFeatureUse(told: (name: TelemetryCounter) => void): void { tell = told; }

export function countRequest(method: string | undefined, pathname: string, ok: boolean): void {
  if (tell === null || !ok || method?.toUpperCase() !== "POST") return;
  const path = pathname.replace(/^\/api\/browser-panels\/[^/]+\//, "/api/browser-panels/:id/");
  if (Object.hasOwn(FEATURE_REQUESTS, path)) tell(FEATURE_REQUESTS[path]!);
}
