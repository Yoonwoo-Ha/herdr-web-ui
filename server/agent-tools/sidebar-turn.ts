import { terminalWire } from "../../shared/agent-descriptions.ts";
import { childTier, terminalTier } from "./harnesses.ts";
import type { ToolChild } from "./ledger.ts";

/** How long to allow for a turn report after typing. The sidebar never predicts work past this grace. */
export const HOOK_GRACE_MS = 15_000;

export interface SidebarSend {
  readonly pane: string;
  readonly id: string;
  readonly agent: string;
  readonly at: number;
  readonly base?: number;
}
export interface SidebarObserver {
  sending(send: SidebarSend): () => void;
  ended(pane: string, id: string): void;
}

/** Reserve the pane lifetime before asynchronous delivery; only a confirmed, still-open send publishes work. */
export function sendingToSidebar(observer: SidebarObserver | undefined, row: ToolChild): (() => void) | undefined {
  const turn = row.turns.at(-1);
  if (!observer || !turn?.term || row.machine || row.remote || row.held) return;
  if (!terminalWire(row.harness)?.turn_end.some(source => source === "sdk" || source === "hook")) return;
  const tier = row.principal === "device" ? terminalTier(row.harness) : childTier(row.harness, "terminal", row.version ?? null, row.sdk === true);
  if (tier === "C") return;
  const { at, base } = turn.term;
  const confirm = observer.sending({ pane: row.terminal, agent: row.harness, id: `${row.id}.${turn.n}`, at, ...(base !== Number.MAX_SAFE_INTEGER && { base }) });
  return () => { if (!row.held && turn.seq !== null && turn.end === null && row.turns.at(-1) === turn) confirm(); };
}
