import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type { AgentSessionInfo, HerdrPane } from "../../../packages/protocol/protocol.ts";
import { writeStateDocument } from "../platform/state-document.ts";

export type FinishSource = Pick<HerdrPane, "terminal_id" | "agent" | "agent_session">;
type Owner = { terminal: string; session?: string };
type Finishes = ReadonlyMap<string, string | null>;

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Persist unread finishes only. Older files identify panes, some also name
 * agents. Newer files can disprove continuity when a terminal or conversation
 * changed while the bridge was down. A missing observation proves no change.
 */
export class CompletionFile {
  private saved = "";
  private readonly restored = new Map<string, Owner>();
  private readonly hashes = new WeakMap<AgentSessionInfo, string>();

  constructor(private readonly path: string, private readonly identity: () => string | null) {}

  load(): Map<string, string | null> {
    const finishes = new Map<string, string | null>();
    try {
      const state = record(JSON.parse(readFileSync(this.path, "utf8")));
      const current = this.identity();
      if (current === null || state["herdr"] !== current) return finishes;
      const agents = record(state["finishedAgents"]);
      const owners = record(state["finishedOwners"]);
      // Only unscoped entries use the legacy array. A rollback writer that
      // discards the owners table must also lose those finishes. Otherwise
      // the next upgrade could give them to different conversations.
      const legacy = Array.isArray(state["finished"]) ? state["finished"] : [];
      for (const id of legacy) {
        if (typeof id !== "string" || Object.hasOwn(owners, id)) continue;
        const agent = agents[id];
        finishes.set(id, typeof agent === "string" ? agent : null);
      }
      for (const [id, entry] of Object.entries(owners)) {
        const { terminal, session } = record(entry);
        if (typeof terminal !== "string" || !terminal || (session !== undefined && typeof session !== "string")) continue;
        const agent = agents[id];
        finishes.set(id, typeof agent === "string" ? agent : null);
        this.restored.set(id, { terminal, ...(typeof session === "string" ? { session } : {}) });
      }
      this.saved = this.serialize(current, finishes);
    } catch { /* Missing or unreadable state starts empty. */ }
    return finishes;
  }

  reset(): void {
    this.saved = "";
    this.restored.clear();
  }

  /** A selection nonce belongs to one running bridge. Compare only the stable
   * conversation across restarts. No raw session ID or file path goes to disk.
   * Roster observations are immutable and repeated status events share them. */
  private conversation(pane: FinishSource): string | undefined {
    const session = pane.agent_session;
    if (!session || session.agent !== pane.agent) return undefined;
    let hash = this.hashes.get(session);
    if (hash === undefined) {
      hash = createHash("sha256").update(JSON.stringify([session.agent, session.kind, session.value])).digest("hex");
      this.hashes.set(session, hash);
    }
    return hash;
  }

  changed(pane: HerdrPane): "terminal" | "session" | null {
    const before = this.restored.get(pane.pane_id);
    if (!before) return null;
    if (pane.terminal_id && pane.terminal_id !== before.terminal) return "terminal";
    if (!before.session) return null;
    const session = this.conversation(pane);
    return session && session !== before.session ? "session" : null;
  }

  private serialize(herdr: string, finishes: Finishes, ownerOf?: (id: string) => FinishSource | undefined): string {
    const finished = [...finishes.keys()].sort();
    const agents = new Map<string, string>();
    const owners = new Map<string, Owner>();
    for (const id of finished) {
      const agent = finishes.get(id);
      if (agent != null) agents.set(id, agent);
      const pane = ownerOf?.(id);
      const saved = this.restored.get(id);
      if (pane?.terminal_id && pane.agent === agent) {
        const terminal = pane.terminal_id;
        const session = this.conversation(pane) ?? (saved?.terminal === terminal ? saved.session : undefined);
        owners.set(id, { terminal, ...(session ? { session } : {}) });
      } else if (saved) owners.set(id, saved);
    }
    return JSON.stringify({
      herdr, finished: finished.filter(id => !owners.has(id)), finishedAgents: Object.fromEntries(agents),
      ...(owners.size ? { finishedOwners: Object.fromEntries(owners) } : {}),
    });
  }

  /** Flush the replacement and its directory. A failed write can retry on the next observation. */
  save(finishes: Finishes, ownerOf?: (id: string) => FinishSource | undefined): void {
    for (const id of this.restored.keys()) if (!finishes.has(id)) this.restored.delete(id);
    const current = this.identity();
    if (current === null) return;
    const state = this.serialize(current, finishes, ownerOf);
    if (state === this.saved) return;
    try {
      writeStateDocument(this.path, state, false);
      this.saved = state;
    } catch (error) {
      console.error(`completion state: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
