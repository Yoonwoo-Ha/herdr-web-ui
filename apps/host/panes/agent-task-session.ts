import type { HerdrPane } from "../../../packages/protocol/protocol.ts";
import type { TaskAgent } from "../../../packages/protocol/task-agents.ts";
import { resolveAgyStore } from "../agents/agy/agy-store.ts";
import { resolveGrokSession } from "../agents/grok/grok-store.ts";
import { resolveKimiTasks } from "../agents/kimi/kimi.ts";
import { resolveMuseBinding } from "../agents/muse/muse-store.ts";
import { resolvePiRuns } from "../agents/pi/pi-subagents.ts";
import { processStartLowerBound, processStartUpperBoundAsync } from "../platform/process-start.ts";

export async function resolveAgentTasks(pane: HerdrPane & { agent: TaskAgent }) {
  switch (pane.agent) {
    case "pi": return resolvePiRuns(pane);
    case "grok": {
      // A restart on the same session keeps the turn; the new lower bound drops older jobs.
      const session = await resolveGrokSession(pane);
      return !session || session.grokDatabase ? null : { path: session.path, started: processStartLowerBound(session.pid), owner: null };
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
