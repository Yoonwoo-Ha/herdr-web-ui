import { readFileSync } from "node:fs";
import type { ConversationPart, ConversationTurn } from "../../../../packages/protocol/protocol.ts";
import { toolSummary } from "../common/transcript-records.ts";
import { trimOutput } from "../common/tool-output.ts";

export function cleanGeminiPrompt(text: string): string {
  return text
    .replace(/<session_context>[\s\S]*?<\/session_context>/g, "")
    .replace(/<loaded_context>[\s\S]*?<\/loaded_context>/g, "")
    .replace(/<hook_context>[\s\S]*?<\/hook_context>/g, "")
    .replace(/\n*--- Content from referenced files ---[\s\S]*?(?:--- End of content ---|$)/g, "")
    .trim();
}

interface GeminiToolCall {
  id: string;
  name?: string;
  args?: Record<string, unknown>;
  status?: string;
  displayName?: string;
  description?: string;
  result?: { functionResponse?: { response?: { output?: unknown; error?: unknown } } }[];
}

interface GeminiThought {
  subject?: string;
  description?: string;
}

interface GeminiPatchUpdate {
  id?: string;
  content?: GeminiMessageRecord["content"];
  toolCalls?: { id?: string; status?: string; result?: GeminiToolCall["result"] }[];
}

interface GeminiPatch {
  updates?: GeminiPatchUpdate[];
  orderIds?: string[];
  removeIds?: string[];
}

interface GeminiMessageRecord {
  id?: string;
  type?: "user" | "gemini";
  timestamp?: string | number;
  content?: string | { text?: string; thought?: boolean; functionResponse?: { id?: string; name?: string; response?: { output?: unknown; error?: unknown } } }[];
  displayContent?: { text?: string }[];
  thoughts?: GeminiThought[];
  toolCalls?: GeminiToolCall[];
  model?: string;
  tokens?: Record<string, number>;
}

function replayGeminiMessages(text: string): { messages: GeminiMessageRecord[]; toolResults: Map<string, string> } {
  const messagesMap = new Map<string, GeminiMessageRecord>();
  const lines = text.split("\n");

  for (const line of lines) {
    if (!line.trim()) continue;
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    if (!record || typeof record !== "object") continue;

    // 1. $set update
    const set = record["$set"] as { messages?: GeminiMessageRecord[] } | undefined;
    if (set && typeof set === "object") {
      if (Array.isArray(set.messages)) {
        messagesMap.clear();
        for (const msg of set.messages) {
          if (msg && typeof msg === "object" && msg.id) {
            messagesMap.set(msg.id, msg);
          }
        }
      }
      continue;
    }

    // 2. $rewindTo rollback
    if (typeof record["$rewindTo"] === "string") {
      const rewindId = record["$rewindTo"] as string;
      let found = false;
      const idsToDelete: string[] = [];
      for (const [id] of messagesMap) {
        if (id === rewindId) found = true;
        if (found) idsToDelete.push(id);
      }
      for (const id of idsToDelete) {
        messagesMap.delete(id);
      }
      continue;
    }

    // 3. $patch delta
    const patch = record["$patch"] as GeminiPatch | undefined;
    if (patch && typeof patch === "object") {
      if (Array.isArray(patch.updates)) {
        for (const update of patch.updates) {
          if (!update?.id) continue;
          const existing = messagesMap.get(update.id);
          if (!existing) continue;
          if (update.content !== undefined) {
            existing.content = update.content;
          }
          if (Array.isArray(update.toolCalls) && Array.isArray(existing.toolCalls)) {
            for (const tcPatch of update.toolCalls) {
              const tc = existing.toolCalls.find((t) => t.id === tcPatch.id);
              if (tc) {
                if (tcPatch.status) tc.status = tcPatch.status;
                if (tcPatch.result) tc.result = tcPatch.result;
              }
            }
          }
        }
      }
      // Note: patch.removeIds represents LLM context compaction/pruning.
      // We do not delete messages from the visual chat timeline so users can still read earlier turns.
      if (Array.isArray(patch.orderIds)) {
        const orderSet = new Set<string>();
        const orderedEntries: [string, GeminiMessageRecord][] = [];
        for (const id of patch.orderIds) {
          if (typeof id === "string") {
            const msg = messagesMap.get(id);
            if (msg) {
              orderSet.add(id);
              orderedEntries.push([id, msg]);
            }
          }
        }
        const prefixEntries: [string, GeminiMessageRecord][] = [];
        for (const [id, msg] of messagesMap) {
          if (!orderSet.has(id)) prefixEntries.push([id, msg]);
        }
        messagesMap.clear();
        for (const [id, msg] of prefixEntries) messagesMap.set(id, msg);
        for (const [id, msg] of orderedEntries) messagesMap.set(id, msg);
      }
      continue;
    }

    // 4. Regular message record
    if (typeof record.id === "string" && (record.type === "user" || record.type === "gemini")) {
      messagesMap.set(record.id, record as unknown as GeminiMessageRecord);
    }
  }

  // Pre-index tool responses recorded as user messages
  const toolResults = new Map<string, string>();
  for (const record of messagesMap.values()) {
    if (record.type === "user" && Array.isArray(record.content)) {
      for (const part of record.content) {
        if (part?.functionResponse?.id) {
          const resp = part.functionResponse.response;
          const rawOut = resp?.output ?? resp?.error ?? resp;
          const outStr = typeof rawOut === "string" ? rawOut : rawOut !== undefined ? JSON.stringify(rawOut) : "";
          toolResults.set(part.functionResponse.id, outStr);
        }
      }
    }
  }

  return { messages: [...messagesMap.values()], toolResults };
}

