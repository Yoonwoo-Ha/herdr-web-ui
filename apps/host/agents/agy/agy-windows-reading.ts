import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { windowsArgv } from "../../platform/windows-processes.ts";
import { windowsFileUsers } from "../../platform/windows-restart-manager.ts";
import { recentProcessTable } from "../common/agent-processes.ts";
import { LOCK } from "./agy-presence.ts";
import { agyPaneProcess, agyStoreFromLocks, resolveAgyStore, type AgyStore } from "./agy-store.ts";

/**
 * The conversation an Antigravity pane on Windows shows, proven well enough to read it and never to send into it.
 *
 * On Linux and macOS a pane's conversation is the one whose presence lock its agy holds (AgyStore). Windows tells no
 * lock's owner, so three facts stand in for it here:
 * - a name: the session ID the runtime reports for this pane, or the ID in the start arguments of the one agy below the
 *   pane's shell. Two that differ name nothing, and no folder listing or newest file ever does;
 * - that process has this conversation's presence file open and no other one (Restart Manager);
 * - nobody else has it open, and the process is the one the table listed, by its start time.
 * The name alone is not enough: Herdr's hook reports with a message and the arguments never change, so both still name
 * the conversation agy left by /new or a resume. The open file is what ends it then, and Chat shows nothing until the
 * new conversation has a name of its own.
 *
 * None of this may choose where input goes. An open file is not the lock, there is no visit (agyVisit) to tell a return
 * to the same conversation from having stayed in it, and the look is over before a paste would land. So `readOnly` keeps
 * it out of everything that takes an AgyStore, and agySelection, agyShown and the drivers still find nothing on Windows.
 */
export type AgyReading = Omit<AgyStore, "readOnly"> & { readOnly: true };

const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** one Restart Manager question's files, and the most lock files a reading asks about */
const BATCH = 1024;
const MOST_LOCKS = 4096;

type ReadPane = Pick<HerdrPane, "agent" | "pane_id" | "agent_session">;
interface PaneAgy { pid: number; born: number; argv: string[] }

async function paneAgy(paneId: string): Promise<PaneAgy | null> {
  const rows = await recentProcessTable();
  const owner = await agyPaneProcess(paneId, "win32", async () => rows);
  const row = owner === null ? undefined : rows.find((entry) => entry.pid === owner.pid);
  return row?.started === undefined ? null : { pid: row.pid, born: row.started, argv: windowsArgv(row.commandLine ?? "") };
}

function startArguments(argv: readonly string[]): string[] {
  const named: string[] = [];
  for (let at = 1; at < argv.length && argv[at] !== "--"; at++) {
    const arg = argv[at]!;
    if (arg === "--conversation") named.push(argv[++at] ?? "");
    else if (arg.startsWith("--conversation=")) named.push(arg.slice("--conversation=".length));
  }
  return named;
}

/** The one ID every source of a name agrees on: a report in agy's name or an argument that is no ID leaves none. */
function namedSession(pane: ReadPane, argv: readonly string[]): string | null {
  const reported = pane.agent_session?.agent === "agy" ? [pane.agent_session.kind === "id" ? pane.agent_session.value : ""] : [];
  const names = new Set([...reported, ...startArguments(argv)].map((name) => name.toLowerCase()));
  const [name] = names;
  return names.size === 1 && name !== undefined && SESSION.test(name) ? name : null;
}

const startedMs = (filetime: bigint) => Number(filetime / 10_000n - 11_644_473_600_000n);

/** agy has none of these files open. A question that fails is no answer. */
function opensNone(agy: PaneAgy, locks: readonly string[]): boolean {
  for (let at = 0; at < locks.length; at += BATCH) {
    if (windowsFileUsers(locks.slice(at, at + BATCH))?.every((user) => user.pid !== agy.pid) !== true) return false;
  }
  return true;
}

function opensAlone(agy: PaneAgy, lock: string): boolean {
  const users = windowsFileUsers([lock])?.filter((user) => user.pid !== process.pid);
  return users?.length === 1 && users[0]!.pid === agy.pid && startedMs(users[0]!.started) === agy.born;
}

async function windowsAgyReading(pane: ReadPane): Promise<AgyReading | null> {
  if (pane.agent !== "agy") return null;
  try {
    const agy = await paneAgy(pane.pane_id);
    const session = agy === null ? null : namedSession(pane, agy.argv);
    if (agy === null || session === null) return null;
    const folder = realpathSync(join(process.env["ANTIGRAVITY_APP_DATA_DIR"] || join(homedir(), ".gemini", "antigravity-cli"), "presence"));
    const locks = readdirSync(folder, { withFileTypes: true }).filter((entry) => entry.isFile() && LOCK.test(entry.name)).map((entry) => entry.name);
    const own = locks.find((name) => name.toLowerCase() === `${session}.lock`);
    if (own === undefined || locks.length > MOST_LOCKS) return null;
    const lock = join(folder, own);
    if (!opensNone(agy, locks.filter((name) => name !== own).map((name) => join(folder, name)))) return null;
    const now = await paneAgy(pane.pane_id);
    if (now?.pid !== agy.pid || now.born !== agy.born) return null;
    // the positive look is the last evidence: agy may have left the conversation while the others were asked about
    const store = lstatSync(lock).isFile() ? agyStoreFromLocks([lock]) : null;
    // an unwritten conversation is told only by a lock's owner
    if (!store || store.ledgerIdentity == null || !opensAlone(agy, lock)) return null;
    return { ...store, pid: agy.pid, started: `win32:${agy.born}`, readOnly: true };
  } catch { return null; }
}

/** The conversation Chat may show for this pane: the store its agy holds, or on Windows one that can only be read. */
export async function agyShownStore(pane: ReadPane): Promise<AgyStore | AgyReading | null> {
  return process.platform === "win32" ? windowsAgyReading(pane) : resolveAgyStore(pane);
}
