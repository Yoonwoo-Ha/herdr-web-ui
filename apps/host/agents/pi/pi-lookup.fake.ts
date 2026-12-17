import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename } from "node:path";
import { agentSessionKey } from "../../../../packages/protocol/live-session.ts";
import { labelledAgent } from "../../../../packages/protocol/supported-agents.ts";
import { isPiProcess, type PiTranscriptOptions, type piTranscriptPath } from "./pi.ts";

type Found = NonNullable<Awaited<ReturnType<typeof piTranscriptPath>>>;
type Agent = NonNullable<PiTranscriptOptions["agent"]>;

/**
 * A stand-in for piTranscriptPath that refuses what the real lookup refuses. herdr's agent record (the caller's
 * `options.agent` when given, else `agent`) must name Pi; a report on it must be herdr's own Pi path report, told to
 * `onAgent` as the real lookup tells it, and for a confirmed lookup name the found file as Pi wrote it; a lookup that needs
 * the branch (requireBranch, confirmExtensionSession) needs the extension's selection, which an unwritten session never has.
 * Pi must be the pane's one Pi in front at first (`options.processInfo`'s foreground, else `options.processes`, when
 * given) and still be (`processesAfter`), and a branch the extension could not have named fails it. A written session's
 * file must exist and hold something. A confirmed lookup ends on one round, as the real one does: `onRound`, then herdr's
 * record again (`agentAfter`, else `agent`, told to `onAgent` as it arrives, also when the round then fails) and the Pi in
 * front, read at once, then the file again. Another terminal, a lost or other report, another Pi in front, or a file
 * replaced, deleted or emptied fails it; a report that appears passes only as herdr's own Pi report of the found file. The
 * file it returns is the one it authorized, symlinks resolved, with its identity, and `named` as Pi wrote it.
 *
 * Not modeled (the real lookup in apps/host/core/pi-branch.test.ts covers these): the extension's own reads within the
 * lookup, and the session store and agent directory each Pi process names.
 */
export async function heldToPiLookup(options: PiTranscriptOptions | undefined, agent: () => Promise<Agent | null>, found: Found | null): Promise<Found | null> {
  const record = options?.agent !== undefined ? options.agent : await agent();
  if (record) options?.onAgent?.(record);
  if (!record || labelledAgent(record.agent) !== "pi" || found === null) return null;
  const session = record.agent_session;
  if (session && (session.agent !== "pi" || session.source !== "herdr:pi" || session.kind !== "path" || typeof session.value !== "string")) return null;
  if ((options?.requireBranch || options?.confirmExtensionSession) && !("path" in found && found.selection)) return null;
  const selection = "path" in found ? found.selection : undefined;
  if (selection && (!selection.leaf.trim() || selection.leaf.length > 256 || !/^\S{1,128}$/.test(selection.generation))) return null;
  const first = options?.processInfo !== undefined ? options.processInfo?.foreground_processes ?? [] : options?.processes;
  // a process listed without its argv is told by argvOf, as production does, at the first read and again
  const pi = (entry: { pid?: number; argv?: readonly string[] | null }): boolean =>
    isPiProcess(entry.argv?.length ? entry.argv : entry.pid === undefined ? [] : options?.argvOf?.(entry.pid) ?? []);
  const firstPis = first?.filter(pi);
  if (firstPis !== undefined && firstPis.length !== 1) return null;
  const onePi = async (): Promise<boolean> => {
    if (!options?.processesAfter) return true;
    const pis = (await options.processesAfter())?.filter(pi) ?? [];
    return pis.length === 1 && (firstPis?.length !== 1 || pis[0]!.pid === firstPis[0]!.pid);
  };
  if (!await onePi()) return null;
  const path = "unwritten" in found ? found.unwritten.path : found.path;
  if (options?.confirmExtensionSession && session && session.value !== path) return null;
  if (!("path" in found)) return found;
  const authorized = fileOf(path);
  if (authorized === null) return null;
  if (options?.confirmExtensionSession) {
    options.onRound?.();
    const [again, front] = await Promise.all([(options.agentAfter ?? agent)().catch(() => null).then((told) => {
      if (told) options.onAgent?.(told);
      return told;
    }), onePi()]);
    const before = agentSessionKey(session ?? null), after = agentSessionKey(again?.agent_session ?? null);
    const appeared = before === null && again?.agent_session?.agent === "pi" && again.agent_session.source === "herdr:pi"
      && again.agent_session.kind === "path" && again.agent_session.value === path;
    if (!again || !front || labelledAgent(again.agent) !== "pi" || again.terminal_id !== record.terminal_id || (after !== before && !appeared)) return null;
    if (fileOf(path)?.identity !== authorized.identity) return null;
    return { ...found, path: authorized.path, identity: authorized.identity, named: path };
  }
  return { ...found, path: authorized.path, identity: authorized.identity };
}

/** The file a path names, symlinks resolved, with its identity; null for none, or one with nothing in it. */
function fileOf(path: string): { path: string; identity: string } | null {
  try {
    const real = realpathSync(path);
    const stat = statSync(real, { bigint: true });
    return stat.isFile() && stat.size > 0n ? { path: real, identity: `${stat.dev}:${stat.ino}` } : null;
  } catch { return null; }
}

/** herdr's agent record for a Pi pane whose terminal shares its ID, with no session report unless `extra` gives one. */
export const piRecord = (paneId: string, extra: Partial<Agent> = {}): Agent => ({
  agent: "pi", agent_status: "idle", focused: false, revision: 0, pane_id: paneId, tab_id: "t", workspace_id: "w", terminal_id: paneId,
  agent_session: null, ...extra,
}) as Agent;

/**
 * The file and branch the Ovis extension would prove for a session Pi writes in a line: the last entry is the selected
 * leaf, and there is no selection before the first message (apps/host/integrations/pi-ask.ts branchState).
 */
export function linearPiFound(path: string): Found {
  if (!existsSync(path)) return { unwritten: { id: basename(path, ".jsonl"), path } };
  const entries = readFileSync(path, "utf8").split("\n").flatMap((line) => {
    try { const entry = JSON.parse(line) as { id?: unknown; type?: unknown }; return typeof entry.id === "string" ? [entry] : []; } catch { return []; }
  });
  const written = statSync(path, { bigint: true });
  const leaf = entries.at(-1)?.id as string | undefined;
  return { path, agentDir: null, identity: `${written.dev}:${written.ino}`,
    ...(leaf && entries.some((entry) => entry.type === "message") ? { selection: { generation: "linear", leaf } } : {}) };
}