export function parseGeminiTranscript(text: string, _path?: string): ConversationTurn[] {
  const { messages, toolResults } = replayGeminiMessages(text);
  const turns: ConversationTurn[] = [];

  for (const record of messages) {
    const ts = record.timestamp !== undefined && record.timestamp !== null ? String(record.timestamp) : null;

    if (record.type === "user") {
      // Discard user messages that are purely tool responses
      if (Array.isArray(record.content) && record.content.some((p) => p && typeof p === "object" && "functionResponse" in p)) {
        continue;
      }

      let prompt = "";
      if (Array.isArray(record.displayContent) && record.displayContent.length > 0) {
        const raw = record.displayContent.map((p) => p?.text ?? "").join("");
        prompt = cleanGeminiPrompt(raw);
      } else if (typeof record.content === "string") {
        prompt = cleanGeminiPrompt(record.content);
      } else if (Array.isArray(record.content)) {
        const raw = record.content.map((p) => p?.text ?? "").join("");
        prompt = cleanGeminiPrompt(raw);
      }

      // Drop bootstrap preamble turns
      if (!prompt) continue;

      turns.push({
        role: "user",
        ts,
        parts: [{ kind: "text", text: prompt }],
      });
      continue;
    }

    if (record.type === "gemini") {
      const parts: ConversationPart[] = [];

      // 1. Thinking blocks
      for (const thought of record.thoughts ?? []) {
        const subj = (thought.subject ?? "").trim();
        const desc = (thought.description ?? "").trim();
        const thinkingText = desc && subj && desc !== subj ? `${subj}\n${desc}` : (desc || subj);
        if (thinkingText) {
          parts.push({ kind: "thinking", text: thinkingText });
        }
      }

      // 2. Tool calls
      for (const tc of record.toolCalls ?? []) {
        if (!tc || typeof tc !== "object" || typeof tc.id !== "string") continue;
        let output = "";
        const fr = tc.result?.[0]?.functionResponse;
        if (fr?.response) {
          const raw = fr.response.output ?? fr.response.error ?? fr.response;
          output = typeof raw === "string" ? raw : raw !== undefined ? JSON.stringify(raw) : "";
        } else if (toolResults.has(tc.id)) {
          output = toolResults.get(tc.id)!;
        }

        const isSuccess = tc.status === "success";
        const isError = tc.status === "error" || tc.status === "failed" || tc.status === "cancelled";
        const state = isSuccess ? "ok" : isError ? "error" : "pending";

        const toolPart: Extract<ConversationPart, { kind: "tool" }> = {
          kind: "tool",
          name: tc.name ?? "tool",
          summary: tc.description || toolSummary(tc.name ?? "tool", (tc.args ?? {}) as Record<string, unknown>),
          input: JSON.stringify(tc.args ?? {}),
          output: "",
          state,
          call_id: tc.id,
          ...(isError ? { error: true } : {}),
        };

        trimOutput(toolPart, output, `gemini:${tc.id}`);
        parts.push(toolPart);
      }

      // 3. Assistant text
      const text = typeof record.content === "string"
        ? record.content
        : Array.isArray(record.content)
          ? record.content.map((p) => p?.thought ? "" : p?.text ?? "").join("")
          : "";

      if (text.trim().length > 0) {
        parts.push({ kind: "text", text });
      }

      if (parts.length > 0) {
        const previous = turns.at(-1);
        if (previous && previous.role === "assistant") {
          previous.parts.push(...parts);
        } else {
          turns.push({
            role: "assistant",
            ts,
            parts,
          });
        }
      }
    }
  }

  // Mark final text part of the last assistant turn with phase: "final_answer"
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.role === "assistant") {
      const hasPendingTools = turn.parts.some((p) => p.kind === "tool" && p.state === "pending");
      if (!hasPendingTools) {
        for (let j = turn.parts.length - 1; j >= 0; j--) {
          const part = turn.parts[j];
          if (part && part.kind === "text") {
            part.phase = "final_answer";
            break;
          }
        }
      }
      break;
    }
  }

  return turns;
}

export function geminiToolOutput(transcriptPath: string, ref: string, maxBytes?: number): string | null {
  const stripped = ref.startsWith("gemini:") ? ref.slice("gemini:".length) : ref;
  const callId = stripped.split(":")[0] ?? stripped;
  let text = "";
  try {
    text = readFileSync(transcriptPath, "utf8");
  } catch {
    return null;
  }
  let output: string | null = null;
  const { messages, toolResults } = replayGeminiMessages(text);
  for (const record of messages) {
    if (record.type === "gemini") {
      for (const tc of record.toolCalls ?? []) {
        if (tc.id === callId) {
          const fr = tc.result?.[0]?.functionResponse;
          if (fr?.response) {
            const raw = fr.response.output ?? fr.response.error ?? fr.response;
            output = typeof raw === "string" ? raw : JSON.stringify(raw);
            break;
          }
          if (toolResults.has(tc.id)) {
            output = toolResults.get(tc.id)!;
            break;
          }
        }
      }
      if (output !== null) break;
    }
  }
  if (output === null) output = toolResults.get(callId) ?? null;
  if (output !== null && maxBytes !== undefined && output.length > maxBytes) {
    return `${output.slice(0, maxBytes)}\n… trimmed`;
  }
  return output;
}
