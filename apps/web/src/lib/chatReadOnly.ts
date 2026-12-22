import { useEffect, useSyncExternalStore } from "react";
import { machinePath } from "../../../../packages/protocol/machines.ts";
import type { TargetRefusal } from "../../../../packages/protocol/live-session.ts";
import type { SessionSnapshot } from "../../../../packages/protocol/protocol.ts";
import { ApiError } from "@ovis/sdk/host";
import { getJson } from "./api.ts";

/** what `GET /api/session/passive?targets=1` answers, as an SDK's list reads it */
interface Targets { snapshot: Pick<SessionSnapshot, "panes">; refusals?: Record<string, TargetRefusal> }

/** An answer stands this long: a PC may be updated to one that says otherwise while this page is open. */
const STANDS_MS = 10 * 60_000;
const AGAIN_MS = 5_000;
/** By agent, the reason to refuse a target that says its PC only reads it. It is the platform's: one answer holds for all their panes there. */
const READ_ONLY_REASON: ReadonlyMap<string | null | undefined, string> = new Map([["agy", "platform_unsupported"]]);

/**
 * The PCs whose Antigravity conversations Chat reads and cannot send to. The PC says so itself: it refuses such a pane
 * as a send target for its platform (apps/host/core/session-targets.ts), which holds for every one of them there. Until
 * it has answered nothing is known of it here, and it refuses what is sent.
 *
 * Not asked for Codex: Windows names the same reason for it, and Chat still sends to it without a target.
 */
export class ChatReadOnly {
  private readonly answers = new Map<string, { readOnly: boolean; at: number }>();
  private readonly asking = new Map<string, Promise<boolean>>();
  private readonly listeners = new Set<() => void>();
  constructor(private readonly read: (path: string) => Promise<Targets>, private readonly now: () => number = Date.now) {}
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  has = (machineId: string): boolean => this.answers.get(machineId)?.readOnly === true;

  /** Whether the PC's answer is known now. False: ask again. */
  ask(machineId: string, paneId: string): Promise<boolean> {
    const known = this.answers.get(machineId);
    if (known !== undefined && this.now() - known.at < STANDS_MS) return Promise.resolve(true);
    let answer = this.asking.get(machineId);
    if (answer === undefined) {
      answer = this.learn(machineId, paneId).finally(() => { this.asking.delete(machineId); });
      this.asking.set(machineId, answer);
    }
    return answer;
  }

  private async learn(machineId: string, paneId: string): Promise<boolean> {
    let readOnly = false;
    try {
      const { snapshot, refusals } = await this.read(machinePath(machineId, "session/passive?targets=1"));
      // a roster read before this agent was seen in the pane says nothing of it
      const reason = READ_ONLY_REASON.get(snapshot.panes.find((pane) => pane.pane_id === paneId)?.agent);
      if (reason === undefined) return false;
      readOnly = refusals?.[paneId]?.code === reason;
    } catch (error) {
      // a PC whose Ovis has no such answer refuses nothing this way
      if (!(error instanceof ApiError) || error.status !== 404) return false;
    }
    const before = this.has(machineId);
    this.answers.set(machineId, { readOnly, at: this.now() });
    if (before !== readOnly) for (const listener of this.listeners) listener();
    return true;
  }
}

export const chatReadOnly = new ChatReadOnly((path) => getJson<Targets>(path));

/** Whether Chat shows this pane's conversation and cannot send to it, asked of its PC while the page is connected. */
export function useChatReadOnly(machineId: string, paneId: string | null, agent: string | null, connected: boolean): boolean {
  const asked = paneId !== null && READ_ONLY_REASON.has(agent);
  useEffect(() => {
    if (!asked || !connected) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    const ask = () => void chatReadOnly.ask(machineId, paneId).then((known) => { if (!known && !gone) timer = setTimeout(ask, AGAIN_MS); });
    ask();
    return () => { gone = true; clearTimeout(timer); };
  }, [asked, connected, machineId, paneId]);
  return useSyncExternalStore(chatReadOnly.subscribe, () => asked && chatReadOnly.has(machineId));
}
