import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { basename, dirname } from "node:path";
import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { FileBusyError, fileTask, type FileOperation } from "../../platform/file-pool.ts";
import { fields, first, text } from "../../platform/protobuf.ts";
import { readSqliteSnapshot, SnapshotUnavailable } from "../../platform/sqlite-snapshot.ts";
import { ConversationReadPending, ConversationUnavailable, paginateTurns, TRANSCRIPT_WINDOW_BYTES, type ConversationPage } from "../common/conversation-shared.ts";

type History = { turns: ConversationTurn[]; model: string | null; root: string };
const SNAPSHOT_BYTES = 256 * 1024 * 1024;
const MAX_BLOBS = 100_000;

function timestamp(bytes: Uint8Array, number: number): string | null {
  const ms = fields(bytes)?.find((field) => field.number === number)?.integer;
  return ms !== undefined && ms > 0 && ms <= 8.64e15 ? new Date(ms).toISOString() : null;
}

function children(bytes: Uint8Array, number: number): Uint8Array[] {
  const list = fields(bytes);
  if (!list) throw new SnapshotUnavailable();
  return list.filter((field) => field.number === number).map((field) => {
    if (!field.bytes) throw new SnapshotUnavailable();
    return field.bytes;
  });
}

function toolPart(bytes: Uint8Array): ConversationPart {
  const read = first(bytes, 8);
  const path = text(first(read, 1, 1));
  const result = text(first(read, 2, 1, 1));
  const id = text(first(bytes, 57));
  return {
    kind: "tool", name: read ? "Read" : "Tool", summary: path ?? "Grok tool call",
    input: path ? JSON.stringify({ path }) : "", output: result ?? "", ...(id ? { call_id: id } : {}),
  };
}

/**
 * Grok 2.0.13 stores many roots, including intermediate replies. Only the manifest's current
 * root names the visible turns (field 8). Field 1 is private model context, including synthetic
 * user messages. Never display it or scan the key-value table for role-tagged JSON.
 */
function history(db: Database, session: string): History {
  const item = db.query<{ value: string }, [string]>("SELECT value FROM ItemTable WHERE key = ? AND length(value) <= 65536");
  const manifest: { manifestVersion?: unknown; sessionId?: unknown; origin?: unknown; latestRootBlobIdHex?: unknown } | null =
    JSON.parse(item.get("agentHost:sessionManifest")?.value ?? "null");
  if (manifest?.manifestVersion !== 1 || manifest.sessionId !== session || manifest.origin !== "host-native") throw new SnapshotUnavailable();
  const root = manifest.latestRootBlobIdHex;
  if (typeof root !== "string" || !/^[a-f0-9]{64}$/.test(root)) throw new SnapshotUnavailable();
  const model: unknown = JSON.parse(item.get("agentHost:turnModel")?.value ?? "null")?.modelId;
  const get = db.query<{ value: Uint8Array }, [string, number]>("SELECT value FROM cursorDiskKV WHERE key = ? AND length(value) <= ?");
  let budget = TRANSCRIPT_WINDOW_BYTES;
  let remaining = MAX_BLOBS;
  function blob(id: Uint8Array): Uint8Array {
    if (id.length !== 32 || --remaining < 0) throw new SnapshotUnavailable();
    const hex = Buffer.from(id).toString("hex");
    const bytes = get.get("agentKv:blob:" + hex, budget)?.value;
    if (!(bytes instanceof Uint8Array) || createHash("sha256").update(bytes).digest("hex") !== hex) throw new SnapshotUnavailable();
    budget -= bytes.byteLength;
    return bytes;
  }
  const turns: ConversationTurn[] = [];
  for (const turnId of children(blob(Buffer.from(root, "hex")), 8)) {
    const turn = first(blob(turnId), 1);
    const promptId = first(turn, 1);
    if (!turn || !promptId) throw new SnapshotUnavailable();
    const prompt = blob(promptId);
    const question = text(first(prompt, 1));
    if (question === null) throw new SnapshotUnavailable();
    turns.push({ role: "user", ts: timestamp(prompt, 25), parts: [{ kind: "text", text: question }] });
    const assistant: ConversationTurn = { role: "assistant", ts: null, parts: [] };
    for (const stepId of children(turn, 2)) {
      const step = blob(stepId);
      const reply = first(step, 1);
      const tool = first(step, 2);
      if (reply) {
        const content = text(first(reply, 1));
        if (content === null) throw new SnapshotUnavailable();
        assistant.ts ??= timestamp(reply, 2);
        assistant.end_ts = timestamp(reply, 3) ?? undefined;
        assistant.parts.push({ kind: "text", text: content });
      } else if (tool) {
        assistant.ts ??= timestamp(tool, 59);
        assistant.end_ts = timestamp(tool, 60) ?? undefined;
        assistant.parts.push(toolPart(tool));
      }
    }
    const last = assistant.parts.at(-1);
    const completed = first(turn, 17);
    if (last?.kind === "text" && completed && fields(completed)?.find((field) => field.number === 2)?.integer === 2) last.phase = "final_answer";
    if (last) turns.push(assistant);
  }
  if (turns.length === 0) throw new SnapshotUnavailable();
  return { turns, root, model: typeof model === "string" ? model : null };
}

export function grokUnifiedHistory(path: string): History {
  return readSqliteSnapshot(path, (db) => history(db, basename(dirname(path))), null, SNAPSHOT_BYTES, undefined, "always");
}

export type GrokHistoryOperation = FileOperation<"grok-history", { path: string }, History>;
declare module "../../platform/file-pool.ts" {
  interface FileOperations { "grok-history": GrokHistoryOperation }
}

export async function grokUnifiedPage(path: string, page: ConversationPage) {
  let snapshot: History;
  try { snapshot = await fileTask({ op: "grok-history", path }); }
  catch (error) {
    if (error instanceof FileBusyError) throw new ConversationReadPending();
    throw new ConversationUnavailable("transcript_unreadable");
  }
  return paginateTurns({
    source: "grok-transcript", turns: snapshot.turns, metadata: { model: snapshot.model, reasoning_effort: null },
    history: "grok-" + createHash("sha256").update(path).digest("base64url"),
    textDigest: JSON.stringify([snapshot.root, snapshot.model]), page, supportsPrompts: true,
  });
}
