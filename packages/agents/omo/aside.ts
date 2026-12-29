import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Aside } from "../agent.ts";
import { type Json } from "../jsonl.ts";
import { jsonOf } from "../models.ts";

export const aside: Aside = {
  copies: true,
  // it makes no copy without a place to keep it
  run: async (record, folder, words) => {
    const left = await mkdtemp(join(tmpdir(), "ovis-side-"));
    return { argv: ["omo", "-p", "--fork", record, "--session-dir", left, "--mode", "json", "--tools", "read,grep,find,ls", "--no-extensions", "-"], input: words, folder, left };
  },
  clear: (left) => rm(left, { recursive: true, force: true }),
  read: jsonOf(({ type, message }) => {
    if (type !== "message_end" || message.role !== "assistant") return undefined;
    if (/^(?:error|aborted)$/.test(message.stopReason)) return { failed: true as const };
    // one that calls a tool is not the answer yet
    const text = message.stopReason === "toolUse" ? "" : (message.content as Json[]).map((part) => part["type"] === "text" ? part["text"] : "").join("").trim();
    return text ? { text } : undefined;
  }),
};
