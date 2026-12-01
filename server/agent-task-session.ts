import type { HerdrPane } from "../shared/protocol.ts";
import type { TaskAgent } from "../shared/task-agents.ts";
import { resolveAgyStore } from "./agy-store.ts";
import { resolveGrokSession } from "./grok-store.ts";
import { resolveKimiTasks } from "./kimi.ts";
import { resolveMuseBinding } from "./muse-store.ts";
import { resolvePiRuns } from "./pi-subagents.ts";
import { processStartLowerBound, processStartUpperBoundAsync } from "./process-start.ts";

export async function resolveAgentTasks(pane: HerdrPane & { agent: TaskAgent }) {
  switch (pane.agent) {
    case "pi": return resolvePiRuns(pane);
    case "grok": {
      // A restart on the same session keeps the turn; the new lower bound drops older jobs.
      const session = await resolveGrokSession(pane);
      return session && { path: session.path, started: processStartLowerBound(session.pid), owner: null };
    }
    case "agy": {
      const store = await resolveAgyStore(pane);
      return store && { path: store.path, started: await processStartUpperBoundAsync(store.pid), owner: `${store.pid}:${store.started}` };
    }
    case "kimi": return resolveKimiTasks(pane);
    case "muse": {
      const session = await resolveMuseBinding(pane);
      return session && { path: session.path, started: session.owner.startedAt, owner: String(session.owner.pid) };
    }
  }
}
