/** Which pane a new Codex thread belongs to: the store's rows read for it and the other Codex stores beside it. */
import { remember } from "../../platform/remember.ts";
import { Database } from "bun:sqlite";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { HerdrPane } from "../../../../packages/protocol/protocol.ts";
import { sameDirectory } from "../../platform/directory-key.ts";
import type { AgentInfo } from "../../../../packages/protocol/runtime-api.ts";
import { paneProcessInfo, type ProcessInfo } from "../../herdr/client.ts";
import { resolveAgent } from "../common/pane-context.ts";
import { record, UUID } from "./codex-transcript-parser.ts";
import { type CodexFirstExchangeCandidate, normalizePrompt, codexExchanges } from "./codex-first-exchange.ts";
import { rolloutHeader, codexRolloutPath } from "./codex-rollout-paths.ts";
import { openCodexStore, certainProcessCodexHome } from "./codex-home.ts";
import { codexProcessesOf } from "./codex-processes.ts";

export interface CodexThreadRow {
  rolloutPath: string;
  firstUserMessage: string | null;
  createdAtMs: number;
}

export const SHORT_THREAD_LIMIT = 32;
const SHORT_ROLLOUT_LIMIT = 1024 * 1024;
interface ShortScan { offset: number; retained: number; text: string; dead: boolean }

// A chat polls every 2 s and nothing binds a short match. Rollouts only grow, so an unchanged
// one is not read again and a grown one is read from where the last read stopped.
const shortScans = new Map<string, { ino: number; size: number; mtimeMs: number; scan: ShortScan }>();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

async function scanShortText(path: string, size: number, from: ShortScan): Promise<ShortScan> {
  const fd = await open(path, "r");
  const buffer = Buffer.alloc(64 * 1024);
  let { offset, retained, text } = from;
  let carry = Buffer.alloc(0), position = offset;
  const dead = (): ShortScan => ({ offset, retained, text, dead: true });
  try {
    while (position < size) {
      const { bytesRead: length } = await fd.read(buffer, 0, Math.min(buffer.length, size - position), position);
      if (length === 0) break;
      position += length;
      carry = Buffer.concat([carry, buffer.subarray(0, length)]);
      let start = 0, newline: number;
      while ((newline = carry.indexOf(10, start)) >= 0) {
        if (newline - start > SHORT_ROLLOUT_LIMIT) return dead();
        let line: string, entry: Record<string, unknown>;
        try {
          line = strictUtf8.decode(carry.subarray(start, newline));
          entry = record(JSON.parse(line));
        } catch { return dead(); }
        const payload = record(entry.payload);
        if (entry.type === "response_item" && payload.type === "message"
          || entry.type === "event_msg" && (payload.type === "user_message" || payload.type === "agent_message")) {
          retained += newline - start + 1;
          if (retained > SHORT_ROLLOUT_LIMIT) return dead();
          text += line + "\n";
        }
        offset += newline - start + 1;
        start = newline + 1;
      }
      carry = carry.subarray(start);
      if (carry.length > SHORT_ROLLOUT_LIMIT) return dead();
    }
    return { offset, retained, text, dead: false };
  } finally { await fd.close(); }
}

