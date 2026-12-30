import type { Database } from "bun:sqlite";
import type { Json } from "../jsonl.ts";

/** What is noted of each conversation. An older Hermes notes less. */
export const columnsIn = (store: Database): Set<string> => new Set(store.query<{ name: string }, []>("SELECT name FROM pragma_table_info('sessions')").all().map(({ name }) => name));
/** When something was done in it last, in seconds. */
export const lastOf = (row: Json): number => Math.max(row["started_at"], row["last_activity_at"] ?? 0);

const marksOf = (row: Json): Json => { try { return Object(JSON.parse(row["model_config"] || "{}")) as Json; } catch { return {}; } };
/** A helper's run, or a tool's: no conversation of a person. */
export const isHelpers = (row: Json, marks = marksOf(row)): boolean => marks["_delegate_from"] != null || row["source"] === "tool";

const KNOWN = ["id", "parent_session_id", "source", "created_source", "model_config", "session_key", "cwd", "started_at", "last_activity_at", "ended_at", "end_reason"];
/** How a gateway ends a conversation where the next message begins a new one. */
const ANEW = ["session_reset", "session_switch", "idle", "daily", "suspended", "resume_pending_expired"];

/**
 * The conversations that can be gone on with, those of the folder first and the newest first among them: what Hermes opens
 * for each one of its own list. One that it had to summarize goes on in another one, and so did a branch before that was
 * noted as one: then it opens the later one, whichever of them somebody picks.
 */
export function pastIn(store: Database, folder: string): string[] {
  const kept = columnsIn(store), rows = store.query<Json, []>(`SELECT ${KNOWN.filter((name) => kept.has(name)).join()} FROM sessions`).all(), all = new Map(rows.map((row) => [row["id"] as string, row]));
  const listed: Json[] = [], after = new Map<string, Json[]>();
  for (const row of rows) {
    const marks = marksOf(row), from = row["parent_session_id"] as string | null, before = from === null ? undefined : all.get(from);
    if (isHelpers(row, marks)) continue;
    // what a gateway began anew was known by its name for the chat, before that was noted
    const isOwn = from === null || marks["_branched_from"] != null || marks["_reset_from"] != null || (Boolean(row["session_key"]) && row["session_key"] === before?.["session_key"] && ANEW.includes(before?.["end_reason"]));
    if (isOwn || (before?.["end_reason"] === "branched" && row["started_at"] >= before["ended_at"])) listed.push(row);
    if (!isOwn && row["created_source"] !== "subagent") after.set(from, [...after.get(from) ?? [], row]);
  }
  const said = store.query<Json, [string]>("SELECT 1 FROM messages WHERE session_id = ? LIMIT 1");
  /** Where a connection was lost there may be several that go on with one that was summarized: the one that was itself, else one that nobody ended. */
  const rank = (row: Json): number => row["end_reason"] === "compression" ? 0 : row["ended_at"] == null ? 1 : 2;
  const opened = new Set(listed.map((row) => {
    let at = row, last = row, isSummarized = true;
    for (const seen = new Set<Json>(); !seen.has(at);) {
      seen.add(at);
      isSummarized &&= at["end_reason"] === "compression";
      const [next] = [...after.get(at["id"]) ?? []].sort((a, b) => (isSummarized ? rank(a) - rank(b) || lastOf(b) - lastOf(a) : 0) || b["started_at"] - a["started_at"]);
      if (!next) break;
      at = next;
      if (said.get(at["id"])) last = at;
    }
    return last;
  })), here = (row: Json): number => Number(row["cwd"] === folder);
  return [...opened].sort((a, b) => here(b) - here(a) || lastOf(b) - lastOf(a)).map((row) => row["id"]);
}
