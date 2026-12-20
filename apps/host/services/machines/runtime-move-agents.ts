import { isAgentAtRest } from "../../../../packages/protocol/agent-status.ts";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import type { AgentSessionInfo, PaneInfo, SessionSnapshot } from "../../../../packages/protocol/runtime-api.ts";
import { agyFreshSession, readAgyStore, sameAgyStore } from "../../agents/agy/agy-store.ts";
import type { OmoPaneStatus, OmoStatus } from "../../agents/common/line-status.ts";
import { omoSessionForPane } from "../../agents/omo/omo.ts";
import { paneGet, paneRead, sessionSnapshot } from "../../herdr/client.ts";
import type { AgentTaskStatus } from "../../panes/agent-tasks.ts";
import { paneRunsOmo } from "../../panes/transcript-paths.ts";
import { moveStore, resumedAgentPid, sameStore } from "./runtime-move-confirm.ts";

export interface MoveTrackers {
  taskAgents: Pick<AgentTaskStatus, "verifiedAgyCount">;
  omo: Pick<OmoStatus, "refresh" | "moveStatus">;
}

interface Activity {
  readActivity: () => Promise<OmoPaneStatus | null>;
  owner: string;
}

export interface AgentReaders {
  agyStore: (pane: PaneInfo) => Promise<(Activity & { session: string | null }) | null>;
  agyFresh: (pane: PaneInfo) => Promise<string | null>;
  runsOmo: (paneId: string) => Promise<boolean>;
  omoSessionOf: (paneId: string, cwd: string, panes: PaneInfo[]) => Promise<Activity & { path: string | null; pending: string | null; identity?: string }>;
}

export function moveAgentReaders(trackers?: () => MoveTrackers): AgentReaders {
  return {
    async agyStore(pane) {
      const store = await readAgyStore(pane);
      if (!store) return null;
      if (!sameStore(store.root, moveStore("agy"))) throw new Error("Agy uses another store");
      const tracker = trackers?.().taskAgents;
      // Finish cold or in-flight discovery before rechecking the lock. Read the latest tasks at bind time.
      await tracker?.verifiedAgyCount(pane, store);
      if (!sameAgyStore(store, await readAgyStore(pane))) throw new Error("Agy changed conversation");
      return {
        session: store.session,
        owner: JSON.stringify([store.pid, store.started, store.path]),
        readActivity: async () => {
          const count = await tracker?.verifiedAgyCount(pane, store);
          return count == null ? null : count > 0 ? "working" : "idle";
        },
      };
    },
    agyFresh: async (pane) => agyFreshSession(pane, (await paneRead({ paneId: pane.pane_id, source: "detection", format: "text" })).text),
    runsOmo: (paneId) => paneRunsOmo(paneId),
    async omoSessionOf(paneId, cwd, panes) {
      const held = await omoSessionForPane(paneId, cwd, panes, undefined, true);
      const tracker = trackers?.().omo;
      if (tracker) await tracker.refresh(panes);
      const id = held.path === null ? held.pending : headerId(held.path, held.identity);
      const pid = id && await resumedAgentPid("omo", paneId, id);
      if (!pid) throw new Error("OmO does not hold the session");
      return {
        ...held,
        owner: JSON.stringify([pid, id, held.identity]),
        readActivity: async () => await tracker?.moveStatus(paneId, held.path, held.pending, held.identity) ?? null,
      };
    },
  };
}

function headerId(path: string, identity?: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile() || (identity !== undefined && `${stat.dev}:${stat.ino}` !== identity)) return null;
    const bytes = Buffer.alloc(4096);
    const length = readSync(fd, bytes, 0, bytes.length, 0);
    const head = JSON.parse(bytes.subarray(0, length).toString("utf8").split("\n", 1)[0]!);
    return head?.type === "session" && typeof head.id === "string" && head.id ? head.id : null;
  } finally { closeSync(fd); }
}

type NativeAgent = "agy" | "omo";
interface Observation extends Activity {
  agent: NativeAgent;
  session: string | null;
}

// Only a proven unused start may be restarted fresh. An empty id stops the move.
const unread = (agent: NativeAgent): Observation => ({ agent, session: "", owner: "", readActivity: async () => "idle" });

async function inspect(pane: PaneInfo, omo: boolean, panes: () => Promise<PaneInfo[]>, readers: AgentReaders): Promise<Observation> {
  if (omo) {
    if (!pane.cwd) return unread("omo");
    const found = await readers.omoSessionOf(pane.pane_id, pane.cwd, await panes());
    if (!found.path && !found.pending) return unread("omo");
    const session = found.path ? headerId(found.path, found.identity) ?? "" : null;
    return { agent: "omo", session, readActivity: found.readActivity, owner: found.owner };
  }
  const store = await readers.agyStore(pane);
  if (store?.session) return { agent: "agy", ...store };
  const fresh = await readers.agyFresh(pane);
  return fresh ? { agent: "agy", session: null, readActivity: async () => "idle", owner: fresh } : unread("agy");
}

type ObservedPane = PaneInfo & { moveOwner?: string };

async function bind(pane: PaneInfo, observation: Observation): Promise<ObservedPane> {
  const { agent, owner } = observation;
  const activity = await observation.readActivity().catch(() => null);
  const reported = pane.agent_session;
  const mismatch = agent === "agy" && reported != null && (reported.agent !== agent || reported.kind !== "id" || reported.value !== observation.session);
  const id = mismatch ? "" : observation.session;
  const session: AgentSessionInfo | null = id === null ? null : { source: `ovis:${agent}`, agent, kind: "id", value: id };
  const resting = isAgentAtRest(pane.agent_status);
  return { ...pane, agent, agent_session: session, agent_status: resting && activity !== "idle" ? activity ?? "unknown" : pane.agent_status,
    moveOwner: JSON.stringify([pane.terminal_id, pane.cwd, agent, owner]) };
}

export async function withAgentSessions(snapshot: SessionSnapshot, readers = moveAgentReaders(), owners?: Map<string, string>): Promise<SessionSnapshot> {
  const panes = await Promise.all(snapshot.panes.map(async (pane): Promise<ObservedPane> => {
    const omo = await readers.runsOmo(pane.pane_id);
    if (!omo && pane.agent !== "agy") return pane;
    const observation = await inspect(pane, omo, async () => snapshot.panes, readers).catch(() => unread(omo ? "omo" : "agy"));
    return bind(pane, observation);
  }));
  const omos = new Set<string>();
  for (const pane of panes) {
    if (pane.agent === "omo") omos.add(pane.pane_id);
    if (pane.moveOwner) owners?.set(pane.pane_id, pane.moveOwner);
  }
  return { ...snapshot, panes, agents: snapshot.agents.map((agent) => omos.has(agent.pane_id) ? { ...agent, agent: "omo" } : agent) };
}

export async function sessionAwarePane(paneId: string, get = paneGet, readers = moveAgentReaders(),
  panes: () => Promise<PaneInfo[]> = async () => (await sessionSnapshot()).panes): Promise<ObservedPane> {
  const omo = await readers.runsOmo(paneId);
  const before = await get(paneId);
  if (!omo && before.agent !== "agy") return before;
  const observation = await inspect(before, omo, panes, readers).catch(() => unread(omo ? "omo" : "agy"));
  const now = await get(paneId);
  if (now.agent !== before.agent || now.cwd !== before.cwd || now.terminal_id !== before.terminal_id) {
    const changed = await bind(now, unread(observation.agent));
    return now.agent === before.agent ? changed : { ...now, agent_session: changed.agent_session ?? null };
  }
  return bind(now, observation);
}