export async function safeShortThreads(rows: readonly CodexThreadRow[], home: string): Promise<CodexFirstExchangeCandidate[] | null> {
  if (rows.length === 0 || rows.length > SHORT_THREAD_LIMIT) return null;
  const candidates: CodexFirstExchangeCandidate[] = [];
  for (const row of rows) {
    const path = codexRolloutPath(row.rolloutPath, home);
    if (path === null) return null;
    try {
      const stat = statSync(path);
      const header = rolloutHeader(path);
      if (!stat.isFile() || stat.size <= 0 || header === null
        || Object.keys(record(header.history_base)).length > 0) return null;
      const cached = shortScans.get(path);
      const sameFile = cached !== undefined && cached.ino === stat.ino;
      let scan: ShortScan;
      if (sameFile && cached.size === stat.size && cached.mtimeMs === stat.mtimeMs) {
        scan = cached.scan;
      } else {
        const grown = sameFile && stat.size > cached.size;
        scan = grown && cached.scan.dead ? cached.scan
          : await scanShortText(path, stat.size, grown ? cached.scan : { offset: 0, retained: 0, text: "", dead: false });
        const after = statSync(path);
        if (after.size !== stat.size || after.ino !== stat.ino || after.mtimeMs !== stat.mtimeMs) return null;
        remember(shortScans, path, { ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, scan }, 128);
      }
      if (scan.dead || scan.offset !== stat.size) return null;
      const text = scan.text;
      const exchanges = codexExchanges(text);
      const stored = normalizePrompt(row.firstUserMessage ?? "");
      if (stored !== "" && (exchanges[0] === undefined || normalizePrompt(exchanges[0].user) !== stored)) return null;
      candidates.push({
        path,
        text,
        firstUserMessage: row.firstUserMessage,
        createdAtMs: row.createdAtMs,
      });
    } catch { return null; }
  }
  return candidates;
}

export async function withoutOtherCodexStores(
  panes: HerdrPane[], paneId: string, cwd: string, home: string, processes: readonly { pid: number; argv?: string[] }[],
): Promise<HerdrPane[]> {
  const remote = (list: readonly { argv?: string[] }[]) =>
    list.some(({ argv }) => argv?.some((arg) => arg === "--remote" || arg.startsWith("--remote=")));
  const rival = (pane: HerdrPane) => pane.pane_id !== paneId && resolveAgent(pane).agent === "codex"
    && (pane.cwd == null || sameDirectory(pane.cwd, cwd));
  if (processes.length === 0 || remote(processes) || !panes.some(rival)) return panes;
  const databaseIdentity = (home: string): string | null => {
    const file = statSync(realpathSync(join(home, "state_5.sqlite")), { bigint: true });
    return file.isFile() ? `${file.dev}:${file.ino}` : null;
  };
  const storesOf = async (list: readonly { pid: number; argv?: string[] }[]): Promise<(string | null)[]> =>
    Promise.all(list.map(async ({ pid, argv }) => {
      const named = await certainProcessCodexHome(pid, argv ?? []);
      return named === null ? null : databaseIdentity(named);
    }));
  const unread = (info: ProcessInfo | undefined) => (info?.foreground_processes ?? []).some(({ pid, argv }) => {
    if (argv?.length) return false;
    if (process.platform !== "linux") return true;
    try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").length === 0; } catch { return true; }
  });
  let store: string | null;
  try {
    store = databaseIdentity(home);
    if (store === null || unread(await paneProcessInfo(paneId))
      || (await storesOf(processes)).some((actual) => actual !== store)) return panes;
  } catch { return panes; }
  const kept = await Promise.all(panes.map(async (pane) => {
    if (!rival(pane)) return pane;
    try {
      const info = await paneProcessInfo(pane.pane_id);
      if (unread(info)) return pane;
      const { list } = await codexProcessesOf(pane.pane_id, info ?? null);
      if (list.length === 0 || remote(list)) return pane;
      return (await storesOf(list)).every((theirs) => theirs !== null && theirs !== store) ? null : pane;
    } catch { return pane; }
  }));
  return kept.filter((pane) => pane !== null);
}

export function reportedRollout(session: AgentInfo["agent_session"], home: string): string | null {
  if (!session?.value) return null;
  if (session.kind === "path") return codexRolloutPath(session.value, home);
  if (!UUID.test(session.value)) return null;
  let db: Database | undefined;
  try {
    const opened = openCodexStore(home);
    db = opened.db;
    const row = db.query<{ rollout_path: string }, [string]>("SELECT rollout_path FROM threads WHERE id = ?").get(session.value);
    opened.settled();
    return row ? codexRolloutPath(row.rollout_path, home) : null;
  } catch { return null; }
  finally { db?.close(); }
}
