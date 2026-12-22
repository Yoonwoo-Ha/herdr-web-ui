import { OVIS_CLAUDE_SOURCE } from "../../../../packages/protocol/live-session.ts";
import type { AgentSessionInfo, PaneInfo } from "../../../../packages/protocol/runtime-api.ts";
import { paneGet, paneProcessInfo, snapshotProcessInfo, type ProcessInfo } from "../../herdr/client.ts";
import { claudeGeneration, observeClaude, unlessOvertaken } from "./claude-generation.ts";
import { claudeForegroundSession } from "./claude-sessions.ts";
import { claudeProcesses } from "./transcript-claude.ts";
import { foregroundStamp, processAlive, processStartIdentity } from "../../platform/process-start.ts";
import { freshWindowsProcessTableEntry, tryWindowsProcessTable, windowsProcessStarted, windowsTableWatermark } from "../../platform/windows-processes.ts";

export { claudeGeneration, claudeObservationEpoch, forgetAbsentClaudePanes, unlessOvertaken } from "./claude-generation.ts";

/** Hooks and runtime reads share one generation. A late read cannot undo a newer observed switch. */
export async function foregroundChoice(paneId: string, known?: ProcessInfo | null, capture?: (unchanged: () => boolean) => void) {
  const observe = observeClaude(paneId);
  const front = await claudeProcesses(paneId, known);
  const only = front.length === 1 ? front[0] : undefined;
  const value = only ? await claudeForegroundSession(front, undefined, capture) : null;
  return observe(only?.pid, value);
}

export function selectedPane(paneId: string): Promise<PaneInfo> {
  return unlessOvertaken(async () => selectedClaudePane(await paneGet(paneId)));
}

/** `selectedClaudePane` of a pane as a snapshot told it; read again (unlessOvertaken), the process in front is the one of now. */
export function currentClaudePane(pane: PaneInfo): Promise<PaneInfo> {
  return unlessOvertaken(async (again) => selectedClaudePane(pane, again ? await paneProcessInfo(pane.pane_id).then((info) => info ?? null, () => null) : undefined));
}

export function claudeSelectionCurrent(pane: Pick<PaneInfo, "pane_id" | "agent_session">): boolean {
  const session = pane.agent_session;
  if (session?.source !== OVIS_CLAUDE_SOURCE) return true;
  return session.selection !== undefined && claudeGeneration(pane.pane_id, session.value) === session.selection;
}

export function localClaude(agent: string | null | undefined): boolean {
  return agent === "claude" && !process.env["OVIS_HC_MACHINE"];
}

export async function selectedClaudePane(pane: PaneInfo, known?: ProcessInfo | null): Promise<PaneInfo> {
  if (!localClaude(pane.agent)) return pane;
  const current = await foregroundChoice(pane.pane_id, known === undefined ? snapshotProcessInfo(pane) : known);
  if (!current) return pane;
  const { value, selection } = current;
  const session: AgentSessionInfo = { agent: "claude", kind: "id", source: OVIS_CLAUDE_SOURCE, value, selection };
  return { ...pane, agent_session: session };
}

/** The generation belongs to the caller, never to the later read that authorizes a write. */
export function claudeWriteTarget(paneId: string, selection: string | undefined) {
  const selected = () => selection !== undefined && claudeGeneration(paneId) === selection;
  let unchanged: (() => boolean) | undefined;
  const current = () => selected() && unchanged?.() !== false;
  const confirm = async (dialog?: () => Promise<boolean>): Promise<boolean> => {
    if (!selected()) return false;
    const live = await foregroundChoice(paneId, undefined, check => { unchanged = check; }).catch(() => null);
    if (!live || live.selection !== selection) return false;
    // the terminal can change hands during the last screen read without changing either PID file
    if (process.platform === "linux" && unchanged) {
      const record = unchanged;
      const stamp = foregroundStamp(live.pid);
      if (stamp === null) return false;
      unchanged = () => record() && foregroundStamp(live.pid) === stamp;
    }
    if (!dialog) return current();
    if (!await dialog() || !current()) return false;
    const after = await foregroundChoice(paneId).catch(() => null);
    return after?.pid === live.pid && after.selection === selection && current() && await dialog() && current();
  };
  return { current, confirm, selection: () => selection };
}

/** The process table read now, never the one the polls of a few seconds share: a Claude that has gone is still in that one. */
const freshProcessTable = async () => await freshWindowsProcessTableEntry(() => tryWindowsProcessTable(), windowsTableWatermark()).rows ?? [];

/**
 * The pane's one Claude process while it has named no session: `id` is `pid@start`, as a pid alone can name a later
 * process. Read from the system on every call. `alive` looks at that process again without waiting, for the moment before
 * a key goes. Null where there is not exactly one, its start is not known, or it has a session.
 */
async function pendingClaude(paneId: string): Promise<{ readonly id: string; readonly alive: () => boolean } | null> {
  let rows: ReturnType<typeof freshProcessTable> | undefined;
  const table = () => rows ??= freshProcessTable();
  const front = await claudeProcesses(paneId, undefined, false, table).catch(() => []);
  const pid = front.length === 1 ? front[0]!.pid : undefined;
  if (pid === undefined) return null;
  const row = process.platform === "win32" ? (await table()).find(entry => entry.pid === pid) : undefined;
  const started = process.platform === "win32" ? row?.started : processStartIdentity(pid);
  if (started === undefined || started === null) return null;
  // taken before the wait below, so a Claude suspended or ended during it does not pass
  const stamp = process.platform === "linux" ? foregroundStamp(pid) : undefined;
  if (stamp === null) return null;
  // strict: a record that cannot be opened is no proof that Claude has named no session
  const session = await claudeForegroundSession(front, undefined, undefined, true).catch(() => "unknown");
  if (session !== null) return null;
  const alive = () => {
    if (stamp !== undefined) return foregroundStamp(pid) === stamp;
    if (process.platform !== "win32") return processStartIdentity(pid) === started;
    // processAlive too: Windows still tells the start of a process that ended while anything holds a handle to it. A table
    // PowerShell read means Windows gave this server no handle to ask the start through, so there only that it runs.
    return processAlive(pid) && (row?.startedFromCim === true || windowsProcessStarted(pid) === started);
  };
  return { id: `${pid}@${started}`, alive };
}

/**
 * A key target for a dialog Claude draws before it has a session: the folder-trust check on a new folder. Claude
 * writes its PID record (the only way a session is named, claudeForegroundSession) after that dialog, so until then no
 * session can be pinned and claudeWriteTarget refuses every answer. The pane's one Claude process stands in
 * (pendingClaude): a target belongs to the one its first confirm found, and refuses for good once a look finds another,
 * none, or a session (the session's own target takes over then). `selection` puts that process in the card's id, so a
 * tap on one Claude's card never answers the next one's.
 */
export function claudePendingTarget(paneId: string) {
  let own: string | undefined, lost = false, alive = () => false;
  // asked last before each key: the Claude can end during any wait, the read of its session record too
  const current = (): boolean => !lost && alive();
  const same = async (): Promise<boolean> => {
    const seen = await pendingClaude(paneId);
    if (seen === null || seen.id !== (own ??= seen.id)) lost = true;
    else alive = seen.alive;
    return current();
  };
  const confirm = async (dialog?: () => Promise<boolean>): Promise<boolean> => {
    if (!await same()) return false;
    if (!dialog) return true;
    // the process is read again last: another Claude can take the pane while the dialog is read
    return await dialog() && await same() && await dialog() && await same();
  };
  return { current, confirm, selection: () => own === undefined ? undefined : `pending:${own}` };
}

export function claudePaneTarget(pane: Pick<PaneInfo, "pane_id" | "agent" | "agent_session">, preSession = false) {
  if (!localClaude(pane.agent)) return undefined;
  const session = pane.agent_session;
  if (preSession && session?.source !== OVIS_CLAUDE_SOURCE) return claudePendingTarget(pane.pane_id);
  return claudeWriteTarget(pane.pane_id, session?.source === OVIS_CLAUDE_SOURCE ? session.selection : undefined);
}
